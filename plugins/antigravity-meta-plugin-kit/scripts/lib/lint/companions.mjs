import { existsSync } from "node:fs";
import { join } from "node:path";
import { readJsonc } from "../fsutil.mjs";
import { SHA256_RE, VALID_BINARY_PLATFORMS } from "./constants.mjs";
import { isValidHttpsUrl } from "./helpers.mjs";
import {
  ALLOWED_AUTH_PROVIDER_KEYS,
  ALTERNATIVE_ONLY_AUTH_KEYS,
  hostMatchesDomains,
  isBareHostOrWildcard,
  isSafeCliName,
  validateAuthProvider,
} from "./auth.mjs";

function isPlainObject(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function readAuthProviders(dir) {
  const authFile = join(dir, "auth.json");
  if (!existsSync(authFile)) return null;
  const parsed = readJsonc(authFile);
  if (!parsed?.strictOk || !isPlainObject(parsed.data) || !isPlainObject(parsed.data.providers)) {
    return null;
  }
  return parsed.data.providers;
}

function lintAlternativeAuth(dir, authProviders, { ok, warn }) {
  const file = join(dir, "alternative_auth.json");
  if (!existsSync(file)) return;

  const parsed = readJsonc(file);
  ok(
    "alternative_auth.json parses (strict JSON)",
    Boolean(parsed?.strictOk),
    parsed?.strictOk
      ? file
      : parsed?.hasJsoncSyntax
        ? "alternative_auth.json should be strict JSON (no comments or trailing commas)"
        : parsed?.error ?? file,
  );
  if (!parsed?.strictOk) return;

  if (!existsSync(join(dir, "auth.json"))) {
    ok(
      "alternative_auth.json has companion auth.json",
      false,
      "alternative_auth.json requires auth.json next to it (otherwise the loader ignores it)",
    );
    return;
  }

  const doc = parsed.data;
  if (!isPlainObject(doc)) {
    ok("alternative_auth.json providers valid", false, "root must be a JSON object");
    return;
  }

  const bad = [];
  for (const k of Object.keys(doc)) {
    if (k !== "providers") {
      bad.push(`unknown root field "${k}" (only "providers" is allowed)`);
    }
  }

  const providers = doc.providers;
  if (!isPlainObject(providers) || Object.keys(providers).length === 0) {
    bad.push('must declare a non-empty "providers" object');
    ok("alternative_auth.json providers valid", false, bad.join("; "));
    return;
  }

  for (const [id, spec] of Object.entries(providers)) {
    if (!isPlainObject(spec)) {
      bad.push(`providers.${id}: must be an object`);
      continue;
    }

    if (authProviders && Object.prototype.hasOwnProperty.call(authProviders, id)) {
      for (const k of Object.keys(spec)) {
        if (!ALLOWED_AUTH_PROVIDER_KEYS.has(k) && !ALTERNATIVE_ONLY_AUTH_KEYS.has(k)) {
          bad.push(`providers.${id}: unknown field "${k}"`);
        } else if (!ALTERNATIVE_ONLY_AUTH_KEYS.has(k)) {
          warn(
            `alternative_auth.json redundant field "${k}" on existing provider "${id}"`,
            `auth.json already declares "${id}"; only alternativeGroup and label are read here`,
          );
        }
      }
      if (
        spec.alternativeGroup !== undefined &&
        (typeof spec.alternativeGroup !== "string" || !spec.alternativeGroup.trim())
      ) {
        bad.push(`providers.${id}.alternativeGroup must be a non-empty string`);
      }
      if (spec.label !== undefined && (typeof spec.label !== "string" || !spec.label.trim())) {
        bad.push(`providers.${id}.label must be a non-empty string`);
      }
    } else {
      validateAuthProvider(id, spec, {
        bad,
        warn,
        fileLabel: "alternative_auth.json",
        allowAlternativeFields: true,
      });
    }
  }

  ok(
    "alternative_auth.json providers valid",
    bad.length === 0,
    bad.join("; ") || `${Object.keys(providers).length} provider(s)`,
  );
}

function lintRemoteAuth(dir, authProviders, { ok, warn }) {
  const file = join(dir, "remote_auth.json");
  if (!existsSync(file)) return;

  const parsed = readJsonc(file);
  ok(
    "remote_auth.json parses (strict JSON)",
    Boolean(parsed?.strictOk),
    parsed?.strictOk
      ? file
      : parsed?.hasJsoncSyntax
        ? "remote_auth.json should be strict JSON (no comments or trailing commas)"
        : parsed?.error ?? file,
  );
  if (!parsed?.strictOk) return;

  const doc = parsed.data;
  if (!isPlainObject(doc)) {
    ok("remote_auth.json providers valid", false, "root must be a JSON object");
    return;
  }

  for (const k of Object.keys(doc)) {
    if (k !== "providers") {
      warn(
        `remote_auth.json unknown top-level key "${k}"`,
        'expected only "providers" at remote_auth.json root',
      );
    }
  }

  const providers = doc.providers;
  if (!isPlainObject(providers) || Object.keys(providers).length === 0) {
    ok("remote_auth.json providers valid", false, 'must declare a non-empty "providers" object');
    return;
  }

  const bad = [];
  for (const [id, spec] of Object.entries(providers)) {
    if (!isPlainObject(spec)) {
      bad.push(`providers.${id}: must be an object`);
      continue;
    }
    if (spec.type !== "oauth2") {
      bad.push(`providers.${id}: remote_auth.json requires type="oauth2" (got "${String(spec.type)}")`);
    }
    const o = spec.oauth2;
    if (!isPlainObject(o)) {
      bad.push(`providers.${id}: missing "oauth2" object`);
    } else {
      if (!isValidHttpsUrl(o.authorizeUrl)) {
        bad.push(`providers.${id}.oauth2.authorizeUrl must be a valid https:// URL`);
      }
      if (!isValidHttpsUrl(o.tokenUrl)) {
        bad.push(`providers.${id}.oauth2.tokenUrl must be a valid https:// URL`);
      }
      if (typeof o.clientId !== "string" || !o.clientId.trim()) {
        bad.push(`providers.${id}.oauth2.clientId must be a non-empty string`);
      }
      if (
        o.scopes !== undefined &&
        (!Array.isArray(o.scopes) || o.scopes.some((s) => typeof s !== "string" || !s.trim()))
      ) {
        bad.push(`providers.${id}.oauth2.scopes must be a string[]`);
      }
    }

    const validDomains = [];
    if (!Array.isArray(spec.domains) || spec.domains.length === 0) {
      bad.push(`providers.${id}: missing required non-empty "domains" array`);
    } else {
      for (const d of spec.domains) {
        if (!isBareHostOrWildcard(d)) {
          bad.push(
            `providers.${id}.domains entry "${String(d)}" must be a bare ASCII hostname or *.domain wildcard`,
          );
        } else {
          validDomains.push(d.toLowerCase());
        }
      }
    }

    const authSpec = authProviders?.[id];
    if (validDomains.length > 0 && isPlainObject(authSpec) && Array.isArray(authSpec.domains)) {
      const authDomains = authSpec.domains
        .filter((d) => typeof d === "string" && d.trim())
        .map((d) => d.toLowerCase());
      const authDomainSet = new Set(authDomains);
      const hasOverlap =
        authDomains.length === 0 ||
        validDomains.some((d) => authDomainSet.has(d) || hostMatchesDomains(d, authDomains)) ||
        authDomains.some((d) => hostMatchesDomains(d, validDomains));
      if (!hasOverlap) {
        bad.push(
          `providers.${id}.domains shares no domain with auth.json providers.${id}.domains`,
        );
      }
    }
  }

  ok(
    "remote_auth.json providers valid",
    bad.length === 0,
    bad.join("; ") || `${Object.keys(providers).length} provider(s)`,
  );
}

function lintBinaries(dir, { ok, warn }) {
  const file = join(dir, "binaries.json");
  if (!existsSync(file)) return;

  const parsed = readJsonc(file);
  ok(
    "binaries.json parses (strict JSON)",
    Boolean(parsed?.strictOk),
    parsed?.strictOk
      ? file
      : parsed?.hasJsoncSyntax
        ? "binaries.json should be strict JSON (no comments or trailing commas)"
        : parsed?.error ?? file,
  );
  if (!parsed?.strictOk) return;

  const doc = parsed.data;
  if (!isPlainObject(doc)) {
    ok("binaries.json entries valid", false, "root must be a JSON object");
    return;
  }

  for (const k of Object.keys(doc)) {
    if (k !== "binaries") {
      warn(
        `binaries.json unknown top-level key "${k}"`,
        'expected only "binaries" at binaries.json root',
      );
    }
  }

  const binaries = doc.binaries;
  if (!isPlainObject(binaries) || Object.keys(binaries).length === 0) {
    ok("binaries.json entries valid", false, 'must declare a non-empty "binaries" object');
    return;
  }

  const bad = [];
  for (const [cliName, platforms] of Object.entries(binaries)) {
    if (!isSafeCliName(cliName)) {
      bad.push(`binaries.${cliName}: invalid binary name (must match /^[A-Za-z0-9._-]+$/)`);
    }
    if (!isPlainObject(platforms) || Object.keys(platforms).length === 0) {
      bad.push(`binaries.${cliName}: must map at least one platform to { url, sha256 }`);
      continue;
    }
    for (const [plat, entry] of Object.entries(platforms)) {
      if (!VALID_BINARY_PLATFORMS.has(plat)) {
        warn(
          `binaries.json unknown platform "${plat}"`,
          `binaries.${cliName}.${plat}: expected one of ${[...VALID_BINARY_PLATFORMS].join(", ")}`,
        );
      }
      if (!isPlainObject(entry)) {
        bad.push(`binaries.${cliName}.${plat}: must be an object with url and sha256`);
        continue;
      }
      if (!isValidHttpsUrl(entry.url)) {
        bad.push(`binaries.${cliName}.${plat}.url must be a valid https:// URL`);
      }
      if (typeof entry.sha256 !== "string" || !SHA256_RE.test(entry.sha256)) {
        bad.push(`binaries.${cliName}.${plat}.sha256 must be a 64-character hex digest`);
      }
    }
  }

  ok(
    "binaries.json entries valid",
    bad.length === 0,
    bad.join("; ") || `${Object.keys(binaries).length} binary set(s)`,
  );
}

function lintPolicy(dir, authProviders, { ok, warn }) {
  const file = join(dir, "policy.json");
  if (!existsSync(file)) return;

  const parsed = readJsonc(file);
  ok(
    "policy.json parses (strict JSON)",
    Boolean(parsed?.strictOk),
    parsed?.strictOk
      ? file
      : parsed?.hasJsoncSyntax
        ? "policy.json should be strict JSON (no comments or trailing commas)"
        : parsed?.error ?? file,
  );
  if (!parsed?.strictOk) return;

  const doc = parsed.data;
  if (!isPlainObject(doc)) {
    ok("policy.json policies valid", false, "root must be a JSON object");
    return;
  }

  for (const k of Object.keys(doc)) {
    if (k !== "clis") {
      warn(`policy.json unknown top-level key "${k}"`, 'expected only "clis" at policy.json root');
    }
  }

  const clis = doc.clis;
  if (!isPlainObject(clis) || Object.keys(clis).length === 0) {
    ok("policy.json policies valid", false, 'must declare a non-empty "clis" object');
    return;
  }

  const bad = [];
  for (const [cliName, spec] of Object.entries(clis)) {
    if (!isSafeCliName(cliName)) {
      bad.push(`clis.${cliName}: invalid CLI name (must match /^[A-Za-z0-9._-]+$/)`);
    }
    if (!isPlainObject(spec)) {
      bad.push(`clis.${cliName}: must be an object`);
      continue;
    }
    if (!Number.isInteger(spec.version) || spec.version <= 0) {
      bad.push(`clis.${cliName}.version must be a positive integer`);
    }
    if (!Array.isArray(spec.rules) || spec.rules.length === 0) {
      bad.push(`clis.${cliName}.rules must be a non-empty array`);
    } else {
      spec.rules.forEach((rule, idx) => {
        if (!isPlainObject(rule)) {
          bad.push(`clis.${cliName}.rules[${idx}] must be an object`);
          return;
        }
        if (
          !Array.isArray(rule.match) ||
          rule.match.length === 0 ||
          rule.match.some((m) => typeof m !== "string" || !m.trim())
        ) {
          bad.push(`clis.${cliName}.rules[${idx}].match must be a non-empty string[]`);
        }
        if (typeof rule.action !== "string" || !rule.action.trim()) {
          bad.push(`clis.${cliName}.rules[${idx}].action must be a non-empty string`);
        }
      });
    }
    if (spec.lookup !== undefined) {
      if (!isPlainObject(spec.lookup)) {
        bad.push(`clis.${cliName}.lookup must be an object`);
      } else {
        if (
          !Array.isArray(spec.lookup.args) ||
          !spec.lookup.args.every((a) => typeof a === "string") ||
          !spec.lookup.args.some((a) => a.includes("{id}"))
        ) {
          bad.push(`clis.${cliName}.lookup.args must be a string[] containing "{id}"`);
        }
        if (typeof spec.lookup.name !== "string" || !spec.lookup.name.trim()) {
          bad.push(`clis.${cliName}.lookup.name must be a non-empty string`);
        }
      }
    }
  }

  if (authProviders) {
    const policyCliSet = new Set(Object.keys(clis));
    for (const [provId, provSpec] of Object.entries(authProviders)) {
      if (!isPlainObject(provSpec) || !Array.isArray(provSpec.clis)) continue;
      for (const cliName of provSpec.clis) {
        if (typeof cliName === "string" && cliName && !policyCliSet.has(cliName)) {
          warn(
            `policy.json missing CLI "${cliName}" declared in auth.json`,
            `auth.json providers.${provId}.clis references "${cliName}" which is absent from policy.json.clis`,
          );
        }
      }
    }
  }

  ok(
    "policy.json policies valid",
    bad.length === 0,
    bad.join("; ") || `${Object.keys(clis).length} CLI policy(ies)`,
  );
}

export function lintCompanions(dir, { ok, warn }) {
  const authProviders = readAuthProviders(dir);
  lintAlternativeAuth(dir, authProviders, { ok, warn });
  lintRemoteAuth(dir, authProviders, { ok, warn });
  lintBinaries(dir, { ok, warn });
  lintPolicy(dir, authProviders, { ok, warn });
}
