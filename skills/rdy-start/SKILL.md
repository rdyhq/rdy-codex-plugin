---
name: rdy-start
description: Set up rdy (>= 0.54.0) in the current folder and walk the person through a first plan up to an unlanded proposal that only they approve. Use when the person invokes rdy:rdy-start or asks to start using rdy in Codex.
---

# Start with rdy in Codex

Goal: take a folder from scratch to an initial unlanded proposal ready for the person's own review and terminal approval.

## 1. Verify prerequisites (`rdy >= 0.54.0`)

Run the read-only checks in `rdy:rdy-doctor` first and report each check in one line. If `rdy` is missing or older than **0.54.0** (the first release that emits `kf-<8 lowercase hex>` `kungfu` tokens), stop and point the person to https://getrdy.dev. Never download or install `rdy`.

## 2. Open or initialize the store (ask first)

- Check whether the current folder already contains an `rdy` project (`rdy status`). If it does, open it as-is; never re-initialize it or edit `.rdy/` directly.
- Otherwise, ask the person before running `rdy init`: "Initialize a new `rdy` store in this folder?" Continue only after they say yes.
- Check whether `CLAUDE.md` and `AGENTS.md` already start with `rdy`'s setup note. If missing, ask before running `rdy setup`.
- If the store was just created after the `rdy` MCP server started, ask the person to restart or reconnect the `rdy` MCP server so it binds to the new store.

## 3. Start the session and load rules

1. Call `rdy_session` with actor `agent:codex`, a run name for this task (for example `first-plan`), and role `writer`.
2. Call `rdy_instructions` with `load: ["rdy:<ruleset>"]` for the rulesets it lists.
3. Pass the returned `kungfu` token (`kf-<8 lowercase hex chars>`) on every subsequent `rdy_*` MCP call (except `rdy_session` and `rdy_instructions`).
4. If `rdy mcp` ever returns `W_KUNGFU`, stop immediately and call `rdy_instructions` again to reload before continuing. `rdy`'s live rules from `rdy_instructions` win over this skill.
5. Set `RDY_ACTOR=agent:codex` on every shell `rdy` command you run.

## 4. Draft a first unlanded proposal

1. Ask what the person wants to plan (offer a neutral example such as a garden planner app if they want a sandbox).
2. Propose a concise folder and document outline using types from `rdy_schema`, and wait for their go-ahead.
3. Brief the parent before writing (`rdy_brief`), write a short overview (`rdy_write`), and ask for one rule that must hold so you record it in their words (`rdy_decide`).
4. Run `rdy_tensions`, `rdy_suspects`, and `rdy_plan` on your view and resolve anything your writes introduced.
5. Open a single proposal with `rdy_propose` using a plain title and summary.

## 5. Present the proposal and stop

- Report the exact proposal reference (`P-...@1`) and plain summary.
- Call `rdy_site` with scope `proposal:P-...@1` to share the preview link and any warnings.
- Tell the person to review and run `rdy approve P-...@1` directly in their own terminal.
- State clearly that Codex never approves, lands, or tags on its own authority.

## Never

- Never approve, land, tag, sign, publish, redact, or dispute on your own judgment.
- Never edit files inside `.rdy/`, a working copy, or a rendered site directly.
- Never embed or guess `kf-...` ruleset hashes; always read them fresh from `rdy_instructions`.
- Never ask the person to paste a key, token, or password.
