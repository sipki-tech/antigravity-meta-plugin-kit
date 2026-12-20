---
name: {{name}}-cli
description: >-
  Runs the bundled {{displayName}} CLI (`{{name}}`) authenticated via
  `auth.json`. Use when checking {{displayName}} status or running {{name}}
  API commands. Don't use for unrelated shell tasks or editing plugin tests.
---

# {{displayName}} CLI

This plugin uses the lightweight **bundled CLI + `auth.json` + skill** pattern
(matching Google Workspace plugins) instead of a long-running MCP server.

## Setup (once per machine)

Try running bare `{{name}}` first so Antigravity's Credential Proxy injects
`{{ENV_PREFIX}}_API_KEY` (declared under `"clis": ["{{name}}"]` in `auth.json`):

```bash
{{name}} ping --json
```

If `{{name}}` is not yet on `PATH`, run the bundled launcher once to register
the `$ANTIGRAVITY_APP_DATA_DIR/bin/{{name}}` shim (resolve `$PLUGIN_DIR` to the
plugin root — parent of `skills/`):

```bash
"$PLUGIN_DIR/skills/{{name}}-cli/scripts/{{name}}" ping --json
```

After registration, **always invoke bare `{{name}}`** (never `node scripts/cli.mjs`)
when making authenticated calls so Credential Proxy injects `{{ENV_PREFIX}}_API_KEY`.

## Commands

```bash
# Check wiring without credentials
{{name}} ping --json

# Check authenticated status ({{ENV_PREFIX}}_API_KEY injected via auth.json)
{{name}} status --json
```

## Rules

- Always pass `--json` when parsing command output programmatically.
- Never print or echo `{{ENV_PREFIX}}_API_KEY` to stdout or commit literal
  secrets into `auth.json`.
