// Pre-flight release readiness, supply-chain security hygiene, external
// catalog scanner orchestration, and awesome-list PR draft generation.
// Zero runtime dependencies (Node >= 20 built-ins only).
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readJsonc } from "./fsutil.mjs";
import { findManifest, lintPlugin, resolveAllPayloads } from "./lint.mjs";

const REGISTRY_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "data",
  "catalogs.json",
);

const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  ".venv",
  "venv",
  ".virtualenv",
  "__pycache__",
  ".sandbox",
  "dist",
  "build",
  "coverage",
  ".next",
  ".cache",
]);

const SKIP_EXTS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".ico",
  ".pdf",
  ".zip",
  ".tar",
  ".gz",
  ".tgz",
  ".woff",
  ".woff2",
  ".ttf",
  ".eot",
  ".mp4",
  ".mp3",
  ".wav",
  ".pyc",
  ".pyo",
  ".so",
  ".dylib",
  ".dll",
  ".exe",
  ".wasm",
]);

const CODE_EXTS = new Set([".js", ".mjs", ".cjs", ".ts", ".mts", ".cts"]);
const MAX_SCAN_FILE_BYTES = 512 * 1024;
const LOCKFILE_NAMES = [
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
];
const LICENSE_NAMES = ["LICENSE", "LICENSE.md", "LICENSE.txt", "COPYING"];
const FULL_SHA_RE = /^[0-9a-f]{40}$/i;

// High-confidence token prefixes built from fragments so static scanners do not
// flag this detector's own source code as a hardcoded credential.
const HIGH_CONFIDENCE_PATTERNS = [
  { label: "GitHub classic token", re: new RegExp("\\b" + "gh" + "[pousr]_[A-Za-z0-9]{20,}") },
  { label: "GitHub fine-grained token", re: new RegExp("\\b" + "github_" + "pat_[A-Za-z0-9_]{20,}") },
  { label: "AWS access key ID", re: new RegExp("\\b" + "AK" + "IA[0-9A-Z]{16}\\b") },
  { label: "Google API key", re: new RegExp("\\b" + "AI" + "za[0-9A-Za-z_-]{35}\\b") },
  { label: "Slack token", re: new RegExp("\\b" + "xo" + "x[baprs]-[0-9A-Za-z-]{10,}") },
  { label: "OpenAI/Anthropic key", re: new RegExp("\\b" + "sk" + "-(?:proj-|ant-)[A-Za-z0-9_-]{20,}") },
  {
    label: "Private key block",
    re: new RegExp("-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRI" + "VATE KEY-----"),
  },
];

// Matches literal secret-shaped key/value pairs that trip external catalog
// scanners (including inside tests and SKILL.md examples).
const LITERAL_CREDENTIAL_ASSIGN_RE = new RegExp(
  "(?:^|[\\s,{`\"'\\(\\[])([A-Z][A-Z0-9_]*(?:_API_KEY|_SECRET|_TOKEN|_PASSWORD|_PASSWD|_PRIVATE_KEY)|API_KEY|AUTH_TOKEN|ACCESS_TOKEN|SECRET_KEY)[\"']?\\s*[:=]\\s*[\"']([^\"'\\n]{4,})[\"']",
);
const LITERAL_BEARER_RE = /\bAuthorization["']?\s*:\s*["']Bearer\s+(?!\$\{)[A-Za-z0-9._-]{16,}["']/;
const SAFE_CREDENTIAL_VALUES = new Set(["true", "false", "null", "undefined", "none", "optional"]);
const PLACEHOLDER_CREDENTIAL_RE =
  /^(?:\$\{[^}]+\}|\{[A-Za-z0-9_.-]+\}|\{\{[A-Za-z0-9_.-]+\}\}|<[A-Za-z0-9_.-]+>)$/;

