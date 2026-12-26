import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runDoctor } from "../plugins/antigravity-meta-plugin-kit/scripts/lib/doctor.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DOCTOR_BIN = join(ROOT, "plugins/antigravity-meta-plugin-kit/scripts/doctor.mjs");

const tempRoots = [];
const freshDir = () => {
  const d = mkdtempSync(join(tmpdir(), "meta-kit-doctor-"));
  tempRoots.push(d);
  return d;
};

test.after(() => {
  for (const d of tempRoots) {
    try {
      rmSync(d, { recursive: true, force: true });
    } catch {}
  }
});

function wf(p, content) {
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(
    p,
    typeof content === "string" ? content : JSON.stringify(content, null, 2) + "\n",
  );
}

const VALID_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><rect width="128" height="128" fill="#5B8DEF"/></svg>\n`;

function createCleanPlugin(dir, name, extraManifest = {}) {
  wf(join(dir, "plugin.json"), {
    name,
    displayName: name,
    version: "1.0.0",
    description: "Clean test plugin.",
    logo: "assets/logo.svg",
    ...extraManifest,
  });
  wf(join(dir, "assets", "logo.svg"), VALID_SVG);
  wf(
    join(dir, "skills", `${name}-demo`, "SKILL.md"),
    `---\nname: ${name}-demo\ndescription: Demo skill. Use when testing ${name}.\n---\n# Demo\n`,
  );
}

test("doctor reports healthy on clean isolated home and workspace", () => {
  const root = freshDir();
  const home = join(root, "home");
  const ws = join(root, "ws");
  createCleanPlugin(join(home, ".gemini", "config", "plugins", "alpha"), "alpha");
  wf(join(ws, "AGENTS.md"), "# Project\n- Keep things clean.\n");

  const report = runDoctor({ homeDir: home, workspaceDir: ws });
  assert.equal(report.pass, true, JSON.stringify(report.findings));
  assert.equal(report.strictPass, true, JSON.stringify(report.findings));
  assert.equal(report.counts.pluginsEnabled, 1);
  assert.equal(report.alwaysOnRules.count, 1);
});

test("doctor respects config.json enablement precedence and flags stale entries", () => {
  const root = freshDir();
  const home = join(root, "home");
  const ws = join(root, "ws");
  mkdirSync(ws, { recursive: true });

  // p-off: disabled via config.json (should NOT be linted even if broken)
  const pOff = join(home, ".gemini", "config", "plugins", "p-off");
  createCleanPlugin(pOff, "p-off");
  wf(join(pOff, "agents", "bad.toml"), 'name = "bad"\n');

  // p-override: disabled: true in manifest, but enabled: true in config.json
  const pOn = join(home, ".gemini", "config", "plugins", "p-on");
  createCleanPlugin(pOn, "p-on", { disabled: true });

  // p-manifest-off: disabled: true in manifest and absent in config.json
  const pManOff = join(home, ".gemini", "config", "plugins", "p-man-off");
  createCleanPlugin(pManOff, "p-man-off", { disabled: true });

  wf(join(home, ".gemini", "config", "config.json"), {
    plugins: {
      "p-off": { enabled: false },
      "p-on": { enabled: true },
      "ghost-plugin": { enabled: true },
    },
  });

  const report = runDoctor({ homeDir: home, workspaceDir: ws });
  assert.equal(report.pass, true, JSON.stringify(report.findings));
  assert.equal(report.counts.pluginsTotal, 3);
  assert.equal(report.counts.pluginsEnabled, 1);
  assert.equal(report.plugins.find((p) => p.dirName === "p-on")?.enabled, true);
  assert.equal(report.plugins.find((p) => p.dirName === "p-off")?.enabled, false);
  assert.equal(report.plugins.find((p) => p.dirName === "p-man-off")?.enabled, false);
  assert.ok(
    report.findings.some((f) => f.severity === "info" && f.subject.includes("ghost-plugin")),
    "expected stale config.json info finding",
  );
});

