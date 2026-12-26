import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { scaffold } from "../plugins/antigravity-meta-plugin-kit/scripts/lib/scaffold.mjs";
import {
  buildCatalogDrafts,
  loadCatalogRegistry,
  shipCheck,
} from "../plugins/antigravity-meta-plugin-kit/scripts/lib/ship.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const META_KIT = join(ROOT, "plugins/antigravity-meta-plugin-kit/scripts/meta-kit.mjs");

const tempRoots = [];
const freshDir = () => {
  const d = mkdtempSync(join(tmpdir(), "meta-kit-ship-"));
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

function replaceTodos(dir, owner = "acme") {
  for (const rel of [
    "README.md",
    "LICENSE",
    "SECURITY.md",
    "plugins/demo-ship/plugin.json",
    "plugins/demo-ship/README.md",
    "plugins/demo-ship/rules/AGENTS.md",
    "plugins/demo-ship/agents/demo-ship-helper.md",
    "plugins/demo-ship/sidecars/demo-ship-worker/sidecar.json",
  ]) {
    const p = join(dir, rel);
    if (!existsSync(p)) continue;
    const next = readFileSync(p, "utf8")
      .replaceAll("TODO-owner", owner)
      .replaceAll("TODO-your-name", "Acme Maintainers")
      .replaceAll("TODO:", "Demo:");
    writeFileSync(p, next);
  }
}

test("catalog registry parses cleanly and defines verified primary catalogs & scanners", () => {
  const reg = loadCatalogRegistry();
  assert.equal(reg.schemaVersion, 1);
  assert.ok(reg.scanners.some((s) => s.id === "hol-plugin-scanner" && s.minScore === 75));
  const repos = reg.catalogs.map((c) => c.repo);
  assert.ok(repos.includes("hashgraph-online/awesome-ai-plugins"));
  assert.ok(repos.includes("biTQ-m/awesome-antigravity-plugins"));
  assert.ok(repos.includes("MichaelZelbel/awesome-antigravity"));
  for (const cat of reg.catalogs) {
    assert.ok(cat.id && cat.repo && cat.url.startsWith("https://"));
    assert.ok(Array.isArray(cat.files) && cat.files.length > 0);
    assert.ok(typeof cat.entryFormat === "string" && cat.entryFormat.includes("{repository}"));
  }
});

test("own repository passes meta-kit ship --strict --skip-agy cleanly with 0 warnings", () => {
  const report = shipCheck(ROOT, { skipAgy: true, draftPrs: true });
  assert.deepEqual(
    report.checks.filter((c) => !c.pass),
    [],
    JSON.stringify(report.checks.filter((c) => !c.pass)),
  );
  assert.deepEqual(report.warnings, [], JSON.stringify(report.warnings));
  assert.equal(report.strictPass, true);
  assert.equal(report.drafts.length, 1);
  assert.ok(report.drafts[0].entries.length >= 3);
  const biEntry = report.drafts[0].entries.find((e) => e.catalogId === "awesome-antigravity-plugins");
  assert.ok(biEntry && biEntry.files.includes("README_CN.md"));
  assert.match(biEntry.entry, /Meta Plugin Kit/);
});

test("freshly scaffolded repo passes all security checks and passes --strict once TODOs are replaced", () => {
  const { targetDir } = scaffold({
    name: "demo-ship",
    parentDir: freshDir(),
    withAgents: true,
    withCli: true,
  });

  // Before replacing TODOs: hard checks pass, only TODO warnings surface
  const initial = shipCheck(targetDir, { skipAgy: true });
  assert.equal(initial.pass, true, JSON.stringify(initial.checks.filter((c) => !c.pass)));
  assert.ok(initial.warnings.some((w) => w.name.includes("unreplaced TODO")));

  // After replacing TODOs: strictPass === true
  replaceTodos(targetDir);
  const ready = shipCheck(targetDir, { skipAgy: true, draftPrs: true });
  assert.deepEqual(ready.checks.filter((c) => !c.pass), []);
  assert.deepEqual(ready.warnings, [], JSON.stringify(ready.warnings));
  assert.equal(ready.strictPass, true);
  assert.equal(ready.drafts[0].repoSlug, "acme/demo-ship");
});

test("shipCheck catches missing hygiene files, unpinned CI actions, .env, eval, and scanner-tripwire secrets", () => {
  const { targetDir } = scaffold({ name: "demo-ship", parentDir: freshDir(), minimal: true });
  replaceTodos(targetDir);

  // Break all operational security & secret checks
  unlinkSync(join(targetDir, "LICENSE"));
  unlinkSync(join(targetDir, "SECURITY.md"));
  unlinkSync(join(targetDir, "package-lock.json"));
  unlinkSync(join(targetDir, ".github/dependabot.yml"));
  writeFileSync(
    join(targetDir, ".github/workflows/ci.yml"),
    [
      "name: CI",
      "on: [pull_request_target]",
      "permissions: write-all",
      "jobs:",
      "  test:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - uses: actions/checkout@v4",
      "        with:",
      "          ref: ${{ github.event.pull_request.head.sha }}",
    ].join("\n") + "\n",
  );
  writeFileSync(join(targetDir, ".env"), "DEBUG=1\n");

  const secretKey = ["DEMO", "API", "KEY"].join("_");
  const secretVal = ["synthetic", "literal", "fixture", "98765"].join("-");
  const badCall = ["ev", "al(s)"].join("");
  writeFileSync(
    join(targetDir, "bad-script.mjs"),
    `export const cfg = { ${secretKey}: "${secretVal}" };\nexport const run = (s) => ${badCall};\n`,
  );

  const report = shipCheck(targetDir, { skipAgy: true });
  assert.equal(report.pass, false);
  const failed = new Set(report.checks.filter((c) => !c.pass).map((c) => c.name));
  for (const expectedFail of [
    "LICENSE present",
    "SECURITY.md present",
    "dependency lockfile present",
    ".github/dependabot.yml configured",
    "GitHub Actions pinned to 40-char commit SHAs",
    "no write-all GitHub Actions permissions",
    "no privileged pull_request_target untrusted checkout",
    "no .env files committed",
    "no hardcoded secrets or scanner-tripwire literals",
    "no dynamic eval or Function constructor in JS/TS scripts",
  ]) {
    assert.ok(failed.has(expectedFail), `expected failure "${expectedFail}", got: ${[...failed].join(", ")}`);
  }
});

test("meta-kit ship CLI supports --catalogs, --draft-prs, and --json", () => {
  const catalogs = spawnSync(process.execPath, [META_KIT, "ship", "--catalogs", "--json"], {
    encoding: "utf8",
    timeout: 15000,
  });
  assert.equal(catalogs.status, 0, catalogs.stderr);
  const parsedCatalogs = JSON.parse(catalogs.stdout);
  assert.ok(parsedCatalogs.catalogs.length >= 5);

  const res = spawnSync(
    process.execPath,
    [META_KIT, "ship", ROOT, "--strict", "--skip-agy", "--draft-prs", "--json"],
    { encoding: "utf8", timeout: 15000 },
  );
  assert.equal(res.status, 0, res.stdout + res.stderr);
  const report = JSON.parse(res.stdout);
  assert.equal(report.strictPass, true);
  assert.equal(report.drafts.length, 1);

  const drafts = buildCatalogDrafts(ROOT, [join(ROOT, "plugins/antigravity-meta-plugin-kit")]);
  assert.equal(drafts[0].pluginName, "antigravity-meta-plugin-kit");
});

test("shipCheck catches JSON quoted-key secrets, exempts placeholders, and scans payload TODOs", () => {
  const { targetDir } = scaffold({ name: "demo-ship", parentDir: freshDir(), withAgents: true });
  replaceTodos(targetDir);

  const key = ["DEMO", "API", "KEY"].join("_");
  const authTok = ["AUTH", "TOKEN"].join("_");
  const accTok = ["ACCESS", "TOKEN"].join("_");
  const secKey = ["SECRET", "KEY"].join("_");
  writeFileSync(
    join(targetDir, "placeholders.mjs"),
    `export const a = { ${key}: "\${${key}}", ${authTok}: "{api_key}", ${accTok}: "{{token}}", ${secKey}: "<secret>" };\n`,
  );
  writeFileSync(
    join(targetDir, "placeholders.json"),
    JSON.stringify({ [key]: `{${key.toLowerCase()}}`, [authTok]: `\${${authTok}}` }, null, 2) + "\n",
  );
  const cleanRes = shipCheck(targetDir, { skipAgy: true });
  assert.equal(cleanRes.strictPass, true, JSON.stringify({ checks: cleanRes.checks.filter((c) => !c.pass), warnings: cleanRes.warnings }));

  // JSON quoted-key literal secret MUST be caught
  const badVal = ["synthetic", "json", "secret", "value", "12345"].join("-");
  writeFileSync(
    join(targetDir, "leak.json"),
    JSON.stringify({ [key]: badVal }, null, 2) + "\n",
  );
  const leakRes = shipCheck(targetDir, { skipAgy: true });
  assert.equal(leakRes.pass, false);
  assert.ok(
    leakRes.checks.some((c) => !c.pass && c.name === "no hardcoded secrets or scanner-tripwire literals"),
    JSON.stringify(leakRes.checks.filter((c) => !c.pass)),
  );
  unlinkSync(join(targetDir, "leak.json"));

  // Unreplaced TODO in payload README.md, LICENSE, and agents/*.md must warn
  writeFileSync(join(targetDir, "plugins/demo-ship/README.md"), "# Demo\nTODO: fill payload readme\n");
  writeFileSync(join(targetDir, "LICENSE"), "Copyright 2026 TODO-your-name\n");
  const todoRes = shipCheck(targetDir, { skipAgy: true });
  const todoWarns = todoRes.warnings.filter((w) => w.name.includes("unreplaced TODO"));
  assert.ok(todoWarns.some((w) => w.name.includes("LICENSE")), JSON.stringify(todoWarns));
  assert.ok(todoWarns.some((w) => w.name.includes("plugins/demo-ship/README.md")), JSON.stringify(todoWarns));
});
