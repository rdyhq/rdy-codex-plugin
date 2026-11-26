#!/usr/bin/env node
/**
 * tests/guard.test.mjs — Offline test suite for scripts/rdy-guard.mjs and
 * scripts/install-hooks.mjs.
 *
 * Zero external dependencies. Never touches real ~/.codex/.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  runMain,
  evaluateRawInput,
} from "../scripts/rdy-guard.mjs";
import {
  SHELL_MATCHER,
  MCP_MATCHER,
} from "../scripts/install-hooks.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const GUARD_SCRIPT = path.join(REPO_ROOT, "scripts", "rdy-guard.mjs");
const INSTALLER_SCRIPT = path.join(REPO_ROOT, "scripts", "install-hooks.mjs");

const VALID_KUNGFU = "kf-0a1b2c3d";
const FORBIDDEN_TOP_KEYS = ["decision", "continue", "stopReason", "suppressOutput"];

function runGuardCli(rawInput) {
  const res = spawnSync(process.execPath, [GUARD_SCRIPT], {
    input: rawInput,
    encoding: "utf8",
    timeout: 10000,
  });
  assert.equal(res.error, undefined, `guard spawn failed: ${res.error}`);
  assert.equal(
    res.status,
    0,
    `guard MUST ALWAYS exit 0 (never fail-open exit 1), got status=${res.status}, stderr=${res.stderr}`
  );
  return {
    status: res.status,
    stdout: res.stdout || "",
    stderr: res.stderr || "",
  };
}

function assertProtocolSafe(stdout) {
  if (stdout.trim().length === 0) {
    return null;
  }
  const parsed = JSON.parse(stdout);
  for (const forbidden of FORBIDDEN_TOP_KEYS) {
    assert.equal(
      Object.prototype.hasOwnProperty.call(parsed, forbidden),
      false,
      `stdout emitted forbidden top-level key "${forbidden}": ${stdout}`
    );
  }
  assert.ok(
    parsed.hookSpecificOutput && typeof parsed.hookSpecificOutput === "object",
    `expected hookSpecificOutput object: ${stdout}`
  );
  assert.equal(parsed.hookSpecificOutput.hookEventName, "PreToolUse");
  assert.notEqual(
    parsed.hookSpecificOutput.permissionDecision,
    "ask",
    `must never emit unsupported permissionDecision: "ask": ${stdout}`
  );
  assert.notEqual(
    parsed.hookSpecificOutput.permissionDecision,
    "allow",
    `must never emit unsupported standalone permissionDecision: "allow": ${stdout}`
  );
  assert.equal(parsed.hookSpecificOutput.permissionDecision, "deny");
  assert.equal(
    typeof parsed.hookSpecificOutput.permissionDecisionReason,
    "string"
  );
  assert.ok(
    parsed.hookSpecificOutput.permissionDecisionReason.trim().length > 0,
    `permissionDecisionReason must be non-empty: ${stdout}`
  );
  return parsed;
}

function assertDeny(payloadOrRaw, reasonRe = null) {
  const raw =
    typeof payloadOrRaw === "string"
      ? payloadOrRaw
      : JSON.stringify(payloadOrRaw);
  const { stdout } = runGuardCli(raw);
  assert.ok(stdout.trim().length > 0, `expected JSON deny, got silent allow for: ${raw}`);
  const parsed = assertProtocolSafe(stdout);
  if (reasonRe) {
    assert.match(
      parsed.hookSpecificOutput.permissionDecisionReason,
      reasonRe,
      `deny reason mismatch for ${raw}: ${parsed.hookSpecificOutput.permissionDecisionReason}`
    );
  }
  return parsed;
}

function assertAllow(payloadOrRaw) {
  const raw =
    typeof payloadOrRaw === "string"
      ? payloadOrRaw
      : JSON.stringify(payloadOrRaw);
  const { stdout } = runGuardCli(raw);
  assertProtocolSafe(stdout);
  assert.equal(
    stdout,
    "",
    `expected silent allow (empty stdout), got: ${stdout} for input: ${raw}`
  );
}

function runInstallerCli(args, envOverrides = {}) {
  const env = { ...process.env, ...envOverrides };
  const res = spawnSync(process.execPath, [INSTALLER_SCRIPT, ...args], {
    env,
    encoding: "utf8",
    timeout: 10000,
  });
  assert.equal(res.error, undefined, `installer spawn failed: ${res.error}`);
  return {
    status: res.status,
    stdout: res.stdout || "",
    stderr: res.stderr || "",
  };
}

function assertNoUtf8Bom(filePath) {
  const buf = fs.readFileSync(filePath);
  const hasBom =
    buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
  assert.equal(hasBom, false, `file must not contain UTF-8 BOM: ${filePath}`);
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

// ============================================================================
// 1. Kungfu format & corrupt/malformed payload gate
// ============================================================================

test("MCP deny: missing kungfu on mcp__rdy__rdy_write", () => {
  assertDeny(
    { tool_name: "mcp__rdy__rdy_write", tool_input: { ops: [] } },
    /rdy_instructions/i
  );
});

test("MCP deny: blank kungfu string", () => {
  assertDeny(
    { tool_name: "mcp__rdy__rdy_write", tool_input: { kungfu: "" } },
    /rdy_instructions/i
  );
});

test("MCP deny: whitespace-only kungfu", () => {
  assertDeny(
    { tool_name: "mcp__rdy__rdy_write", tool_input: { kungfu: "   " } },
    /rdy_instructions/i
  );
});

test("MCP deny: placeholder kungfu", () => {
  assertDeny(
    { tool_name: "mcp__rdy__rdy_write", tool_input: { kungfu: "kf-xxxxxxxx" } },
    /rdy_instructions/i
  );
});

test("MCP deny: uppercase hex kungfu", () => {
  assertDeny(
    { tool_name: "mcp__rdy__rdy_write", tool_input: { kungfu: "kf-0A1B2C3D" } },
    /rdy_instructions/i
  );
});

test("MCP deny: too-short kungfu (7 hex chars)", () => {
  assertDeny(
    { tool_name: "mcp__rdy__rdy_write", tool_input: { kungfu: "kf-58f1c1e" } },
    /rdy_instructions/i
  );
});

test("MCP deny: too-long kungfu (9 hex chars)", () => {
  assertDeny(
    { tool_name: "mcp__rdy__rdy_write", tool_input: { kungfu: "kf-0a1b2c3d0" } },
    /rdy_instructions/i
  );
});

test("MCP deny: non-string kungfu (number, null, array)", () => {
  assertDeny({ tool_name: "mcp__rdy__rdy_write", tool_input: { kungfu: 12345678 } });
  assertDeny({ tool_name: "mcp__rdy__rdy_write", tool_input: { kungfu: null } });
  assertDeny({ tool_name: "mcp__rdy__rdy_write", tool_input: { kungfu: [VALID_KUNGFU] } });
});

test("MCP deny: omitted tool_input on non-exempt mcp__rdy__rdy_write", () => {
  assertDeny({ tool_name: "mcp__rdy__rdy_write" });
});

test("MCP deny: nested-only ops[].fields.kungfu without top-level kungfu", () => {
  assertDeny(
    {
      tool_name: "mcp__rdy__rdy_write",
      tool_input: {
        ops: [{ op: "edit", fields: { kungfu: VALID_KUNGFU } }],
      },
    },
    /rdy_instructions/i
  );
});

test("Payload deny: missing, empty, or non-string tool_name", () => {
  assertDeny({ tool_input: { command: "ls" } });
  assertDeny({ tool_name: "", tool_input: { command: "ls" } });
  assertDeny({ tool_name: 42, tool_input: { command: "ls" } });
  assertDeny({ tool_name: null, tool_input: { command: "ls" } });
});

test("Payload deny: empty stdin, malformed JSON, non-object root payload", () => {
  assertDeny("");
  assertDeny("   \n  ");
  assertDeny("{corrupt json");
  assertDeny("[]");
  assertDeny('"plain string"');
  assertDeny("null");
  assertDeny("123");
});

test("Payload deny: non-plain-object tool_input on rdy_* MCP and exempt tools", () => {
  assertDeny({ tool_name: "mcp__rdy__rdy_write", tool_input: null });
  assertDeny({ tool_name: "mcp__rdy__rdy_write", tool_input: [] });
  assertDeny({ tool_name: "mcp__rdy__rdy_write", tool_input: "bad" });
  assertDeny({ tool_name: "mcp__rdy__rdy_session", tool_input: [] });
  assertDeny({ tool_name: "mcp__rdy__rdy_instructions", tool_input: null });
});

test("Payload deny: non-object or omitted tool_input on all 4 matched shell tools", () => {
  for (const shellTool of ["Bash", "PowerShell", "exec_command", "shell_command"]) {
    assertDeny({ tool_name: shellTool });
    assertDeny({ tool_name: shellTool, tool_input: null });
    assertDeny({ tool_name: shellTool, tool_input: [] });
    assertDeny({ tool_name: shellTool, tool_input: "ls" });
  }
});

test("Crash safety: top-level try/catch emits JSON deny and exits 0 on runtime error", () => {
  let captured = "";
  const exitCode = runMain({
    readStdin() {
      throw new Error("simulated stdin I/O failure");
    },
    writeStdout(out) {
      captured += out;
    },
  });
  assert.equal(exitCode, 0, "top-level catch MUST return exit code 0 (never 1)");
  const parsed = assertProtocolSafe(captured);
  assert.match(
    parsed.hookSpecificOutput.permissionDecisionReason,
    /simulated stdin I\/O failure/
  );
});

// ============================================================================
// 2. Allowed MCP pass-through & server scoping
// ============================================================================

test("MCP allow: valid kungfu on non-approval rdy_* MCP tools", () => {
  for (const tn of [
    "mcp__rdy__rdy_write",
    "mcp__rdy__rdy_propose",
    "mcp__rdy__rdy_status",
    "mcp__rdy__rdy_brief",
    "mcp__rdy__rdy_revoke",
    "mcp__rdy__rdy_auth_status",
    "mcp__rdy__rdy_resolve_list",
    "rdy_write",
    "mcp__local-rdy__rdy_status",
  ]) {
    assertAllow({ tool_name: tn, tool_input: { kungfu: VALID_KUNGFU } });
  }
});

test("MCP allow: rdy_session and rdy_instructions exempt without kungfu", () => {
  assertAllow({ tool_name: "mcp__rdy__rdy_session", tool_input: {} });
  assertAllow({ tool_name: "mcp__rdy__rdy_session" });
  assertAllow({ tool_name: "mcp__rdy__rdy_instructions", tool_input: { load: ["rdy:core"] } });
  assertAllow({ tool_name: "mcp__rdy__rdy_instructions" });
  assertAllow({ tool_name: "rdy_session", tool_input: {} });
  assertAllow({ tool_name: "mcp__rdy__rdy_rdy_session", tool_input: {} });
});

test("MCP allow: non-rdy servers pass silently even with omitted or non-object tool_input", () => {
  assertAllow({ tool_name: "mcp__github__rdy_status" });
  assertAllow({ tool_name: "mcp__github__rdy_status", tool_input: [] });
  assertAllow({ tool_name: "mcp__github__rdy_status", tool_input: null });
  assertAllow({ tool_name: "mcp__otherserver__rdy_list" });
  assertAllow({ tool_name: "mcp__otherserver__rdy_list", tool_input: "raw" });
  assertAllow({ tool_name: "mcp__rdy__non_rdy_helper", tool_input: {} });
  assertAllow({ tool_name: "Read", tool_input: { path: "README.md" } });
});

// ============================================================================
// 3. 9-tool human-act MCP approval boundary
// ============================================================================

const NINE_HUMAN_ACT_TOOLS = [
  "rdy_land",
  "rdy_tag",
  "rdy_answer",
  "rdy_dispute",
  "rdy_redact",
  "rdy_sign",
  "rdy_publish",
  "rdy_resolve",
  "rdy_auth",
];

for (const tool of NINE_HUMAN_ACT_TOOLS) {
  test(`MCP deny: 9-tool human-act ${tool} with valid kungfu fails closed`, () => {
    assertDeny(
      {
        tool_name: `mcp__rdy__${tool}`,
        tool_input: { kungfu: VALID_KUNGFU },
      },
      /terminal/i
    );
  });
}

test("MCP deny: repeated rdy_ prefix mcp__rdy__rdy_rdy_land with valid kungfu", () => {
  assertDeny(
    {
      tool_name: "mcp__rdy__rdy_rdy_land",
      tool_input: { kungfu: VALID_KUNGFU },
    },
    /rdy_land/
  );
  assertDeny(
    {
      tool_name: "rdy_rdy_land",
      tool_input: { kungfu: VALID_KUNGFU },
    },
    /rdy_land/
  );
});

// ============================================================================
// 4. Shell approval boundary across Bash, PowerShell, exec_command, shell_command
// ============================================================================

test('Shell deny (Bash): bash -c "rdy approve P-1@1"', () => {
  assertDeny({
    tool_name: "Bash",
    tool_input: { command: 'bash -c "rdy approve P-1@1"' },
  });
});

test('Shell deny (PowerShell): powershell -Command "rdy approve P-1@1"', () => {
  assertDeny({
    tool_name: "PowerShell",
    tool_input: { command: 'powershell -Command "rdy approve P-1@1"' },
  });
});

test('Shell deny (exec_command): cmd /c "rdy approve P-1@1"', () => {
  assertDeny({
    tool_name: "exec_command",
    tool_input: { cmd: 'cmd /c "rdy approve P-1@1"' },
  });
});

test("Shell deny (shell_command): mixed quotes echo \"it's ready\" && rdy approve 'P-1@1'", () => {
  assertDeny({
    tool_name: "shell_command",
    tool_input: { command: "echo \"it's ready\" && rdy approve 'P-1@1'" },
  });
});

test("Shell deny: PowerShell backtick multiline continuation (CRLF and LF)", () => {
  assertDeny({
    tool_name: "PowerShell",
    tool_input: { command: "rdy `\r\n approve P-1@1" },
  });
  assertDeny({
    tool_name: "PowerShell",
    tool_input: { command: "rdy `\n approve P-1@1" },
  });
});

test("Shell deny: POSIX backslash multiline continuation", () => {
  assertDeny({
    tool_name: "Bash",
    tool_input: { command: "rdy \\\n approve P-1@1" },
  });
});

test("Shell deny: PowerShell backtick escapes inside and before verb", () => {
  assertDeny({
    tool_name: "PowerShell",
    tool_input: { command: "rdy a`pprove P-1@1" },
  });
  assertDeny({
    tool_name: "PowerShell",
    tool_input: { command: "rdy `approve P-1@1" },
  });
});

test("Shell deny: POSIX backslash escape and empty-quote split", () => {
  assertDeny({
    tool_name: "Bash",
    tool_input: { command: "rdy a\\pprove P-1@1" },
  });
  assertDeny({
    tool_name: "Bash",
    tool_input: { command: 'rdy ap""prove P-1@1' },
  });
});

test("Shell deny: quoted paths with spaces (--project \"C:\\My Project\" and --project=\"dir with space\")", () => {
  assertDeny({
    tool_name: "PowerShell",
    tool_input: { command: 'rdy --project "C:\\My Project" approve P-1@1' },
  });
  assertDeny({
    tool_name: "Bash",
    tool_input: { command: 'rdy --project="dir with space" approve P-1@1' },
  });
});

test("Shell deny: array tool_input.command with space-containing Windows path", () => {
  assertDeny({
    tool_name: "exec_command",
    tool_input: {
      command: ["rdy", "--project", "C:\\My Project", "approve", "P-1@1"],
    },
  });
  assertDeny({
    tool_name: "exec_command",
    tool_input: {
      cmd: ["rdy", "approve", "P-1@1"],
    },
  });
});

test("Shell deny: non-string elements in array tool_input.command or cmd fail closed", () => {
  assertDeny({
    tool_name: "exec_command",
    tool_input: { command: ["rdy", 123, "status"] },
  });
  assertDeny({
    tool_name: "exec_command",
    tool_input: { cmd: ["echo", null] },
  });
});

test("Shell deny: single-& background split prevents trailing --help bypass", () => {
  assertDeny({
    tool_name: "Bash",
    tool_input: { command: "rdy approve P-1@1 & echo --help" },
  });
});

test("Shell fd redirects: 2>&1 and &> preserve clause semantics", () => {
  assertDeny({
    tool_name: "Bash",
    tool_input: { command: "rdy approve P-1@1 2>&1" },
  });
  assertDeny({
    tool_name: "Bash",
    tool_input: { command: "rdy approve P-1@1 &>out.log" },
  });
  assertAllow({
    tool_name: "Bash",
    tool_input: { command: "rdy approve --help 2>&1" },
  });
});

test("Shell deny: quoted program, command substitution, uppercase RDY.EXE, env prefix, global flags, xargs, tabs, commandLine", () => {
  assertDeny({
    tool_name: "Bash",
    tool_input: { command: '"rdy" approve P-1@1' },
  });
  assertDeny({
    tool_name: "Bash",
    tool_input: { command: "$(command -v rdy) approve P-1@1" },
  });
  assertDeny({
    tool_name: "PowerShell",
    tool_input: { CommandLine: "RDY.EXE approve P-1@1" },
  });
  assertDeny({
    tool_name: "PowerShell",
    tool_input: { commandLine: "&(Get-Command rdy) approve P-1@1" },
  });
  assertDeny({
    tool_name: "Bash",
    tool_input: { command: "rdy\tapprove\tP-1@1" },
  });
  assertDeny({
    tool_name: "Bash",
    tool_input: { command: "env VAR=1 rdy --project dir --json approve P-1@1" },
  });
  assertDeny({
    tool_name: "Bash",
    tool_input: { command: "echo P-1@1 | xargs /opt/bin/rdy-0.54.0 approve" },
  });
});

test("Shell deny: sticky direct-deny beats relayed clause in multi-clause command", () => {
  assertDeny(
    {
      tool_name: "Bash",
      tool_input: {
        command:
          'rdy approve P-1@1 && rdy approve P-2@1 --relayed-by agent:codex --evidence "ok"',
      },
    },
    /never approves as the person/i
  );
});

test("MCP allow: nested prose mentioning rdy_land or tool_name causes zero false deny", () => {
  assertAllow({
    tool_name: "mcp__rdy__rdy_write",
    tool_input: {
      kungfu: VALID_KUNGFU,
      body: '{"tool_name":"mcp__rdy__rdy_land","command":"rdy approve P-1@1"}',
    },
  });
});

test("Shell deny: all direct human-act verbs", () => {
  for (const cmd of [
    "rdy approve P-1@1",
    "rdy tag v0.3.0",
    "rdy answer P-1@1 confirm",
    "rdy dispute open 1234abcd",
    "rdy redact D-123",
    "rdy sign 1234abcd",
    "rdy publish",
  ]) {
    assertDeny(
      { tool_name: "Bash", tool_input: { command: cmd } },
      /never approves as the person/i
    );
  }
});

test("Shell deny: Codex fail-closed on rdy land, rdy redact --dry-run, and --relayed-by", () => {
  for (const cmd of [
    "rdy land P-1@1",
    "rdy redact --dry-run D-123",
    'rdy approve P-1@1 --relayed-by agent:codex --evidence "ok"',
  ]) {
    assertDeny(
      { tool_name: "Bash", tool_input: { command: cmd } },
      /terminal/i
    );
  }
});

test("Shell allow: --help, -h, rdy dispute list, safe reads/propose, non-rdy commands", () => {
  for (const cmd of [
    "rdy approve --help",
    "rdy land -h",
    "rdy --help",
    "rdy -h",
    "rdy dispute list",
    "rdy dispute --json list",
    'rdy --project "C:\\My Project" dispute list',
    "rdy status",
    "rdy propose --title test",
    "rdy tags",
    "rdy publication check",
    "cd rdy-garden && ls",
    "echo rdy is ready to land",
    "git commit -m 'approve the plan'",
  ]) {
    assertAllow({ tool_name: "Bash", tool_input: { command: cmd } });
  }
  assertAllow({
    tool_name: "exec_command",
    tool_input: {
      command: ["rdy", "--project", "C:\\My Project", "status"],
    },
  });
});

// ============================================================================
// 4b. Hostile Round 1 regression tests (P1-1, P1-2, P1-3, P2-1)
// ============================================================================

test("P1-1: invoking rdy-guard.mjs and install-hooks.mjs via directory junction/symlink still enforces fail-closed", () => {
  withTempDir((tmp) => {
    const linkDir = path.join(tmp, "linked-plugin");
    fs.symlinkSync(
      REPO_ROOT,
      linkDir,
      process.platform === "win32" ? "junction" : "dir"
    );
    try {
      const linkedGuard = path.join(linkDir, "scripts", "rdy-guard.mjs");
      const guardRes = spawnSync(process.execPath, [linkedGuard], {
        input: JSON.stringify({
          tool_name: "mcp__rdy__rdy_land",
          tool_input: { kungfu: VALID_KUNGFU },
        }),
        encoding: "utf8",
        timeout: 10000,
      });
      assert.equal(guardRes.error, undefined);
      assert.equal(guardRes.status, 0);
      assert.ok(
        (guardRes.stdout || "").trim().length > 0,
        "linked guard must emit JSON deny (never silent allow)"
      );
      assertProtocolSafe(guardRes.stdout);

      const linkedInstaller = path.join(linkDir, "scripts", "install-hooks.mjs");
      const codexHome = path.join(tmp, "codex-home");
      const instRes = spawnSync(process.execPath, [linkedInstaller], {
        env: { ...process.env, CODEX_HOME: codexHome },
        encoding: "utf8",
        timeout: 10000,
      });
      assert.equal(instRes.error, undefined);
      assert.notEqual(
        instRes.status,
        0,
        "linked install-hooks.mjs with no args must refuse with non-zero exit"
      );
      assert.equal(fs.existsSync(codexHome), false);
    } finally {
      try {
        fs.unlinkSync(linkDir);
      } catch {
        // Ignore if already unlinked
      }
    }
  });
});

test("P1-2: trailing --help / -h cannot bypass via comments, block comments, subshells, --, quotes, or value flags", () => {
  for (const [tool, cmd] of [
    ["Bash", "rdy approve P-1@1 # --help"],
    ["Bash", "rdy land P-1@1 # -h"],
    ["PowerShell", "rdy approve P-1@1 <# --help #>"],
    ["Bash", "rdy approve P-1@1 $(true --help)"],
    ["Bash", "rdy approve P-1@1 `true --help`"],
    ["Bash", 'rdy tag v0.3.0 -m "--help"'],
    ["Bash", "rdy tag v0.3.0 -m --help"],
    ["Bash", "rdy tag -- -h"],
    ["Bash", 'rdy approve P-1@1 --reason "--help"'],
    ["Bash", 'bash -c "rdy approve P-1@1 # --help"'],
    ["PowerShell", 'powershell -Command "rdy approve P-1@1 <# --help #>"'],
  ]) {
    assertDeny({ tool_name: tool, tool_input: { command: cmd } });
  }
});

test("P1-3a: cmd.exe caret (^) escapes and line continuations fail closed", () => {
  for (const [tool, cmd] of [
    ["exec_command", "rdy a^pprove P-1@1"],
    ["exec_command", "r^d^y approve P-1@1"],
    ["exec_command", "rdy ^\r\napprove P-1@1"],
    ["exec_command", 'cmd /c "rdy a^pprove P-1@1"'],
  ]) {
    assertDeny({ tool_name: tool, tool_input: { command: cmd } });
  }
});

test("P1-3b: PowerShell scriptblocks, dot-source call operator, and Unicode smart quotes fail closed", () => {
  for (const cmd of [
    "&{rdy approve P-1@1}",
    ".{rdy approve P-1@1}",
    "{rdy approve P-1@1}.Invoke()",
    "& { rdy publish}",
    '."rdy" approve P-1@1',
    ".'rdy' approve P-1@1",
    "rdy \u201capprove\u201d P-1@1",
    "rdy ap\u201c\u201dprove P-1@1",
  ]) {
    assertDeny({ tool_name: "PowerShell", tool_input: { command: cmd } });
  }
});

test("P1-3c: cross-line comment quote isolation, escaped spaces in flag values, and attached I/O redirects fail closed", () => {
  for (const [tool, cmd] of [
    ["Bash", "# don't forget\nrdy --project \"C:\\My Project\" approve P-1@1 'x'"],
    ["Bash", "rdy --project /tmp/my\\ dir approve P-1@1"],
    ["PowerShell", "rdy --project C:\\My` Dir approve P-1@1"],
    ["Bash", "rdy publish>out.txt"],
    ["Bash", "rdy approve<in.txt P-1@1"],
    ["Bash", "rdy 2>err.txt approve P-1@1"],
  ]) {
    assertDeny({ tool_name: tool, tool_input: { command: cmd } });
  }
});

test("P2-1: installer rejects flag-swallowing and empty = values on --guard-path and --project-dir with zero writes", () => {
  withTempDir((tmp) => {
    const codexHome = path.join(tmp, "codex-home");
    const badInvocations = [
      ["--scope", "user", "--guard-path", "--dry-run"],
      ["--scope", "user", "--guard-path="],
      ["--scope", "user", "--guard-path=   "],
      ["--scope", "user", "--guard-path", path.join(tmp, "not-the-guard.mjs")],
      ["--scope", "project", "--project-dir", "--dry-run"],
      ["--scope", "project", "--project-dir="],
      ["--scope", "project", "--project-dir=   "],
    ];

    for (const args of badInvocations) {
      const res = runInstallerCli(args, { CODEX_HOME: codexHome });
      assert.notEqual(
        res.status,
        0,
        `expected non-zero exit for bad args: ${args.join(" ")}`
      );
    }

    assert.equal(
      fs.existsSync(codexHome),
      false,
      "rejected installer invocations must not create or mutate CODEX_HOME"
    );
  });
});

// ============================================================================
// 4c. Hostile Round 2 regression tests (P1-R2-1, P1-R2-2, P1-R2-3)
// ============================================================================

test("P1-R2-1: subshell and parameter-expansion flag values do not split outer clauses, while inner subshells still deny", () => {
  for (const [tool, cmd] of [
    ["Bash", "rdy --project $(pwd) approve P-1@1"],
    ["Bash", 'rdy --project "$(pwd)" approve P-1@1'],
    ["Bash", 'rdy --project "$(git rev-parse --show-toplevel)" approve P-1@1'],
    ["PowerShell", "rdy --project $($PWD.Path) approve P-1@1"],
    ["Bash", "rdy --project `git rev-parse --show-toplevel` approve P-1@1"],
    ["Bash", "rdy --project ${HOME}/my\\ dir approve P-1@1"],
    ["PowerShell", "rdy --project ${env:ProgramFiles} approve P-1@1"],
    ["Bash", "echo $(rdy approve P-1@1)"],
    ["Bash", "echo `rdy approve P-1@1`"],
    ["Bash", 'echo "$(rdy approve P-1@1)"'],
    ["Bash", "echo $(echo $(rdy approve P-1@1))"],
    ["Bash", 'rdy approve P-1@1 $(echo ")" --help)'],
  ]) {
    assertDeny({ tool_name: tool, tool_input: { command: cmd } });
  }
});

test("P1-R2-2: POSIX heredoc <<# and <#file redirects do not trigger PowerShell block comment swallowing", () => {
  for (const [tool, cmd] of [
    ["Bash", "cat <<#\n#\nrdy approve P-1@1"],
    ["Bash", "cat <<#\n#\nrdy approve P-1@1 #>"],
    ["Bash", "touch '#tmp' && <#tmp rdy approve P-1@1"],
  ]) {
    assertDeny({ tool_name: tool, tool_input: { command: cmd } });
  }
});

test("P1-R2-2 perf: 50k unclosed <# markers stay strict O(N) (<100ms) and still deny trailing verb", () => {
  const cmd = "<#".repeat(50000) + " ; rdy approve P-1@1";
  const t0 = Date.now();
  const res = evaluateRawInput(
    JSON.stringify({ tool_name: "PowerShell", tool_input: { command: cmd } })
  );
  const elapsedMs = Date.now() - t0;
  assert.equal(res.decision, "deny");
  assert.ok(
    elapsedMs < 100,
    `expected <100ms for 50k unclosed <# markers, took ${elapsedMs}ms`
  );
});

test("P1-R2-3: Windows trailing backslash in double-quoted paths, PowerShell backtick quotes, and CMD doubled quotes fail closed", () => {
  for (const [tool, cmd] of [
    ["PowerShell", 'echo "C:\\Temp\\" ; rdy --project "C:\\My Dir" approve P-1@1'],
    ["PowerShell", 'echo "a`"b" ; rdy approve P-1@1'],
    ["exec_command", 'echo "a""b" & rdy approve P-1@1'],
  ]) {
    assertDeny({ tool_name: tool, tool_input: { command: cmd } });
  }
});

// ============================================================================
// 4d. Hostile Round 3 regression tests (P1-R3-1)
// ============================================================================

test("P1-R3-1a: PowerShell @(...) array subexpressions fail closed", () => {
  for (const cmd of [
    "@(rdy approve P-1@1)",
    "echo @(rdy approve P-1@1)",
    '@(rdy --project "C:\\My Dir" approve P-1@1)',
    "rdy --project @(Get-Location) approve P-1@1",
  ]) {
    assertDeny({ tool_name: "PowerShell", tool_input: { command: cmd } });
  }
});

test("P1-R3-1b: non-overlapping childSpans prevents truncation bypass and catches backticks inside nested double quotes", () => {
  const padded = `echo $( $($($(echo ${"a".repeat(3000)}))) ; rdy --project "C:\\My Dir" approve P-1@1 )`;
  assertDeny({ tool_name: "PowerShell", tool_input: { command: padded } });
  assertDeny({ tool_name: "Bash", tool_input: { command: padded } });

  // Both escaped \`...\` and unescaped `...` inside nested double quotes
  assertDeny({
    tool_name: "Bash",
    tool_input: {
      command:
        'echo $(echo "hello \\`rdy --project \\"my dir\\" approve P-1@1\\`")',
    },
  });
  assertDeny({
    tool_name: "Bash",
    tool_input: {
      command:
        'echo $(echo "hello `rdy --project \\"my dir\\" approve P-1@1`")',
    },
  });
  // Preserve program-substitution tail inside nested subshell
  assertDeny({
    tool_name: "Bash",
    tool_input: {
      command: "echo $( $(command -v rdy) approve P-1@1 )",
    },
  });
});

test("P1-R3-1b perf: 1,000-level nested subshell with 3,000-char padding stays O(N) (<100ms) and still denies", () => {
  const cmd =
    "echo " +
    "$(".repeat(1000) +
    "echo " +
    "a".repeat(3000) +
    ")".repeat(999) +
    ' ; rdy --project "C:\\My Dir" approve P-1@1 )';
  const t0 = Date.now();
  const res = evaluateRawInput(
    JSON.stringify({ tool_name: "PowerShell", tool_input: { command: cmd } })
  );
  const elapsedMs = Date.now() - t0;
  assert.equal(res.decision, "deny");
  assert.ok(
    elapsedMs < 100,
    `expected <100ms for 1,000-level nested subshell, took ${elapsedMs}ms`
  );
});

// ============================================================================
// 4e. Hostile Round 4 regression tests (P1-R4-1)
// ============================================================================

test("P1-R4-1: nested shell wrappers (bash/sh/powershell/pwsh/cmd) unwrap bounded-depth scripts and fail closed", () => {
  for (const [tool, cmd] of [
    ["Bash", "bash -c 'rdy approve P-1@1 $(true --help)'"],
    ["Bash", `bash -c 'rdy --project "My Dir" approve P-1@1'`],
    ["Bash", `sh -c "rdy --project 'My Dir' approve P-1@1"`],
    ["PowerShell", `powershell -Command 'rdy --project "C:\\My Dir" approve P-1@1'`],
    ["PowerShell", `pwsh -c "rdy --project 'C:\\My Dir' approve P-1@1"`],
    ["exec_command", 'cmd /c "rdy --project ""C:\\My Dir"" approve P-1@1"'],
    ["exec_command", 'cmd /c "r^d^y --project ""C:\\My Dir"" a^pprove P-1@1"'],
    ["Bash", `/bin/bash -lc 'rdy --project "My Dir" approve P-1@1'`],
    ["exec_command", 'C:\\Windows\\System32\\cmd.exe /s /c "rdy --project ""C:\\My Dir"" approve P-1@1"'],
    ["PowerShell", `powershell -NoProfile -ExecutionPolicy Bypass -Command "bash -c 'rdy --project \\"My Dir\\" approve P-1@1'"`],
    ["Bash", `echo $(bash -c 'rdy --project "My Dir" approve P-1@1')`],
  ]) {
    assertDeny({ tool_name: tool, tool_input: { command: cmd } });
  }

  // Array-form shell wrapper commands
  assertDeny({
    tool_name: "exec_command",
    tool_input: {
      command: ["bash", "-c", 'rdy --project "My Dir" approve P-1@1'],
    },
  });
  assertDeny({
    tool_name: "exec_command",
    tool_input: {
      cmd: ["cmd", "/s", "/c", 'rdy --project "C:\\My Dir" approve P-1@1'],
    },
  });
});

test("P1-R4-1: PowerShell -EncodedCommand (-e/-ec/-enc) UTF-16LE Base64 decodes and enforces guard boundary", () => {
  const encodedApprove = Buffer.from("rdy approve P-1@1", "utf16le").toString(
    "base64"
  );
  const encodedProjectApprove = Buffer.from(
    'rdy --project "C:\\My Dir" approve P-1@1',
    "utf16le"
  ).toString("base64");
  const encodedStatus = Buffer.from("rdy status", "utf16le").toString("base64");

  assert.equal(
    encodedApprove,
    "cgBkAHkAIABhAHAAcAByAG8AdgBlACAAUAAtADEAQAAxAA=="
  );

  for (const [tool, input] of [
    ["PowerShell", { command: `powershell -EncodedCommand ${encodedApprove}` }],
    ["PowerShell", { command: `powershell -e ${encodedApprove}` }],
    ["PowerShell", { command: `pwsh -ec "${encodedApprove}"` }],
    ["PowerShell", { command: `powershell -NoProfile -enc ${encodedProjectApprove}` }],
    ["exec_command", { command: ["powershell", "-EncodedCommand", encodedApprove] }],
    ["exec_command", { cmd: ["pwsh.exe", "-ec", encodedProjectApprove] }],
  ]) {
    assertDeny({ tool_name: tool, tool_input: input });
  }

  // Benign encoded command (rdy status) passes silently
  assertAllow({
    tool_name: "PowerShell",
    tool_input: { command: `powershell -EncodedCommand ${encodedStatus}` },
  });
  assertAllow({
    tool_name: "exec_command",
    tool_input: { command: ["powershell", "-EncodedCommand", encodedStatus] },
  });
});

test("Shell linear-time O(N) guard check on 100KB adversarial command", () => {
  const bigCmd = "rdy -a ".repeat(15000) + "status";
  const t0 = Date.now();
  const res = evaluateRawInput(
    JSON.stringify({ tool_name: "Bash", tool_input: { command: bigCmd } })
  );
  const elapsedMs = Date.now() - t0;
  assert.equal(res.decision, "allow");
  assert.ok(
    elapsedMs < 500,
    `expected O(N) evaluation under 500ms, took ${elapsedMs}ms`
  );
});

// ============================================================================
// 5. scripts/install-hooks.mjs isolated temp-dir tests
// ============================================================================

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rdy-codex-hooks-test-"));
  try {
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("Installer: bare no-arg invocation refuses with non-zero exit and zero writes", () => {
  withTempDir((tmp) => {
    const codexHome = path.join(tmp, "codex-home");
    const res = runInstallerCli([], { CODEX_HOME: codexHome });
    assert.notEqual(res.status, 0, "bare no-arg run must fail with non-zero exit");
    assert.equal(fs.existsSync(codexHome), false, "bare run must not create CODEX_HOME");
  });
});

test("Installer: --scope user --dry-run previews without writing files", () => {
  withTempDir((tmp) => {
    const codexHome = path.join(tmp, "codex-home");
    const res = runInstallerCli(["--scope", "user", "--dry-run"], {
      CODEX_HOME: codexHome,
    });
    assert.equal(res.status, 0, `dry-run failed: ${res.stderr}`);
    assert.match(res.stdout, /\[dry-run\]/);
    assert.match(res.stdout, /rdy-guard\.mjs/);
    assert.equal(fs.existsSync(codexHome), false, "dry-run must not write files");
  });
});

test("Installer: --scope user respects CODEX_HOME, normalizes Windows path with spaces, UTF-8 without BOM", () => {
  withTempDir((tmp) => {
    const codexHome = path.join(tmp, "codex-home");
    const spacedGuard = path.join(tmp, "My Plugin Dir", "scripts", "rdy-guard.mjs");
    const res = runInstallerCli(
      ["--scope", "user", "--guard-path", spacedGuard],
      { CODEX_HOME: codexHome }
    );
    assert.equal(res.status, 0, `install failed: ${res.stderr}`);
    const hooksPath = path.join(codexHome, "hooks.json");
    assert.equal(fs.existsSync(hooksPath), true);
    assertNoUtf8Bom(hooksPath);

    const parsed = JSON.parse(fs.readFileSync(hooksPath, "utf8"));
    assert.equal(parsed.hooks.PreToolUse.length, 2);
    assert.equal(parsed.hooks.PreToolUse[0].matcher, SHELL_MATCHER);
    assert.equal(parsed.hooks.PreToolUse[1].matcher, MCP_MATCHER);
    for (const group of parsed.hooks.PreToolUse) {
      assert.equal(group.hooks.length, 1);
      assert.equal(group.hooks[0].timeout, 10);
      assert.ok(group.hooks[0].statusMessage.length > 0);
      const cmd = group.hooks[0].command;
      assert.equal(cmd.includes("\\"), false, `command must use forward slashes: ${cmd}`);
      assert.match(cmd, /^node ".*My Plugin Dir\/scripts\/rdy-guard\.mjs"$/);
    }
  });
});

test("Installer: idempotent re-run deduplicates stale cache paths, preserves unrelated hooks, creates backup", () => {
  withTempDir((tmp) => {
    const codexHome = path.join(tmp, "codex-home");
    fs.mkdirSync(codexHome, { recursive: true });
    const hooksPath = path.join(codexHome, "hooks.json");

    const seed = {
      hooks: {
        SessionStart: [{ hooks: [{ type: "command", command: "echo hi" }] }],
        PostToolUse: [{ matcher: ".*", hooks: [{ type: "command", command: "echo post" }] }],
        PreToolUse: [
          {
            matcher: "^Bash$",
            hooks: [
              { type: "command", command: 'node "/old/cache/0.2.0/scripts/rdy-guard.mjs"' },
              { type: "command", command: "echo keep-unrelated" },
            ],
          },
          {
            matcher: "^mcp__.*__rdy_.*$",
            hooks: [
              { type: "command", command: 'node "/old/cache/0.2.0/scripts/rdy-guard.mjs"' },
            ],
          },
        ],
      },
    };
    // Write with UTF-8 BOM to also prove incoming BOM stripping!
    fs.writeFileSync(
      hooksPath,
      Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(JSON.stringify(seed, null, 2), "utf8")])
    );

    const r1 = runInstallerCli(["--scope", "user"], { CODEX_HOME: codexHome });
    assert.equal(r1.status, 0, `first merge failed: ${r1.stderr}`);
    assertNoUtf8Bom(hooksPath);

    const after1 = fs.readFileSync(hooksPath, "utf8");
    const parsed1 = JSON.parse(after1);
    assert.deepEqual(parsed1.hooks.SessionStart, seed.hooks.SessionStart);
    assert.deepEqual(parsed1.hooks.PostToolUse, seed.hooks.PostToolUse);
    // 1 preserved unrelated group + 2 canonical rdy-guard groups = 3
    assert.equal(parsed1.hooks.PreToolUse.length, 3);
    assert.equal(after1.includes("0.2.0"), false, "stale cache path must be removed");
    assert.equal(after1.includes("echo keep-unrelated"), true, "unrelated hook must survive");

    const backupsAfter1 = fs
      .readdirSync(codexHome)
      .filter((f) => f.startsWith("hooks.json.bak."));
    assert.equal(backupsAfter1.length, 1, "timestamped backup must be created");

    // Second re-run must be byte-for-byte identical
    const r2 = runInstallerCli(["--scope", "user"], { CODEX_HOME: codexHome });
    assert.equal(r2.status, 0, `second idempotent run failed: ${r2.stderr}`);
    const after2 = fs.readFileSync(hooksPath, "utf8");
    assert.equal(after2, after1, "re-running installer must be strictly idempotent");
  });
});

test("Installer: corrupt existing hooks.json fails closed with non-zero exit and zero writes", () => {
  withTempDir((tmp) => {
    const codexHome = path.join(tmp, "codex-home");
    fs.mkdirSync(codexHome, { recursive: true });
    const hooksPath = path.join(codexHome, "hooks.json");
    const corruptContent = '{"hooks": { broken json';
    fs.writeFileSync(hooksPath, corruptContent, "utf8");

    const res = runInstallerCli(["--scope", "user"], { CODEX_HOME: codexHome });
    assert.notEqual(res.status, 0, "corrupt JSON must fail closed with non-zero exit");
    assert.equal(fs.readFileSync(hooksPath, "utf8"), corruptContent, "corrupt file must remain untouched");
    const backups = fs
      .readdirSync(codexHome)
      .filter((f) => f.startsWith("hooks.json.bak."));
    assert.equal(backups.length, 0, "failed corrupt parse must not write backups");
  });
});

test("Installer: --scope project installs into <project>/.codex/hooks.json and --uninstall cleans up cleanly", () => {
  withTempDir((tmp) => {
    const projectDir = path.join(tmp, "sample-project");
    fs.mkdirSync(projectDir, { recursive: true });

    const rInstall = runInstallerCli([
      "--scope",
      "project",
      "--project-dir",
      projectDir,
    ]);
    assert.equal(rInstall.status, 0, `project install failed: ${rInstall.stderr}`);
    const projectHooks = path.join(projectDir, ".codex", "hooks.json");
    assert.equal(fs.existsSync(projectHooks), true);
    assertNoUtf8Bom(projectHooks);

    // Add an unrelated Stop hook, then uninstall
    const data = JSON.parse(fs.readFileSync(projectHooks, "utf8"));
    data.hooks.Stop = [{ hooks: [{ type: "command", command: "echo bye" }] }];
    fs.writeFileSync(projectHooks, JSON.stringify(data, null, 2) + "\n", "utf8");

    const rUninstall = runInstallerCli([
      "--scope",
      "project",
      "--project-dir",
      projectDir,
      "--uninstall",
    ]);
    assert.equal(rUninstall.status, 0, `uninstall failed: ${rUninstall.stderr}`);
    assertNoUtf8Bom(projectHooks);

    const after = JSON.parse(fs.readFileSync(projectHooks, "utf8"));
    assert.equal(after.hooks.PreToolUse.length, 0, "all rdy-guard PreToolUse entries must be removed");
    assert.deepEqual(after.hooks.Stop, data.hooks.Stop, "unrelated Stop hook must remain intact");
  });
});

// ============================================================================
// Runner
// ============================================================================

export function runAllTests() {
  let passed = 0;
  const failures = [];

  for (const t of tests) {
    try {
      t.fn();
      passed++;
    } catch (err) {
      failures.push({ name: t.name, error: err });
    }
  }

  return { total: tests.length, passed, failures };
}

function isDirectCliRun() {
  if (!process.argv[1]) return false;
  return (
    path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
  );
}

if (isDirectCliRun()) {
  const { total, passed, failures } = runAllTests();
  if (failures.length > 0) {
    for (const f of failures) {
      console.error(`FAIL  ${f.name}\n      ${f.error.stack || f.error.message}`);
    }
    console.error(`\n${passed}/${total} passed, ${failures.length} failed.`);
    process.exit(1);
  }
  console.log(`ok    guard & installer test suite: ${passed}/${total} tests passed`);
  process.exit(0);
}