test("doctor detects plugin, skill, and agent collisions + global Stop hooks + hard caps", () => {
  const root = freshDir();
  const home = join(root, "home");
  const ws = join(root, "ws");

  // Workspace plugin "shared" shadows global plugin "shared" (collision!)
  createCleanPlugin(join(ws, ".agents", "plugins", "shared"), "shared");
  createCleanPlugin(join(home, ".gemini", "config", "plugins", "shared"), "shared");

  // Duplicate agent in standalone workspace + global
  wf(
    join(ws, ".agents", "agents", "dup-agent.md"),
    "---\nname: dup-agent\ndescription: ws\n---\nBody\n",
  );
  wf(
    join(home, ".gemini", "config", "agents", "dup-agent.md"),
    "---\nname: dup-agent\ndescription: global\n---\nBody\n",
  );

  // Global plugin with active Stop hook + >24KB oversized rule + huge always_on rules > 20k tokens
  const gHook = join(home, ".gemini", "config", "plugins", "g-stop");
  createCleanPlugin(gHook, "g-stop");
  wf(join(gHook, "scripts", "stop.mjs"), "import { runHook } from './x.mjs'; runHook(() => ({ decision: '' }));\n");
  wf(join(gHook, "hooks.json"), {
    "g-stop": {
      Stop: [{ type: "command", command: "node ./scripts/stop.mjs", timeout: 10 }],
    },
  });

  // Oversized standalone rule (>24KB) AND enough always_on bytes (>80KB -> >20k tokens)
  wf(join(ws, "AGENTS.md"), "x".repeat(25000));
  wf(join(ws, "GEMINI.md"), "y".repeat(22000));
  wf(join(ws, ".agents", "rules", "a.md"), "---\ntrigger: always_on\n---\n" + "z".repeat(20000));
  wf(join(ws, ".agents", "rules", "b.md"), "---\ntrigger: always_on\n---\n" + "w".repeat(20000));

  const report = runDoctor({ homeDir: home, workspaceDir: ws });
  assert.equal(report.pass, false);
  const categories = new Set(report.findings.map((f) => f.category));
  assert.ok(categories.has("collision"), "expected collision findings");
  assert.ok(categories.has("global-hook"), "expected global-hook warning");
  assert.ok(categories.has("truncation"), "expected 24KB truncation error");
  assert.ok(categories.has("rules-budget"), "expected 20k rules-budget error");
  assert.ok(
    report.findings.some((f) => f.subject === "agent:dup-agent"),
    "expected duplicate agent collision",
  );
  assert.ok(
    report.findings.some((f) => f.subject === "skill:shared-demo"),
    "expected duplicate skill collision",
  );
});

test("doctor discovers symlinked plugins & skills and uses dir name for nested agent.md without name", () => {
  const root = freshDir();
  const home = join(root, "home");
  const ws = join(root, "ws");
  const devPlugin = join(root, "dev", "linked-plugin");
  const devSkill = join(root, "dev", "linked-skill");
  createCleanPlugin(devPlugin, "linked-plugin");
  // Add a nested agent.md without frontmatter `name` to verify fallback is dir name ("custom-worker"), not "agent"
  wf(join(devPlugin, "agents", "custom-worker", "agent.md"), "---\ndescription: Worker\n---\nBody\n");
  wf(join(devSkill, "SKILL.md"), "---\nname: linked-skill\ndescription: Linked. Use when testing.\n---\nBody\n");

  mkdirSync(join(home, ".gemini", "config", "plugins"), { recursive: true });
  mkdirSync(join(home, ".agents", "skills"), { recursive: true });
  mkdirSync(ws, { recursive: true });
  symlinkSync(devPlugin, join(home, ".gemini", "config", "plugins", "linked-plugin"));
  symlinkSync(devSkill, join(home, ".agents", "skills", "linked-skill"));
  wf(join(home, ".gemini", "config", "config.json"), {
    plugins: { "linked-plugin": { enabled: true } },
  });

  const report = runDoctor({ homeDir: home, workspaceDir: ws });
  assert.equal(report.counts.pluginsEnabled, 1, "symlinked plugin must be discovered");
  assert.equal(report.counts.skills, 2, "symlinked skill + plugin skill must both be discovered");
  assert.equal(
    report.findings.some((f) => f.subject.includes("linked-plugin") && f.category === "config"),
    false,
    "symlinked plugin must NOT be flagged stale in config.json",
  );
  assert.equal(
    report.findings.some((f) => f.subject === "agent:agent"),
    false,
    "nested agent.md fallback name must not collide as 'agent'",
  );
});

