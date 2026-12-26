import { existsSync } from "node:fs";
import { join } from "node:path";
import { readJsonc } from "../fsutil.mjs";
import {
  PRIVILEGED_AUTH_TYPES,
  SECRET_KEY_RE,
  VALID_AUTH_DELIVERIES,
  VALID_AUTH_TYPES,
} from "./constants.mjs";
import { isValidHttpsUrl } from "./helpers.mjs";

export const ALLOWED_AUTH_PROVIDER_KEYS = new Set([
  "type",
  "domains",
  "clis",
  "oauth2",
  "ssoproxy",
  "delivery",
  "env",
  "optional",
  "basicAuthUsers",
  "additionalAllowedUnauthenticatedHTTPHosts",
  "identity",
  "setupUrl",
]);

export const ALTERNATIVE_ONLY_AUTH_KEYS = new Set(["alternativeGroup", "label"]);

const ALLOWED_OAUTH2_KEYS = new Set([
  "authorizeUrl",
  "tokenUrl",
  "clientId",
  "clientSecret",
  "scopes",
]);

const ALLOWED_IDENTITY_KEYS = new Set(["url", "jsonPath"]);
const ALLOWED_SSOPROXY_KEYS = new Set(["scopes"]);

function isPlainObject(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

export function isBareHostOrWildcard(raw) {
  if (typeof raw !== "string" || !raw) return false;
  if (!/^[\x21-\x7e]+$/.test(raw)) return false;
  if (
    raw.includes("://") ||
    raw.includes("/") ||
    raw.includes(":") ||
    raw.includes("@") ||
    raw.includes("?") ||
    raw.includes("#")
  ) {
    return false;
  }
  const wildcard = raw.startsWith("*.");
  const host = wildcard ? raw.slice(2) : raw;
  if (!host || host.includes("*") || host.startsWith(".") || host.endsWith(".")) {
    return false;
  }
  const labels = host.split(".");
  if (wildcard && labels.length < 2) return false;
  return labels.every((lbl) => /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/.test(lbl));
}

export function hostMatchesDomains(hostname, domains) {
  const host = String(hostname ?? "").toLowerCase();
  if (!host) return false;
  for (const d of domains) {
    const dl = String(d ?? "").toLowerCase();
    if (!dl) continue;
    if (dl.startsWith("*.")) {
      const suffix = dl.slice(1);
      if (host.endsWith(suffix) && host.length > suffix.length) return true;
    } else if (host === dl) {
      return true;
    }
  }
  return false;
}

export function isSafeCliName(raw) {
  return typeof raw === "string" && /^[A-Za-z0-9._-]+$/.test(raw) && raw !== "." && raw !== "..";
}

export function validateAuthProvider(
  id,
  spec,
  { bad, warn, fileLabel = "auth.json", allowAlternativeFields = false },
) {
  if (!isPlainObject(spec)) {
    bad.push(`providers.${id}: must be an object`);
    return;
  }

  for (const k of Object.keys(spec)) {
    if (ALLOWED_AUTH_PROVIDER_KEYS.has(k)) continue;
    if (ALTERNATIVE_ONLY_AUTH_KEYS.has(k)) {
      if (!allowAlternativeFields) {
        bad.push(`providers.${id}: "${k}" belongs in alternative_auth.json, not ${fileLabel}`);
      }
      continue;
    }
    bad.push(`providers.${id}: unknown field "${k}"`);
  }

  if (typeof spec.type !== "string" || !spec.type.trim()) {
    bad.push(`providers.${id}: missing "type"`);
  } else if (PRIVILEGED_AUTH_TYPES.has(spec.type)) {
    warn(
      `${fileLabel} uses privileged provider type "${spec.type}"`,
      `providers.${id}: "${spec.type}" is restricted to built-in/privileged Google SSO plugins`,
    );
  } else if (!VALID_AUTH_TYPES.has(spec.type)) {
    bad.push(
      `providers.${id}: unsupported provider type "${spec.type}" (expected ${[...VALID_AUTH_TYPES].join(" or ")})`,
    );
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
        validDomains.push(d);
      }
    }
  }

  if (spec.type === "oauth2") {
    const o = spec.oauth2;
    if (!isPlainObject(o)) {
      bad.push(`providers.${id}: type="oauth2" requires an "oauth2" object`);
    } else {
      for (const okKey of Object.keys(o)) {
        if (!ALLOWED_OAUTH2_KEYS.has(okKey)) {
          bad.push(`providers.${id}.oauth2: unknown field "${okKey}"`);
        }
      }
      if (!isValidHttpsUrl(o.authorizeUrl)) {
        bad.push(`providers.${id}.oauth2.authorizeUrl must be a valid https:// URL`);
      }
      if (!isValidHttpsUrl(o.tokenUrl)) {
        bad.push(`providers.${id}.oauth2.tokenUrl must be a valid https:// URL`);
      }
      if (typeof o.clientId !== "string" || !o.clientId.trim()) {
        bad.push(`providers.${id}.oauth2.clientId must be a non-empty string`);
      }
      if (o.clientSecret !== undefined && typeof o.clientSecret !== "string") {
        bad.push(`providers.${id}.oauth2.clientSecret must be a string`);
      }
      if (
        o.scopes !== undefined &&
        (!Array.isArray(o.scopes) || o.scopes.some((s) => typeof s !== "string" || !s.trim()))
      ) {
        bad.push(`providers.${id}.oauth2.scopes must be a string[]`);
      }
    }
  } else if (spec.oauth2 !== undefined && !isPlainObject(spec.oauth2)) {
    bad.push(`providers.${id}.oauth2 must be an object`);
  }

  if (spec.ssoproxy !== undefined) {
    if (!isPlainObject(spec.ssoproxy)) {
      bad.push(`providers.${id}.ssoproxy must be an object`);
    } else {
      for (const sk of Object.keys(spec.ssoproxy)) {
        if (!ALLOWED_SSOPROXY_KEYS.has(sk)) {
          bad.push(`providers.${id}.ssoproxy: unknown field "${sk}"`);
        }
      }
      if (
        spec.ssoproxy.scopes !== undefined &&
        (!Array.isArray(spec.ssoproxy.scopes) ||
          spec.ssoproxy.scopes.some((s) => typeof s !== "string" || !s.trim()))
      ) {
        bad.push(`providers.${id}.ssoproxy.scopes must be a string[]`);
      }
    }
  }

  if (spec.delivery !== undefined) {
    if (typeof spec.delivery !== "string" || !VALID_AUTH_DELIVERIES.has(spec.delivery)) {
      bad.push(
        `providers.${id}: unsupported delivery "${String(spec.delivery)}" (expected "" or "env")`,
      );
    }
  }

  if (spec.delivery === "env") {
    if (!isPlainObject(spec.env) || Object.keys(spec.env).length === 0) {
      bad.push(`providers.${id}: delivery="env" requires a non-empty "env" object`);
    }
  }

  if (spec.env !== undefined) {
    if (!isPlainObject(spec.env)) {
      bad.push(`providers.${id}.env must be an object`);
    } else {
      for (const [ek, ev] of Object.entries(spec.env)) {
        if (typeof ev !== "string") {
          bad.push(`providers.${id}.env.${ek}: value must be a string placeholder`);
          continue;
        }
        for (const m of ev.matchAll(/\{([^}]*)\}/g)) {
          if (!/^[A-Za-z0-9_]+$/.test(m[1])) {
            bad.push(
              `providers.${id}.env.${ek}: invalid placeholder "{${m[1]}}" (use a non-empty [A-Za-z0-9_]+ identifier)`,
            );
          }
        }
        if (
          SECRET_KEY_RE.test(ek) &&
          ev.length >= 16 &&
          !/\{[^}]+\}/.test(ev) &&
          !/^(?:TODO|YOUR_|REPLACE_|<)/i.test(ev)
        ) {
          warn(
            `${fileLabel} possible hardcoded secret in providers.${id}.env.${ek}`,
            `use a placeholder like "{api_key}" or "{access_token}" instead of a literal secret`,
          );
        }
      }
    }
  }

  if (spec.optional !== undefined) {
    if (typeof spec.optional !== "boolean") {
      bad.push(`providers.${id}.optional must be a boolean`);
    } else if (spec.optional === true && spec.type !== "api_key") {
      bad.push(
        `providers.${id}: "optional": true is only supported for type="api_key" (got "${spec.type}")`,
      );
    }
  }

  if (spec.basicAuthUsers !== undefined) {
    if (!isPlainObject(spec.basicAuthUsers)) {
      bad.push(`providers.${id}.basicAuthUsers must be an object`);
    } else {
      const domainSet = new Set(validDomains.map((d) => d.toLowerCase()));
      for (const [bk, bv] of Object.entries(spec.basicAuthUsers)) {
        if (!domainSet.has(bk.toLowerCase())) {
          bad.push(`providers.${id}.basicAuthUsers domain "${bk}" is not in "domains"`);
        }
        if (typeof bv !== "string" || !bv.trim()) {
          bad.push(`providers.${id}.basicAuthUsers["${bk}"] must be a non-empty string`);
        }
      }
    }
  }

  if (spec.setupUrl !== undefined && !isValidHttpsUrl(spec.setupUrl)) {
    bad.push(`providers.${id}.setupUrl must be a valid https:// URL`);
  }

  if (spec.clis !== undefined) {
    if (!Array.isArray(spec.clis)) {
      bad.push(`providers.${id}.clis must be a string[]`);
    } else {
      for (const c of spec.clis) {
        if (!isSafeCliName(c)) {
          bad.push(
            `providers.${id}.clis entry "${String(c)}" must be a bare binary name matching /^[A-Za-z0-9._-]+$/`,
          );
        }
      }
    }
  }

  if (spec.additionalAllowedUnauthenticatedHTTPHosts !== undefined) {
    if (!Array.isArray(spec.additionalAllowedUnauthenticatedHTTPHosts)) {
      bad.push(`providers.${id}.additionalAllowedUnauthenticatedHTTPHosts must be a string[]`);
    } else {
      for (const h of spec.additionalAllowedUnauthenticatedHTTPHosts) {
        if (!isBareHostOrWildcard(h)) {
          bad.push(
            `providers.${id}.additionalAllowedUnauthenticatedHTTPHosts entry "${String(h)}" must be a bare ASCII hostname or *.domain wildcard`,
          );
        }
      }
    }
  }

  if (spec.identity !== undefined) {
    if (!isPlainObject(spec.identity)) {
      bad.push(`providers.${id}.identity must be an object`);
    } else {
      for (const ik of Object.keys(spec.identity)) {
        if (!ALLOWED_IDENTITY_KEYS.has(ik)) {
          bad.push(`providers.${id}.identity: unknown field "${ik}"`);
        }
      }
      if (!isValidHttpsUrl(spec.identity.url)) {
        bad.push(`providers.${id}.identity.url must be a valid https:// URL`);
      } else if (validDomains.length > 0) {
        const idHost = new URL(spec.identity.url).hostname;
        if (!hostMatchesDomains(idHost, validDomains)) {
          bad.push(
            `providers.${id}.identity.url host "${idHost}" is not within the provider's domains`,
          );
        }
      }
      if (typeof spec.identity.jsonPath !== "string" || !spec.identity.jsonPath.trim()) {
        bad.push(`providers.${id}.identity.jsonPath must be a non-empty string`);
      }
    }
  }

  if (allowAlternativeFields) {
    if (
      spec.alternativeGroup !== undefined &&
      (typeof spec.alternativeGroup !== "string" || !spec.alternativeGroup.trim())
    ) {
      bad.push(`providers.${id}.alternativeGroup must be a non-empty string`);
    }
    if (spec.label !== undefined && (typeof spec.label !== "string" || !spec.label.trim())) {
      bad.push(`providers.${id}.label must be a non-empty string`);
    }
  }
}

export function lintAuth(dir, { ok, warn }) {
  const authFile = join(dir, "auth.json");
  if (!existsSync(authFile)) return;

  const parsed = readJsonc(authFile);
  ok(
    "auth.json parses (strict JSON)",
    Boolean(parsed?.strictOk),
    parsed?.strictOk
      ? authFile
      : parsed?.hasJsoncSyntax
        ? "auth.json should be strict JSON (no comments or trailing commas)"
        : parsed?.error ?? authFile,
  );
  if (!parsed?.strictOk) return;

  const doc = parsed.data;
  if (!isPlainObject(doc)) {
    ok("auth.json providers valid", false, "auth.json root must be a JSON object");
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
    ok("auth.json providers valid", false, bad.join("; "));
    return;
  }

  for (const [id, spec] of Object.entries(providers)) {
    validateAuthProvider(id, spec, {
      bad,
      warn,
      fileLabel: "auth.json",
      allowAlternativeFields: false,
    });
  }

  ok(
    "auth.json providers valid",
    bad.length === 0,
    bad.join("; ") || `${Object.keys(providers).length} provider(s)`,
  );
}