export function loadCatalogRegistry(registryPath = REGISTRY_PATH) {
  const raw = readFileSync(registryPath, "utf8");
  const parsed = JSON.parse(raw);
  if (!parsed || !Array.isArray(parsed.catalogs) || !Array.isArray(parsed.scanners)) {
    throw new Error(`invalid catalog registry at ${registryPath}`);
  }
  return parsed;
}

export function detectRepoAndPayloads(target = ".") {
  const resolved = resolve(target);
  if (!existsSync(resolved)) {
    throw new Error(`${resolved} does not exist`);
  }

  let payloadDirs = [];
  let payloadError = null;
  try {
    payloadDirs = resolveAllPayloads(resolved);
  } catch (err) {
    payloadError = err.message;
  }

  let repoRoot = resolved;
  if (payloadDirs.length === 1 && payloadDirs[0] === resolved) {
    // Target is a payload directory (e.g. plugins/foo) — walk up to find repo root.
    let cur = resolved;
    for (let i = 0; i < 4; i += 1) {
      const parent = dirname(cur);
      if (parent === cur) break;
      if (
        existsSync(join(parent, ".git")) ||
        existsSync(join(parent, ".github")) ||
        existsSync(join(parent, "package.json"))
      ) {
        repoRoot = parent;
        break;
      }
      cur = parent;
    }
  }

  return { repoRoot, payloadDirs, payloadError };
}

function walkRepoFiles(repoRoot) {
  const files = [];
  const visit = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        visit(full);
      } else if (entry.isFile()) {
        files.push({ abs: full, rel: relative(repoRoot, full) });
      }
    }
  };
  visit(repoRoot);
  return files;
}

function isCommittedEnvFile(relPath) {
  const base = basename(relPath);
  if (base === ".env") return true;
  if (!base.startsWith(".env.")) return false;
  const suffix = base.slice(5).toLowerCase();
  return !["example", "sample", "template", "dist", "schema"].includes(suffix);
}

function scanWorkflows(repoRoot) {
  const wfDir = join(repoRoot, ".github", "workflows");
  const unpinned = [];
  const writeAll = [];
  const unsafePrTarget = [];
  const missingReadPerms = [];
  const workflowFiles = [];

  if (!existsSync(wfDir)) {
    return { workflowFiles, unpinned, writeAll, unsafePrTarget, missingReadPerms };
  }

  for (const entry of readdirSync(wfDir, { withFileTypes: true })) {
    if (!entry.isFile() || !/\.(ya?ml)$/i.test(entry.name)) continue;
    const rel = join(".github", "workflows", entry.name);
    workflowFiles.push(rel);
    const text = readFileSync(join(wfDir, entry.name), "utf8");
    const lines = text.split(/\r?\n/);

    let hasTopLevelPerms = false;
    let hasPrTarget = false;
    let hasUntrustedHeadCheckout = false;

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;

      if (/^permissions\s*:/.test(line)) {
        hasTopLevelPerms = true;
      }
      if (/permissions\s*:\s*write-all\b/i.test(trimmed)) {
        writeAll.push(`${rel}:${i + 1}`);
      }
      if (/\bpull_request_target\b/.test(trimmed)) {
        hasPrTarget = true;
      }
      if (/github\.event\.pull_request\.head\.(?:sha|ref)/.test(trimmed)) {
        hasUntrustedHeadCheckout = true;
      }

      const usesMatch = /^(?:-\s*)?uses\s*:\s*["']?([^"'\s#]+)["']?/.exec(trimmed);
      if (usesMatch) {
        const refSpec = usesMatch[1];
        if (refSpec.startsWith("./") || refSpec.startsWith("docker://")) continue;
        const atIdx = refSpec.lastIndexOf("@");
        const ref = atIdx >= 0 ? refSpec.slice(atIdx + 1) : "";
        if (!FULL_SHA_RE.test(ref)) {
          unpinned.push(`${rel}:${i + 1} (${refSpec})`);
        }
      }
    }

    if (hasPrTarget && hasUntrustedHeadCheckout) {
      unsafePrTarget.push(rel);
    }
    if (!hasTopLevelPerms) {
      missingReadPerms.push(rel);
    }
  }

  return { workflowFiles, unpinned, writeAll, unsafePrTarget, missingReadPerms };
}

