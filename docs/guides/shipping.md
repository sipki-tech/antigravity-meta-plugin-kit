# Shipping plugins

English | [Русский](shipping.ru.md)

Ship clean, zero-warning Google Antigravity plugins directly from GitHub,
local directories, workspace repositories, or custom marketplaces.

## Native installation channels

Users install native Antigravity plugins directly with `agy plugin install` — no
wrapper scripts or third-party package managers are needed:

```bash
# 1. Directly from GitHub (HTTPS)
agy plugin install https://github.com/<owner>/<repo>

# 2. Local directory during development
agy plugin install ./plugins/my-plugin

# 3. Registered marketplace
agy plugin install my-plugin@my-marketplace

# 4. Workspace-scoped (vendored inside a team repo)
# Place the plugin at <project>/.agents/plugins/my-plugin/ and commit it.
```

`agy plugin install` performs an atomic swap on updates, rejects escaping
symlinks or FIFOs, and stores enablement under `~/.gemini/config/config.json`.

## Pre-flight release checklist

Run the unified pre-flight gate (offline hygiene + `meta-kit lint --strict` +
local `agy plugin validate --strict` + optional external catalog scanners):

```bash
meta-kit ship . --strict --scan --draft-prs
```

Before tagging a release, verify every item:

- [ ] `npm test` passes cleanly on Node >= 20.
- [ ] `meta-kit ship . --strict --scan` exits `0` with 0 warnings and passing
      external scanner scores (target `100/100`).
- [ ] `LICENSE`, root `README.md`, payload `README.md`, `SECURITY.md`,
      `.github/dependabot.yml`, and `package-lock.json` are committed.
- [ ] All third-party GitHub Actions in `.github/workflows/*.yml` are pinned to
      full 40-character commit SHAs with explicit `permissions: { contents: read }`.
- [ ] `plugin.json` is strict JSON (no JSONC comments or trailing commas),
      valid SemVer `version`, strict kebab-case `name`, and zero unknown keys or
      `TODO` placeholders.
- [ ] `logo` points to a real square asset (`>=128×128`, ~10% transparent
      padding, not inside a dot-prefixed directory).
- [ ] Zero `.env` files, `eval()` calls, or hardcoded secrets / token-like
      literals in `mcp_config.json`, scripts, docs, or tests.
- [ ] No intrusive global `Stop` hooks or bloated always-on rules (>150 lines)
      that penalize unrelated workspaces.
- [ ] Verified in an isolated `/tmp` workspace via `agy -p ... --add-dir`.

## External security scanners & community catalogs

`meta-kit ship` ships a curated registry (`scripts/data/catalogs.json`) of
active Antigravity / AI-plugin awesome lists and their automated gates:

- **`meta-kit ship --catalogs`** — prints all registered catalogs, required
  files, formatting rules, and scanner gates (`hashgraph-online/awesome-ai-plugins`,
  `biTQ-m/awesome-antigravity-plugins`, `MichaelZelbel/awesome-antigravity`,
  `LichAmnesia/awesome-antigravity-skills`, `delfinadap/awesome-antigravity-cli`).
- **`meta-kit ship . --scan`** — auto-detects `uvx` or `pipx` and runs pinned
  external catalog scanners (such as `plugin-scanner==3.57.0` from HOL
  `awesome-ai-plugins`, `min_score: 75`) locally **before** you push or open a PR.
- **`meta-kit ship . --draft-prs`** — reads your `plugin.json` and plugin
  components and renders format-exact Markdown lines for every matching catalog
  (read-only — never opens external PRs automatically).

Repos scaffolded by `meta-kit create` ship with Day-1 `100/100` scanner hygiene
out of the box (`LICENSE`, `SECURITY.md`, `.github/dependabot.yml`,
`package-lock.json`, SHA-pinned CI actions, and scanner-safe test fixtures).

## Antigravity Marketplace requirements

If you plan to list your plugin in a public Antigravity Marketplace:

- **`name`:** globally unique lowercase kebab-case.
- **`displayName`:** concise title without a leading `"Antigravity"` prefix.
- **`version`:** strict SemVer (`MAJOR.MINOR.PATCH`).
- **`description`:** 1–2 crisp sentences (120–160 characters).
- **`logo`:** square `.svg`/`.png`/`.webp` (`>=128×128`, ~10% padding) at a
  relative path outside dot-prefixed folders, or an `https://` URL on a Google
  domain.
- **`suggestedPrompts`:** up to **3** actionable starter prompts.
- **`homepage` & `repository`:** valid `https://` URLs.
- **Zero validator notes or warnings:** run `agy plugin validate --strict
  --json plugins/<name>` and confirm `"findings": []`.

## Publishing via `marketplace.json`

To distribute multiple plugins through a custom marketplace catalog, create a
`marketplace.json` where every `plugins[i].source` is an **`archive` object
with an `https://` URL and a 64-character hex `sha256` digest** (never a bare
string, `"git"`, or `"github"` — `agy 1.5.17` rejects all of those):

```json
{
  "name": "acme-marketplace",
  "plugins": [
    {
      "name": "my-plugin",
      "version": "1.0.0",
      "description": "One-sentence summary.",
      "source": {
        "type": "archive",
        "url": "https://github.com/acme/my-plugin/archive/refs/tags/v1.0.0.tar.gz",
        "sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
      }
    }
  ]
}
```

Validate the catalog both offline (in CI) and with `agy`:

```bash
node plugins/antigravity-meta-plugin-kit/scripts/meta-kit.mjs lint --strict marketplace.json
agy plugin validate --strict --json marketplace.json
```

## Offline CI with GitHub Actions

GitHub-hosted runners do not preinstall `agy`. Keep CI fast and authoritative
by running both `npm test` and offline `lint.mjs --strict`, while running `agy
plugin validate --strict --json` whenever `agy` is available (locally or on a
self-hosted runner):

```yaml
- uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0
  with:
    node-version: "22"
- run: npm test
- name: Offline strict lint via antigravity-meta-plugin-kit
  run: |
    git clone --depth 1 https://github.com/sipki-tech/antigravity-meta-plugin-kit /tmp/meta-kit
    node /tmp/meta-kit/plugins/antigravity-meta-plugin-kit/scripts/meta-kit.mjs lint --strict .
```

Every repository generated by `create.mjs` ships a ready-to-run
`.github/workflows/ci.yml` testing Node 20 and 22 across Ubuntu and macOS.

## Versioning and updates

- Bump `plugin.json` `version` (and `package.json` `version` if present) using
  SemVer (`MAJOR.MINOR.PATCH`), and create an annotated git tag (`v1.0.0`).
- Users update by re-running `agy plugin install https://github.com/<owner>/<repo>`
  (Antigravity replaces the plugin atomically while preserving user enablement
  and `PLUGIN_DATA`).

Next: [Testing](testing.md) · [Plugin manifest & layouts](plugin-manifest.md) · [Researching Antigravity](researching-antigravity.md)
