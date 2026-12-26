# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow
[SemVer](https://semver.org/).

## [0.9.0] — 2026-12-26

Full offline **`agy 1.6.4`** contract coverage: strict `auth.json` parity plus
Google Workspace companion-manifest linting (`alternative_auth.json`,
`remote_auth.json`, `binaries.json`, `policy.json`), root-only
`extensions["com.google.antigravity"].contextProviders` validation, rule
`@[label](path)` include expansion, upgraded `doctor` skills catalog /
visibility / cross-source overlap diagnostics, and 13 importable fast drift
probes with unit test coverage.

### Added

- **Companion manifest linter (`scripts/lib/lint/companions.mjs`, `lint.mjs`):**
  offline strict-JSON validation for `alternative_auth.json` (requires sibling
  `auth.json`, allows `alternativeGroup` + `label`, warns on redundant fields
  for providers already declared in `auth.json`), `remote_auth.json` (OAuth2
  URLs, `clientId`, bare-host `domains`, and shared-domain cross-check with
  `auth.json`), `binaries.json` (safe bare CLI names, `VALID_BINARY_PLATFORMS`,
  `https://` URLs, 64-hex SHA-256), and `policy.json` (`clis.<cli>` positive
  integer `version`, `rules[].{match,action}`, `lookup.{args,name}` with
  `"{id}"`, and missing-CLI cross-check against `auth.json`). Verified with
  zero findings on official Google Workspace plugins (`gdrive`, `gmail`,
  `gcalendar`).
- **`contextProviders` linter (`scripts/lib/lint/manifest.mjs`,
  `constants.mjs`):** validates `manifest.extensions` (allowing third-party
  namespaces) and `extensions["com.google.antigravity"].contextProviders` —
  warns when declared outside root `plugin.json`, enforces `label`, unique
  `trigger`, non-empty `command` (`${PLUGIN_ROOT}` / `${PLUGIN_DATA}` only;
  containment, dot/`__pycache__`, and target existence checks for local
  commands), `iconUri`, `debounceMs >= 0`, `persistent`, `disabled`, `options`
  (`"multi-word"`), and compilable `uriPatterns` regexes.
- **Rule `@[label](path)` include expansion (`scripts/lib/lint/rules.mjs`):**
  expands local file includes relative to each rule file (with `resolveInside`
  containment and cycle guards) before checking the 20 KB warning and 24 KB
  truncation caps.
- **`doctor` skills catalog, visibility & overlap diagnostics
  (`scripts/lib/doctor.mjs`, `scripts/doctor.mjs`):**
  - Exports `DEFAULT_CUSTOMIZATION_BUDGET_TOKENS` (`20000`) and
    `WARN_SKILLS_CATALOG_TOKENS` (`8000`) and adds `skillsCatalog` metrics
    (`totalCount`, `activeCount`, `slashOnlyCount`, `shadowedCount`,
    `descriptionBytes`, `totalBytes`, `estimatedTokens`, `topConsumers`) plus a
    `skills catalog budget:` CLI summary line.
  - Emits `skills-budget` warnings (`>8,000` tokens) and errors (`>20,000`
    tokens) naming the top 3 token-heavy sources.
  - Emits `skills-visibility` warnings when a source hides `>=5` and `>=50%`
    (or `>=10`) of its skills behind `disable-model-invocation: true`.
  - Emits `skill-overlap` warnings across **different** sources sharing
    normalized domain stems (stripping `claude`/`agy`/`antigravity`/`plugin`/`skill`
    and normalizing `a11y` <-> `accessibility`) or identical quoted trigger
    phrases (`>=6` chars).
- **13th fast drift probe & probe unit tests (`scripts/probe.mjs`,
  `test/probe.test.mjs`):** exported `agyValidate`, `runFastProbes`,
  `detectLiveModel`, `runLiveProbes`, and `main` with symlink-safe direct-CLI
  execution guard; added `context_providers_validate` probe and new
  `test/probe.test.mjs` suite.

### Changed

- **Strict `agy 1.6.4` `auth.json` parity (`scripts/lib/lint/auth.mjs`,
  `constants.mjs`):** matches `(*pluginValidator).checkAuth` — rejects unknown
  fields at root/`provider`/`oauth2`/`identity` (including `alternativeGroup`
  and `label` in `auth.json`), rejects `type: "bearer"`/`"basic"` and
  `delivery: "header"`/`"file"`, warns on privileged `type: "ssoproxy"`, makes
  `oauth2.scopes` and desktop `oauth2.clientSecret` optional without false
  secret warnings, restricts `"optional": true` to `api_key`, validates
  `basicAuthUsers`, `setupUrl`, `identity.url` domain containment, bare-host
  `domains` and `additionalAllowedUnauthenticatedHTTPHosts`, safe `clis` names,
  and valid `{identifier}` placeholders in `env`.
- **Updated probe #9 (`scripts/probe.mjs`):** renamed to
  `auth_json_validates_and_companion_blind_spot` to assert both native `agy
  1.6.4` rejection of invalid `auth.json` and the remaining blind spots
  (`remote_auth.json` and literal `api_key` `env` secrets).
- **Docs, skills, rule & auditor (`docs/internals.md`, `README.md`,
  `docs/guides/*`, `skills/meta-{mcp,agents,hooks,rules,skills}/SKILL.md`,
  `rules/plugin-authoring.md`, `agents/meta-payload-auditor.md`):** calibrated
  to `agy 1.5.17–1.6.4` (`auth.json` + companion manifests, `contextProviders`,
  `evictionPriority`, local subagent nesting depth `5`, `1.6.2` picker Gemini
  models vs tier-only `agents/*.md`, `1.6.1+` global skill symlinks).

### Fixed

- **3+-way skill collision tracking (`scripts/lib/doctor.mjs`):** workspace
  skills now cleanly shadow all lower-priority duplicates (`shadowedByWorkspace`)
  while 3+-way global collisions report all co-loaded sources accurately and
  count every co-loaded copy toward the `<skills>` catalog budget.

## [0.8.0] — 2026-12-20

Full offline `agy 1.5.25–1.6.1` contract coverage (64-char MCP prefix & charset
limits, dot/`__pycache__` Marketplace drop warnings, native `themes/*.json`
linting), hardened `meta-kit ship` secret and `TODO` scanning, updated `io.mjs`
and `--with-cli` templates, and upgraded `doctor` / `probe` diagnostics.

### Added

- **Native themes linter (`scripts/lib/lint/themes.mjs`, `constants.mjs`,
  `lint.mjs`):** offline validation for `themes/*.json` (`agy 1.6.0+`) covering
  flat layout, 32-theme and 64 KiB caps, reserved built-in labels, `seeds` /
  `syntax` hex formats, `wallpapers.{home,chat,chatColumn}` size/extension/path
  rules, and `COMPONENT_NAMES` inclusion (`themes/` inside `.antigravity-plugin/`).
- **MCP tool-name prefix & charset lint (`scripts/lib/lint/mcp.mjs`):** passes
  `manifest.name` into `lintMcp` and checks `mcp_<plugin>_<server>_` on every
  server (including `disabled: true`): `<= 32` chars OK, `33–63` warns (fails
  `--strict`), `>= 64` or characters outside `[A-Za-z0-9_-]` fails (`agy 1.5.25+`).
- **Dot-prefixed & `__pycache__` Marketplace bundle warnings (`helpers.mjs`,
  `manifest.mjs`, `skills.mjs`, `rules.mjs`, `agents.mjs`, `hooks.mjs`,
  `sidecars.mjs`, `themes.mjs`):** catches paths silently excluded from
  Marketplace bundles (`agy 1.5.28+`).
- **`io.mjs` `agy 1.5.21–1.6.0` helpers (`scripts/templates/.../io.mjs`):** added
  `overwriteResultResponse(text)`, `rootConversationIdOf(input)`, and
  `toolResultOf(input)`.
- **`--with-cli` executable shim (`skills/__name__-cli/scripts/__name__` +
  `scaffold.mjs`):** matches Google Workspace plugins by registering
  `$ANTIGRAVITY_APP_DATA_DIR/bin/<name>` so bare `<name>` receives `auth.json`
  Credential Proxy injection (`"clis": ["<name>"]`).
- **`doctor.mjs` `.jj` roots, JSON registries & `0600` advisory:** walks up to
  Jujutsu `.jj` roots alongside `.git`, resolves `{plugins,skills,rules,agents}.json`
  registries (`entries`, recursive `inherits`, `include_only`, `exclude`, `~/`,
  workspace escape warnings), distinguishes global `co-loaded` skill collisions
  from workspace shadowing, and notes non-`0600` installed `mcp_config.json`
  files containing `headers`/`env`.
- **3 new fast drift probes (`scripts/probe.mjs`, `9 -> 12`):**
  `mcp_tool_name_prefix_limits`, `dot_and_pycache_marketplace_drop_warn`, and
  `themes_validate`.

### Fixed

- **`meta-kit ship` credential & `TODO` scanning (`scripts/lib/ship.mjs`):**
  fixed JSON quoted-key false negative (`{"MY_API_KEY": "..."}`) and template
  placeholder false positive (`"${MY_API_KEY}"`, `"{api_key}"`); expanded `TODO`
  scanning to root `LICENSE` and payload `README.md`, `rules/*.md`,
  `agents/*.md`, `sidecars/*/sidecar.json`, and `skills/*/SKILL.md`.
- **`lintHooks` crash & JSON-form trap (`scripts/lib/lint/hooks.mjs`):**
  guarded non-string `matcher` values against `TypeError: matcher.split is not
  a function` and matched quoted `{"toolCall": ...}` in `injectSteps`.
- **`manifest.mjs` `name !== dirName` parity:** relaxed directory-vs-manifest
  name mismatch from hard `FAIL` to informational `note` to match `agy plugin
  validate --strict` while keeping `plugin name valid` enforced.
- **Agents, skills, & EN/RU docs:** updated `meta-hook-smith.md`,
  `meta-payload-auditor.md`, `plugin-authoring.md`, `meta-{hooks,mcp,doctor,ship}`,
  `README(.ru).md`, `docs/internals.md`, and all affected `docs/guides/*(.ru).md`
  pairs in strict EN/RU lockstep (pinned `actions/setup-node` SHA, replaced
  retired `gemini-3.8-flash-low`, updated `9` common hook fields & `PostToolUse`
  `result`, removed hardcoded `v0.6.0`).

## [0.7.1] — 2026-12-18

Calibrated to **Google Antigravity `agy 1.6.0`** via live isolated `agy -p`
probes, refreshed scaffold CI action pins, and fixed trigger/auth linter edge
cases.

### Changed

- **`meta-kit probe --live` (`scripts/probe.mjs`):**
  - Replaced retired default model `gemini-3.8-flash-low` with live model
    auto-discovery via `agy models` (with `gemini-4-carbon-low` fallback) so
    model catalog rotations no longer break live probes.
  - Updated `live_prompt_hook_runtime_status` to test an explicit DENY prompt
    and detect both `1.5.17` runtime errors and `1.5.25+ / 1.6.0` silent
    fail-open behavior (still unsupported).
  - Updated `live_subagent_model_tiers` to recognize `gemini-helium-tiered-xhigh`
    alongside Hydrogen/Pro tiers (`agy 1.6.0` maps `model: pro` to Helium xhigh).
- **Linter (`scripts/lib/lint/helpers.mjs`, `auth.mjs`, `hooks.mjs`):**
  - Fixed `hasTrigger()` false negatives on canonical routing clauses (`use
    whenever`, `use before`, `should be used when`, `triggers on`) without
    weakening detection of triggerless descriptions.
  - Added `string[]` validation for `additionalAllowedUnauthenticatedHTTPHosts`
    in `auth.json` providers (added in `agy 1.5.29`).
  - Clarified `type: "prompt"` hook failure diagnostic for `1.5.25+` silent
    fail-open behavior.
- **Scaffold template CI (`scripts/templates/plugin/.github/workflows/ci.yml`):**
  updated pinned 40-char SHAs to `actions/checkout` `v7.0.1` and
  `actions/setup-node` `v7.2.0` to match Dependabot updates.
- **Docs & skills (`docs/internals.md`, `docs/guides/{hooks,agents,mcp,rules-workflows}(.ru).md`,
  `README(.ru).md`, `skills/meta-{hooks,agents}/SKILL.md`):** documented verified
  `agy 1.5.19 – 1.6.0` changes in strict EN/RU lockstep (`PostToolUse`
  `overwriteResult`, `rootConversationId`, native `PreToolUse` fail-open & `{}`
  default `"allow"`, `Stop.continuationActive` fix in `1.6.0`, `model: pro` ->
  `gemini-helium-tiered-xhigh`, non-interactive subagent default, `auth.json`
  `additionalAllowedUnauthenticatedHTTPHosts` & HTTPS OAuth2, `mcp_config.json`
  `0600` & 64-char prefix limit, workspace `@[label](path)` escape blocking, and
  built-in skills excluded from the 20k budget).

### Backlog

- Offline linter check for the 64-character `mcp_<plugin>_<server>_` tool-name
  prefix limit (`agy 1.5.25+`).
- Offline warning for dot-prefixed (`.`) and `__pycache__` component/hook paths
  dropped from Marketplace bundles (`agy 1.5.28+`).
- `overwriteResultResponse(text)` helper in `io.mjs` for `PostToolUse` redaction
  (`agy 1.5.21+`).
- Native `themes` component linting (`agy 1.6.0+`).

## [0.7.0] — 2026-11-28

Catalog-ready shipping, supply-chain security pre-flight, and Day-1 `100/100`
scaffold hygiene.

### Added

- **New unified CLI command `meta-kit ship` (`scripts/ship.mjs`, `scripts/lib/ship.mjs`)**:
  - Offline zero-dependency release & supply-chain hygiene pre-flight: runs
    `meta-kit lint --strict`, checks `LICENSE`, `README.md`, `SECURITY.md`,
    `.github/dependabot.yml` (`github-actions` + `npm`), dependency lockfiles,
    40-char commit SHA pinning for third-party GitHub Actions, absence of
    `permissions: write-all` / unsafe `pull_request_target` checkouts, absence
    of `.env` files, `eval()`/`new Function()`, hardcoded secrets / external
    scanner tripwire literals, Marketplace metadata completeness, and optional
    local `agy plugin validate --strict --json`.
  - **External catalog scanner runner (`--scan`)**: auto-detects `uvx` or
    `pipx` and runs pinned external catalog scanners (`plugin-scanner==3.57.0`
    from HOL `awesome-ai-plugins`, `min_score: 75`) locally before pushing or
    opening PRs.
  - **Curated catalog registry (`scripts/data/catalogs.json`) & PR draft
    generator (`--catalogs`, `--draft-prs`)**: ships verified metadata, gates,
    and format-exact Markdown entry renderers for
    `hashgraph-online/awesome-ai-plugins`, `biTQ-m/awesome-antigravity-plugins`
    (EN + `README_CN.md`), `MichaelZelbel/awesome-antigravity`,
    `LichAmnesia/awesome-antigravity-skills`, and
    `delfinadap/awesome-antigravity-cli`.
- **Day-1 `100/100` scaffold templates (`meta-kit create`)**: newly scaffolded
  plugin repositories now include `LICENSE`, `SECURITY.md`,
  `.github/dependabot.yml`, zero-dep `package-lock.json`, and 40-char
  SHA-pinned `.github/workflows/ci.yml` (`permissions: contents: read`,
  `persist-credentials: false`) with scanner-safe test fixtures.
- **Test coverage (`test/ship.test.mjs`)**: verifies catalog registry schema,
  offline hygiene checks, SHA-pinning / secret / `.env` / `eval` / lockfile
  detection, PR draft formatting, and clean pre-flight on both own repository
  and freshly scaffolded plugins.

### Changed

- **Upgraded `meta-ship` skill**: encodes the full `meta-kit ship --strict
  --scan --draft-prs --json` pre-flight loop, external scanner remediation, and
  interactive user-confirmed awesome-list PR workflow.
- **CI (`.github/workflows/ci.yml`)**: added `meta-kit ship --strict --skip-agy`
  offline pre-flight gate alongside strict lint, doctor smoke, and 7-profile
  scaffold matrix.
- **Docs**: updated `README.md` / `README.ru.md`, `plugins/antigravity-meta-plugin-kit/README.md`,
  `docs/guides/shipping.md` / `shipping.ru.md`, and `docs/guides/using-the-plugin.md` /
  `using-the-plugin.ru.md` in strict EN/RU lockstep.

## [0.6.0] — 2026-11-26

Complete recalibration to **Google Antigravity `agy 1.5.17+`** (and
`Antigravity.app 2.35.1` / `Antigravity IDE 2.7.0`), verified by a 6-angle
deep research audit and 14 isolated live `agy -p` probes. Drops all legacy
multi-world and non-Antigravity baggage and focuses strictly on production
Antigravity plugin authoring.

### Added

- **Unified CLI router (`scripts/meta-kit.mjs`)** (`meta-kit <create|lint|probe|doctor>`)
  and `package.json` `bin`/`scripts` (`npm run lint|probe|doctor`), keeping
  direct `scripts/{create,lint,probe,doctor}.mjs` entrypoints compatible.
- **Read-only environment diagnostics (`scripts/doctor.mjs` + `/meta-doctor`)**:
  scans `~/.gemini/config/plugins/`, `config.json`, standalone customizations,
  and workspace `.agents/` for plugin/skill/agent name collisions, enablement
  precedence mismatches, active runtime traps, global `Stop` hooks, and hard
  platform caps (24 KB per-file truncation & 20,000-token `defaultRulesBudget`).
- **Executable drift radar (`scripts/probe.mjs`)**: 9 `--fast` validator
  contracts (including `marketplace.json` `archive`+`sha256` and `auth.json`
  validator blind spot) and 4 opt-in `--live` isolated `/tmp` `agy -p` probes
  (hooks, `PromptHook`, subagent `inheritMcp: false`, and `model:` tiers).
- **Two new expert skills** (`meta-rules`, `meta-mcp` — all 8 specialized expert
  skills preserved separately) and **three slash-only wrapper skills**
  (`disable-model-invocation: true`): `/meta-audit`, `/meta-doctor`, `/meta-scout`.
- **Zero-dependency multiline YAML frontmatter parser** (`frontmatter.mjs`):
  supports `>`/`>-`/`|`/`|-` block scalars, flow/block arrays, object arrays,
  1-level nested maps, booleans/numbers, UTF-8 BOM, CRLF, and unquoted-colon
  diagnostics.
- **Modular linter (`scripts/lib/lint/*.mjs`, `lint.mjs --strict --json --all`)**:
  - Split into 11 focused component modules with full backward-compatible facade.
  - Manifest precedence (`.antigravity-plugin/` > `.gemini-plugin/` > root),
    JSONC strict-JSON check, `logo`, `suggestedPrompts`, unknown-key warnings.
  - Subagent validation: FAILs on silently ignored `agents/*.toml`, invalid
    `model` tiers (only `inherit`/`flash_lite`/`flash`/`pro`), invalid
    `commandExecutionPolicy` (`off`/`auto`/`eager`/`sandbox`), unknown `tools:`
    names (prevents spawn crashes), and reserved names; warns on dead
    `grep_search` and legacy IDE aliases. Supports `agents/<name>/agent.md` and
    `agents.json`.
  - Rules validation: uppercase `rules/AGENTS.md`/`GEMINI.md` or valid
    `trigger:`, `globs` string check + `{a,b}` brace warning, 24 KB cap,
    verbose always-on warning.
  - Hooks runtime-trap checks: FAILs on `type: "prompt"` (passes `agy --strict`
    but fails every tool at runtime); warns on missing `Stop` continuation
    guard (`continuationActive || executionNum > 0`), obsolete `model_stop`,
    deprecated `ephemeralMessage`, crashing `injectSteps[].toolCall`, and
    `$PLUGIN_ROOT` / `${PLUGIN_ROOT}` in commands.
  - MCP checks: `/sse` warning, `httpUrl`/`type` warnings, exact
    `${PLUGIN_ROOT}`/`${PLUGIN_DATA}` vs `variables[]` expansion matrix,
    `${env:...}` and literal-secret warnings.
  - **`auth.json` validation** (validator blind spot: strict JSON, `providers`,
    `oauth2` HTTPS URLs/scopes, `delivery`/`env`, literal secret scan).
  - **`marketplace.json` validation** (`meta-kit lint --strict marketplace.json`:
    enforces object `source` with `type: "archive"`, `https://` `url`, and
    64-hex `sha256`).
  - Sidecars validation (`sidecars/<id>/sidecar.json` and `sidecars.json`).
- **New `create.mjs` profiles**: `--minimal`, `--with-agents`, `--with-sidecar`,
  `--with-cli` (Google Workspace pattern: bundled Node CLI + `auth.json` + CLI
  skill + `test/cli.test.mjs`, composable with `--minimal`),
  `--manifest-layout <root|dot-antigravity>`, binary-safe template copying,
  bundled `assets/logo.svg`, `rules/AGENTS.md`, `test/manifest.test.mjs`, and
  `/<name>-help` slash skill alongside `--with-agents`.
- **Canonical `assets/logo.svg`** and scoped `trigger: model_decision` rule
  (`rules/plugin-authoring.md`) in the kit's own payload (single canonical
  `io.mjs` kept in scaffold templates, zero duplicate copy).
