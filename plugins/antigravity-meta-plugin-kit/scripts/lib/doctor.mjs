// Read-only local Antigravity environment diagnostics (`doctor`).
// Inspects ~/.gemini/config/plugins/, ~/.gemini/config/config.json, standalone
// customizations, JSON registries ({plugins,skills,rules,agents}.json), and
// workspace .agents/ (walking up to .git / .jj repo root) for real hazards:
//   1. Effective enabled/disabled state & stale config.json entries (symlink-aware)
//   2. Plugin / skill / subagent name collisions (workspace shadows global; global pairs co-load)
//   3. Runtime traps across all enabled plugins (via lintPlugin + global Stop hook + 0600 check)
//   4. Hard platform caps: 24,000-byte per-file truncation & 20,000-token defaultRulesBudget
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { parseFrontmatter } from "./frontmatter.mjs";
import { readJsonc } from "./fsutil.mjs";
import { findManifest, flattenHooks, lintPlugin, MAX_BODY_BYTES } from "./lint.mjs";
import { isDir, isFile, resolveInside } from "./lint/helpers.mjs";
import { expandRuleIncludes } from "./lint/rules.mjs";

export const DEFAULT_RULES_BUDGET_TOKENS = 20000;
export const DEFAULT_CUSTOMIZATION_BUDGET_TOKENS = 20000;
export const WARN_SKILLS_CATALOG_TOKENS = 8000;
const WARN_RULES_BUDGET_TOKENS = 15000;
const WORKSPACE_AGENT_DIRS = [".agents", ".agent", "_agents", "_agent"];

const SKILL_AFFIXES = new Set(["claude", "agy", "antigravity", "plugin", "skill"]);
const SKILL_STEM_STOPWORDS = new Set([
  "demo",
  "test",
  "tests",
  "testing",
  "help",
  "example",
  "examples",
  "cli",
  "audit",
  "check",
  "guide",
  "guides",
  "review",
  "debug",
  "debugging",
  "build",
  "init",
  "sync",
  "doc",
  "docs",
  "config",
  "setup",
  "tool",
  "tools",
  "helper",
  "script",
  "scripts",
  "skills",
  "plugins",
  "create",
  "update",
  "delete",
  "list",
  "search",
  "find",
  "edit",
  "read",
  "write",
  "run",
  "fix",
  "core",
  "base",
  "main",
  "common",
  "shared",
  "util",
  "utils",
  "meta",
  "local",
  "global",
  "remote",
  "web",
  "app",
  "api",
  "dev",
  "code",
  "file",
  "files",
  "data",
  "info",
  "status",
  "new",
  "use",
  "using",
  "manage",
  "manager",
  "get",
  "set",
  "add",
  "remove",
  "open",
  "start",
  "stop",
  "mode",
  "plan",
  "work",
  "workflow",
  "agent",
  "agents",
]);

function normalizeSkillTokens(skillName) {
  return String(skillName ?? "")
    .toLowerCase()
    .split(/[-_]+/)
    .filter(Boolean)
    .filter((t) => !SKILL_AFFIXES.has(t))
    .map((t) => (t === "a11y" ? "accessibility" : t));
}