test("doctor does not double-count ~/.agents when workspace has no .git or equals homeDir", () => {
  const root = freshDir();
  const home = join(root, "home");
  const wsNoGit = join(home, "fresh-no-git");
  mkdirSync(wsNoGit, { recursive: true });
  wf(
    join(home, ".agents", "skills", "g-skill", "SKILL.md"),
    "---\nname: g-skill\ndescription: Global skill. Use when testing.\n---\nBody\n",
  );
  wf(join(home, ".agents", "rules", "AGENTS.md"), "# Global rule\n- Stay clean.\n");

  const report = runDoctor({ homeDir: home, workspaceDir: wsNoGit });
  assert.equal(report.strictPass, true, JSON.stringify(report.findings));
  assert.equal(report.counts.skills, 1);
  assert.equal(report.alwaysOnRules.count, 1);

  const atHome = runDoctor({ homeDir: home, workspaceDir: home });
  assert.equal(atHome.strictPass, true, JSON.stringify(atHome.findings));
  assert.equal(atHome.counts.skills, 1);
  assert.equal(atHome.alwaysOnRules.count, 1);
});

test("doctor.mjs CLI works with --home, --workspace, and --json", () => {
  const root = freshDir();
  const home = join(root, "home");
  const ws = join(root, "ws");
  createCleanPlugin(join(home, ".gemini", "config", "plugins", "demo-ok-live"), "demo-ok-live");
  mkdirSync(ws, { recursive: true });

  const res = spawnSync(
    process.execPath,
    [DOCTOR_BIN, "--home", home, "--workspace", ws, "--strict", "--json"],
    { encoding: "utf8", timeout: 15000 },
  );
  assert.equal(res.status, 0, res.stdout + res.stderr);
  const parsed = JSON.parse(res.stdout);
  assert.equal(parsed.strictPass, true);
  assert.equal(parsed.counts.pluginsEnabled, 1);
});

test("doctor supports .jj repo roots, JSON registries (inherits/exclude/escape), co-loaded wording, and 0600 mcp advisory", () => {
  const root = freshDir();
  const home = join(root, "home");
  const repo = join(root, "jj-repo");
  const nestedWs = join(repo, "packages", "app");
  mkdirSync(join(repo, ".jj"), { recursive: true });
  mkdirSync(nestedWs, { recursive: true });

  // External registry targets + workspace registry using inherits/exclude/escape
  const sharedSkillDir = join(repo, "custom-skills");
  wf(
    join(sharedSkillDir, "keep-me", "SKILL.md"),
    "---\nname: keep-me\ndescription: Kept. Use when testing.\n---\nBody\n",
  );
  wf(
    join(sharedSkillDir, "skip-me", "SKILL.md"),
    "---\nname: skip-me\ndescription: Skipped. Use when testing.\n---\nBody\n",
  );
  wf(join(repo, ".agents", "base-skills.json"), {
    entries: [{ path: "../custom-skills", exclude: ["skip-me"] }],
  });
  wf(join(repo, ".agents", "skills.json"), {
    inherits: [{ path: ".agents/base-skills.json" }],
    entries: [{ path: "../../outside-escape" }],
  });

  // Global co-loaded skill collision (global plugin vs ~/.agents/skills)
  const gPlugin = join(home, ".gemini", "config", "plugins", "alpha");
  createCleanPlugin(gPlugin, "alpha");
  wf(
    join(home, ".agents", "skills", "alpha-demo", "SKILL.md"),
    "---\nname: alpha-demo\ndescription: Duplicate global. Use when testing.\n---\nBody\n",
  );

  // Installed mcp_config.json with headers and loose 0644 permissions -> info advisory
  const mcpPath = join(gPlugin, "mcp_config.json");
  wf(mcpPath, {
    mcpServers: {
      srv: {
        url: "https://example.com/mcp",
        headers: { Authorization: "Bearer ${env:API_TOKEN}" },
      },
    },
  });
  if (process.platform !== "win32") chmodSync(mcpPath, 0o644);

  const report = runDoctor({ homeDir: home, workspaceDir: nestedWs });
  // 3 skills total: keep-me (via .jj root skills.json inherits, with skip-me excluded) + alpha-demo (global plugin) + alpha-demo (~/.agents/skills)
  assert.equal(report.counts.skills, 3, JSON.stringify({ counts: report.counts, findings: report.findings }));
  assert.ok(
    report.findings.some((f) => f.category === "registry" && f.message.includes("escapes repository root")),
    JSON.stringify(report.findings),
  );
  const col = report.findings.find((f) => f.category === "collision" && f.subject === "skill:alpha-demo");
  assert.ok(col && col.message.includes("co-loaded"), `expected co-loaded wording, got ${JSON.stringify(col)}`);
  if (process.platform !== "win32") {
    assert.ok(
      report.findings.some((f) => f.category === "permissions" && f.severity === "info"),
      JSON.stringify(report.findings),
    );
    chmodSync(mcpPath, 0o600);
    const tight = runDoctor({ homeDir: home, workspaceDir: nestedWs });
    assert.equal(
      tight.findings.some((f) => f.category === "permissions"),
      false,
      "0600 mcp_config.json should not trigger permissions advisory",
    );
  }
});

