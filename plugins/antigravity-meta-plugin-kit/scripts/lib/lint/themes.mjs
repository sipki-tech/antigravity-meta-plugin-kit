// Native plugin themes validation (`themes/*.json`, agy 1.6.0+).
import { readdirSync, statSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { readJsonc } from "../fsutil.mjs";
import {
  MAX_THEME_BYTES,
  MAX_THEMES_PER_PLUGIN,
  MAX_WALLPAPER_RASTER_BYTES,
  MAX_WALLPAPER_SVG_BYTES,
} from "./constants.mjs";
import { hasExcludedBundleSegment, isDir, isFile, resolveInside } from "./helpers.mjs";

const ALLOWED_THEME_KEYS = new Set([
  "$schema",
  "id",
  "label",
  "mode",
  "seeds",
  "syntax",
  "wallpapers",
]);

const RESERVED_THEME_LABELS = new Set([
  "default",
  "catppuccin",
  "everforest",
  "gruvbox material",
  "default light",
  "legacy light",
  "one light",
  "solarized light",
  "default dark",
  "legacy dark",
  "dracula",
  "monokai",
  "nord",
  "one dark pro",
  "solarized dark",
  "tokyo night",
  "vesper",
]);

const CORE_OPAQUE_SEED_KEYS = new Set([
  "background",
  "foreground",
  "primary",
  "primaryForeground",
  "codeForeground",
]);

const EXTRA_SEED_KEYS = new Set([
  "sidebar",
  "card",
  "homeGlow",
  "border",
  "cardBorder",
  "link",
  "success",
  "warning",
  "error",
  "sidebarStrong",
  "cardStrong",
  "borderStrong",
  "cardBorderStrong",
]);

const ALLOWED_SYNTAX_KEYS = new Set([
  "comment",
  "punctuation",
  "property",
  "deleted",
  "inserted",
  "tag",
  "constant",
  "number",
  "string",
  "attrName",
  "builtin",
  "operator",
  "variable",
  "attrValue",
  "keyword",
  "function",
  "className",
  "regex",
]);

const ALLOWED_WALLPAPER_SURFACES = new Set(["home", "chat", "chatColumn"]);
const ALLOWED_WALLPAPER_EXTS = new Set([".svg", ".webp", ".png", ".jpg", ".jpeg"]);
const ALLOWED_WALLPAPER_RENDERING = new Set(["auto", "pixelated"]);

const HEX_OPAQUE_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const HEX_ALPHA_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

export function lintThemes(dir, { ok, warn }) {
  const themesDir = join(dir, "themes");
  if (!isDir(themesDir)) return;

  const entries = readdirSync(themesDir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  const jsonFiles = [];

  for (const entry of entries) {
    if (entry.name === ".DS_Store") continue;
    const full = join(themesDir, entry.name);
    const rel = relative(dir, full);
    if (hasExcludedBundleSegment(rel)) {
      warn(
        "theme path inside dot-prefixed or __pycache__ entry",
        `${rel} is excluded from Marketplace bundles (agy 1.5.28+)`,
      );
      continue;
    }
    if (isDir(full)) {
      warn(
        "nested folder in themes/",
        `${rel}: never loaded — themes are read only from flat themes/*.json, not subdirectories`,
      );
      continue;
    }
    if (!isFile(full)) continue;
    if (!entry.name.toLowerCase().endsWith(".json")) {
      warn("non-json file in themes/", `${rel}: never loaded — theme files must end in .json`);
      continue;
    }
    const checked = resolveInside(dir, rel);
    if (!checked.ok) {
      warn("theme path escapes plugin root", `${rel} (${checked.reason})`);
      continue;
    }
    jsonFiles.push({ file: full, rel, stem: entry.name.slice(0, -5) });
  }

  if (jsonFiles.length === 0) return;

  if (jsonFiles.length > MAX_THEMES_PER_PLUGIN) {
    warn(
      "themes count exceeds 32",
      `found ${jsonFiles.length} theme files — Antigravity loads at most ${MAX_THEMES_PER_PLUGIN} sorted by id`,
    );
  }

  const bad = [];
  const seenIds = new Map();

  for (const { file, rel, stem } of jsonFiles) {
    let size = 0;
    try {
      size = statSync(file).size;
    } catch {
      bad.push(`${rel}: unreadable theme file`);
      continue;
    }
    if (size > MAX_THEME_BYTES) {
      bad.push(`${rel}: ${size} B exceeds ${MAX_THEME_BYTES}-byte limit (loader skips theme)`);
      continue;
    }

    const parsed = readJsonc(file);
    if (!parsed?.ok || !parsed.data || typeof parsed.data !== "object" || Array.isArray(parsed.data)) {
      bad.push(`${rel}: ${parsed?.error ?? "theme must be a JSON object"}`);
      continue;
    }

    const theme = parsed.data;
    for (const k of Object.keys(theme)) {
      if (!ALLOWED_THEME_KEYS.has(k)) {
        warn(`theme unknown field "${k}"`, `${rel}: ignored by agy 1.6.0+ loader`);
      }
    }

    let id = stem;
    if (theme.id !== undefined) {
      if (typeof theme.id !== "string" || !theme.id.trim()) {
        bad.push(`${rel}: id must be a non-empty string`);
      } else {
        id = theme.id.trim();
      }
    }
    if (seenIds.has(id)) {
      warn("duplicate theme id", `${rel} duplicates id "${id}" from ${seenIds.get(id)}`);
    } else {
      seenIds.set(id, rel);
    }

    const label = typeof theme.label === "string" && theme.label.trim() ? theme.label.trim() : id;
    if (theme.label !== undefined && (typeof theme.label !== "string" || !theme.label.trim())) {
      warn("theme label invalid", `${rel}: label must be a non-empty string`);
    } else if (RESERVED_THEME_LABELS.has(label.toLowerCase())) {
      warn("theme label collides with built-in", `${rel}: reserved label "${label}" is ignored by loader`);
    }

    if (theme.mode !== undefined) {
      if (typeof theme.mode !== "string" || !["light", "dark"].includes(theme.mode.toLowerCase())) {
        warn("theme mode invalid", `${rel}: mode "${theme.mode}" must be "light" or "dark"`);
      }
    }

    if (theme.seeds !== undefined) {
      if (!theme.seeds || typeof theme.seeds !== "object" || Array.isArray(theme.seeds)) {
        warn("theme seeds invalid", `${rel}: seeds must be an object`);
      } else {
        for (const [k, v] of Object.entries(theme.seeds)) {
          if (CORE_OPAQUE_SEED_KEYS.has(k)) {
            if (typeof v !== "string" || !HEX_OPAQUE_RE.test(v)) {
              warn("theme seed color invalid", `${rel}: seeds.${k} must be opaque #rgb or #rrggbb (got "${v}")`);
            }
          } else if (EXTRA_SEED_KEYS.has(k)) {
            if (typeof v !== "string" || !HEX_ALPHA_RE.test(v)) {
              warn("theme seed color invalid", `${rel}: seeds.${k} must be #rgb, #rrggbb, or #rrggbbaa (got "${v}")`);
            }
          } else {
            warn(`theme unknown seed "${k}"`, `${rel}: ignored by Antigravity`);
          }
        }
      }
    }

    if (theme.syntax !== undefined) {
      if (!theme.syntax || typeof theme.syntax !== "object" || Array.isArray(theme.syntax)) {
        warn("theme syntax invalid", `${rel}: syntax must be an object`);
      } else {
        for (const [k, v] of Object.entries(theme.syntax)) {
          if (!ALLOWED_SYNTAX_KEYS.has(k)) {
            warn(`theme unknown syntax token "${k}"`, `${rel}: ignored by Antigravity`);
          } else if (typeof v !== "string" || !HEX_ALPHA_RE.test(v)) {
            warn("theme syntax color invalid", `${rel}: syntax.${k} must be hex color (got "${v}")`);
          }
        }
      }
    }

    if (theme.wallpapers !== undefined) {
      if (!theme.wallpapers || typeof theme.wallpapers !== "object" || Array.isArray(theme.wallpapers)) {
        warn("theme wallpapers invalid", `${rel}: wallpapers must be an object`);
      } else {
        for (const [surface, cfg] of Object.entries(theme.wallpapers)) {
          if (!ALLOWED_WALLPAPER_SURFACES.has(surface)) {
            warn(`theme unknown wallpaper surface "${surface}"`, `${rel}: expected home, chat, or chatColumn`);
            continue;
          }
          if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) {
            warn("theme wallpaper entry invalid", `${rel}: wallpapers.${surface} must be an object`);
            continue;
          }
          if (typeof cfg.src !== "string" || !cfg.src.trim()) {
            warn("theme wallpaper missing src", `${rel}: wallpapers.${surface}.src must be a relative path`);
          } else {
            const src = cfg.src.trim();
            const ext = extname(src).toLowerCase();
            const checked = resolveInside(dir, src);
            if (src.includes("\\") || !checked.ok) {
              warn("theme wallpaper path invalid", `${rel}: wallpapers.${surface}.src "${src}" escapes plugin root or uses backslashes`);
            } else if (hasExcludedBundleSegment(src)) {
              warn("theme wallpaper inside excluded dir", `${rel}: "${src}" is dropped from Marketplace bundles`);
            } else if (!ALLOWED_WALLPAPER_EXTS.has(ext)) {
              warn("theme wallpaper extension unsupported", `${rel}: "${src}" — use .svg, .webp, .png, .jpg, or .jpeg`);
            } else if (!isFile(checked.path)) {
              warn("theme wallpaper missing", `${rel}: "${src}" does not exist`);
            } else {
              const wpSize = statSync(checked.path).size;
              const limit = ext === ".svg" ? MAX_WALLPAPER_SVG_BYTES : MAX_WALLPAPER_RASTER_BYTES;
              if (wpSize > limit) {
                warn("theme wallpaper oversized", `${rel}: "${src}" (${wpSize} B > ${limit} B)`);
              }
            }
          }
          if (cfg.rendering !== undefined && !ALLOWED_WALLPAPER_RENDERING.has(cfg.rendering)) {
            warn("theme wallpaper rendering invalid", `${rel}: wallpapers.${surface}.rendering must be "auto" or "pixelated"`);
          }
          if (cfg.opacity !== undefined && (typeof cfg.opacity !== "number" || cfg.opacity <= 0 || cfg.opacity > 1)) {
            warn("theme wallpaper opacity invalid", `${rel}: wallpapers.${surface}.opacity must be 0 < opacity <= 1`);
          }
        }
      }
    }
  }

  ok("themes valid", bad.length === 0, bad.join("; ") || `${jsonFiles.length} theme(s)`);
}
