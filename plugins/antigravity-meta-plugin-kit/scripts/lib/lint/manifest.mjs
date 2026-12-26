import { existsSync, readdirSync } from "node:fs";
import { basename, extname, join, relative } from "node:path";
import {
  ALLOWED_CONTEXT_PROVIDER_KEYS,
  ALLOWED_LOGO_EXTS,
  ALLOWED_MANIFEST_KEYS,
  KEBAB_RE,
  MANIFEST_LOCATIONS,
  SEMVER_RE,
} from "./constants.mjs";
import {
  hasExcludedBundleSegment,
  isDir,
  isFile,
  isGoogleHttpsLogo,
  isValidHttpsUrl,
  resolveInside,
} from "./helpers.mjs";

const CONTEXT_TRIGGER_RE = /^[a-z0-9_-]+$/;
const ALLOWED_CONTEXT_OPTIONS = new Set(["multi-word"]);
const RE2_LOOKAROUND_RE = /(?:^|[^\\])(?:\\\\)*\(\?(?:<=|<!|=|!)/;
const RE2_BACKREF_RE = /(?:^|[^\\])(?:\\\\)*\\[1-9]/;

function stripGoRe2Flags(pattern) {
  return pattern
    .replace(/\(\?[imsU-]+\)/g, "")
    .replace(/\(\?[imsU-]+:/g, "(?:");
}

function checkContextCommandPath(dir, id, rawArg, relTarget, { warn }) {
  const checked = resolveInside(dir, relTarget);
  if (relTarget.includes("\\") || !checked.ok) {
    warn(
      `contextProvider "${id}" command path escapes plugin root`,
      `"${rawArg}" (${checked.reason ?? "invalid path"})`,
    );
  } else if (hasExcludedBundleSegment(relTarget)) {
    warn(
      `contextProvider "${id}" command inside dot-prefixed or __pycache__ dir`,
      `"${rawArg}" is excluded from Marketplace bundles (agy 1.5.28+)`,
    );
  } else if (!isFile(checked.path)) {
    warn(
      `contextProvider "${id}" command target missing`,
      `"${rawArg}" does not exist as a file inside plugin`,
    );
  }
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function validateIconAsset(dir, raw, label, { warn }) {
  if (typeof raw !== "string" || !raw.trim()) {
    warn(`${label} invalid`, "must be a relative image path inside the plugin");
    return;
  }
  const value = raw.trim();
  if (/^https?:\/\//i.test(value)) {
    if (!isGoogleHttpsLogo(value)) {
      warn(
        `${label} URL not on Google domain`,
        `client ignores non-Google URLs ("${value}") — bundle a local asset like "assets/logo.svg"`,
      );
    }
    return;
  }
  const ext = extname(value).toLowerCase();
  const checked = resolveInside(dir, value);
  if (value.includes("\\") || !checked.ok) {
    warn(`${label} path invalid`, `"${value}" escapes plugin root or uses backslashes`);
  } else if (hasExcludedBundleSegment(value)) {
    warn(
      `${label} inside dot-prefixed or __pycache__ dir`,
      `"${value}" is excluded from Marketplace bundles`,
    );
  } else if (!ALLOWED_LOGO_EXTS.has(ext)) {
    warn(
      `${label} extension unsupported`,
      `"${value}" — use .png, .svg, .jpg, .jpeg, or .webp`,
    );
  } else if (!isFile(checked.path)) {
    warn(`${label} file missing`, `"${value}" does not exist inside plugin`);
  }
}

function lintContextProviders(dir, providers, isRootManifest, { ok, warn }) {
  if (!isRootManifest) {
    warn(
      "contextProviders in non-root manifest",
      "contextProviders loads only from root plugin.json (never .antigravity-plugin/plugin.json or .gemini-plugin/plugin.json)",
    );
  }

  if (!isPlainObject(providers)) {
    ok("contextProviders valid", false, "contextProviders must be a JSON object");
    return;
  }

  const bad = [];
  const seenTriggers = new Map();

  for (const [id, cp] of Object.entries(providers)) {
    if (!isPlainObject(cp)) {
      bad.push(`contextProviders.${id}: must be an object`);
      continue;
    }

    for (const k of Object.keys(cp)) {
      if (!ALLOWED_CONTEXT_PROVIDER_KEYS.has(k)) {
        warn(
          `contextProvider "${id}" unknown field "${k}"`,
          `allowed keys: ${[...ALLOWED_CONTEXT_PROVIDER_KEYS].join(", ")}`,
        );
      }
    }

    if (typeof cp.label !== "string" || !cp.label.trim()) {
      bad.push(`contextProviders.${id}: missing non-empty "label"`);
    }

    const trigger = cp.trigger !== undefined ? cp.trigger : id;
    if (typeof trigger !== "string" || !CONTEXT_TRIGGER_RE.test(trigger)) {
      bad.push(
        `contextProviders.${id}: invalid trigger "${String(trigger)}" (must match /^[a-z0-9_-]+$/)`,
      );
    } else if (seenTriggers.has(trigger)) {
      bad.push(
        `contextProviders.${id}: duplicate trigger "${trigger}" (already used by "${seenTriggers.get(trigger)}")`,
      );
    } else {
      seenTriggers.set(trigger, id);
    }

    if (
      !Array.isArray(cp.command) ||
      cp.command.length === 0 ||
      cp.command.some((c) => typeof c !== "string" || !c.trim())
    ) {
      bad.push(`contextProviders.${id}: "command" must be a non-empty string[]`);
    } else {
      for (const arg of cp.command) {
        for (const m of arg.matchAll(/\$\{([^}]+)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g)) {
          if (m[2]) {
            warn(
              `contextProvider "${id}" unsupported variable "$${m[2]}" in command`,
              "commands run without a shell; only ${PLUGIN_ROOT} and ${PLUGIN_DATA} are expanded",
            );
          } else if (m[1] !== "PLUGIN_ROOT" && m[1] !== "PLUGIN_DATA") {
            warn(
              `contextProvider "${id}" unsupported variable "\${${m[1]}}" in command`,
              "commands run without a shell; only ${PLUGIN_ROOT} and ${PLUGIN_DATA} are expanded",
            );
          }
        }
      }

      const cmd0 = cp.command[0];
      let relTarget = null;
      if (cmd0.startsWith("${PLUGIN_ROOT}/")) {
        relTarget = cmd0.slice("${PLUGIN_ROOT}/".length);
      } else if (
        cmd0.startsWith("./") ||
        cmd0.startsWith("../") ||
        (!cmd0.startsWith("/") && !cmd0.startsWith("${") && cmd0.includes("/"))
      ) {
        relTarget = cmd0;
      }

      if (relTarget !== null) {
        checkContextCommandPath(dir, id, cmd0, relTarget, { warn });
      }

      for (let i = 1; i < cp.command.length; i++) {
        const arg = cp.command[i];
        if (arg.startsWith("${PLUGIN_ROOT}/")) {
          checkContextCommandPath(dir, id, arg, arg.slice("${PLUGIN_ROOT}/".length), { warn });
        }
      }
    }

    if (cp.iconUri !== undefined) {
      validateIconAsset(dir, cp.iconUri, `contextProvider "${id}" iconUri`, { warn });
    }

    if (cp.debounceMs !== undefined && (!Number.isInteger(cp.debounceMs) || cp.debounceMs < 0)) {
      bad.push(`contextProviders.${id}.debounceMs must be an integer >= 0`);
    }

    if (cp.persistent !== undefined && typeof cp.persistent !== "boolean") {
      bad.push(`contextProviders.${id}.persistent must be a boolean`);
    }

    if (cp.disabled !== undefined && typeof cp.disabled !== "boolean") {
      bad.push(`contextProviders.${id}.disabled must be a boolean`);
    }

    if (cp.options !== undefined) {
      if (!Array.isArray(cp.options) || cp.options.some((o) => typeof o !== "string")) {
        bad.push(`contextProviders.${id}.options must be a string[]`);
      } else {
        for (const opt of cp.options) {
          if (!ALLOWED_CONTEXT_OPTIONS.has(opt)) {
            warn(
              `contextProvider "${id}" unknown option "${opt}"`,
              'only "multi-word" is supported',
            );
          }
        }
      }
    }

    if (cp.uriPatterns !== undefined) {
      if (!Array.isArray(cp.uriPatterns) || cp.uriPatterns.some((p) => typeof p !== "string")) {
        bad.push(`contextProviders.${id}.uriPatterns must be a string[]`);
      } else {
        for (const pat of cp.uriPatterns) {
          if (RE2_LOOKAROUND_RE.test(pat)) {
            warn(
              `contextProvider "${id}" uriPattern uses RE2-unsupported lookaround`,
              `"${pat}" uses (?= / (?! / (?<= / (?<! which Go RE2 rejects at runtime`,
            );
          }
          if (RE2_BACKREF_RE.test(pat)) {
            warn(
              `contextProvider "${id}" uriPattern uses RE2-unsupported backreference`,
              `"${pat}" uses a numeric backreference (\\1..\\9) which Go RE2 rejects at runtime`,
            );
          }
          try {
            new RegExp(stripGoRe2Flags(pat));
          } catch (err) {
            bad.push(`contextProviders.${id}.uriPatterns invalid regex "${pat}" (${err.message})`);
          }
        }
      }
    }
  }

  ok(
    "contextProviders valid",
    bad.length === 0,
    bad.join("; ") || `${Object.keys(providers).length} provider(s)`,
  );
}

export function findManifest(dir) {
  const found = [];
  for (const parts of MANIFEST_LOCATIONS) {
    const folder = join(dir, ...parts);
    if (!isDir(folder)) continue;
    const match = readdirSync(folder).find(
      (f) => f.toLowerCase() === "plugin.json" && isFile(join(folder, f)),
    );
    if (match) {
      found.push({
        manifestFile: join(folder, match),
        manifestDir: folder,
        relManifest: relative(dir, join(folder, match)),
      });
    }
  }
  if (found.length === 0) return null;
  return { ...found[0], shadowed: found.slice(1) };
}

export function lintManifest(dir, manifest, { ok, warn, info, isRootManifest = true }) {
  const dirName = basename(dir);
  const name = manifest.name;
  ok(
    "plugin name valid",
    typeof name === "string" && name.trim().length > 0,
    `name=${name} dir=${dirName}`,
  );
  if (typeof name === "string" && name.trim() && name !== dirName) {
    info(
      "name differs from directory",
      `manifest name "${name}" differs from directory "${dirName}" (allowed by agy; customization:// uses dir name)`,
    );
  }
  if (typeof name === "string" && !KEBAB_RE.test(name)) {
    warn("plugin name style", `'${name}' is not strict kebab-case (required for Marketplace)`);
  }

  if (manifest.version === undefined) {
    warn("version missing", 'add a semver "version" (required for Marketplace)');
  } else {
    ok(
      "version is semver",
      typeof manifest.version === "string" && SEMVER_RE.test(manifest.version),
      `version=${manifest.version}`,
    );
  }

  for (const key of Object.keys(manifest)) {
    if (!ALLOWED_MANIFEST_KEYS.has(key)) {
      warn(
        `unknown manifest field "${key}"`,
        `ignored by agy loader (fails \`agy plugin validate --strict\`)`,
      );
    }
  }

  if (manifest.author !== undefined) {
    const a = manifest.author;
    const validString = typeof a === "string" && a.trim().length > 0;
    const validObj =
      typeof a === "object" &&
      a !== null &&
      !Array.isArray(a) &&
      typeof a.name === "string" &&
      a.name.trim().length > 0;
    ok(
      "author valid",
      validString || validObj,
      'must be a non-empty string or {"name": "...", "url"?: "https://...", "email"?: "..."}',
    );
    if (validObj && a.url !== undefined && !isValidHttpsUrl(a.url)) {
      warn("author.url invalid", `"${a.url}" is ignored — use a valid https:// URL`);
    }
  }

  if (manifest.homepage !== undefined && !isValidHttpsUrl(manifest.homepage)) {
    warn("homepage invalid", `"${manifest.homepage}" is ignored — use a valid https:// URL`);
  }

  if (manifest.repository !== undefined) {
    const r = manifest.repository;
    const repoUrl = typeof r === "string" ? r : r && typeof r === "object" ? r.url : null;
    if (!isValidHttpsUrl(repoUrl)) {
      warn(
        "repository invalid",
        `must be a valid https:// URL string (or {"type": "git", "url": "https://..."})`,
      );
    }
  }

  const displayName = manifest.displayName ?? manifest.display_name;
  if (typeof displayName === "string" && /^antigravity\b/i.test(displayName.trim())) {
    warn(
      "displayName starts with brand prefix",
      `Marketplace guidelines discourage leading "Antigravity" in displayName ("${displayName}")`,
    );
  }

  if (manifest.category !== undefined) {
    if (typeof manifest.category !== "string" || !manifest.category.trim()) {
      warn("category invalid", "must be a non-empty string");
    }
  }

  if (manifest.disabled !== undefined && typeof manifest.disabled !== "boolean") {
    ok("disabled is boolean", false, `got ${typeof manifest.disabled}`);
  }

  const prompts = manifest.suggestedPrompts ?? manifest.suggested_prompts;
  if (prompts !== undefined) {
    if (!Array.isArray(prompts)) {
      ok("suggestedPrompts valid", false, "must be an array of strings");
    } else {
      if (prompts.length > 3) {
        warn(
          "suggestedPrompts exceeds 3",
          `has ${prompts.length} prompts; Antigravity only shows the first 3`,
        );
      }
      prompts.forEach((p, idx) => {
        if (typeof p !== "string" || !p.trim()) {
          warn("suggestedPrompts entry empty", `suggestedPrompts[${idx}] is empty and ignored`);
        }
      });
    }
  }

  if (manifest.logo === undefined) {
    info("no logo", 'add "logo": "assets/logo.svg" (.png/.svg/.jpg/.jpeg/.webp, 1:1 square)');
  } else {
    validateIconAsset(dir, manifest.logo, "logo", { warn });
  }

  if (manifest.skills !== undefined) {
    const list = Array.isArray(manifest.skills)
      ? manifest.skills
      : typeof manifest.skills === "string"
        ? [manifest.skills]
        : null;
    if (!list) {
      ok("manifest skills valid", false, "skills must be a string or string[]");
    } else {
      const missing = [];
      for (const p of list) {
        if (typeof p !== "string" || !p.trim()) {
          missing.push(String(p));
          continue;
        }
        const checked = resolveInside(dir, p);
        if (!checked.ok) {
          warn("manifest.skills path escapes plugin root", `${p} (${checked.reason})`);
        } else {
          if (hasExcludedBundleSegment(p)) {
            warn(
              "manifest.skills path inside dot-prefixed or __pycache__ dir",
              `"${p}" is excluded from Marketplace bundles (agy 1.5.28+)`,
            );
          }
          if (!existsSync(checked.path)) {
            missing.push(p);
          }
        }
      }
      ok(
        "declared skills paths exist",
        missing.length === 0,
        missing.join(", ") || list.join(", "),
      );
    }
  }

  if (manifest.extensions !== undefined) {
    if (!isPlainObject(manifest.extensions)) {
      warn("extensions invalid", "extensions must be a JSON object keyed by reverse-DNS namespace");
    } else if (manifest.extensions["com.google.antigravity"] !== undefined) {
      const agyExt = manifest.extensions["com.google.antigravity"];
      if (!isPlainObject(agyExt)) {
        warn('extensions["com.google.antigravity"] invalid', "must be a JSON object");
      } else {
        for (const k of Object.keys(agyExt)) {
          if (k !== "contextProviders") {
            warn(`unknown extension key "${k}"`, 'under extensions["com.google.antigravity"]');
          }
        }
        if (agyExt.contextProviders !== undefined) {
          lintContextProviders(dir, agyExt.contextProviders, isRootManifest, { ok, warn });
        }
      }
    }
  }
}