test("doctor tracks skillsCatalog budget, 3-way collisions, visibility ratios, and cross-source overlaps", () => {
  const root = freshDir();
  const home = join(root, "home");
  const ws = join(root, "ws");
  mkdirSync(ws, { recursive: true });

  // 3-way global co-loaded collision ("tri-global") -> all 3 count in activeCount
  createCleanPlugin(join(home, ".gemini", "config", "plugins", "p-one"), "p-one");
  createCleanPlugin(join(home, ".gemini", "config", "plugins", "p-two"), "p-two");
  for (const dir of [
    join(home, ".gemini", "config", "plugins", "p-one", "skills", "tri-global"),
    join(home, ".gemini", "config", "plugins", "p-two", "skills", "tri-global"),
    join(home, ".agents", "skills", "tri-global"),
  ]) {
    wf(join(dir, "SKILL.md"), "---\nname: tri-global\ndescription: Tri. Use when testing.\n---\nBody\n");
  }

  // 3-way workspace shadowing ("tri-ws") -> workspace wins, 2 globals shadowed
  for (const dir of [
    join(ws, ".agents", "skills", "tri-ws"),
    join(home, ".gemini", "config", "plugins", "p-one", "skills", "tri-ws"),
    join(home, ".agents", "skills", "tri-ws"),
  ]) {
    wf(join(dir, "SKILL.md"), "---\nname: tri-ws\ndescription: Shadowed. Use when testing.\n---\nBody\n");
  }

  // Cross-source stem overlap: a11y-debugging (p-one) vs accessibility (~/.agents/skills)
  wf(
    join(home, ".gemini", "config", "plugins", "p-one", "skills", "a11y-debugging", "SKILL.md"),
    '---\nname: a11y-debugging\ndescription: Debug ARIA. Use when user asks "audit my site".\n---\nBody\n',
  );
  wf(
    join(home, ".agents", "skills", "accessibility", "SKILL.md"),
    '---\nname: accessibility\ndescription: Check WCAG. Use when user asks "audit my site".\n---\nBody\n',
  );
  // Same-source skills sharing stem & phrase must NOT trigger skill-overlap
  wf(
    join(home, ".gemini", "config", "plugins", "p-two", "skills", "billing", "SKILL.md"),
    '---\nname: billing\ndescription: Billing A. Use when user asks "unique phrase one".\n---\nBody\n',
  );
  wf(
    join(home, ".gemini", "config", "plugins", "p-two", "skills", "billing-invoices", "SKILL.md"),
    '---\nname: billing-invoices\ndescription: Billing B. Use when user asks "unique phrase one".\n---\nBody\n',
  );

  // Visibility threshold: p-hidden has 5/6 slash-only (triggers); p-fine has 3/11 slash-only (does NOT trigger)
  const pHidden = join(home, ".gemini", "config", "plugins", "p-hidden");
  createCleanPlugin(pHidden, "p-hidden");
  for (let i = 1; i <= 5; i++) {
    wf(
      join(pHidden, "skills", `p-hidden-cmd-${i}`, "SKILL.md"),
      `---\nname: p-hidden-cmd-${i}\ndescription: Slash command ${i}.\ndisable-model-invocation: true\n---\nBody\n`,
    );
  }
  const pFine = join(home, ".gemini", "config", "plugins", "p-fine");
  createCleanPlugin(pFine, "p-fine");
  for (let i = 1; i <= 7; i++) {
    wf(
      join(pFine, "skills", `p-fine-exp-${i}`, "SKILL.md"),
      `---\nname: p-fine-exp-${i}\ndescription: Expert ${i}. Use when doing task ${i}.\n---\nBody\n`,
    );
  }
  for (let i = 1; i <= 3; i++) {
    wf(
      join(pFine, "skills", `p-fine-slash-${i}`, "SKILL.md"),
      `---\nname: p-fine-slash-${i}\ndescription: Slash ${i}.\ndisable-model-invocation: true\n---\nBody\n`,
    );
  }

  const report = runDoctor({ homeDir: home, workspaceDir: ws });
  assert.equal(report.skillsCatalog.shadowedCount, 2);
  assert.equal(report.skillsCatalog.slashOnlyCount, 8);
  assert.ok(report.skillsCatalog.activeCount > 0);
  assert.equal(
    report.skillsCatalog.activeCount +
      report.skillsCatalog.slashOnlyCount +
      report.skillsCatalog.shadowedCount,
    report.skillsCatalog.totalCount,
  );
  assert.ok(report.skillsCatalog.topConsumers.length <= 10);

  assert.ok(
    report.findings.some(
      (f) => f.category === "collision" && f.subject === "skill:tri-global" && f.message.includes("3 global sources"),
    ),
    JSON.stringify(report.findings),
  );
  assert.ok(
    report.findings.some(
      (f) => f.category === "collision" && f.subject === "skill:tri-ws" && f.message.includes("shadows 2"),
    ),
    JSON.stringify(report.findings),
  );
  assert.ok(
    report.findings.some((f) => f.category === "skills-visibility" && f.subject === "global:p-hidden"),
    JSON.stringify(report.findings),
  );
  assert.equal(
    report.findings.some((f) => f.category === "skills-visibility" && f.subject === "global:p-fine"),
    false,
    "3/11 slash-only plugin must not trigger skills-visibility",
  );
  assert.ok(
    report.findings.some((f) => f.category === "skill-overlap" && f.subject === "stem:accessibility"),
    JSON.stringify(report.findings),
  );
  assert.ok(
    report.findings.some((f) => f.category === "skill-overlap" && f.subject === 'phrase:"audit my site"'),
    JSON.stringify(report.findings),
  );
  assert.equal(
    report.findings.some((f) => f.category === "skill-overlap" && f.subject.includes("billing")),
    false,
    "same-source skills must never trigger skill-overlap",
  );

  // CLI output includes skills catalog budget line
  const cli = spawnSync(process.execPath, [DOCTOR_BIN, "--home", home, "--workspace", ws], {
    encoding: "utf8",
    timeout: 15000,
  });
  assert.match(cli.stdout, /skills catalog budget:\s+~\d+\/20000 shared customization tokens/);
});