function scanRepoSecretsAndCode(repoRoot, files) {
  const envFiles = [];
  const secretHits = [];
  const evalHits = [];
  const shellInterpHits = [];

  for (const { abs, rel } of files) {
    if (isCommittedEnvFile(rel)) {
      envFiles.push(rel);
      continue;
    }
    const ext = extname(rel).toLowerCase();
    if (SKIP_EXTS.has(ext)) continue;

    let size = 0;
    try {
      size = statSync(abs).size;
    } catch {
      continue;
    }
    if (size === 0 || size > MAX_SCAN_FILE_BYTES) continue;

    let text;
    try {
      text = readFileSync(abs, "utf8");
    } catch {
      continue;
    }
    if (text.includes("\0")) continue;

    const lines = text.split(/\r?\n/);
    let fileSecretHit = false;

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];

      if (!fileSecretHit) {
        for (const p of HIGH_CONFIDENCE_PATTERNS) {
          if (p.re.test(line)) {
            secretHits.push({ file: rel, line: i + 1, reason: p.label });
            fileSecretHit = true;
            break;
          }
        }
      }

      if (!fileSecretHit) {
        const m = LITERAL_CREDENTIAL_ASSIGN_RE.exec(line);
        if (m) {
          const val = m[2].trim();
          if (
            val &&
            !SAFE_CREDENTIAL_VALUES.has(val.toLowerCase()) &&
            !PLACEHOLDER_CREDENTIAL_RE.test(val)
          ) {
            secretHits.push({
              file: rel,
              line: i + 1,
              reason: `literal ${m[1]} assignment (trips external secret scanners — build synthetic test fixtures dynamically or use variables[])`,
            });
            fileSecretHit = true;
          }
        } else if (LITERAL_BEARER_RE.test(line)) {
          secretHits.push({
            file: rel,
            line: i + 1,
            reason: "literal Authorization Bearer value",
          });
          fileSecretHit = true;
        }
      }

      if (CODE_EXTS.has(ext)) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("//") && !trimmed.startsWith("*")) {
          // Strip simple single/double-quoted strings so check labels or log messages do not false-positive.
          const codeOnly = line
            .replace(/"(?:\\.|[^"\\])*"/g, '""')
            .replace(/'(?:\\.|[^'\\])*'/g, "''");
          if (/\b(?:eval\s*\(|new\s+Function\s*\()/.test(codeOnly)) {
            evalHits.push(`${rel}:${i + 1}`);
          }
          if (/\bexec(?:Sync)?\s*\(\s*`[^`]*\$\{/.test(line)) {
            shellInterpHits.push(`${rel}:${i + 1}`);
          }
        }
      }
    }
  }

  return { envFiles, secretHits, evalHits, shellInterpHits };
}

function inspectPluginComponents(payloadDir) {
  const hasDirFiles = (sub) => {
    const p = join(payloadDir, sub);
    if (!existsSync(p)) return false;
    try {
      return readdirSync(p).length > 0;
    } catch {
      return false;
    }
  };
  const hasSkills = hasDirFiles("skills");
  const hasAgents = hasDirFiles("agents") || existsSync(join(payloadDir, "agents.json"));
  const hasHooks = existsSync(join(payloadDir, "hooks.json"));
  const hasMcp = existsSync(join(payloadDir, "mcp_config.json"));
  const hasRules = hasDirFiles("rules");
  const hasSidecars = hasDirFiles("sidecars") || existsSync(join(payloadDir, "sidecars.json"));
  const hasCli = hasDirFiles("scripts") || existsSync(join(payloadDir, "auth.json"));
  return { hasSkills, hasAgents, hasHooks, hasMcp, hasRules, hasSidecars, hasCli };
}