- **New tests**: `test/io.test.mjs`, `test/doctor.test.mjs`,
  `test/cli-router.test.mjs`, and `test/docs-parity.test.mjs` (EN/RU heading
  parity, `.ru.md` link hygiene, and stale-pattern guard); removed legacy
  external `antigravity-kit` advisory job/skipped test for 100% green CI.

### Changed

- **Pure Antigravity `1.5.17+` focus**: flat `plugin.json` (dropped ignored
  `interface`, `rules`, `hooks`), `displayName: "Meta Plugin Kit"`, `logo`,
  `suggestedPrompts`, `node >= 20`.
- **Canonical subagents (`agents/*.md`)**: all 3 public subagents
  (`meta-payload-auditor`, `meta-hook-smith`, `meta-trap-scout`) migrated to
  `model: inherit` (preserving parent Neon/Carbon/Argon sessions, since live
  probes showed `pro` maps to `gemini-4-hydrogen-tiered-xhigh`),
  `subagent: true`, `mainAgent: false`, `inheritMcp: false`, explicit
  `commandExecutionPolicy`, and native `tools:`.
- **Hook SDK (`io.mjs`)**: clean official camelCase dialect (`ALLOW`,
  `denyResponse`, `askResponse`, `forceAskResponse`, `overwriteResponse`,
  `systemMessageResponse`, `errorTerminateResponse`, `forceContinueResponse`,
  `continueStopResponse`, `isStopContinuation`), modern stdin adapters
  (`lastUserInput`, `cwd`, `args.Path`, `toolCall.id`, `hookEventName`), and
  flush-safe `runHook()`.