test("doctor emits skills-budget warn (>8k tokens) and error (>20k tokens)", () => {
  const root = freshDir();
  const home = join(root, "home");
  const ws = join(root, "ws");
  mkdirSync(ws, { recursive: true });

  const longDesc = "Detailed trigger description for budget testing. Use when testing. " + "a".repeat(3200);
  for (let i = 1; i <= 11; i++) {
    wf(
      join(home, ".agents", "skills", `heavy-skill-${i}`, "SKILL.md"),
      `---\nname: heavy-skill-${i}\ndescription: ${longDesc}\n---\nBody\n`,
    );
  }
  const warnReport = runDoctor({ homeDir: home, workspaceDir: ws });
  const warnFinding = warnReport.findings.find((f) => f.category === "skills-budget");
  assert.ok(warnFinding && warnFinding.severity === "warn", JSON.stringify(warnFinding));
  assert.match(warnFinding.message, /global:~\/\.agents\/skills/);

  for (let i = 12; i <= 26; i++) {
    wf(
      join(home, ".agents", "skills", `heavy-skill-${i}`, "SKILL.md"),
      `---\nname: heavy-skill-${i}\ndescription: ${longDesc}\n---\nBody\n`,
    );
  }
  const errReport = runDoctor({ homeDir: home, workspaceDir: ws });
  const errFinding = errReport.findings.find((f) => f.category === "skills-budget");
  assert.ok(errFinding && errFinding.severity === "error", JSON.stringify(errFinding));
  assert.equal(errReport.pass, false);
});

