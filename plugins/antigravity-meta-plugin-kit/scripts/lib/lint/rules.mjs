import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { parseFrontmatter } from "../frontmatter.mjs";
import {
  MAX_BODY_BYTES,
  VALID_RULE_TRIGGERS,
  WARN_ALWAYS_ON_LINES,
  WARN_BODY_BYTES,
} from "./constants.mjs";
import {
  hasExcludedBundleSegment,
  isDir,
  isFile,
  readRegistryEntries,
  resolveInside,
} from "./helpers.mjs";

const MAX_INCLUDE_DEPTH = 16;
const MAX_EXPANDED_BYTES = MAX_BODY_BYTES * 2;

function realKey(p) {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
}

export function expandRuleIncludes(
  body,
  filePath,
  rootDir,
  { visited = new Set(), budget = { bytes: Buffer.byteLength(body, "utf8"), limit: MAX_EXPANDED_BYTES } } = {},
) {
  const current = resolve(filePath);
  const key = realKey(current);
  if (visited.has(key) || visited.size >= MAX_INCLUDE_DEPTH || budget.bytes > budget.limit) {
    return body;
  }
  const nextVisited = new Set(visited);
  nextVisited.add(key);

  const lines = body.split("\n");
  let inFence = false;
  const expanded = lines.map((line) => {
    if (/^```/.test(line.trimStart())) {
      inFence = !inFence;
      return line;
    }
    if (inFence || budget.bytes > budget.limit) return line;
    return line.replace(/@\[[^\]]*\]\(([^)]+)\)/g, (match, rawTarget) => {
      if (budget.bytes > budget.limit) return match;
      const target = String(rawTarget ?? "").trim();
      if (!target || /^(?:https?:\/\/|mailto:)/i.test(target)) return match;
      const absTarget = resolve(dirname(current), target);
      const relToRoot = relative(rootDir, absTarget);
      const checked = resolveInside(rootDir, relToRoot);
      if (!checked.ok || !isFile(checked.path)) return match;
      const targetKey = realKey(checked.path);
      if (nextVisited.has(targetKey)) return match;
      try {
        const included = readFileSync(checked.path, "utf8");
        budget.bytes += Buffer.byteLength(included, "utf8");
        if (budget.bytes > budget.limit) return included;
        return expandRuleIncludes(included, checked.path, rootDir, {
          visited: nextVisited,
          budget,
        });
      } catch {
        return match;
      }
    });
  });

  return expanded.join("\n");
}

export function lintRules(dir, { ok, warn }) {
  for (const rootRule of ["AGENTS.md", "GEMINI.md"]) {
    if (isFile(join(dir, rootRule))) {
      warn(
        `root ${rootRule} in plugin`,
        `plugins only load rules from rules/ — move ${rootRule} to rules/${rootRule}`,
      );
    }
  }

  const ruleFiles = [];
  const rulesDir = join(dir, "rules");
  if (isDir(rulesDir)) {
    for (const entry of readdirSync(rulesDir, { withFileTypes: true })) {
      if (entry.name === ".DS_Store") continue;
      const full = join(rulesDir, entry.name);
      const relEntry = relative(dir, full);
      if (hasExcludedBundleSegment(relEntry)) {
        warn(
          "rule path inside dot-prefixed or __pycache__ entry",
          `${relEntry} is excluded from Marketplace bundles (agy 1.5.28+)`,
        );
        continue;
      }
      if (isDir(full)) {
        warn(
          "nested folder in rules/",
          `rules/${entry.name}/ is ignored by flat 1-level scan — move files to rules/ or declare rules.json`,
        );
        continue;
      }
      if (isFile(full) && entry.name.endsWith(".md")) {
        const checked = resolveInside(dir, relative(dir, full));
        if (!checked.ok) {
          warn("rule path escapes plugin root", `${relative(dir, full)} (${checked.reason})`);
          continue;
        }
        ruleFiles.push(full);
      }
    }
  }

  for (const p of readRegistryEntries(dir, "rules.json", { ok, warn })) {
    if (isFile(p) && p.endsWith(".md")) {
      ruleFiles.push(p);
    } else if (isDir(p)) {
      for (const f of readdirSync(p)) {
        const full = join(p, f);
        if (isFile(full) && f.endsWith(".md")) ruleFiles.push(full);
      }
    }
  }

  if (ruleFiles.length === 0) return;

  const badTriggers = [];
  const badGlobs = [];
  const oversized = [];

  for (const file of ruleFiles) {
    const name = basename(file);
    const rel = relative(dir, file);
    const raw = readFileSync(file, "utf8");
    const { data, body, warnings: fmWarnings } = parseFrontmatter(raw);
    for (const fw of fmWarnings) warn("rule frontmatter syntax", `${rel}: ${fw}`);

    const effectiveBody = expandRuleIncludes(body, file, dir);
    const effectiveBytes = Buffer.byteLength(effectiveBody, "utf8");

    if (name === "AGENTS.md" || name === "GEMINI.md") {
      if (effectiveBytes > MAX_BODY_BYTES) {
        oversized.push(`${rel} (${effectiveBytes} B > ${MAX_BODY_BYTES} B)`);
      } else if (effectiveBytes > WARN_BODY_BYTES) {
        warn(
          "rule body approaching 24KB cap",
          `${rel} is ${effectiveBytes} B (Antigravity truncates above ${MAX_BODY_BYTES} B)`,
        );
      }
      const lineCount = body.trim() ? body.trim().split("\n").length : 0;
      if (lineCount > WARN_ALWAYS_ON_LINES) {
        warn(
          "always-on rule verbose",
          `${rel} has ${lineCount} lines — keep always-on rules lean (<= ${WARN_ALWAYS_ON_LINES} lines) to avoid defaultRulesBudget demotion`,
        );
      }
      continue;
    }

    if (name === "README.md" && data === null) continue;

    if (name.toLowerCase() === "agents.md" || name.toLowerCase() === "gemini.md") {
      badTriggers.push(
        `${rel}: filename must be exact uppercase ${name.toUpperCase()} or declare trigger frontmatter`,
      );
      continue;
    }

    const trigger = data?.trigger;
    if (typeof trigger !== "string" || !VALID_RULE_TRIGGERS.has(trigger)) {
      badTriggers.push(
        `${rel}: missing/invalid trigger (must be always_on, model_decision, glob, or manual)`,
      );
      continue;
    }

    if (trigger === "model_decision" && !data.description) {
      warn(
        "model_decision rule missing description",
        `${rel}: add description so the model knows when to apply this rule`,
      );
    }

    if (trigger === "glob") {
      const globVal = data.globs !== undefined ? data.globs : data.glob;
      if (Array.isArray(globVal)) {
        badGlobs.push(`${rel}: globs must be a comma-separated string, NOT a YAML array`);
      } else if (typeof globVal !== "string" || !globVal.trim()) {
        warn("glob rule missing globs", `${rel}: set globs: "**/*.ext" or the rule never applies`);
      } else if (/\{[^}]*,[^}]*\}/.test(globVal)) {
        warn(
          "glob rule uses brace expansion",
          `${rel}: globs="${globVal}" — Antigravity splits globs on commas first, breaking {a,b}; expand to "**/*.a, **/*.b"`,
        );
      }
    }

    if (effectiveBytes > MAX_BODY_BYTES) {
      oversized.push(`${rel} (${effectiveBytes} B > ${MAX_BODY_BYTES} B)`);
    } else if (effectiveBytes > WARN_BODY_BYTES) {
      warn(
        "rule body approaching 24KB cap",
        `${rel} is ${effectiveBytes} B (Antigravity truncates above ${MAX_BODY_BYTES} B)`,
      );
    }
    if (trigger === "always_on") {
      const lineCount = body.trim() ? body.trim().split("\n").length : 0;
      if (lineCount > WARN_ALWAYS_ON_LINES) {
        warn(
          "always-on rule verbose",
          `${rel} has ${lineCount} lines — keep always-on rules lean (<= ${WARN_ALWAYS_ON_LINES} lines)`,
        );
      }
    }
  }

  ok(
    "rules triggers valid",
    badTriggers.length === 0,
    badTriggers.join("; ") || `${ruleFiles.length} rules`,
  );
  ok("rules globs valid", badGlobs.length === 0, badGlobs.join("; ") || "globs are strings");
  ok(
    "rules within 24KB cap",
    oversized.length === 0,
    oversized.join(", ") || `all rules <= ${MAX_BODY_BYTES} bytes`,
  );
}
