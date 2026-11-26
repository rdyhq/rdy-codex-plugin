# rdy-codex-plugin

> Kept current with every build change.

This repository holds the OpenAI Codex plugin (`v0.3.0`, `rdy >= 0.54.0`) for `rdy`:
- **Tier 1 (Directory-compliant plugin package)**: `.codex-plugin/plugin.json`, `.agents/plugins/marketplace.json`, `.mcp.json`, `skills/{rdy-start,rdy-loop,rdy-doctor}/SKILL.md`, `assets/logo.svg`, `assets/logo.png`, `README.md`, `docs/index.html`, and `LICENSE`.
- **Tier 2 (opt-in local `PreToolUse` guard)**: `scripts/rdy-guard.mjs`, `scripts/install-hooks.mjs`, `scripts/check.mjs`, and `tests/guard.test.mjs` (dependency-free Node.js ESM `>= 18`).

## Invariants

1. **Zero personal or secret leaks**: Never commit personal names, personal emails, phone numbers, API keys, tokens, local filesystem user paths, or references to private local plugins in any file, test fixture, commit message, or git author/committer field. Use the neutral git identity `rdyhq <noreply@getrdy.dev>`.
2. **Never touch real `~/.codex/`**: Never modify a developer's real `~/.codex/` (`config.toml`, `hooks.json`, `plugins/`) during development or automated tests. Always use isolated temporary `CODEX_HOME` or temp directories and clean up afterward.
3. **No bundled `hooks/hooks.json` & strict Codex `0.170.0` wire protocol**: Never add `hooks/hooks.json` or a `hooks` key to `.codex-plugin/plugin.json`. Never emit `permissionDecision: "ask"`, standalone `permissionDecision: "allow"`, top-level `decision: "approve"`, `continue: false`, `stopReason`, or `suppressOutput`. Never hardcode rotating `kf-...` ruleset hashes in hooks or skills.
4. **UTF-8 without BOM**: Every JSON file (`.codex-plugin/plugin.json`, `.agents/plugins/marketplace.json`, `.mcp.json`, and any generated `hooks.json`) must be UTF-8 without BOM so Codex's Rust JSON parser never fails on byte 0.
5. **Release gate**: Never flip repository visibility to public, push git tags, publish releases, or submit to the OpenAI Codex Directory or Claude Directory without passing `node scripts/check.mjs`, isolated `CODEX_HOME` install verification, live `https://getrdy.dev/privacy` HTTP 200 verification, neutral git history audit, and explicit typed owner approval.

## Guard & installer rules

- `scripts/rdy-guard.mjs`:
  - Entire entrypoint wrapped in top-level `try / catch` failing closed with JSON `deny` and exit `0` (never exit `1`); CLI self-detection resolves symlinks and Windows directory junctions via `fs.realpathSync.native` / `fs.realpathSync`.
  - MCP gate validates `tool_name`, scopes `mcp__<server>__<tool>` on the last `__` BEFORE `tool_input` validation, strips repeated `rdy_` prefixes, exempts `rdy_session` / `rdy_instructions` (when `tool_input` is `undefined` or plain object), enforces top-level `/^kf-[0-9a-f]{8}$/` on all other `rdy_*` MCP tools, and denies all 9 human-act MCP tools (`rdy_land`, `rdy_tag`, `rdy_answer`, `rdy_dispute`, `rdy_redact`, `rdy_sign`, `rdy_publish`, `rdy_resolve`, `rdy_auth`).
  - Shell gate matches `Bash`, `PowerShell`, `exec_command`, `shell_command`, validates `isPlainObject(tool_input)` and string-only array `command`/`cmd`, and runs a strict `O(N)` two-dialect sticky-deny pipeline (POSIX + Windows PowerShell/CMD) with bounded-depth (`depth < 3`) shell-wrapper unwrapping (`sh`/`bash`/`zsh`/`dash`/`ksh`/`ash`/`powershell`/`pwsh`/`cmd`) and PowerShell `-EncodedCommand` (`-e`/`-ec`/`-enc*`) UTF-16LE Base64 decoding: normalizes Unicode smart quotes, strips dialect-appropriate comments (POSIX `#` only; Windows guarded `<# ... #>` with single-scan unclosed fallback + `#`), extracts balanced `$(...)`, Windows unquoted `@(...)`, and POSIX `` `...` `` / `` \`...\` `` subshells (including inside double quotes) via non-overlapping `childSpans` replacement (zero truncation at arbitrary nesting depth) while neutralizing inner `--help`/`-h` and collapsing outer subshells and `${...}` to single tokens, preserves `${...}` braces while splitting non-`$` `{`/`}` scriptblocks, runs dialect-specific quote collapse (`\"` in POSIX; `` `" `` / `""` with literal `\` in Windows) and escaped-space collapse before newline splitting, separates attached non-fd-merge `<`/`>` redirects (preserving `2>&1`, `<&`, `&>`), and denies all guarded approval/land/relay shell invocations.
- `scripts/install-hooks.mjs`:
  - Requires explicit `--scope user|project` (refuses bare no-arg runs with non-zero exit and zero writes); resolves symlinks/junctions in CLI entrypoint detection; rejects missing/empty/flag-like `--guard-path` and `--project-dir` values and requires `--guard-path` filename to be `rdy-guard.mjs`.
  - Resolves `--scope user` via `process.env.CODEX_HOME || path.join(os.homedir(), ".codex")`.
  - Normalizes Windows paths to forward slashes and quotes them (`node "C:/.../scripts/rdy-guard.mjs"`).
  - Supports `--dry-run`, atomic timestamped backup, idempotent re-run deduplication (cleaning stale cache paths), incoming BOM strip, corrupt-JSON fail-closed refusal, and `--uninstall`.

## Checks

```bash
node scripts/check.mjs
node tests/guard.test.mjs
```

## Known quirks

- `codex-cli 0.170.0` sets `hooks: stable (true)` and `plugin_hooks: removed (false)` and fails OPEN on hook exit code `1`, so `scripts/rdy-guard.mjs` always exits `0` with explicit JSON `deny` on any error.
- Codex's Rust JSON parser rejects UTF-8 BOMs (`expected value at line 1 column 1`).
- Never run `git worktree prune` on Windows/WSL shared repositories.
