---
name: rdy-doctor
description: Read-only diagnostic check for rdy (>= 0.54.0), Codex MCP connectivity, store health, and Tier-2 local PreToolUse guard installation (including stale cache path detection). Use when invoking rdy:rdy-doctor or troubleshooting rdy in Codex.
---

# rdy doctor for Codex

Run every check below read-only and report one line per check (`ok` or the issue with a single plain fix). Make zero edits, installs, downloads, or `rdy` writes.

Minimum supported `rdy` version: **0.54.0** (first release emitting `kf-<8 lowercase hex>` `kungfu` tokens).

## Checks

1. **`rdy` binary and version (`>= 0.54.0`).** Run `rdy --version`.
   - Missing or non-zero exit: report that `rdy` is not on `PATH` and point to https://getrdy.dev. Stop here without downloading or installing anything.
   - Older than `0.54.0`: print both the found version and `0.54.0`, and explain that `rdy:rdy-start` and `rdy:rdy-loop` require `rdy >= 0.54.0`.

2. **Codex MCP server registration.** Run `codex mcp list` and verify the `rdy` stdio server (`rdy mcp`) is listed and `enabled`, and verify `rdy_session` (actor `agent:codex`, run `doctor`, role `reader`) and `rdy_instructions` are reachable.
   - Remind the user that every other `rdy_*` MCP tool requires the `kungfu` token returned by `rdy_instructions`, and any `W_KUNGFU` warning requires stopping immediately to reload `rdy_instructions`.
   - If `rdy` MCP is missing or disabled: instruct the user to reinstall or enable the `rdy` plugin (`codex plugin add rdy@rdy`) and ensure `rdy` is on `PATH`.

3. **Store health (when inside a project).** Run `rdy status`, `rdy tensions`, and `rdy suspects` read-only.
   - No store in the current folder: report that no `.rdy/` store was found and note that `rdy:rdy-start` can initialize one after confirmation (not an error by itself).
   - Store found: summarize landing count, suspect count, and any open tensions.

4. **Project setup note.** Check read-only whether `CLAUDE.md` and `AGENTS.md` (if present in the project root) start with `rdy`'s instruction note. Report if missing without modifying them.

5. **Tier-2 local `PreToolUse` guard and stale-path check.**
   - Check `node -v` (`>= 18` required for `scripts/rdy-guard.mjs`).
   - Inspect user hooks (`$CODEX_HOME/hooks.json` or `~/.codex/hooks.json`) and project hooks (`./.codex/hooks.json`) read-only for `PreToolUse` entries invoking `rdy-guard.mjs`.
   - If no `rdy-guard.mjs` hook is registered: report that Tier-1 is active and Tier-2 local guard is optional; show the preview command `node scripts/install-hooks.mjs --scope user --dry-run` (or `--scope project --dry-run`).
   - If `rdy-guard.mjs` IS registered: extract the exact script path referenced inside each `hooks.json` command and check that it actually exists on disk (`fs.existsSync(guardPath)`). If the referenced path does NOT exist on disk (for example a stale versioned plugin cache path after upgrading the plugin), flag it immediately as a broken guard path and instruct the user to refresh it with `node scripts/install-hooks.mjs --scope user` (or `--scope project`).

End with one summary line: either all checks passed, or the first concrete fix to run.
