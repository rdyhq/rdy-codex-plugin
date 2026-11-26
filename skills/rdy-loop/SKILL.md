---
name: rdy-loop
description: Run the daily rdy authoring loop in Codex: rdy_session, rdy_instructions, brief, write, tensions/suspects/plan check, propose, and stop before human approval. Use when invoking rdy:rdy-loop or updating plans and decisions in rdy.
---

# Daily rdy agent loop in Codex

An agent reads, drafts, and proposes. Only the person approves.

Requires **rdy >= 0.54.0**. Live rules returned by `rdy_instructions` always win over this summary.

## The loop

1. **Start session and load rules.** Call `rdy_session` (actor `agent:codex`, a descriptive `run`, and your `role`) and call `rdy_instructions` with `load: ["rdy:<ruleset>"]` for the rulesets your task needs.
2. **Pass `kungfu` on every call.** Include the returned `kungfu` token (`kf-<8 lowercase hex chars>`) on every subsequent `rdy_*` MCP call (except `rdy_session` and `rdy_instructions`). Never hardcode or reuse stale hashes across updates.
3. **Stop and reload on `W_KUNGFU`.** If `rdy mcp` returns `W_KUNGFU`, stop immediately, call `rdy_instructions` to load the updated rulesets and fresh `kungfu` token, and resume only with the new token.
4. **Brief before writing.** Call `rdy_brief` on every block you intend to modify (or on the parent container when creating a new block).
5. **Write in a view.** Call `rdy_write` (and `rdy_decide` for decisions recorded in the person's own words) with the required briefing token.
6. **Check before proposing.** Run `rdy_tensions`, `rdy_suspects`, and `rdy_plan` on your view. Clear every suspect or tension introduced by your edits.
7. **Propose and stop.** Call `rdy_propose` with a clear title and summary, call `rdy_site` for `proposal:P-...@N`, show the exact proposal reference to the person, and stop.

## Human-only approval boundary

- Only the person approves and lands changes by running `rdy approve P-...@N` directly in their own terminal.
- Set `RDY_ACTOR=agent:codex` on every shell `rdy` command.
- When the optional Tier-2 local `PreToolUse` guard (`scripts/rdy-guard.mjs`) is installed, it fails closed with `deny` on any `rdy_*` MCP call missing a valid `kf-<8 hex>` token, on all 9 human-act MCP tools (`rdy_land`, `rdy_tag`, `rdy_answer`, `rdy_dispute`, `rdy_redact`, `rdy_sign`, `rdy_publish`, `rdy_resolve`, `rdy_auth`), and on guarded shell approval/land/relay commands so the person always runs human acts directly in their terminal.
- If canon moves and a proposal must be rebased, propose a new version and show the new `P-...@N` reference to the person.

## Never

- Never run `rdy approve`, `rdy land`, `rdy tag`, `rdy sign`, `rdy publish`, `rdy redact`, `rdy answer`, or `rdy dispute` (except read-only `rdy dispute list`) as an agent.
- Never edit `.rdy/` internals directly.
- Never ask the person to paste secrets, keys, or passwords.