- **`test/agy-validate.test.mjs`**: migrated to `agy plugin validate --strict
  --json` asserting `findings: []` and exact component counts across own
  payload and all scaffold profiles.
- **CI**: runs `meta-kit.mjs lint --strict .`, isolated `doctor --json` smoke,
  and scaffolds + tests all 7 `create` profile combinations on Ubuntu and macOS
  × Node 20/22.
- **Docs**: full refresh of `docs/internals.md`, all 11 bilingual guides
  (EN+RU), `README.md`, `README.ru.md`, and `CONTRIBUTING.md`.

### Removed

- Global `walkthrough-guard` `Stop` hook (`hooks.json`,
  `scripts/walkthrough-guard.mjs`, `test/walkthrough-guard.test.mjs`) and
  always-on `rules/artifacts.md` from the kit's own payload so installing the
  toolkit never intrudes on unrelated user projects.
- Dead plugin `workflows/meta-*.md` files (never loaded in `agy 1.5.17`).
- Moved repo-internal `meta-doc-mirror` out of the public plugin payload into
  workspace-local `.agents/agents/meta-doc-mirror.md` +
  `.agents/skills/meta-mirror/SKILL.md`.
- Legacy `allow_tool`/`deny_reason` dialect, deprecated `ephemeralMessage`,
  `agents/*.toml` authoring support, cross-vendor Claude/Codex/Cursor guidance,
  unused `fsutil.mjs` exports, and untracked `scratch/`.

