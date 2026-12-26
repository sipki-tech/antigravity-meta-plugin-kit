# Antigravity plugin internals (`agy 1.5.17–1.6.4`)

The canonical knowledge registry of this kit: every loader contract, runtime
trap, and empirical probe result that `create.mjs`, `lint.mjs`, `probe.mjs`,
and the meta skills encode.

**Provenance tags** — every claim carries one:

- `[OFFICIAL 2026-11]` / `[OFFICIAL 2026-12]` — directly from Google's built-in
  docs shipped inside `~/.gemini/antigravity-cli/builtin/`, the official
  `antigravity-cli` `CHANGELOG.md`, or verified via `agy plugin validate
  --strict --json` (`1.5.17–1.6.4`).
- `[OBSERVED 2026-11]` / `[OBSERVED 2026-12]` — empirically confirmed by binary
  inspection or live isolated `agy -p` probes on `agy 1.5.17` / `1.6.0` /
  `1.6.4` / `Antigravity.app 2.35.1` / `Antigravity IDE.app 2.7.0`.
- `[MEDIUM]` — partial sighting requiring a fresh probe before relying on it.

When a future Antigravity update changes behavior, run
`node plugins/antigravity-meta-plugin-kit/scripts/probe.mjs --fast` (or
`--live`), update this file with a new observation date, and recalibrate
`scripts/lib/lint.mjs`.

## Engine architecture & discovery

`[OBSERVED 2026-11]` **Two Go engine binaries, one unified plugin loader:**

- **`~/.local/bin/agy`** (`1.5.17`) — CLI engine + `agy plugin validate` +
  `--hub` daemon.
- **`/Applications/Antigravity.app/Contents/Resources/bin/language_server`**
  (`2.35.1`) — Antigravity App engine, sharing a byte-for-byte identical
  `exa.hooks_pb` descriptor with `agy`.
- **`Antigravity IDE.app`** (`2.7.0`) removed its separate
  `language_server_macos_arm` binary and spawns `agy --hub` directly. The old
  July 2026 "two plugin worlds" split is gone.

`[OFFICIAL 2026-11]` **Discovery locations & priority (high -> low):**
1. Workspace discovery: `.agents/` (and `.agent/`, `_agents/`, `_agent/`)
   walking up from CWD to repo root. Both wrapped `.agents/plugins/<name>/` and
   flat `.agents/{skills,rules,agents,hooks.json,mcp_config.json}` load. Non-
   interactive `agy -p` requires `--add-dir <project>`.
2. Workspace declared JSON registries: `.agents/{plugins,skills,rules,agents,sidecars}.json`
   (since CLI 1.5.2, workspace registries cannot escape repo root via absolute
   paths, `../`, or symlinks).
3. Global discovery: `~/.gemini/config/plugins/<dir>/` (plus `~/.gemini/config/{skills,rules,agents,hooks.json,mcp_config.json}` and `~/.agents/skills/` added in 1.5.16).
4. Built-in customizations mounted by name.
5. Global declared JSON registries.

`[OFFICIAL 2026-11]` **Enablement & install tracking:**
- `installed_version.json` is **obsolete** (0 files across all Google plugins
  installed on disk). Any directory under `~/.gemini/config/plugins/<dir>/`
  with a valid `plugin.json` auto-loads.