test("doctor strips negative-trigger tails in skill-overlap, avoids exact-name double-report, and expands rule includes", () => {
  const root = freshDir();
  const home = join(root, "home");
  const ws = join(root, "ws");
  mkdirSync(join(ws, ".git"), { recursive: true });

  // Negative-trigger tail quoting another skill's phrase must NOT trigger skill-overlap
  createCleanPlugin(join(home, ".gemini", "config", "plugins", "p-pos"), "p-pos");
  wf(
    join(home, ".gemini", "config", "plugins", "p-pos", "skills", "deploy-helper", "SKILL.md"),
    '---\nname: deploy-helper\ndescription: Deploy services. Use when user says "deploy staging".\n---\nBody\n',
  );
  wf(
    join(home, ".agents", "skills", "lint-helper", "SKILL.md"),
    '---\nname: lint-helper\ndescription: Lint code. Use when linting. Don\'t use for "deploy staging" or not for "release prod".\n---\nBody\n',
  );

  // Exact same-name global collision sharing a quoted phrase must emit collision ONLY (not phrase overlap)
  for (const dir of [
    join(home, ".gemini", "config", "plugins", "p-pos", "skills", "same-slug"),
    join(home, ".agents", "skills", "same-slug"),
  ]) {
    wf(
      join(dir, "SKILL.md"),
      '---\nname: same-slug\ndescription: Shared. Use when user says "exact duplicate phrase".\n---\nBody\n',
    );
  }

  // Standalone workspace AGENTS.md expanding @[big](shared/big.md) > 24KB must trigger truncation & alwaysOnRules budget
  wf(join(ws, "shared", "big.md"), "r".repeat(25000));
  wf(join(ws, "AGENTS.md"), "# Workspace rules\n@[big](shared/big.md)\n");

  const report = runDoctor({ homeDir: home, workspaceDir: ws });
  assert.equal(
    report.findings.some((f) => f.category === "skill-overlap" && f.subject.includes("deploy staging")),
    false,
    `negative-trigger tail should not trigger overlap: ${JSON.stringify(report.findings)}`,
  );
  assert.equal(
    report.findings.some((f) => f.category === "skill-overlap" && f.subject.includes("exact duplicate phrase")),
    false,
    `exact same-name collision should not double-report as phrase overlap: ${JSON.stringify(report.findings)}`,
  );
  assert.ok(
    report.findings.some((f) => f.category === "collision" && f.subject === "skill:same-slug"),
    JSON.stringify(report.findings),
  );
  assert.ok(
    report.findings.some((f) => f.category === "truncation" && f.subject === join(ws, "AGENTS.md")),
    `expected truncation error on expanded standalone AGENTS.md: ${JSON.stringify(report.findings)}`,
  );
  assert.ok(
    report.alwaysOnRules.totalBytes >= 25000,
    `expected expanded bytes in alwaysOnRules, got ${report.alwaysOnRules.totalBytes}`,
  );
});
