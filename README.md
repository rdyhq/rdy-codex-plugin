<p align="left">
  <img src="./assets/logo.svg" alt="rdy" width="64" height="64" />
</p>

# rdy for OpenAI Codex

**Keep what your team intends and decided in one place — Codex reads, drafts, and proposes, and only you approve.**

[rdy](https://getrdy.dev) stores decisions, specs, and project intent, renders them as clean docs for people, and serves them to agents as structured briefings and live rules. This repository ships the OpenAI Codex plugin (`v0.3.0`) for `codex-cli >= 0.170.0` and Codex Desktop with a two-tier architecture:

1. **Tier 1 — Directory-compliant Codex plugin package**: wires `.mcp.json` (`rdy mcp`) and three skills (`rdy:rdy-start`, `rdy:rdy-loop`, `rdy:rdy-doctor`) with zero bundled `hooks/hooks.json`.
2. **Tier 2 — Opt-in local `PreToolUse` guard**: dependency-free Node.js (`>= 18`) guard (`scripts/rdy-guard.mjs`) and non-destructive installer (`scripts/install-hooks.mjs`) enforcing `kungfu` token format (`/^kf-[0-9a-f]{8}$/`) and human-only approval boundaries across shell and `rdy_*` MCP calls.

> Requires **rdy 0.54.0+** ([getrdy.dev](https://getrdy.dev)) and **OpenAI Codex CLI `>= 0.170.0`**. This plugin never downloads or installs `rdy`, collects zero telemetry, and makes zero network calls of its own. See [getrdy.dev/privacy](https://getrdy.dev/privacy).

## Quickstart

### Tier 1 — Install the Codex plugin

```bash
# 1. Verify rdy >= 0.54.0 is on PATH
rdy --version

# 2. Add the marketplace and install the plugin
codex plugin marketplace add rdyhq/rdy-codex-plugin
codex plugin add rdy@rdy

# 3. Verify the rdy MCP server is enabled
codex mcp list
```

Inside Codex, invoke `rdy:rdy-doctor` to check setup, `rdy:rdy-start` to initialize a store and open your first proposal, and `rdy:rdy-loop` for daily planning and decision work.

### Tier 2 — Opt-in local `PreToolUse` guard (recommended)

OpenAI Codex Directory excludes plugins that bundle lifecycle hooks, and `codex-cli 0.170.0` executes hooks only from user (`~/.codex/hooks.json`) or project (`<repo>/.codex/hooks.json`) config. Installing the plugin never modifies `~/.codex/hooks.json`.

To enable hard local `PreToolUse` enforcement, preview first and then install explicitly:

```bash
# Preview the exact hooks.json change without writing anything
node scripts/install-hooks.mjs --scope user --dry-run

# Install for your user profile (respects CODEX_HOME if set)
node scripts/install-hooks.mjs --scope user

# Or install only for the current project repository
node scripts/install-hooks.mjs --scope project

# Remove only rdy-guard.mjs entries later (preserving all other hooks)
node scripts/install-hooks.mjs --scope user --uninstall
```

When prompted by Codex, confirm trust for the local hook command so Codex records it in `.hook-trust`, then run `rdy:rdy-doctor` to verify the guard path exists on disk.

## What this plugin includes

| Component | Path | Purpose |
| --- | --- | --- |
| **Plugin manifest** | `.codex-plugin/plugin.json` | OpenAI Codex Directory-compliant manifest (`v0.3.0`), `skills: "./skills/"`, `mcpServers: "./.mcp.json"`, no `hooks` key. |
| **Marketplace catalog** | `.agents/plugins/marketplace.json` | Enables `codex plugin marketplace add` + `codex plugin add rdy@rdy`. |
| **Stdio MCP server** | `.mcp.json` | Launches `rdy mcp` from `PATH` with zero hardcoded machine paths or secrets. |
| **`rdy:rdy-start`** | `skills/rdy-start/SKILL.md` | Verifies `rdy >= 0.54.0`, asks before `rdy init`/`rdy setup`, loads `rdy_session` + `rdy_instructions`, and drafts an initial unlanded proposal. |
| **`rdy:rdy-loop`** | `skills/rdy-loop/SKILL.md` | Guides the daily brief -> write -> tensions/suspects/plan check -> propose loop, `kungfu` token passing, `W_KUNGFU` reload, and human-only approval stop. |
| **`rdy:rdy-doctor`** | `skills/rdy-doctor/SKILL.md` | Read-only diagnostics for `rdy >= 0.54.0`, `codex mcp list`, store health (`status`, `tensions`, `suspects`), Tier-2 `hooks.json` registration, and stale cache path detection (`fs.existsSync`). |
| **Local `PreToolUse` guard** | `scripts/rdy-guard.mjs` | Cross-platform Node (`>= 18`) fail-closed guard enforcing `kungfu` format, 9-tool human-act MCP safety, and 4-variant normalized shell approval safety. |
| **Hook installer** | `scripts/install-hooks.mjs` | Requires explicit `--scope user\|project`, normalizes Windows paths to forward slashes, strips incoming BOMs, writes UTF-8 without BOM, backs up before editing, and deduplicates re-runs idempotently. |
| **Offline checker & tests** | `scripts/check.mjs`, `tests/guard.test.mjs` | Validates manifest, marketplace, `.mcp.json`, skills, UTF-8 without BOM, guard & installer unit tests, and strict leak scan. |

## How the local `PreToolUse` guard works

`codex-cli 0.170.0` rejects `permissionDecision: "ask"` and standalone `permissionDecision: "allow"`, and fails open on hook exit code `1`. Accordingly, `scripts/rdy-guard.mjs` wraps its entire entrypoint in a top-level `try / catch`, always exits `0`, and emits only two outcomes:

| Hook output | What triggers it |
| --- | --- |
| **Silent (empty stdout, exit `0`)** | `rdy_session` and `rdy_instructions` (with omitted or plain-object `tool_input`), non-approval `rdy_*` MCP tools with a valid `kf-<8 lowercase hex>` `kungfu` token, unrelated MCP servers (such as `mcp__github__*`), safe shell commands (`rdy status`, `rdy propose`, `rdy tags`, `rdy dispute list`, `--help`/`-h`), and non-`rdy` tools. |
| **JSON `deny` (with reason, exit `0`)** | Any non-exempt `rdy_*` MCP call missing a valid top-level `tool_input.kungfu` matching `/^kf-[0-9a-f]{8}$/`, all 9 human-act MCP tools (`rdy_land`, `rdy_tag`, `rdy_answer`, `rdy_dispute`, `rdy_redact`, `rdy_sign`, `rdy_publish`, `rdy_resolve`, `rdy_auth`), guarded shell commands (`approve`, `tag`, `answer`, `dispute` except `list`, `redact`, `sign`, `publish`, `land`, and `--relayed-by`) across `Bash`, `PowerShell`, `exec_command`, and `shell_command`, and any corrupt/empty/malformed hook payload or runtime error. |

The guard validates only the `kungfu` token format (`/^[k]f-[0-9a-f]{8}$/`) and never hardcodes rotating hashes. Server-side `rdy mcp` validates exact ruleset freshness and returns `W_KUNGFU` when rules rotate so the agent stops and reloads `rdy_instructions`.

## How you approve

When Codex opens a proposal, it reports the exact proposal reference (for example `P-x@1`), a plain summary, and the `rdy_site` preview link. Review the diff and approve directly in your own terminal:

```bash
rdy approve P-x@1
```

## Privacy and network behavior

- **Zero network calls from this plugin**: `.mcp.json` spawns your local `rdy` binary over stdio (`rdy mcp`).
- **Zero telemetry or analytics**: no tracking scripts, no external beacons, no credentials stored.
- **Privacy policy**: [https://getrdy.dev/privacy](https://getrdy.dev/privacy).

## Validation

Run the full offline validation suite (manifest, marketplace, `.mcp.json`, skills, UTF-8 without BOM, guard & installer tests, and strict leak scan):

```bash
node scripts/check.mjs
```

## License

MIT. See [LICENSE](./LICENSE).
