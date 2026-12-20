---
name: meta-ship
description: >-
  Release and distribute a Google Antigravity plugin via agy plugin install,
  Antigravity Marketplace pre-flight, offline + external security scanners
  (HOL plugin-scanner), SemVer releases, and curated awesome-list catalog PRs.
  Use when the user says "meta-ship", prepares a release or CI workflow, asks
  which awesome lists / catalogs to submit to, or wants pre-flight security
  scanning before publishing. Don't use for initial scaffolding or hook design.
---

# meta-ship — release & distribute native Google Antigravity plugins

## Goal

Ship a plugin natively through `agy plugin install`, Antigravity Marketplace,
and curated community catalogs (`awesome-ai-plugins`, `awesome-antigravity-plugins`,
`awesome-antigravity`, and specialized lists) with **100/100** security scanner
scores, green CI gates, and zero manual format guesswork.

## Bundled tools

Run `meta-kit ship` from this kit's install directory (`$KIT` =
`~/.gemini/config/plugins/antigravity-meta-plugin-kit` for global install, or
`<project>/.agents/plugins/antigravity-meta-plugin-kit` if vendored).
The curated catalog & scanner registry lives in `$KIT/scripts/data/catalogs.json`.

## Instructions

1. **Run the unified pre-flight + scanner gate FIRST (before tagging or opening PRs):**
   ```bash
   node "$KIT/scripts/meta-kit.mjs" ship . --strict --scan --draft-prs --json
   ```
   This single command verifies:
   - `meta-kit lint --strict` and `agy plugin validate --strict --json` (`findings: []`).
   - Supply-chain & operational security hygiene required by external catalog scanners:
     - `LICENSE`, root `README.md`, payload `README.md`, and `SECURITY.md` (with private advisory URL).
     - `.github/dependabot.yml` monitoring `github-actions` and `npm`.
     - Dependency lockfile (`package-lock.json` / `pnpm-lock.yaml` / `yarn.lock`) alongside `package.json`.
     - All third-party `uses:` in `.github/workflows/*.yml` pinned to full **40-character commit SHAs** (never mutable `@v4`), no `permissions: write-all`, no untrusted `pull_request_target` head checkout.
     - Zero `.env` files, zero `eval()`/`new Function()`, zero hardcoded secrets or scanner-tripwire literals (including JSON `"KEY": "value"`) in source, docs, or test fixtures.
     - Marketplace metadata in `plugin.json` (`displayName` without leading `"Antigravity"`, `logo`, `description`, `homepage`/`repository`, `suggestedPrompts` 1–3) and zero unreplaced `TODO` placeholders across `plugin.json`, `LICENSE`, root & payload `README.md`, `SECURITY.md`, `rules/`, `agents/`, `sidecars/`, and `skills/`.
   - **External catalog scanners (`--scan`):** auto-runs `plugin-scanner==3.57.0` via `uvx` or `pipx` (`min_score: 75`) and reports exact score + findings locally before you ever push a PR.
   - Fix **every** failing check or scanner finding locally before tagging or submitting anywhere.

2. **Pre-release gates & GitHub release (in order):**
   1. `npm test` — green locally.
   2. `node "$KIT/scripts/meta-kit.mjs" ship . --strict --scan` — ready (`100/100` target on external scanners).
   3. Fresh install round-trip: `agy plugin install plugins/<name>` -> `agy plugin list` -> quick isolated `agy -p` smoke -> `agy plugin uninstall <name>`.
   4. Update `CHANGELOG.md` (Keep a Changelog) and keep EN/RU docs in sync if bilingual.
   5. Push `main`, confirm GitHub Actions CI is green (ubuntu + macOS × Node 20/22), then push annotated SemVer tag (`vX.Y.Z`) and create GitHub Release.

3. **Native GitHub & Marketplace distribution:**
   - Users install directly with:
     `agy plugin install https://github.com/<owner>/<repo>`
   - Update = re-run `agy plugin install <url>` (atomic swap).
   - Per-project scoping = vendor under `<project>/.agents/plugins/<name>/` and commit it.
   - Custom `marketplace.json` catalogs: validate with **both** `meta-kit lint --strict marketplace.json` and `agy plugin validate --strict marketplace.json` (`plugins[i].source` must be `{"type": "archive", "url": "https://...", "sha256": "<64-hex>"}`).

4. **Curated awesome-list & catalog submissions (interactive, never spammy):**
   - Inspect available catalogs anytime via:
     `node "$KIT/scripts/meta-kit.mjs" ship --catalogs`
   - Generate ready-to-paste, format-exact entries for the current plugin via:
     `node "$KIT/scripts/meta-kit.mjs" ship . --draft-prs`
   - **Always ask the user** (via `ask_question` or direct confirmation) which target catalogs to submit to, showing the exact draft lines and target files **before** forking or calling `gh pr create`.
   - Respect each catalog's exact conventions from `catalogs.json`:
     - **`hashgraph-online/awesome-ai-plugins`**: alphabetical entry in `README.md`; gated by HOL Plugin Scanner (`>= 75/100`). If fixes are pushed to the plugin's `main` later, push an empty commit (`git commit --allow-empty -m "chore: rescan plugin"`) to the PR branch to trigger re-scan.
     - **`biTQ-m/awesome-antigravity-plugins`**: update **both** `README.md` (English) and `README_CN.md` (Simplified Chinese) in the matching category section, bold link + em-dash + backtick component tags.
     - **`MichaelZelbel/awesome-antigravity`**: `owner/repo` link text + surface badges `` (`CLI` `IDE`) `` in the matching category section.
     - **`LichAmnesia/awesome-antigravity-skills`** (when plugin ships reusable skills) and **`delfinadap/awesome-antigravity-cli`** (when plugin targets `agy` CLI).
   - Always check the upstream `README.md` first to avoid duplicate entries, keep one clean branch per upstream repo, and verify any automated PR checks turn green after opening.

## Definition of Done

- `npm test` and `meta-kit ship . --strict --scan` pass cleanly with 0 warnings and passing external scanner scores (`>= 75/100`, target `100/100`).
- Clean `agy plugin install` -> `agy plugin list` -> `agy plugin uninstall` round-trip verified.
- CI green before tagging; catalog PRs opened only for user-approved targets with format-exact entries and passing PR checks.

## Constraints

- Never open external PRs or push to GitHub without explicit user confirmation.
- Never commit `installed_version.json`, `.env` files, or escaping symlinks (rejected by `agy plugin install`).
- Never bundle a custom Node installer — Antigravity CLI handles installation.

## Rationalizations

- "CI passed so `agy plugin validate` must be fine" -> GitHub Actions runners usually lack `agy`; run `meta-kit ship --strict --skip-agy` in CI AND full `meta-kit ship --strict --scan` locally before tagging.
- "My repo has zero npm dependencies, so I don't need `package-lock.json`" -> external catalog scanners (`DEPENDENCY_LOCKFILE_MISSING`) still penalize `package.json` without a lockfile; commit a zero-dep `package-lock.json` via `npm install --package-lock-only`.
- "It's just a fake token in a unit test" -> static scanners flag literal key/token
  string assignments even inside `test/` and `SKILL.md`; construct synthetic test
  fixtures dynamically.
- "I'll submit to awesome lists now and fix scanner findings later" -> running `meta-kit ship --strict --scan` locally takes 3 seconds and avoids red PR comments and manual rescans.