function extractRepoSlug(url) {
  if (typeof url !== "string") return null;
  const m = /github\.com[/:]([^/\s]+\/[^/\s#?]+?)(?:\.git)?(?:\/|$)/.exec(url.trim());
  return m ? m[1] : null;
}

function detectGitOriginUrl(repoRoot) {
  const res = spawnSync("git", ["-C", repoRoot, "remote", "get-url", "origin"], {
    encoding: "utf8",
    timeout: 5000,
  });
  if (res.status !== 0) return null;
  const raw = res.stdout.trim();
  const slug = extractRepoSlug(raw);
  return slug ? `https://github.com/${slug}` : null;
}

function formatComponentTags(components) {
  const tags = [];
  if (components.hasSkills) tags.push("Skills");
  if (components.hasAgents) tags.push("Subagents");
  if (components.hasHooks) tags.push("Hooks");
  if (components.hasCli) tags.push("CLI");
  if (components.hasMcp) tags.push("MCP");
  if (components.hasSidecars) tags.push("Sidecar");
  if (components.hasRules && tags.length < 3) tags.push("Rules");
  return tags.length > 0 ? tags.join(" + ") : "Plugin";
}

export function buildCatalogDrafts(repoRoot, payloadDirs, registry = loadCatalogRegistry()) {
  const originUrl = detectGitOriginUrl(repoRoot);
  const draftsByPlugin = [];

  for (const payloadDir of payloadDirs) {
    const found = findManifest(payloadDir);
    if (!found) continue;
    const parsed = readJsonc(found.manifestFile);
    if (!parsed?.ok || !parsed.data || typeof parsed.data !== "object") continue;
    const manifest = parsed.data;
    const components = inspectPluginComponents(payloadDir);

    const displayName = manifest.displayName || manifest.name || basename(payloadDir);
    const rawRepo =
      typeof manifest.repository === "string"
        ? manifest.repository
        : manifest.repository?.url || originUrl || `https://github.com/<owner>/${manifest.name}`;
    const repository = rawRepo.includes("TODO-") && originUrl ? originUrl : rawRepo;
    const repoSlug = extractRepoSlug(repository) || `<owner>/${manifest.name || basename(payloadDir)}`;
    const description = String(manifest.description || "Google Antigravity plugin.").replace(/\s+/g, " ").trim();
    const componentTags = formatComponentTags(components);
    const surfaceTags = "`CLI` `IDE`";

    const matchingCatalogs = registry.catalogs.filter((cat) => {
      if (cat.appliesWhen === "always") return true;
      if (cat.appliesWhen === "hasSkills") return components.hasSkills;
      if (cat.appliesWhen === "hasCliOrHooksOrAgents") {
        return components.hasCli || components.hasHooks || components.hasAgents;
      }
      return true;
    });

    const entries = matchingCatalogs.map((cat) => {
      const rendered = cat.entryFormat
        .replaceAll("{displayName}", displayName)
        .replaceAll("{repository}", repository)
        .replaceAll("{repoSlug}", repoSlug)
        .replaceAll("{description}", description)
        .replaceAll("{componentTags}", componentTags)
        .replaceAll("{surfaceTags}", surfaceTags);
      return {
        catalogId: cat.id,
        catalogName: cat.name,
        repo: cat.repo,
        url: cat.url,
        tier: cat.tier,
        files: cat.files,
        bilingual: cat.bilingual,
        ordering: cat.ordering,
        scannerIds: cat.scannerIds,
        minScore: cat.minScore,
        entry: rendered,
        notes: cat.notes,
        rescanHint: cat.rescanHint,
      };
    });

    draftsByPlugin.push({
      pluginName: manifest.name || basename(payloadDir),
      displayName,
      version: manifest.version || null,
      repository,
      repoSlug,
      components,
      entries,
    });
  }

  return draftsByPlugin;
}

export function runAgyValidate(payloadDirs) {
  const probe = spawnSync("agy", ["--version"], { encoding: "utf8", timeout: 5000 });
  if (probe.error || probe.status !== 0) {
    return { available: false, version: null, results: [] };
  }
  const version = (probe.stdout || "").trim().split(/\r?\n/)[0] || null;
  const results = payloadDirs.map((dir) => {
    const res = spawnSync("agy", ["plugin", "validate", "--strict", "--json", dir], {
      encoding: "utf8",
      timeout: 30000,
    });
    let parsed = null;
    try {
      parsed = JSON.parse(res.stdout || "{}");
    } catch {}
    const findings = Array.isArray(parsed?.findings) ? parsed.findings : [];
    return {
      payloadDir: dir,
      pass: res.status === 0 && findings.length === 0,
      status: res.status ?? 1,
      findingsCount: findings.length,
      findings,
      error: res.status === 0 ? null : (res.stderr || res.stdout || "").trim().slice(0, 400),
    };
  });
  return { available: true, version, results };
}

function findScannerRunner(runners = ["uvx", "pipx"]) {
  for (const runner of runners) {
    const probe = spawnSync(runner, ["--version"], { encoding: "utf8", timeout: 5000 });
    if (!probe.error && probe.status === 0) return runner;
  }
  return null;
}

export function runExternalScanners(repoRoot, registry = loadCatalogRegistry()) {
  const results = [];
  for (const scanner of registry.scanners) {
    const runner = findScannerRunner(scanner.runners);
    const manualCmd = `uvx --from ${scanner.packageSpec} ${scanner.binary} scan . --min-score ${scanner.minScore}`;
    if (!runner) {
      results.push({
        id: scanner.id,
        name: scanner.name,
        status: "skipped",
        pass: true,
        runner: null,
        score: null,
        minScore: scanner.minScore,
        findings: [],
        reason: `neither ${(scanner.runners || []).join(" nor ")} found on PATH`,
        manualCommand: manualCmd,
      });
      continue;
    }

    const args =
      runner === "uvx"
        ? ["--from", scanner.packageSpec, scanner.binary, "scan", repoRoot, "--min-score", String(scanner.minScore), "--format", "json"]
        : ["run", "--spec", scanner.packageSpec, scanner.binary, "scan", repoRoot, "--min-score", String(scanner.minScore), "--format", "json"];

    const res = spawnSync(runner, args, {
      encoding: "utf8",
      timeout: 120000,
      maxBuffer: 10 * 1024 * 1024,
    });

    let parsed = null;
    try {
      const stdout = res.stdout || "";
      const firstBrace = stdout.indexOf("{");
      const lastBrace = stdout.lastIndexOf("}");
      if (firstBrace >= 0 && lastBrace > firstBrace) {
        parsed = JSON.parse(stdout.slice(firstBrace, lastBrace + 1));
      }
    } catch {}

    if (parsed && typeof parsed === "object") {
      const score =
        typeof parsed.score === "number"
          ? parsed.score
          : typeof parsed.finalScore === "number"
            ? parsed.finalScore
            : typeof parsed.overall_score === "number"
              ? parsed.overall_score
              : null;
      const findings = Array.isArray(parsed.findings) ? parsed.findings : [];
      const pass = score !== null ? score >= scanner.minScore : res.status === 0;
      results.push({
        id: scanner.id,
        name: scanner.name,
        status: pass ? "pass" : "fail",
        pass,
        runner,
        score,
        minScore: scanner.minScore,
        findingsCount: findings.length,
        findings: findings.slice(0, 20).map((f) => ({
          ruleId: f.ruleId || f.rule_id || f.id || "UNKNOWN",
          severity: f.severity || "unknown",
          filePath: f.filePath || f.file_path || f.file || null,
          lineNumber: f.lineNumber ?? f.line_number ?? f.line ?? null,
          title: f.title || f.message || "",
        })),
        manualCommand: manualCmd,
      });
    } else {
      const scoreMatch = /Final Score:\s*(\d+)\s*\/\s*100/i.exec((res.stdout || "") + "\n" + (res.stderr || ""));
      const score = scoreMatch ? Number(scoreMatch[1]) : null;
      const pass = res.status === 0 && (score === null || score >= scanner.minScore);
      results.push({
        id: scanner.id,
        name: scanner.name,
        status: pass ? "pass" : "error",
        pass,
        runner,
        score,
        minScore: scanner.minScore,
        findingsCount: 0,
        findings: [],
        error: pass ? null : (res.stderr || res.stdout || "scanner failed").trim().slice(0, 400),
        manualCommand: manualCmd,
      });
    }
  }
  return results;
}

export function shipCheck(target = ".", options = {}) {
  const {
    scan = false,
    skipAgy = false,
    draftPrs = false,
    registry = loadCatalogRegistry(),
  } = options;

  const { repoRoot, payloadDirs, payloadError } = detectRepoAndPayloads(target);
  const checks = [];
  const warnings = [];
  const notes = [];
  const ok = (name, pass, note = "") => checks.push({ name, pass, note });
  const warn = (name, note = "") => warnings.push({ name, note });
  const info = (name, note = "") => notes.push({ name, note });

  // 1. Plugin payload strict lint
  if (payloadDirs.length === 0) {
    ok("plugin payload found", false, payloadError || `no plugin.json under ${repoRoot}`);
  } else {
    for (const pDir of payloadDirs) {
      const relPayload = relative(repoRoot, pDir) || ".";
      const lint = lintPlugin(pDir);
      const failedCount = lint.checks.filter((c) => !c.pass).length;
      ok(
        `plugin lint (${relPayload})`,
        lint.pass,
        lint.pass ? `${lint.checks.length} check(s) passed` : `${failedCount} failed check(s)`,
      );
      for (const w of lint.warnings) {
        warn(`lint [${relPayload}]: ${w.name}`, w.note);
      }

      // Marketplace metadata & TODO checks
      const found = findManifest(pDir);
      const parsed = found ? readJsonc(found.manifestFile) : null;
      const m = parsed?.ok && parsed.data && typeof parsed.data === "object" ? parsed.data : null;
      if (m) {
        if (typeof m.displayName === "string" && /^antigravity\b/i.test(m.displayName.trim())) {
          warn(
            `marketplace displayName (${relPayload})`,
            `displayName "${m.displayName}" should not start with "Antigravity"`,
          );
        }
        const missingMeta = [];
        if (!m.description) missingMeta.push("description");
        if (!m.logo) missingMeta.push("logo");
        if (!m.repository) missingMeta.push("repository");
        if (!m.license) missingMeta.push("license");
        if (missingMeta.length > 0) {
          warn(`marketplace metadata (${relPayload})`, `missing ${missingMeta.join(", ")}`);
        }
        const payloadReadme = join(pDir, "README.md");
        if (!existsSync(payloadReadme)) {
          warn(`plugin payload README.md (${relPayload})`, "add README.md inside the plugin directory for Marketplace UI");
        } else if (/\bTODO\b/.test(readFileSync(payloadReadme, "utf8"))) {
          warn(
            `unreplaced TODO in ${relative(repoRoot, payloadReadme)}`,
            "replace TODO placeholders before publishing",
          );
        }
        const manifestText = readFileSync(found.manifestFile, "utf8");
        if (/\bTODO\b/.test(manifestText)) {
          warn(`unreplaced TODO in ${relative(repoRoot, found.manifestFile)}`, "replace TODO placeholders before publishing");
        }

        const scanPayloadTodos = (subDir, matcher, re = /\bTODO\b/) => {
          const base = join(pDir, subDir);
          if (!existsSync(base)) return;
          let entries;
          try {
            entries = readdirSync(base, { withFileTypes: true });
          } catch {
            return;
          }
          for (const e of entries) {
            const full = join(base, e.name);
            const target = matcher(e, full);
            if (!target || !existsSync(target)) continue;
            try {
              if (re.test(readFileSync(target, "utf8"))) {
                warn(
                  `unreplaced TODO in ${relative(repoRoot, target)}`,
                  "replace TODO placeholders before publishing",
                );
              }
            } catch {
              // Ignore unreadable entries
            }
          }
        };

        scanPayloadTodos("rules", (e, full) => (e.isFile() && e.name.endsWith(".md") ? full : null));
        scanPayloadTodos("agents", (e, full) => {
          if (e.isFile() && e.name.endsWith(".md")) return full;
          if (e.isDirectory()) return join(full, "agent.md");
          return null;
        });
        scanPayloadTodos("sidecars", (e, full) => (e.isDirectory() ? join(full, "sidecar.json") : null));
        // Use placeholder-specific TODO pattern on skills so meta-skills discussing "`TODO` placeholders" stay clean
        scanPayloadTodos(
          "skills",
          (e, full) => (e.isDirectory() ? join(full, "SKILL.md") : null),
          /\bTODO(?:-[A-Za-z0-9_-]+|:)/,
        );
      }
    }
  }

  // 2. Repository-level docs & supply-chain hygiene
  const foundLicense = LICENSE_NAMES.find((f) => existsSync(join(repoRoot, f)));
  ok("LICENSE present", Boolean(foundLicense), foundLicense ? "" : "add LICENSE at repo root (+3 pts in catalog scanners)");
  if (foundLicense && /\bTODO\b/.test(readFileSync(join(repoRoot, foundLicense), "utf8"))) {
    warn(`unreplaced TODO in ${foundLicense}`, "replace TODO-your-name copyright holder before publishing");
  }

  const readmePath = join(repoRoot, "README.md");
  const hasReadme = existsSync(readmePath);
  ok("README.md present", hasReadme, hasReadme ? "" : "add README.md at repo root (+3 pts)");
  if (hasReadme && /\bTODO\b/.test(readFileSync(readmePath, "utf8"))) {
    warn("unreplaced TODO in README.md", "replace TODO placeholders before publishing");
  }

  const secPath = existsSync(join(repoRoot, "SECURITY.md"))
    ? join(repoRoot, "SECURITY.md")
    : existsSync(join(repoRoot, ".github", "SECURITY.md"))
      ? join(repoRoot, ".github", "SECURITY.md")
      : null;
  ok(
    "SECURITY.md present",
    Boolean(secPath),
    secPath ? relative(repoRoot, secPath) : "add SECURITY.md with private vulnerability reporting (+3 pts)",
  );
  if (secPath && /\bTODO\b/.test(readFileSync(secPath, "utf8"))) {
    warn(`unreplaced TODO in ${relative(repoRoot, secPath)}`, "replace TODO-owner in advisory URL before publishing");
  }

  // 3. Dependency lockfile
  const hasPkgJson = existsSync(join(repoRoot, "package.json"));
  if (hasPkgJson) {
    const foundLock = LOCKFILE_NAMES.find((f) => existsSync(join(repoRoot, f)));
    ok(
      "dependency lockfile present",
      Boolean(foundLock),
      foundLock || "run `npm install --package-lock-only` to commit package-lock.json (+3 pts)",
    );
  }

  // 4. GitHub Actions SHA pinning & permissions
  const wf = scanWorkflows(repoRoot);
  if (wf.workflowFiles.length > 0) {
    ok(
      "GitHub Actions pinned to 40-char commit SHAs",
      wf.unpinned.length === 0,
      wf.unpinned.length === 0
        ? `${wf.workflowFiles.length} workflow(s) clean`
        : `unpinned: ${wf.unpinned.slice(0, 5).join(", ")} (+5 pts)`,
    );
    ok(
      "no write-all GitHub Actions permissions",
      wf.writeAll.length === 0,
      wf.writeAll.length === 0 ? "" : wf.writeAll.join(", "),
    );
    ok(
      "no privileged pull_request_target untrusted checkout",
      wf.unsafePrTarget.length === 0,
      wf.unsafePrTarget.length === 0 ? "" : wf.unsafePrTarget.join(", "),
    );
    for (const rel of wf.missingReadPerms) {
      info(`explicit workflow permissions (${rel})`, "consider adding top-level `permissions: { contents: read }`");
    }
  } else {
    warn("GitHub Actions CI workflow", "no .github/workflows/*.yml found");
  }

  // 5. Dependabot configuration
  const needsDependabot = hasPkgJson || wf.workflowFiles.length > 0;
  if (needsDependabot) {
    const depPath = existsSync(join(repoRoot, ".github", "dependabot.yml"))
      ? join(repoRoot, ".github", "dependabot.yml")
      : existsSync(join(repoRoot, ".github", "dependabot.yaml"))
        ? join(repoRoot, ".github", "dependabot.yaml")
        : null;
    ok(
      ".github/dependabot.yml configured",
      Boolean(depPath),
      depPath ? relative(repoRoot, depPath) : "add .github/dependabot.yml for github-actions & npm (+3 pts)",
    );
    if (depPath) {
      const depText = readFileSync(depPath, "utf8");
      if (wf.workflowFiles.length > 0 && !/github-actions/.test(depText)) {
        warn("dependabot missing github-actions ecosystem", "add package-ecosystem: github-actions");
      }
      if (hasPkgJson && !/\bnpm\b/.test(depText)) {
        warn("dependabot missing npm ecosystem", "add package-ecosystem: npm");
      }
    }
  }

  // 6. Repo-wide secret / .env / eval scan
  const files = walkRepoFiles(repoRoot);
  const sec = scanRepoSecretsAndCode(repoRoot, files);
  ok(
    "no .env files committed",
    sec.envFiles.length === 0,
    sec.envFiles.length === 0 ? "" : sec.envFiles.join(", "),
  );
  ok(
    "no hardcoded secrets or scanner-tripwire literals",
    sec.secretHits.length === 0,
    sec.secretHits.length === 0
      ? `${files.length} file(s) scanned`
      : sec.secretHits.slice(0, 5).map((h) => `${h.file}:${h.line} (${h.reason})`).join("; "),
  );
  ok(
    "no dynamic eval or Function constructor in JS/TS scripts",
    sec.evalHits.length === 0,
    sec.evalHits.length === 0 ? "" : sec.evalHits.slice(0, 5).join(", "),
  );
  for (const hit of sec.shellInterpHits) {
    warn("shell interpolation in exec/execSync", `${hit} — prefer spawnSync/execFileSync with args array`);
  }

  // 7. Optional `agy plugin validate --strict --json`
  const agyValidate = skipAgy ? { available: false, skipped: true, results: [] } : runAgyValidate(payloadDirs);
  if (agyValidate.available) {
    for (const r of agyValidate.results) {
      const relPayload = relative(repoRoot, r.payloadDir) || ".";
      ok(
        `agy plugin validate --strict (${relPayload})`,
        r.pass,
        r.pass ? "0 findings" : `${r.findingsCount} finding(s)${r.error ? `: ${r.error}` : ""}`,
      );
    }
  } else if (!skipAgy) {
    info("agy plugin validate skipped", "agy CLI not on PATH (run locally before tagging)");
  }

  // 8. Optional external scanners (`--scan`)
  const externalScanners = scan ? runExternalScanners(repoRoot, registry) : [];
  for (const s of externalScanners) {
    if (s.status === "skipped") {
      info(`${s.name} skipped`, `${s.reason} — run manually: ${s.manualCommand}`);
    } else {
      ok(
        `external scanner: ${s.name}`,
        s.pass,
        s.score !== null ? `score ${s.score}/100 (min ${s.minScore}), ${s.findingsCount} finding(s)` : s.error || s.status,
      );
    }
  }

  // 9. Catalog PR drafts
  const drafts = draftPrs ? buildCatalogDrafts(repoRoot, payloadDirs, registry) : [];

  const pass = checks.every((c) => c.pass);
  const strictPass = pass && warnings.length === 0;

  return {
    repoRoot,
    payloadDirs,
    checks,
    warnings,
    notes,
    agyValidate,
    externalScanners,
    drafts,
    pass,
    strictPass,
  };
}