- Active/disabled state lives strictly in `~/.gemini/config/config.json` under
  `plugins.<dir>.enabled` (keyed by **install directory name**, never
  `plugin.json`'s `name`; always wins over `"disabled": true` in `plugin.json`).
- `agy plugin install` performs an atomic swap, rejects escaping symlinks/FIFOs
  (1.5.6+), and records local/GitHub installs in
  `~/.gemini/config/import_manifest.json`.
- Deep links in UI use `customization://<dir>` (never `plugin://`).

## Manifest (`plugin.json`)

`[OFFICIAL 2026-11]` **Manifest paths & precedence:**
1. `.antigravity-plugin/plugin.json` (highest)
2. `.gemini-plugin/plugin.json`
3. `<plugin>/plugin.json` (root; filename check is case-insensitive)

Shadowed lower-priority manifests emit a warning. **All components (`skills/`,
`rules/`, `agents/`, `hooks.json`, `mcp_config.json`, `sidecars/`) MUST stay at
the plugin root**, never inside `.antigravity-plugin/`.

`[OFFICIAL 2026-11]` **Syntax trap (JSON vs JSONC):** the runtime loader
accepts JSONC (comments, trailing commas) and UTF-8 BOM, **but `agy plugin
install` requires strict JSON** — `agy plugin validate --strict` fails on
comments or trailing commas. Always commit strict JSON.

`[OFFICIAL 2026-11]` **Accepted top-level keys (0 warnings in `agy 1.5.17`):**
- `name` — strict lowercase kebab-case (global unique key; collisions drop one
  plugin silently; Marketplace rejects non-kebab-case).
- `displayName` (`display_name`) — UI title; avoid leading `"Antigravity"` for
  Marketplace.
- `version` — SemVer string (required for Marketplace listing).
- `description` — 1–2 sentences (120–160 chars for Marketplace search/cards).
- `logo` — plugin-relative `.png`, `.svg`, `.jpg`, `.jpeg`, or `.webp` (square
  >=128x128, ~10% transparent margin, NOT inside dot-prefixed dirs like
  `.github/`), or an `https://` URL on a Google domain (`google.com`,
  `gstatic.com`, `googleusercontent.com`, `googleplex.com`). Missing `logo`
  emits a `note` (passes `--strict`).
- `suggestedPrompts` (`suggested_prompts`) — up to **3** starter prompt chips
  (>3 or empty string warns).
- `author` — **string OR `{name, email?, url?}`** (`url` must be `https://`).
- `homepage` — `https://` URL.
- `repository` — `https://` URL string OR `{"type": "git", "url": "https://..."}`.
- `license` (SPDX string), `keywords` (`string[]`), `category` (non-empty
  string), `disabled` (bool — ships turned off until user enables).
- `skills` — string or `string[]` of extra skill paths relative to plugin root.
- `extensions` — arbitrary reverse-DNS namespaces are allowed; under
  `extensions["com.google.antigravity"]`, only `contextProviders` is recognized
  (`[OFFICIAL 2026-12]`, `agy 1.6.4`). **`contextProviders` loads ONLY from
  root `plugin.json`** (placing it inside `.antigravity-plugin/plugin.json` or
  `.gemini-plugin/plugin.json` warns under `--strict` and is ignored). Each
  provider entry supports `trigger` (`/^[a-z0-9_-]+$/`, defaults to key, unique
  within plugin), `label` (required), `description`, `iconUri` (same rules as
  `logo`), `command` (non-empty `string[]`; runs without a shell; only
  `${PLUGIN_ROOT}` and `${PLUGIN_DATA}` expand), `persistent`, `debounceMs`
  (integer `>= 0`), `options` (`"multi-word"` only), `uriPatterns` (regex
  strings), and `disabled`.

`[OFFICIAL 2026-11]` **Dead top-level keys (ignored & fail `--strict`):**
`interface`, `rules`, `hooks`, `agents`, `commands`, `mcpServers`, `sidecars`,
`variables`, `contextProviders`, `bundleMembers`. All emit `unknown field
"<k>" is ignored`.

## Subagents (`agents/`)

`[OFFICIAL 2026-11]` `[OBSERVED 2026-11]` **Markdown ONLY — TOML is dead:**
- Supported paths: `agents/<name>.md`, `agents/<name>/agent.md` (lowercase
  `agent.md` for Linux), and root `agents.json` (`{"entries":[{"path":"..."}]}`).
- **`agents/*.toml` is COMPLETELY IGNORED** (`agents: 0`) with **zero
  warnings** from `agy plugin validate` (blind spot caught by `lint.mjs`).
- `agents/<name>/agent.json` warns `never loaded by this build` (internal
  Google builds only).
- Agents do **not** become `/slash` commands (`GetAgentSlashCommands` does not
  exist). Wrap deterministic `/cmd` triggers in a thin skill with
  `disable-model-invocation: true`.

### Frontmatter schema & verified runtime behavior

| Key | Type / Allowed Values | Verified Behavior (`agy 1.5.17`) |
|---|---|---|
| `name` | string *(required)* | Cannot collide with built-ins (`self`, `browser`, `research`, `deepagent`, `review-agent`, `image-generator`). |
| `description` | string *(required)* | Routing surface injected into the parent agent's subagent list. |
| `subagent` / `mainAgent` | bool (default `true`) | `mainAgent: false` keeps pure subagents out of `/agents` and `agy --agent`. |
| `model` | **`inherit` \| `flash_lite` \| `flash` \| `pro`** (or omit) | **HARD ERROR** on any concrete model ID (`gemini-3.1-pro`, `gemini-4-neon-high`, `auto`) — skips the agent! |
| `commandExecutionPolicy` | **`off` \| `auto` \| `eager` \| `sandbox`** | **HARD ERROR** on any other value — skips the agent! |
| `tools` | **YAML `[]string`** (CSV string hard-errors!) | Must use native `agy 1.5.17` tool names (see below). |
| `inheritMcp` | bool (default `true`) | Set `false` to prevent inheriting all user MCP tools into the subagent. |
| `mcpServers` | `[]object` | List of MCP server objects (strings or map hard-error). |
| Other keys | `skills`, `preloadSkills`, `rules`, `hooks`, `plugins`, `agents`, `inheritCustomizations` (mutually exclusive with `inheritScopes`), `hidden`, `disabled`, `icon`, `logo` | Unknown keys like `nickname_candidates` are silently ignored. |

### Verified live `model:` tier mapping (`[OBSERVED 2026-12]`, live probes)

- `model: inherit` (or omitted) -> **exact parent model** (keeps Neon, Carbon,
  Argon, or Claude; e.g., `gemini-4-neon-xhigh` or `gemini-4-carbon-low`)
- `model: pro` -> **`gemini-helium-tiered-xhigh`** on `agy 1.6.0` (was
  `gemini-4-hydrogen-tiered-xhigh` on `1.5.17`)
- `model: flash` -> **`gemini-4-hydrogen-tiered-high`**
- `model: flash_lite` -> **`gemini-3.5-flash-lite`**

`[OFFICIAL 2026-12]` **Non-interactive subagents, picker Gemini models, and
nesting depth (`agy 1.6.0–1.6.4`):**
- Subagents, hidden `run_workflow` workers, and `/btw` side questions branched
  from subagents run non-interactively by default, omitting interactive prompt
  tools such as `ask_question` and `update_steps` unless explicitly configured.
- Since `agy 1.6.2`, subagents invoked from a Gemini parent on a personal
  Google Account can run on any Gemini model enabled in the model picker at
  runtime, **but static `agents/*.md` frontmatter `model:` remains strictly
  tier-only** (`inherit`, `flash_lite`, `flash`, `pro` — concrete model IDs
  still hard-error in `agy 1.6.4`).
- Since `agy 1.6.4`, default maximum local subagent nesting depth dropped from
  `10` to **`5`** (`invoke_subagent` calls from depth 5 fail with a
  nesting-depth error; `--remote-agent` sessions keep their existing limits).

### Verified live `tools:` & `inheritMcp` traps (`[OBSERVED 2026-11]`, live probes)

- **Native tool registry:** `read_file`, `edit_file`, `write_file`,
  `run_command`, `manage_task`, `search_web`, `invoke_subagent`,
  `define_subagent`, `manage_subagents`, `send_message`, `ask_question`,
  `update_steps`, `schedule`, `run_workflow`, `swarm`, `call_mcp_tool`,
  `list_resources`, `read_resource`, `generate_image`.
- **Omitted `tools:`** grants: `send_message`, `read_file`, `search_web`,
  `schedule`, `generate_image`, `manage_task` + inherited MCP (`call_mcp_tool`,
  `list_resources`, `read_resource` + eager MCP tools) — no write/shell tools.
- **Explicit `tools: [read_file, run_command]`** with `inheritMcp: false`
  grants ONLY those tools + messaging/task plumbing (`send_message`,
  `manage_task`, `list_resources`, `read_resource`), cleanly stripping
  `call_mcp_tool` and all eager MCP servers.
- **Unknown/misspelled tool name** passes `agy plugin validate --strict` but
  **fails fast at subagent startup**: `unknown component: tool "<x>" not found
  in registry` (blind spot caught by `lint.mjs`).
- **Legacy IDE aliases:** `view_file` -> `read_file`, `replace_file_content` ->
  `edit_file`, **`grep_search` -> SILENTLY DROPPED (0 search tools!)**. Grant
  `run_command` + `commandExecutionPolicy: sandbox` for `rg`/`grep`.

## Skills (`skills/`) & deprecated `workflows/`

`[OFFICIAL 2026-11]`
- Location: `skills/<kebab-name>/SKILL.md`, optional `scripts/`, `examples/`,
  `resources/`, `references/`, plus optional `manifest.skills` and root
  `skills.json`.
- Full YAML frontmatter: `name`, `description` (supports multiline `>-`/`|`),
  `disable-model-invocation: true` (slash-only `/<name>`),
  `disable-slash-command: true`, `metadata.{icon,logo}`.
- **24,000-byte body cap** (frontmatter excluded): bodies above 24,000 bytes
  warn and are **truncated silently** at runtime.
- `[OFFICIAL 2026-12]` **Versioned skill directories (`1.5.21+`), global skill
  symlinks (`1.6.1+`), and shared 20k budget `evictionPriority` (`1.6.4`):**
  - `<package>/<version>/SKILL.md` loads only one version (`stable` or highest
    SemVer).
  - Global skill symlinks under `~/.agents/skills/` and `~/.gemini/config/skills/`
    are resolved cleanly (while workspace plugin symlinks stay confined when a
    workspace is opened via a symlinked path since `1.6.2`).
  - Built-in skills no longer count against the 20,000-token user customization
    budget (`1.5.30+`). Each active model-invocable skill contributes
    `- <name> (<path>): <description>\n` to the `<skills>` catalog (slash-only
    `disable-model-invocation: true` skills contribute `0` tokens).
  - Since `agy 1.6.4`, when customizations exceed the 20,000-token budget,
    **`evictionPriority`** evicts skill, workflow, and subagent summaries
    *before* MCP tools within the same scope (keeping global-before-workspace
    precedence), and skips items too large for the remaining budget without
    dropping smaller items that still fit. `meta-kit doctor` reports exact
    `<skills>` catalog usage, slash-only visibility ratios, and cross-source
    overlaps.
- **`workflows/*.md` and `commands/` are NEVER LOADED in native plugins**
  (validator warns and fails `--strict`). Convert every slash command to a
  skill with `disable-model-invocation: true`. Dynamic workflows in `1.5.17`
  are Python scripts executed via `run_workflow`.

## Rules (`rules/`)

`[OFFICIAL 2026-11]` `[OBSERVED 2026-11]`
- Plugins load rules **only** from `rules/` (flat 1-level scan) or root
  `rules.json`. Root `AGENTS.md` / `GEMINI.md` in a plugin warns `never loaded`.
- **Two valid forms:**
  1. Exact uppercase **`rules/AGENTS.md`** or **`rules/GEMINI.md`** (plain
     Markdown, no frontmatter, always-on — officially recommended; lowercase
     `agents.md`/`gemini.md` **hard-errors**!). Since `agy 1.5.23`
     (`[OFFICIAL 2026-12]`), standalone workspace `AGENTS.md`/`GEMINI.md` files
     may include optional YAML frontmatter `description` / `summary` used when
     demoted to budget pointers.
  2. **`rules/<name>.md`** with YAML frontmatter `trigger:` set to one of:
     `always_on`, `model_decision` (needs `description`), `glob` (needs
     `globs`/`glob`), or `manual` (App `@`-mention only). Missing/invalid
     `trigger` is a **hard error** (`rules: 0`). `rules/README.md` without
     frontmatter is skipped.
- **`globs:` syntax trap:** must be a **comma-separated YAML string** (a YAML
  array hard-errors: `cannot unmarshal !!seq into string`). Antigravity splits
  on commas before `doublestar/v4` matching, so **`**/*.{ts,tsx}` breaks**
  (validator does not warn; `lint.mjs` warns — expand to `"**/*.ts, **/*.tsx"`).
- **Size, include security & token limits:** **24,000 bytes** per file (measured
  *after* expanding local `@[label](path)` includes — verified offline by
  `scripts/lib/lint/rules.mjs` with `resolveInside` containment and cycle
  guards; since `1.5.32`, workspace rule includes block parent traversal,
  absolute/home paths, and escaping symlinks) + a dedicated **20,000-token**
  `defaultRulesBudget` across always-on/global rules (builtin plugin rules are
  exempt; over-budget rules demote to path pointers), distinct from the
  separate **20,000-token** shared customization summary budget (skills,
  workflows, subagents, and MCP tools, where built-in skills are exempt since
  `1.5.30` and `agy 1.6.4` `evictionPriority` evicts skills/workflows/subagents
  before MCP tools within the same scope). Keep always-on rules under ~100–150
  lines.

## Lifecycle hooks (`hooks.json`)

`[OFFICIAL 2026-11]` `[OBSERVED 2026-11]`
- Must live at `<plugin>/hooks.json` (`hooks/hooks.json` is never loaded in
  native plugins) and be **strict JSON** (comments/trailing commas hard-error).
- Top-level keys are **named hook groups** (`"enabled": false` supported; event
  names at top level hard-error).
- **Exactly 6 native events:**
  - Grouped (`[{"matcher": "<regex>", "hooks": [...]}]`): `PreToolUse`,
    `PostToolUse` (flat handlers never run; invalid regex or non-Antigravity
    tool names warn).
  - Flat (`[handler, ...]`): `SessionStart`, `PreInvocation`, `PostInvocation`,
    `Stop` (matcher groups hard-error).
- **Handler fields:** `type: "command"`, `command` (`sh -c`, cwd = plugin root
  -> use `node ./scripts/x.mjs`; `${PLUGIN_ROOT}` / `$PLUGIN_ROOT` in commands
  fail `--strict`; `PLUGIN_ROOT` and, for installed plugins, `PLUGIN_DATA` are
  exported in env), `timeout` (int seconds, default 30, process group killed on
  timeout since 1.5.14).
- **`PromptHook` runtime trap (`[OBSERVED 2026-11]` / `[OBSERVED 2026-12]`):**
  `{"type": "prompt", "prompt": "...", "model": "flash"}` **passes `agy plugin
  validate --strict`**, yet prompt hooks remain unsupported (`Only type:
  "command" is supported`). On `1.5.17–1.5.24` they fail every tool call; on
  `1.5.25+ / 1.6.0` (where broken user/workspace `PreToolUse` hooks fail open)
  they **silently allow every tool call** even when prompted to deny. `lint.mjs`
  fails on `type: "prompt"`.

### Verified wire contracts (camelCase protojson, live probes 2026-11 & 2026-12)

- **Common stdin (all 6 events, confirmed on `SessionStart` too):**
  `conversationId`, `rootConversationId` (added in `1.6.0`), `workspacePaths`,
  `transcriptPath`, `artifactDirectoryPath`, `modelName`, `lastUserInput`,
  `hookEventName`, `cwd` (agent working dir).
- **`SessionStart`:** output `{}` or `{"injectSteps": [...]}`.
- **`PreToolUse`:** input adds `toolCall: {id, name, args}`, `stepIdx`.
  Output: `{"decision": "allow"|"deny"|"ask"|"force_ask", "reason"?,
  "permissionOverrides"?, "overwrite"?}`.
  - `[OFFICIAL 2026-12]` Since `1.5.25`, execution errors in user/workspace
    `PreToolUse` hooks fail open natively (organization-required hooks remain
    fail-closed); since `1.5.30`, exit `0` with `{}` (omitting `decision`)
    defaults to `"allow"` instead of denying. Since `1.6.2`, permission prompts,
    previews, and `agy acp` tool notifications show the rewritten tool call
    produced by `overwrite` (previously they showed the original pre-hook call).
    Since `1.6.2` / `1.6.4`, `/plugin` displays a hook review step requiring
    explicit `y`/`Y` confirmation (not `Enter`) before installing or enabling a
    plugin with hooks.
  - `overwrite` is **live** (shallow top-level arg merge; tool output prefixed
    with `A pre-tool hook changed the arguments of this tool call before it
    ran. Changed: <keys>.`).
  - Undocumented `auto_approve` and `deny_unless_prior_grant` also work in
    `1.5.17`; legacy `allow_tool`/`deny_reason` fallback still works in `1.5.17`
    but is superseded by `decision`/`reason`.
- **`PostToolUse`:** input adds `toolCall`, `stepIdx`, `error`, `result`
  (`1.5.22+`, verified live on `agy 1.6.1` including `invoke_subagent` child
  `conversationId` output). Output `{}` or `{"overwriteResult": "<string>"}`
  (`[OFFICIAL 2026-12]` supported since `1.5.21` — replaces/redacts the tool
  result seen by the model; omit to leave untouched, `""` to blank out).
- **`PreInvocation` & `PostInvocation`:** input adds `invocationNum`,
  `initialNumSteps`. Output: `{"injectSteps": [...], "terminationBehavior":
  ""|"terminate"|"force_continue"}` (`force_continue` is `PostInvocation`
  only; `terminate` works on both).
  - Valid `injectSteps` items:
    - `{"systemMessage": {"systemMessage": "...", "metadata"?: {"user_markdown": "..."}}}`
    - `{"userMessage": "..."}`
    - `{"errorMessage": {"userMessage": "..."}}` (non-zero exit in `-p`)
  - `ephemeralMessage` is **deprecated** (use nested `systemMessage`).
  - **`injectSteps: [{"toolCall": ...}]` CRASHES the turn with exit 3**
    (`unknown injected step type: <nil>`) — never emit it!
- **`Stop`:** input adds `executionNum`, `terminationReason`
  (`NO_TOOL_CALL`, `MAX_INVOCATIONS`, `MAX_FORCED_INVOCATIONS`,
  `MAX_TOKEN_BUDGET_EXCEEDED`, `ERROR`, `USER_CANCELED`,
  `TERMINAL_STEP_TYPE`, `TERMINAL_CUSTOM_HOOK`, `INJECTED_RESPONSE`), `error`,
  `fullyIdle`, `continuationActive`. Output `{"decision": "continue",
  "reason": "..."}` or `{"decision": ""}`.
  - **`continuationActive` status (`[OBSERVED 2026-12]`):** fixed on `agy 1.6.0`
    (`continuationActive: true` observed at `executionNum: 1`), after staying
    `false` on `1.5.17`. Keep guarding loops with `continuationActive ||
    executionNum > 0` for compatibility across `1.5.x` installs.

## MCP (`mcp_config.json`), MCP Apps, `auth.json` & Sidecars

- **`mcp_config.json`** `[OFFICIAL 2026-11]`: JSONC supported; auto-namespaced
  `<plugin>_<server>`. Only **Stdio** (`command`, `args`, `env`, `cwd`; prefer
  `"command": "node"`) and **Streamable HTTP** (`url` or legacy alias
  `serverUrl`; **legacy HTTP+SSE `/sse` is unsupported** — validator does not
  warn on `/sse`, `lint.mjs` does). Never use `httpUrl` or `"type"` in native
  `mcp_config.json`.
  - **Exact variable expansion matrix:**
    - `${PLUGIN_ROOT}` / `${PLUGIN_DATA}` expand ONLY in `args`, `env`, `cwd`
      (never `command`; never set `PLUGIN_ROOT` as an `env` key).
    - Per-server `variables: [{name, title?, description?, link?}]` (never at
      root!) expand ONLY in `command`, `args`, `env`, `url`, `headers`, `oauth`
      (never `cwd`); plugins with `variables` install **disabled**.
    - OS `${env:...}` is NOT expanded.
  - Tool controls: lazy by default (10 KB inline cap), `tools.<name>.{eager,
    background}` (`background` MUST be a string `"off"` | `"always"` — boolean
    `false` causes Go JSON unmarshaling to skip the entire server!),
    `enabledTools`, `disabledTools`, `timeoutSeconds` (`-1` disables). Since
    `1.5.25` (`[OFFICIAL 2026-12]`), `agy plugin validate` checks the
    `mcp_<plugin>_<server>_` tool-name prefix against the 64-character and
    character-set limits; since `1.5.29` / `1.5.31`, CLI writes/imports
    `mcp_config.json` with owner-only `0600` permissions.
  - OAuth 2.1 + PKCE `S256` + CIMD (`https://antigravity.google/oauth/mcp-client.json`):
    allowlist `https://antigravity.google/oauth-callback` (local CLI/App) and
    `https://antigravity.google.com/oauth/callback` (remote Marketplace). Since
    `1.6.0`, plugin OAuth2 and discovered MCP OAuth endpoints require `https://`
    (loopback `http://` only for loopback `http://` MCP servers).
- **MCP Apps (`SEP-1865`)** `[OFFICIAL 2026-11]`: `_meta.ui.resourceUri` ->
  `ui://` HTML (`com.google.antigravity/ui` `aux_pane`, `global`, `file`).
  `agy` CLI renders no iframes and ignores `_meta.ui.visibility` — always
  return clean plain-text `content`.
- **CLI + `auth.json` + companion manifests (`agy 1.6.4`)** `[OBSERVED 2026-11]`
  / `[OFFICIAL 2026-12]`: Google's own Workspace plugins (`gcalendar`, `gdocs`,
  `gdrive`, `gmail`, `gsheets`, `gslides`) ship a self-contained CLI in
  `scripts/` (or `bin/` via a self-registering `$ANTIGRAVITY_APP_DATA_DIR/bin/<cli>`
  shim matching `auth.json`'s `"clis": ["<cli>"]`), `auth.json`, optional
  `alternative_auth.json`, `remote_auth.json` (cloud `--remote-agent` OAuth2
  subset), `binaries.json` (per-platform download URLs + 64-hex SHA-256), and
  `policy.json` (fine-grained command permission rules) + a lean `SKILL.md`
  instead of an MCP server.
  - **`agy 1.6.4` native `auth.json` & `alternative_auth.json` validation:**
    `agy plugin validate` now decodes `auth.json` and `alternative_auth.json`
    with `DisallowUnknownFields` (root allows only `providers`; `auth.json`
    providers allow `type`, `domains`, `clis`, `oauth2`, `ssoproxy`, `delivery`,
    `env`, `optional`, `basicAuthUsers`, `additionalAllowedUnauthenticatedHTTPHosts`,
    `identity`, `setupUrl` — putting `alternativeGroup` or `label` in
    `auth.json` errors because they belong in `alternative_auth.json`). Allowed
    types are `oauth2` and `api_key` (plus privileged `ssoproxy` restricted to
    built-in Google SSO plugins; `bearer`/`basic` fail); `delivery` allows only
    omitted/`""` or `"env"` (`header`/`file` fail); `oauth2.scopes` and desktop
    `oauth2.clientSecret` are optional; `"optional": true` is allowed only for
    `api_key`; `basicAuthUsers` keys must match `domains`; `identity` requires
    `url` (`https://` within `domains`, matching exact or `*.domain` wildcard)
    and `jsonPath`.
  - **Remaining offline blind spots on `agy 1.6.4`:** `agy plugin validate
    --strict` still does **not** check `remote_auth.json`, `binaries.json`, or
    `policy.json`, nor does it validate `auth.json` `domains` bare-host format,
    `clis` safe binary names, `setupUrl` `https://`, hardcoded `env` secrets, or
    malformed `{placeholder}` tokens. `scripts/lib/lint/auth.mjs` and
    `scripts/lib/lint/companions.mjs` catch all of these offline.
- **Themes (`themes/*.json`, `agy 1.6.0+`)** `[OFFICIAL 2026-12]`: flat 1-level
  scan of `themes/*.json` (max `32` themes, max `65,536` bytes per file, JSONC
  allowed; subdirectories and non-`.json` files warn). Allowed top-level keys:
  `$schema`, `id`, `label` (built-in labels reserved), `mode` (`light` | `dark`),
  `seeds` (core opaque `#rgb`/`#rrggbb` + extra `#rgb`/`#rrggbb`/`#rrggbbaa`),
  `syntax` (Prism token hex colors), and `wallpapers.{home,chat,chatColumn}`
  (`.svg <= 512 KiB`, `.webp`/`.png`/`.jpg`/`.jpeg <= 4 MiB`, `rendering`,
  `0 < opacity <= 1`). Validated offline by `scripts/lib/lint/themes.mjs`.
- **Workspace roots & registries (`agy 1.5.30+`)** `[OFFICIAL 2026-12]`:
  discovery walks up to `.git` OR non-colocated Jujutsu `.jj` roots and honors
  `{plugins,skills,rules,agents}.json` registries (with `entries`, `inherits`,
  `include_only`, `exclude`). Global plugin skills and `~/.agents/skills` are
  co-loaded into `<skills>` rather than silently shadowed.
- **Sidecars (`sidecars/<id>/sidecar.json` or root `sidecars.json`)**
  `[OFFICIAL 2026-11]`: namespaced `<plugin>/<id>`; `command` XOR `builtin`
  (`"schedule"` with `CRON_TZ`), `args`, `env`, `restart_policy`
  (`always` | `on-failure` | `never`), `display_name`, `description`,
  `has_web_ui`, `ui_config.views`, `agent_permissions`, `arguments`, `sandbox`.

## Distribution & `agy` CLI surface

`[OFFICIAL 2026-11]`
- `agy --version` (read-only and authoritative; `agy changelog` can lag).
- `agy plugin install <https-github-url | local-dir | plugin@marketplace>`,
  `uninstall`, `enable`, `disable`, `list [--json]`, `link <mp> <target>`,
  `validate [dir | plugin.json | .zip | github-url | marketplace.json] [--strict] [--json]`
  (since `1.5.23` validates Agent Plugins `1.1.0` manifests; since `1.5.28` warns
  on dot-prefixed `.` or `__pycache__` component/script paths dropped from
  Marketplace bundles; `1.6.0` adds `themes` to the component summary).
- `marketplace.json` `[OBSERVED 2026-11]`: `plugins[i].source` MUST be an
  object `{"type": "archive", "url": "https://...", "sha256": "<64-hex>"}`.
  String sources fail JSON unmarshaling, `"git"` and `"github"` fail with
  `unsupported source type`, and missing `sha256` skips the plugin (`source has
  no sha256`). Validated offline by `meta-kit.mjs lint --strict marketplace.json`.
- Key CLI flags: `--add-dir`, `--agent`, `--model`, `--effort`, `--mode
  auto|accept-edits|plan`, `-p/--print`, `--print-timeout` (default `0s`),
  `--output-format text|json|stream-json`, `--json-schema`,
  `--disable-slash-commands`, `--settings`, `--sandbox`,
  `--dangerously-skip-permissions`.

## Refuted & superseded assumptions

- `installed_version.json` is required for IDE loading -> **obsolete** (`IDE
  2.7.0` delegates to `agy --hub`; enablement lives in `config.json`).
- `plugin.json` requires `interface`, `rules`, `hooks`, and object-only
  `author` -> **superseded** (flat schema; `interface`/`rules`/`hooks` warn
  and fail `--strict`; `author` accepts string or object).
- `agents/*.toml` is the primary subagent format -> **dead** (silently ignored
  by `agy 1.5.17`; Markdown `.md` only).
- `model: pro` runs the strongest frontier model -> **false on `1.5.17–1.6.0`**
  (`pro` resolves to `gemini-helium-tiered-xhigh` on `1.6.0` and
  `gemini-4-hydrogen-tiered-xhigh` on `1.5.17`; `inherit` keeps
  Neon/Carbon/Argon).
- `workflows/*.md` ship slash commands in plugins -> **dead** (never loaded in
  plugins; use skills with `disable-model-invocation: true`).
- `Stop` uses `terminationReason: "model_stop"` -> **false** (`NO_TOOL_CALL`).
- `PreInvocation` supports `injectSteps: [{"toolCall": ...}]` -> **crashes
  with exit 3** in `1.5.17`.
- `type: "prompt"` hooks work because `agy plugin validate --strict` accepts
  them -> **false** (unsupported at runtime: errors on `1.5.17` and silently
  fails open on `1.5.25+ / 1.6.0` without enforcing).
- `agy plugin validate --strict` skips `auth.json` completely -> **superseded
  in `agy 1.6.4`** (`agy 1.6.4` added strict `auth.json` and
  `alternative_auth.json` validation, while `remote_auth.json`, `binaries.json`,
  `policy.json`, and `auth.json` literal `env` secrets / bare-host `domains` /
  `clis` checks remain blind spots covered by `meta-kit lint --strict`).
- Remote MCP uses SSE (`serverUrl: .../sse`) -> **unsupported** (Streamable
  HTTP only).