## [0.5.0] — 2026-07-12

Fully native distribution — the kit is Antigravity-only, so it now leans on
Antigravity's own plugin system instead of a parallel npx installer. Verified
by live probes on CLI 1.1.1 (2026-07-12): `agy plugin install` clones a
GitHub URL directly, registers the plugin, and its skills load in a live
session with no `installed_version.json`.

### Changed

- **Install is native — zero npx.** Users run `agy plugin install
  https://github.com/sipki-tech/antigravity-meta-plugin-kit`.
- **`create` and `lint` moved into the plugin** at
  `plugins/antigravity-meta-plugin-kit/scripts/{create,lint}.mjs`.
- **Generated plugins are native-only bare payloads** without `bin/`/`installer/`.

### Removed

- `bin/cli.mjs`, `installer/`, and the `install/update/uninstall/verify/workflows` subcommands.

## [0.4.1] — 2026-07-12

- Confirmed `SessionStart` live on CLI 1.1.1; migrated hooks from `${PLUGIN_ROOT}` to `./scripts/...`.

## [0.4.0] — 2026-07-11

- Recalibrated to CLI 1.1.1; added `meta-agents` skill, `rules/artifacts.md`, and `walkthrough-guard` Stop hook.

## [0.3.0] — 2026-07-05

- Converted the meta-kit into a full Antigravity plugin with bundled skills, subagents, and workflow wrappers.

## [0.2.0] — 2026-07-05

- Synchronized with official in-CLI docs (CLI 1.0.16); added bilingual guides (`docs/guides/`) and `test/agy-validate.test.mjs`.

## [0.1.0] — 2026-07-03

- Initial release: scaffolder, linter, five meta skills, `docs/internals.md`, and CI.