function extractQuotedTriggers(description) {
  const positivePart = String(description ?? "")
    .replace(/\b(?:don't|do\s+not|never)\s+use\b[\s\S]*/i, "")
    .replace(/\bnot\s+for\b[\s\S]*/i, "");
  const out = new Set();
  for (const m of positivePart.matchAll(/"([^"\n]{6,})"/g)) {
    const norm = m[1].trim().toLowerCase().replace(/\s+/g, " ");
    if (norm.length >= 6) out.add(norm);
  }
  return [...out];
}

function realOrResolved(p) {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
}

function expandHomePath(raw, home) {
  const s = String(raw ?? "").trim();
  if (s === "~") return home;
  if (s.startsWith("~/") || s.startsWith("~\\")) {
    return join(home, s.slice(2));
  }
  return s;
}

function isInsideDir(candidate, root) {
  const r = realOrResolved(root);
  const c = realOrResolved(candidate);
  return c === r || c.startsWith(r + sep);
}

function matchesFilterPattern(itemName, fullPath, pattern) {
  const p = String(pattern ?? "").trim();
  if (!p) return false;
  if (!p.includes("/")) return itemName === p;
  const norm = fullPath.replace(/\\/g, "/");
  return norm.endsWith(p);
}

function passesIncludeExclude(itemName, fullPath, includeOnly, exclude) {
  if (Array.isArray(includeOnly) && includeOnly.length > 0) {
    const matched = includeOnly.some((pat) => {
      const s = String(pat ?? "").trim();
      if (!s || s.startsWith("/") || s.includes("..")) return false;
      return matchesFilterPattern(itemName, fullPath, s);
    });
    if (!matched) return false;
  }
  if (Array.isArray(exclude) && exclude.length > 0) {
    if (exclude.some((pat) => matchesFilterPattern(itemName, fullPath, pat))) {
      return false;
    }
  }
  return true;
}

function resolveRegistryEntryPath(rawPath, { baseDir, repoRoot, home, workspaceScoped, registryFile, add }) {
  const trimmed = String(rawPath ?? "").trim();
  if (!trimmed) return null;

  if (workspaceScoped) {
    if (trimmed === "~" || trimmed.startsWith("~/") || trimmed.startsWith("~\\") || isAbsolute(trimmed)) {
      add(
        "warn",
        "registry",
        registryFile,
        `workspace registry path "${trimmed}" escapes repository root (blocked in agy 1.5.2+)`,
      );
      return null;
    }
    const primary = resolve(baseDir, trimmed);
    const chosen = existsSync(primary) ? primary : repoRoot ? resolve(repoRoot, trimmed) : primary;
    if (repoRoot && !isInsideDir(chosen, repoRoot)) {
      add(
        "warn",
        "registry",
        registryFile,
        `workspace registry path "${trimmed}" escapes repository root (blocked in agy 1.5.2+)`,
      );
      return null;
    }
    return chosen;
  }

  const expanded = expandHomePath(trimmed, home);
  return isAbsolute(expanded) ? resolve(expanded) : resolve(baseDir, expanded);
}

function loadJsonRegistry(registryFile, { baseDir, repoRoot, home, workspaceScoped, add, visited = new Set() }) {
  if (!isFile(registryFile)) return [];
  const realKey = realOrResolved(registryFile);
  if (visited.has(realKey)) return [];
  visited.add(realKey);

  const parsed = readJsonc(registryFile);
  if (!parsed?.ok || !parsed.data || typeof parsed.data !== "object" || Array.isArray(parsed.data)) {
    add("warn", "registry", registryFile, `registry failed to parse: ${parsed?.error ?? "invalid JSON"}`);
    return [];
  }

  const out = [];
  const data = parsed.data;

  if (Array.isArray(data.inherits)) {
    for (const rawInh of data.inherits) {
      const inh = typeof rawInh === "string" ? { path: rawInh } : rawInh;
      if (typeof inh?.path !== "string" || !inh.path.trim()) continue;
      const targetFile = resolveRegistryEntryPath(inh.path, {
        baseDir,
        repoRoot,
        home,
        workspaceScoped,
        registryFile,
        add,
      });
      if (!targetFile || !isFile(targetFile)) continue;
      const inherited = loadJsonRegistry(targetFile, {
        baseDir: dirname(targetFile),
        repoRoot,
        home,
        workspaceScoped,
        add,
        visited,
      });
      for (const item of inherited) {
        const mergedExclude = [...(item.exclude ?? []), ...(Array.isArray(inh.exclude) ? inh.exclude : [])];
        const mergedInclude =
          Array.isArray(inh.include_only) && inh.include_only.length > 0
            ? inh.include_only
            : item.includeOnly;
        out.push({ ...item, includeOnly: mergedInclude, exclude: mergedExclude });
      }
    }
  }

  if (Array.isArray(data.entries)) {
    for (const entry of data.entries) {
      if (typeof entry?.path !== "string" || !entry.path.trim()) continue;
      const resolvedPath = resolveRegistryEntryPath(entry.path, {
        baseDir,
        repoRoot,
        home,
        workspaceScoped,
        registryFile,
        add,
      });
      if (!resolvedPath || !existsSync(resolvedPath)) continue;
      out.push({
        path: resolvedPath,
        includeOnly: Array.isArray(entry.include_only) ? entry.include_only : null,
        exclude: Array.isArray(entry.exclude) ? entry.exclude : null,
      });
    }
  }

  return out;
}

function readPluginRegistryPaths(pluginDir, filename) {
  const file = join(pluginDir, filename);
  if (!isFile(file)) return [];
  const parsed = readJsonc(file);
  if (!parsed?.ok || !parsed.data || typeof parsed.data !== "object") return [];
  const out = [];
  for (const entry of parsed.data.entries ?? []) {
    if (typeof entry?.path !== "string" || !entry.path.trim()) continue;
    const checked = resolveInside(pluginDir, entry.path);
    if (checked.ok && existsSync(checked.path)) out.push(checked.path);
  }
  return out;
}

function scanSkillsInDir(skillsDir, sourceLabel, standalone, { includeOnly = null, exclude = null } = {}) {
  const out = [];
  if (!isDir(skillsDir)) return out;
  const buildSkillEntry = (skillMd, fallbackName) => {
    const raw = readFileSync(skillMd, "utf8");
    const { data, bodyBytes } = parseFrontmatter(raw);
    const name =
      typeof data?.name === "string" && data.name.trim() ? data.name.trim() : fallbackName;
    const description = String(data?.description ?? "").replace(/\s+/g, " ").trim();
    const descriptionBytes = Buffer.byteLength(description, "utf8");
    const slashOnly = data?.["disable-model-invocation"] === true;
    const catalogBytes = slashOnly
      ? 0
      : Buffer.byteLength(`- ${name} (${skillMd}): ${description}\n`, "utf8");
    return {
      name,
      path: skillMd,
      source: sourceLabel,
      standalone,
      bodyBytes,
      description,
      descriptionBytes,
      catalogBytes,
      slashOnly,
      shadowedByWorkspace: false,
    };
  };
  const directMd = join(skillsDir, "SKILL.md");
  if (isFile(directMd)) {
    const dirName = basename(skillsDir);
    if (!passesIncludeExclude(dirName, skillsDir, includeOnly, exclude)) return out;
    out.push(buildSkillEntry(directMd, dirName));
    return out;
  }
  for (const entry of readdirSync(skillsDir, { withFileTypes: true })) {
    const full = join(skillsDir, entry.name);
    if (!isDir(full)) continue;
    if (!passesIncludeExclude(entry.name, full, includeOnly, exclude)) continue;
    const skillMd = join(full, "SKILL.md");
    if (!isFile(skillMd)) continue;
    out.push(buildSkillEntry(skillMd, entry.name));
  }
  return out;
}

function scanAgentsInDir(agentsDir, sourceLabel, { includeOnly = null, exclude = null } = {}) {
  const out = [];
  if (!isDir(agentsDir)) return out;
  for (const entry of readdirSync(agentsDir, { withFileTypes: true })) {
    const full = join(agentsDir, entry.name);
    if (!passesIncludeExclude(entry.name, full, includeOnly, exclude)) continue;
    let mdPath = null;
    let fallbackName = null;
    if (isDir(full)) {
      const nested = join(full, "agent.md");
      if (isFile(nested)) {
        mdPath = nested;
        fallbackName = entry.name;
      }
    } else if (isFile(full) && entry.name.endsWith(".md")) {
      mdPath = full;
      fallbackName = basename(full, ".md");
    }
    if (!mdPath) continue;
    const { data } = parseFrontmatter(readFileSync(mdPath, "utf8"));
    const name =
      typeof data?.name === "string" && data.name.trim()
        ? data.name.trim()
        : fallbackName;
    out.push({ name, path: mdPath, source: sourceLabel });
  }
  return out;
}

function scanRuleFile(fullPath, sourceLabel, standalone, rootDir = dirname(fullPath)) {
  const fileName = basename(fullPath);
  const raw = readFileSync(fullPath, "utf8");
  const { data, body } = parseFrontmatter(raw);
  const isPlainAlwaysOn = fileName === "AGENTS.md" || fileName === "GEMINI.md";
  if (fileName === "README.md" && data === null) return null;
  const trigger = isPlainAlwaysOn ? "always_on" : data?.trigger ?? "invalid";
  const effectiveBody = expandRuleIncludes(body, fullPath, rootDir);
  const effectiveBytes = Buffer.byteLength(effectiveBody, "utf8");
  return {
    path: fullPath,
    source: sourceLabel,
    standalone,
    trigger,
    bodyBytes: effectiveBytes,
    totalBytes: Buffer.byteLength(raw, "utf8"),
  };
}

function scanRulesInDir(
  rulesDir,
  sourceLabel,
  standalone,
  { includeOnly = null, exclude = null, rootDir = null } = {},
) {
  const out = [];
  if (!isDir(rulesDir)) return out;
  const effectiveRoot = rootDir ?? rulesDir;
  for (const entry of readdirSync(rulesDir, { withFileTypes: true })) {
    const full = join(rulesDir, entry.name);
    if (!isFile(full) || !entry.name.endsWith(".md")) continue;
    if (!passesIncludeExclude(entry.name, full, includeOnly, exclude)) continue;
    const item = scanRuleFile(full, sourceLabel, standalone, effectiveRoot);
    if (item) out.push(item);
  }
  return out;
}

function hasEnabledStopHook(pluginDir) {
  const hooksFile = join(pluginDir, "hooks.json");
  if (!isFile(hooksFile)) return false;
  const parsed = readJsonc(hooksFile);
  if (!parsed?.strictOk) return false;
  const { leaves } = flattenHooks(parsed.data);
  return leaves.some((l) => l.event === "Stop" && l.enabled);
}

function checkMcpPermissions(mcpFile, add) {
  if (process.platform === "win32" || !isFile(mcpFile)) return;
  try {
    const mode = statSync(mcpFile).mode & 0o777;
    if ((mode & 0o077) === 0) return;
    const parsed = readJsonc(mcpFile);
    const servers = parsed?.ok && parsed.data?.mcpServers && typeof parsed.data.mcpServers === "object"
      ? Object.values(parsed.data.mcpServers)
      : [];
    const hasSecretsSurface = servers.some(
      (s) =>
        s &&
        typeof s === "object" &&
        ((s.headers && Object.keys(s.headers).length > 0) || (s.env && Object.keys(s.env).length > 0)),
    );
    if (hasSecretsSurface) {
      add(
        "info",
        "permissions",
        mcpFile,
        `mcp_config.json has mode 0${mode.toString(8)} (agy 1.5.29+ recommends owner-only 0600 when headers/env are configured)`,
      );
    }
  } catch {
    // Non-fatal
  }
}

function buildPluginRecord(dir, scope, configPlugins) {
  const dirName = basename(dir);
  const found = findManifest(dir);
  if (!found) {
    return {
      scope,
      dirName,
      dir,
      name: null,
      version: null,
      enabled: false,
      enabledSource: "missing-manifest",
      manifestFound: false,
      manifest: null,
      hasObsoleteVersionFile: isFile(join(dir, "installed_version.json")),
    };
  }
  const parsed = readJsonc(found.manifestFile);
  const manifest =
    parsed?.ok && parsed.data && typeof parsed.data === "object" && !Array.isArray(parsed.data)
      ? parsed.data
      : null;
  const cfgEntry = scope === "global" ? configPlugins?.[dirName] : undefined;
  let enabled = true;
  let enabledSource = "default";
  if (typeof cfgEntry?.enabled === "boolean") {
    enabled = cfgEntry.enabled;
    enabledSource = "config.json";
  } else if (manifest?.disabled === true) {
    enabled = false;
    enabledSource = "manifest.disabled";
  }
  return {
    scope,
    dirName,
    dir,
    name: typeof manifest?.name === "string" ? manifest.name : null,
    version: typeof manifest?.version === "string" ? manifest.version : null,
    enabled,
    enabledSource,
    manifestFound: true,
    manifestValid: Boolean(manifest),
    manifest,
    hasObsoleteVersionFile: isFile(join(dir, "installed_version.json")),
  };
}

function discoverPluginsInRoot(pluginsRoot, scope, configPlugins, { includeOnly = null, exclude = null } = {}) {
  const list = [];
  if (!isDir(pluginsRoot)) return list;
  // Direct plugin directory passed via plugins.json entry
  if (findManifest(pluginsRoot)) {
    const name = basename(pluginsRoot);
    if (passesIncludeExclude(name, pluginsRoot, includeOnly, exclude)) {
      list.push(buildPluginRecord(pluginsRoot, scope, configPlugins));
    }
    return list;
  }
  for (const entry of readdirSync(pluginsRoot, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const dir = join(pluginsRoot, entry.name);
    if (!isDir(dir)) continue;
    if (!passesIncludeExclude(entry.name, dir, includeOnly, exclude)) continue;
    list.push(buildPluginRecord(dir, scope, configPlugins));
  }
  return list.sort((a, b) => a.dirName.localeCompare(b.dirName));
}

// Walks from workspaceDir up to repo root (.git or Jujutsu .jj) collecting
// ancestor dirs (nearest first), never climbing into or past homeDir so
// ~/.agents is never double-counted as both workspace and global.
function ancestorWorkspaceDirs(workspaceDir, homeDir) {
  const start = resolve(workspaceDir);
  const home = resolve(homeDir);
  if (start === home) return [start];
  const dirs = [];
  let cur = start;
  let foundRepoRoot = false;
  while (true) {
    if (cur === home) break;
    dirs.push(cur);
    if (existsSync(join(cur, ".git")) || existsSync(join(cur, ".jj"))) {
      foundRepoRoot = true;
      break;
    }
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return foundRepoRoot ? dirs : [start];
}

export function runDoctor({ homeDir = homedir(), workspaceDir = process.cwd() } = {}) {
  const home = resolve(homeDir);
  const workspace = resolve(workspaceDir);
  const findings = [];
  const add = (severity, category, subject, message) =>
    findings.push({ severity, category, subject, message });

  const configPath = join(home, ".gemini", "config", "config.json");
  let configPlugins = {};
  if (isFile(configPath)) {
    const parsed = readJsonc(configPath);
    if (!parsed?.ok) {
      add("error", "config", configPath, `config.json failed to parse: ${parsed?.error ?? "invalid JSON"}`);
    } else if (parsed.data?.plugins && typeof parsed.data.plugins === "object") {
      configPlugins = parsed.data.plugins;
    }
  }

  // 1. Discover workspace (walking up to .git/.jj root, stopping before homeDir) + global plugins
  const wsAncestors = ancestorWorkspaceDirs(workspace, home);
  const repoRoot = wsAncestors[wsAncestors.length - 1];
  const globalAgentsDir = join(home, ".agents");
  const globalCfg = join(home, ".gemini", "config");
  const seenPluginRealDirs = new Set();
  const pushUniquePlugins = (target, items) => {
    for (const p of items) {
      const key = realOrResolved(p.dir);
      if (seenPluginRealDirs.has(key)) continue;
      seenPluginRealDirs.add(key);
      target.push(p);
    }
  };

  const workspacePlugins = [];
  const workspaceRoots = [];
  for (const dir of wsAncestors) {
    for (const rel of WORKSPACE_AGENT_DIRS) {
      const candidate = join(dir, rel);
      if (candidate === globalAgentsDir) continue;
      if (isDir(candidate)) {
        workspaceRoots.push(candidate);
        pushUniquePlugins(workspacePlugins, discoverPluginsInRoot(join(candidate, "plugins"), "workspace", {}));
        for (const regEntry of loadJsonRegistry(join(candidate, "plugins.json"), {
          baseDir: dir,
          repoRoot,
          home,
          workspaceScoped: true,
          add,
        })) {
          pushUniquePlugins(
            workspacePlugins,
            discoverPluginsInRoot(regEntry.path, "workspace", {}, regEntry),
          );
        }
      }
    }
  }

  const globalPluginsDir = join(globalCfg, "plugins");
  const globalPlugins = [];
  pushUniquePlugins(globalPlugins, discoverPluginsInRoot(globalPluginsDir, "global", configPlugins));
  for (const regEntry of loadJsonRegistry(join(globalCfg, "plugins.json"), {
    baseDir: globalCfg,
    repoRoot: null,
    home,
    workspaceScoped: false,
    add,
  })) {
    pushUniquePlugins(
      globalPlugins,
      discoverPluginsInRoot(regEntry.path, "global", configPlugins, regEntry),
    );
  }
  const plugins = [...workspacePlugins, ...globalPlugins];

  // Stale config.json entries pointing to deleted plugin directories.
  const globalDirSet = new Set(globalPlugins.map((p) => p.dirName));
  for (const cfgKey of Object.keys(configPlugins)) {
    if (!globalDirSet.has(cfgKey)) {
      add(
        "info",
        "config",
        `config.json:plugins.${cfgKey}`,
        `stale config.json entry — directory ${join(globalPluginsDir, cfgKey)} does not exist`,
      );
    }
  }

  // 2. Track collisions across active components (priority order: workspace -> global).
  const seenPluginNames = new Map();
  const skills = [];
  const agents = [];
  const rules = [];
  const seenSkillPaths = new Set();
  const seenAgentPaths = new Set();
  const seenRulePaths = new Set();

  const pushSkills = (items) => {
    for (const s of items) {
      const key = realOrResolved(s.path);
      if (seenSkillPaths.has(key)) continue;
      seenSkillPaths.add(key);
      skills.push(s);
    }
  };
  const pushAgents = (items) => {
    for (const a of items) {
      const key = realOrResolved(a.path);
      if (seenAgentPaths.has(key)) continue;
      seenAgentPaths.add(key);
      agents.push(a);
    }
  };
  const pushRules = (items) => {
    for (const r of items) {
      const key = realOrResolved(r.path);
      if (seenRulePaths.has(key)) continue;
      seenRulePaths.add(key);
      rules.push(r);
    }
  };

  // Standalone workspace rules / skills / agents + JSON registries first (highest priority).
  for (const dir of wsAncestors) {
    for (const rootFile of ["AGENTS.md", "GEMINI.md"]) {
      const p = join(dir, rootFile);
      if (isFile(p)) {
        const raw = readFileSync(p, "utf8");
        const { body } = parseFrontmatter(raw);
        const expanded = expandRuleIncludes(body, p, repoRoot ?? dir);
        const bytes = Buffer.byteLength(expanded, "utf8");
        pushRules([
          {
            path: p,
            source: "workspace-root",
            standalone: true,
            trigger: "always_on",
            bodyBytes: bytes,
            totalBytes: Buffer.byteLength(raw, "utf8"),
          },
        ]);
      }
    }
  }
  for (const wsAgentDir of workspaceRoots) {
    const label = `workspace:${basename(wsAgentDir)}`;
    const parentDir = dirname(wsAgentDir);
    pushSkills(scanSkillsInDir(join(wsAgentDir, "skills"), label, true));
    pushAgents(scanAgentsInDir(join(wsAgentDir, "agents"), label));
    pushRules(scanRulesInDir(join(wsAgentDir, "rules"), label, true, { rootDir: repoRoot ?? parentDir }));

    for (const e of loadJsonRegistry(join(wsAgentDir, "skills.json"), {
      baseDir: parentDir,
      repoRoot,
      home,
      workspaceScoped: true,
      add,
    })) {
      pushSkills(scanSkillsInDir(e.path, `${label}:skills.json`, true, e));
    }
    for (const e of loadJsonRegistry(join(wsAgentDir, "agents.json"), {
      baseDir: parentDir,
      repoRoot,
      home,
      workspaceScoped: true,
      add,
    })) {
      if (isFile(e.path) && e.path.endsWith(".md")) {
        const { data } = parseFrontmatter(readFileSync(e.path, "utf8"));
        const name = typeof data?.name === "string" && data.name.trim() ? data.name.trim() : basename(e.path, ".md");
        pushAgents([{ name, path: e.path, source: `${label}:agents.json` }]);
      } else {
        pushAgents(scanAgentsInDir(e.path, `${label}:agents.json`, e));
      }
    }
    for (const e of loadJsonRegistry(join(wsAgentDir, "rules.json"), {
      baseDir: parentDir,
      repoRoot,
      home,
      workspaceScoped: true,
      add,
    })) {
      if (isFile(e.path) && e.path.endsWith(".md")) {
        const item = scanRuleFile(e.path, `${label}:rules.json`, true, repoRoot ?? parentDir);
        if (item) pushRules([item]);
      } else {
        pushRules(
          scanRulesInDir(e.path, `${label}:rules.json`, true, { ...e, rootDir: repoRoot ?? parentDir }),
        );
      }
    }
  }

  // Evaluate each plugin
  const pluginSummaries = [];
  for (const p of plugins) {
    const { manifest, ...publicMeta } = p;
    const label = `${p.scope}:${p.name ?? p.dirName}`;
    if (!p.manifestFound) {
      add("warn", "manifest", p.dir, "installed plugin directory is missing plugin.json");
      pluginSummaries.push({ ...publicMeta, lint: null });
      continue;
    }
    if (p.hasObsoleteVersionFile) {
      add(
        "info",
        "legacy",
        join(p.dir, "installed_version.json"),
        "obsolete installed_version.json artifact (enablement lives in config.json)",
      );
    }
    if (!p.enabled) {
      pluginSummaries.push({ ...publicMeta, lint: null });
      continue;
    }

    if (p.name) {
      if (seenPluginNames.has(p.name)) {
        add(
          "error",
          "collision",
          p.name,
          `duplicate plugin name "${p.name}": ${seenPluginNames.get(p.name)} shadows ${p.dir} (Antigravity silently drops collisions)`,
        );
      } else {
        seenPluginNames.set(p.name, p.dir);
      }
    }

    const lint = lintPlugin(p.dir);
    const failedChecks = lint.checks.filter((c) => !c.pass);
    for (const fc of failedChecks) {
      add("error", "lint", label, `${fc.name}${fc.note ? ` (${fc.note})` : ""}`);
    }
    for (const w of lint.warnings) {
      add("warn", "lint", label, `${w.name}${w.note ? ` (${w.note})` : ""}`);
    }

    if (p.scope === "global") {
      if (hasEnabledStopHook(p.dir)) {
        add(
          "warn",
          "global-hook",
          label,
          "globally installed plugin registers an active Stop hook — fires on every turn in every unrelated workspace",
        );
      }
      checkMcpPermissions(join(p.dir, "mcp_config.json"), add);
    }

    // Collect skills (default skills/, manifest.skills, skills.json)
    const pluginSkillRoots = new Set();
    if (isDir(join(p.dir, "skills"))) pluginSkillRoots.add(join(p.dir, "skills"));
    if (manifest?.skills !== undefined) {
      const list = Array.isArray(manifest.skills) ? manifest.skills : [manifest.skills];
      for (const sp of list) {
        if (typeof sp !== "string" || !sp.trim()) continue;
        const checked = resolveInside(p.dir, sp);
        if (checked.ok && isDir(checked.path)) pluginSkillRoots.add(checked.path);
      }
    }
    for (const rp of readPluginRegistryPaths(p.dir, "skills.json")) {
      if (isDir(rp)) pluginSkillRoots.add(rp);
    }
    for (const sr of pluginSkillRoots) {
      pushSkills(scanSkillsInDir(sr, label, false));
    }

    // Collect agents (default agents/ + agents.json)
    pushAgents(scanAgentsInDir(join(p.dir, "agents"), label));
    for (const ap of readPluginRegistryPaths(p.dir, "agents.json")) {
      if (isFile(ap) && ap.endsWith(".md")) {
        const { data } = parseFrontmatter(readFileSync(ap, "utf8"));
        const name = typeof data?.name === "string" && data.name.trim() ? data.name.trim() : basename(ap, ".md");
        pushAgents([{ name, path: ap, source: label }]);
      } else if (isDir(ap)) {
        pushAgents(scanAgentsInDir(ap, label));
      }
    }

    // Collect rules (default rules/ + rules.json)
    pushRules(scanRulesInDir(join(p.dir, "rules"), label, false, { rootDir: p.dir }));
    for (const rp of readPluginRegistryPaths(p.dir, "rules.json")) {
      if (isFile(rp) && rp.endsWith(".md")) {
        const item = scanRuleFile(rp, label, false, p.dir);
        if (item) pushRules([item]);
      } else if (isDir(rp)) {
        pushRules(scanRulesInDir(rp, label, false, { rootDir: p.dir }));
      }
    }

    pluginSummaries.push({
      ...publicMeta,
      lint: {
        pass: lint.pass,
        strictPass: lint.strictPass,
        failedChecks: failedChecks.length,
        warnings: lint.warnings.length,
      },
    });
  }

  // Standalone global customizations + global JSON registries
  checkMcpPermissions(join(globalCfg, "mcp_config.json"), add);
  pushSkills(scanSkillsInDir(join(globalCfg, "skills"), "global:~/.gemini/config", true));
  pushSkills(scanSkillsInDir(join(home, ".agents", "skills"), "global:~/.agents/skills", true));
  pushAgents(scanAgentsInDir(join(globalCfg, "agents"), "global:~/.gemini/config"));
  pushRules(scanRulesInDir(join(globalCfg, "rules"), "global:~/.gemini/config", true, { rootDir: globalCfg }));
  pushRules(
    scanRulesInDir(join(home, ".agents", "rules"), "global:~/.agents/rules", true, {
      rootDir: join(home, ".agents"),
    }),
  );

  for (const e of loadJsonRegistry(join(globalCfg, "skills.json"), {
    baseDir: globalCfg,
    repoRoot: null,
    home,
    workspaceScoped: false,
    add,
  })) {
    pushSkills(scanSkillsInDir(e.path, "global:skills.json", true, e));
  }
  for (const e of loadJsonRegistry(join(globalCfg, "agents.json"), {
    baseDir: globalCfg,
    repoRoot: null,
    home,
    workspaceScoped: false,
    add,
  })) {
    if (isFile(e.path) && e.path.endsWith(".md")) {
      const { data } = parseFrontmatter(readFileSync(e.path, "utf8"));
      const name = typeof data?.name === "string" && data.name.trim() ? data.name.trim() : basename(e.path, ".md");
      pushAgents([{ name, path: e.path, source: "global:agents.json" }]);
    } else {
      pushAgents(scanAgentsInDir(e.path, "global:agents.json", e));
    }
  }
  for (const e of loadJsonRegistry(join(globalCfg, "rules.json"), {
    baseDir: globalCfg,
    repoRoot: null,
    home,
    workspaceScoped: false,
    add,
  })) {
    const ruleRoot = isInsideDir(e.path, globalCfg)
      ? globalCfg
      : isDir(e.path)
        ? e.path
        : dirname(e.path);
    if (isFile(e.path) && e.path.endsWith(".md")) {
      const item = scanRuleFile(e.path, "global:rules.json", true, ruleRoot);
      if (item) pushRules([item]);
    } else {
      pushRules(scanRulesInDir(e.path, "global:rules.json", true, { ...e, rootDir: ruleRoot }));
    }
  }

  const globalGeminiMd = join(home, ".gemini", "GEMINI.md");
  if (isFile(globalGeminiMd)) {
    const raw = readFileSync(globalGeminiMd, "utf8");
    const { body } = parseFrontmatter(raw);
    const expanded = expandRuleIncludes(body, globalGeminiMd, join(home, ".gemini"));
    const bytes = Buffer.byteLength(expanded, "utf8");
    pushRules([
      {
        path: globalGeminiMd,
        source: "global:~/.gemini",
        standalone: true,
        trigger: "always_on",
        bodyBytes: bytes,
        totalBytes: Buffer.byteLength(raw, "utf8"),
      },
    ]);
  }

  const skillsByName = new Map();
  for (const s of skills) {
    if (!skillsByName.has(s.name)) skillsByName.set(s.name, []);
    skillsByName.get(s.name).push(s);
    if (s.bodyBytes > MAX_BODY_BYTES && s.standalone) {
      add(
        "error",
        "truncation",
        s.path,
        `skill "${s.name}" body is ${s.bodyBytes} B (exceeds hard ${MAX_BODY_BYTES} B truncation cap)`,
      );
    }
  }

  for (const [skillName, group] of skillsByName) {
    if (group.length < 2) continue;
    const wsWinner = group.find((x) => x.source.startsWith("workspace:"));
    if (wsWinner) {
      const shadowed = group.filter((x) => x !== wsWinner);
      for (const s of shadowed) s.shadowedByWorkspace = true;
      if (shadowed.length === 1) {
        const dup = shadowed[0];
        add(
          "warn",
          "collision",
          `skill:${skillName}`,
          `duplicate skill "${skillName}" — ${wsWinner.source} (${wsWinner.path}) shadows ${dup.source} (${dup.path})`,
        );
      } else {
        const list = shadowed.map((d) => `${d.source} (${d.path})`).join(", ");
        add(
          "warn",
          "collision",
          `skill:${skillName}`,
          `duplicate skill "${skillName}" — ${wsWinner.source} (${wsWinner.path}) shadows ${shadowed.length} lower-priority copies: ${list}`,
        );
      }
    } else if (group.length === 2) {
      const [a, b] = group;
      add(
        "warn",
        "collision",
        `skill:${skillName}`,
        `duplicate skill "${skillName}" — co-loaded from both ${a.source} (${a.path}) and ${b.source} (${b.path})`,
      );
    } else {
      const list = group.map((g) => `${g.source} (${g.path})`).join(", ");
      add(
        "warn",
        "collision",
        `skill:${skillName}`,
        `duplicate skill "${skillName}" — co-loaded from ${group.length} global sources: ${list}`,
      );
    }
  }

  const shadowedSkills = skills.filter((s) => s.shadowedByWorkspace);
  const effectiveSkills = skills.filter((s) => !s.shadowedByWorkspace);
  const slashOnlySkills = effectiveSkills.filter((s) => s.slashOnly);
  const activeSkills = effectiveSkills.filter((s) => !s.slashOnly);

  const skillsDescriptionBytes = activeSkills.reduce((acc, s) => acc + s.descriptionBytes, 0);
  const skillsCatalogBytes = activeSkills.reduce((acc, s) => acc + s.catalogBytes, 0);
  const skillsEstimatedTokens = Math.ceil(skillsCatalogBytes / 4);
  const topConsumers = [...activeSkills]
    .sort((a, b) => b.catalogBytes - a.catalogBytes || a.name.localeCompare(b.name))
    .slice(0, 10)
    .map((s) => ({
      name: s.name,
      source: s.source,
      path: s.path,
      descriptionBytes: s.descriptionBytes,
      catalogBytes: s.catalogBytes,
      estimatedTokens: Math.ceil(s.catalogBytes / 4),
    }));

  const bytesBySource = new Map();
  for (const s of activeSkills) {
    bytesBySource.set(s.source, (bytesBySource.get(s.source) ?? 0) + s.catalogBytes);
  }
  const topSourcesText = [...bytesBySource.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 3)
    .map(([src, bytes]) => `${src} (~${Math.ceil(bytes / 4)} tokens)`)
    .join(", ");

  if (skillsEstimatedTokens > DEFAULT_CUSTOMIZATION_BUDGET_TOKENS) {
    add(
      "error",
      "skills-budget",
      "skillsCatalog",
      `active model-invocable skills catalog totals ~${skillsEstimatedTokens} tokens (${skillsCatalogBytes} B across ${activeSkills.length} skill(s)), exceeding Antigravity's ${DEFAULT_CUSTOMIZATION_BUDGET_TOKENS}-token shared customization budget (top sources: ${topSourcesText})`,
    );
  } else if (skillsEstimatedTokens > WARN_SKILLS_CATALOG_TOKENS) {
    add(
      "warn",
      "skills-budget",
      "skillsCatalog",
      `active model-invocable skills catalog totals ~${skillsEstimatedTokens} tokens (${skillsCatalogBytes} B across ${activeSkills.length} skill(s)) — high share of Antigravity's ${DEFAULT_CUSTOMIZATION_BUDGET_TOKENS}-token shared customization budget (top sources: ${topSourcesText})`,
    );
  }

  const skillsBySource = new Map();
  for (const s of effectiveSkills) {
    if (!skillsBySource.has(s.source)) skillsBySource.set(s.source, []);
    skillsBySource.get(s.source).push(s);
  }
  for (const [source, list] of skillsBySource) {
    const hidden = list.filter((s) => s.slashOnly);
    const hiddenCount = hidden.length;
    const sourceTotal = list.length;
    if ((hiddenCount >= 5 && hiddenCount / sourceTotal >= 0.5) || hiddenCount >= 10) {
      const sample = hidden
        .slice(0, 5)
        .map((s) => s.name)
        .join(", ");
      const more = hiddenCount > 5 ? `, +${hiddenCount - 5} more` : "";
      add(
        "warn",
        "skills-visibility",
        source,
        `${hiddenCount}/${sourceTotal} skill(s) set disable-model-invocation: true and are hidden from model routing (${sample}${more})`,
      );
    }
  }

  const stemGroups = new Map();
  const phraseGroups = new Map();
  const activeWithTokens = activeSkills.map((s) => {
    const tokens = normalizeSkillTokens(s.name);
    const fullStem = tokens.join("-");
    return { skill: s, tokens, fullStem };
  });

  const singleTokenStems = new Set();
  for (const { tokens, fullStem } of activeWithTokens) {
    if (tokens.length === 1 && fullStem.length >= 3 && !SKILL_STEM_STOPWORDS.has(fullStem)) {
      singleTokenStems.add(fullStem);
    }
  }

  for (const { skill, tokens, fullStem } of activeWithTokens) {
    const stems = new Set();
    if (fullStem.length >= 3 && (tokens.length > 1 || !SKILL_STEM_STOPWORDS.has(fullStem))) {
      stems.add(fullStem);
    }
    for (const t of tokens) {
      if (singleTokenStems.has(t)) stems.add(t);
    }
    for (const stem of stems) {
      if (!stemGroups.has(stem)) stemGroups.set(stem, []);
      stemGroups.get(stem).push(skill);
    }
    for (const phrase of extractQuotedTriggers(skill.description)) {
      if (!phraseGroups.has(phrase)) phraseGroups.set(phrase, []);
      phraseGroups.get(phrase).push(skill);
    }
  }

  const validStemEntries = [];
  for (const [stem, items] of stemGroups) {
    const uniqueSources = new Set(items.map((x) => x.source));
    const uniqueNames = new Set(items.map((x) => x.name));
    if (uniqueSources.size < 2 || uniqueNames.size < 2) continue;
    const key = items
      .map((x) => `${x.source}:${x.name}:${x.path}`)
      .sort()
      .join("|");
    validStemEntries.push({ stem, items, key });
  }
  validStemEntries.sort((a, b) => b.stem.length - a.stem.length || a.stem.localeCompare(b.stem));
  const seenOverlapSets = new Set();
  for (const { stem, items, key } of validStemEntries) {
    if (seenOverlapSets.has(key)) continue;
    seenOverlapSets.add(key);
    const members = items.map((x) => `${x.name} (${x.source})`).join(", ");
    add(
      "warn",
      "skill-overlap",
      `stem:${stem}`,
      `skills across different sources share domain stem "${stem}": ${members}`,
    );
  }

  for (const [phrase, items] of [...phraseGroups.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const uniqueSources = new Set(items.map((x) => x.source));
    const uniqueNames = new Set(items.map((x) => x.name));
    if (uniqueSources.size < 2 || uniqueNames.size < 2) continue;
    const members = items.map((x) => `${x.name} (${x.source})`).join(", ");
    add(
      "warn",
      "skill-overlap",
      `phrase:"${phrase}"`,
      `skills across different sources share quoted trigger phrase "${phrase}": ${members}`,
    );
  }

  const seenAgents = new Map();
  for (const a of agents) {
    if (seenAgents.has(a.name)) {
      const winner = seenAgents.get(a.name);
      add(
        "warn",
        "collision",
        `agent:${a.name}`,
        `duplicate subagent "${a.name}" — ${winner.source} (${winner.path}) shadows ${a.source} (${a.path})`,
      );
    } else {
      seenAgents.set(a.name, a);
    }
  }

  // 4. Hard platform limits for rules: 24KB per file + 20,000-token defaultRulesBudget
  const alwaysOnFiles = [];
  let alwaysOnBytes = 0;
  for (const r of rules) {
    if (r.bodyBytes > MAX_BODY_BYTES && r.standalone) {
      add(
        "error",
        "truncation",
        r.path,
        `rule is ${r.bodyBytes} B (exceeds hard ${MAX_BODY_BYTES} B truncation cap)`,
      );
    }
    if (r.trigger === "always_on") {
      alwaysOnBytes += r.bodyBytes;
      alwaysOnFiles.push({ path: r.path, source: r.source, bytes: r.bodyBytes });
    }
  }
  const estimatedTokens = Math.ceil(alwaysOnBytes / 4);
  if (estimatedTokens > DEFAULT_RULES_BUDGET_TOKENS) {
    add(
      "error",
      "rules-budget",
      "defaultRulesBudget",
      `active always_on rules total ~${estimatedTokens} tokens (${alwaysOnBytes} B across ${alwaysOnFiles.length} file(s)), exceeding Antigravity's hard ${DEFAULT_RULES_BUDGET_TOKENS}-token budget (rules demote to path pointers)`,
    );
  } else if (estimatedTokens > WARN_RULES_BUDGET_TOKENS) {
    add(
      "warn",
      "rules-budget",
      "defaultRulesBudget",
      `active always_on rules total ~${estimatedTokens} tokens (${alwaysOnBytes} B) — approaching Antigravity's ${DEFAULT_RULES_BUDGET_TOKENS}-token demotion cap`,
    );
  }

  const errors = findings.filter((f) => f.severity === "error").length;
  const warnings = findings.filter((f) => f.severity === "warn").length;

  return {
    homeDir: home,
    workspaceDir: workspace,
    plugins: pluginSummaries,
    alwaysOnRules: {
      count: alwaysOnFiles.length,
      totalBytes: alwaysOnBytes,
      estimatedTokens,
      budgetTokens: DEFAULT_RULES_BUDGET_TOKENS,
      files: alwaysOnFiles,
    },
    skillsCatalog: {
      totalCount: skills.length,
      activeCount: activeSkills.length,
      slashOnlyCount: slashOnlySkills.length,
      shadowedCount: shadowedSkills.length,
      descriptionBytes: skillsDescriptionBytes,
      totalBytes: skillsCatalogBytes,
      estimatedTokens: skillsEstimatedTokens,
      customizationBudgetTokens: DEFAULT_CUSTOMIZATION_BUDGET_TOKENS,
      topConsumers,
    },
    counts: {
      pluginsTotal: pluginSummaries.length,
      pluginsEnabled: pluginSummaries.filter((p) => p.enabled).length,
      skills: skills.length,
      agents: agents.length,
      rules: rules.length,
    },
    findings,
    errors,
    warnings,
    pass: errors === 0,
    strictPass: errors === 0 && warnings === 0,
  };
}
