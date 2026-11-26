#!/usr/bin/env node
/**
 * rdy-guard.mjs — Local PreToolUse guard for OpenAI Codex (codex-cli >= 0.170.0)
 *
 * Enforces:
 *   1. Top-level fail-closed crash safety: always exits 0; any runtime
 *      error or corrupt payload emits JSON PreToolUse permissionDecision: "deny".
 *   2. Fail-closed kungfu format gate on rdy_* MCP calls: requires
 *      top-level tool_input.kungfu matching /^kf-[0-9a-f]{8}$/ on all non-exempt
 *      rdy_* MCP tools without hardcoding rotating hashes.
 *   3. 9-tool human-act MCP approval boundary: denies rdy_land, rdy_tag,
 *      rdy_answer, rdy_dispute, rdy_redact, rdy_sign, rdy_publish, rdy_resolve,
 *      and rdy_auth with a clear reason directing the person to run the CLI.
 *   4. Shell approval boundary across Bash, PowerShell, exec_command, and
 *      shell_command using a strict O(N) 4-variant normalization pipeline.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ALLOW = Object.freeze({ decision: "allow" });

const CORRUPT_DENY_REASON =
  "rdy: malformed PreToolUse hook JSON payload, tool_name, or tool_input; failing closed.";

const KUNGFU_DENY_REASON =
  'rdy: missing or invalid kungfu token (expected kf-<8 lowercase hex chars>). Call rdy_instructions with load: ["rdy:<ruleset>"] first, then pass its kungfu value on every rdy_* MCP call.';

const SHELL_DIRECT_DENY_REASON =
  "rdy: an agent never approves as the person. Stop and ask the person to run this rdy command directly in their terminal.";

const SHELL_RELAY_DENY_REASON =
  "rdy: only a person approves or lands changes. Codex 0.170.0 cannot prompt via PreToolUse ask, so stop and ask the person to run this rdy command directly in their terminal.";

const KUNGFU_RE = /^kf-[0-9a-f]{8}$/;
const RDY_SERVER_RE = /(?:^|[_:/.-])rdy$/i;
const RDY_BASE_TOOL_RE = /^rdy_[a-z0-9_]+$/;
const RDY_PROGRAM_BASENAME_RE = /^rdy(?:-[a-z0-9._]+)?(?:\.(?:exe|cmd|bat))?$/i;
const POSIX_QUOTES_RE = /(?:"(?:\\.|[^"\\\r\n])*"|'[^'\r\n]*')/g;
const WINDOWS_QUOTES_RE = /(?:"(?:`.|""|[^"`\r\n])*"|'[^'\r\n]*')/g;
const PARAM_EXP_RE = /\$\{[^}\r\n]*\}/g;
const SUBSHELL_HELP_RE = /(^|[\s;|&{(])(--help|-h)(?=[\s;|&})`)]|$)/g;

const HUMAN_ACT_MCP_TOOLS = new Set([
  "rdy_land",
  "rdy_tag",
  "rdy_answer",
  "rdy_dispute",
  "rdy_redact",
  "rdy_sign",
  "rdy_publish",
  "rdy_resolve",
  "rdy_auth",
]);

const SHELL_TOOLS = new Set([
  "Bash",
  "PowerShell",
  "exec_command",
  "shell_command",
]);

const GUARDED_SHELL_VERBS = new Set([
  "approve",
  "tag",
  "answer",
  "dispute",
  "redact",
  "sign",
  "publish",
  "land",
]);

const KNOWN_BOOL_FLAGS = new Set([
  "--json",
  "--no-daemon",
  "--strict",
  "--dry-run",
  "--quiet",
  "-q",
  "--verbose",
  "-v",
  "--version",
  "-V",
  "--help",
  "-h",
]);

const VALUE_TAKING_FLAGS = new Set([
  "-m",
  "--message",
  "--reason",
  "--evidence",
  "--question",
  "--note",
  "--title",
  "--summary",
  "--project",
  "-p",
  "--scope",
  "--view",
  "--actor",
  "--session",
  "--relayed-by",
  "--card",
  "--out",
  "--format",
  "--profile",
  "--because",
  "--reason-class",
]);

const QUOTED_HELP_RE = /["'](--help|-h)["']/g;
const POSIX_ESCAPED_SPACE_RE = /\\[ \t]+/g;
const WINDOWS_ESCAPED_SPACE_RE = /`[ \t]+/g;
const DOT_SOURCE_QUOTE_RE = /(^|[\s;|&{(])\.(?=["'])/g;
const REDIRECT_TOKEN_RE = /^(?:\d*&?>{1,2}|<{1,2})$/;

function hasOwn(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

export function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function deny(reason) {
  const safeReason =
    typeof reason === "string" && reason.trim().length > 0
      ? reason
      : CORRUPT_DENY_REASON;
  return { decision: "deny", reason: safeReason };
}

export function formatDenyOutput(reason) {
  const safeReason =
    typeof reason === "string" && reason.trim().length > 0
      ? reason
      : CORRUPT_DENY_REASON;
  return (
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: safeReason,
      },
    }) + "\n"
  );
}

function canonicalizeRdyTool(rawTool) {
  if (typeof rawTool !== "string" || !rawTool.startsWith("rdy_")) {
    return null;
  }
  let tool = rawTool;
  while (tool.startsWith("rdy_rdy_")) {
    tool = tool.slice(4);
  }
  return RDY_BASE_TOOL_RE.test(tool) ? tool : null;
}

function evaluateRdyMcp(baseTool, payload) {
  const hasToolInput =
    hasOwn(payload, "tool_input") && payload.tool_input !== undefined;

  if (baseTool === "rdy_session" || baseTool === "rdy_instructions") {
    if (hasToolInput && !isPlainObject(payload.tool_input)) {
      return deny(CORRUPT_DENY_REASON);
    }
    return ALLOW;
  }

  if (!hasToolInput || !isPlainObject(payload.tool_input)) {
    return deny(CORRUPT_DENY_REASON);
  }

  const kungfu = hasOwn(payload.tool_input, "kungfu")
    ? payload.tool_input.kungfu
    : undefined;

  if (typeof kungfu !== "string" || !KUNGFU_RE.test(kungfu)) {
    return deny(KUNGFU_DENY_REASON);
  }

  if (HUMAN_ACT_MCP_TOOLS.has(baseTool)) {
    const cliVerb = baseTool.slice(4);
    return deny(
      `rdy: ${baseTool} is a human-only governance act. Codex 0.170.0 cannot prompt via PreToolUse ask, so stop and ask the person to run the corresponding \`rdy ${cliVerb}\` command directly in their terminal.`
    );
  }

  return ALLOW;
}

/**
 * Strip comments per dialect in a single O(N) pass while preserving newlines
 * and quoted strings:
 *   - "posix": unquoted # line comments only (never <# ... #>); \ escapes " in "...".
 *   - "windows": <# ... #> only at start/delimiter (never <<#); unclosed <# sets
 *     noClosingBlockComment = true and emits < (never breaks or rescans); unquoted
 *     # line comments; inside "...", ` and "" escape " while \ is a literal path char.
 */
function stripShellComments(text, dialect) {
  if (text.indexOf("#") === -1) {
    return text;
  }
  const chunks = [];
  const len = text.length;
  let chunkStart = 0;
  let inSingle = false;
  let inDouble = false;
  let noClosingBlockComment = false;

  for (let i = 0; i < len; i++) {
    const ch = text[i];

    if (!inSingle && !inDouble) {
      if (
        dialect === "windows" &&
        !noClosingBlockComment &&
        ch === "<" &&
        i + 1 < len &&
        text[i + 1] === "#" &&
        (i === 0 || /[\s;|&{(]/.test(text[i - 1]))
      ) {
        const endIdx = text.indexOf("#>", i + 2);
        if (endIdx !== -1) {
          if (i > chunkStart) chunks.push(text.slice(chunkStart, i));
          chunks.push(" ");
          i = endIdx + 1;
          chunkStart = i + 1;
          continue;
        }
        noClosingBlockComment = true;
        continue;
      }

      if (ch === "#" && (i === 0 || /[\s;|&{}(]/.test(text[i - 1]))) {
        if (i > chunkStart) chunks.push(text.slice(chunkStart, i));
        while (i < len && text[i] !== "\n" && text[i] !== "\r") {
          i++;
        }
        chunkStart = i;
        continue;
      }
    }

    if (inDouble) {
      if (dialect === "posix") {
        if (ch === "\\" && i + 1 < len) {
          i++;
          continue;
        }
        if (ch === '"') {
          inDouble = false;
        }
        continue;
      }
      if (ch === "`" && i + 1 < len) {
        i++;
        continue;
      }
      if (ch === '"') {
        if (i + 1 < len && text[i + 1] === '"') {
          i++;
          continue;
        }
        inDouble = false;
      }
      continue;
    }

    if (inSingle) {
      if (ch === "'") {
        inSingle = false;
      }
      continue;
    }

    if (ch === '"') {
      inDouble = true;
    } else if (ch === "'") {
      inSingle = true;
    }
  }

  if (chunkStart === 0) {
    return text;
  }
  if (chunkStart < len) {
    chunks.push(text.slice(chunkStart));
  }
  return chunks.join("");
}

const SUBSHELL_PLACEHOLDER_ONLY_RE = /^(?:__SUBSHELL__|\s)+$/;
const RDY_TAIL_RE =
  /(?:^|[\s/\\($@])rdy(?:-[a-z0-9._]+)?(?:\.(?:exe|cmd|bat))?[)`'"]+$/i;

const MAX_WRAPPER_DEPTH = 3;
const MAX_ENCODED_CMD_LEN = 262144;
const WRAPPER_FAST_RE =
  /(?:^|[^a-z0-9_])(?:sh|bash|zsh|dash|ksh|ash|powershell|pwsh|cmd)(?:\.exe)?(?:[^a-z0-9_]|$)/i;
const POSIX_WRAPPER_RE = /^(?:sh|bash|zsh|dash|ksh|ash)(?:\.exe)?$/i;
const PS_WRAPPER_RE = /^(?:powershell|pwsh)(?:\.exe)?$/i;
const CMD_WRAPPER_RE = /^cmd(?:\.exe)?$/i;
const POSIX_EXEC_FLAG_RE = /^(?:-[a-z]*c|--command)$/i;
const PS_EXEC_FLAG_RE = /^[-/](?:c|co|com|comm|comma|comman|command)$/i;
const PS_ENCODED_FLAG_RE = /^[-/](?:e|ec|en|enc[a-z]*)$/i;
const CMD_EXEC_FLAG_RE = /^\/[ck]$/i;
const CMD_SKIP_FLAG_RE = /^\/[a-z](?::[a-z0-9]+)?$/i;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const PS_VALUE_FLAGS = new Set([
  "-executionpolicy",
  "/executionpolicy",
  "-ep",
  "/ep",
  "-windowstyle",
  "/windowstyle",
  "-w",
  "/w",
  "-inputformat",
  "/inputformat",
  "-if",
  "/if",
  "-outputformat",
  "/outputformat",
  "-of",
  "/of",
  "-version",
  "/version",
  "-v",
  "/v",
  "-configurationname",
  "/configurationname",
  "-workingdirectory",
  "/workingdirectory",
  "-wd",
  "/wd",
]);

function buildPlaceholderForChild(text, span) {
  const tailStart = Math.max(span.start, span.end - 48);
  const tail = text.slice(tailStart, span.end + 1);
  return RDY_TAIL_RE.test(tail) ? "rdy)" : "__SUBSHELL__";
}

function buildBodyWithoutOverlap(text, bodyStart, bodyEnd, childSpans, unescapePosixTick) {
  let body;
  if (childSpans.length === 0) {
    body = text.slice(bodyStart, bodyEnd);
  } else {
    const chunks = [];
    let cursor = bodyStart;
    for (const child of childSpans) {
      if (child.start < cursor || child.start >= bodyEnd) continue;
      if (child.start > cursor) {
        chunks.push(text.slice(cursor, child.start));
      }
      chunks.push(buildPlaceholderForChild(text, child));
      cursor = Math.min(child.end + 1, bodyEnd);
    }
    if (cursor < bodyEnd) {
      chunks.push(text.slice(cursor, bodyEnd));
    }
    body = chunks.join("");
  }

  if (unescapePosixTick) {
    body = body
      .replace(/\\"/g, '"')
      .replace(/\\`/g, "`")
      .replace(/\\\$/g, "$")
      .replace(/\\\\/g, "\\");
  }
  return body;
}

/**
 * Single-pass O(N) stack-based subshell extractor and outer transformer:
 *   - Extracts balanced $(...) (and unquoted @(...) in windows dialect, plus
 *     paired `...` / escaped \`...\` in posix dialect including inside double quotes)
 *     into `extractedBodies` using non-overlapping `childSpans` replacement so
 *     total extracted chars are bounded by O(N) with ZERO dropped bodies.
 *   - Neutralizes `--help` / `-h` inside subshells in `rawOuter` and `tokOuter`.
 *   - Collapses whitespace inside subshell spans to `_` in `tokOuter`.
 */
function extractAndTransformSubshells(text, dialect) {
  const hasDollarParen = text.indexOf("$(") !== -1;
  const hasAtParen = dialect === "windows" && text.indexOf("@(") !== -1;
  const hasTick = dialect === "posix" && text.indexOf("`") !== -1;
  if (!hasDollarParen && !hasAtParen && !hasTick) {
    return { rawOuter: text, tokOuter: text, extractedBodies: [] };
  }

  const len = text.length;
  let outerInSingle = false;
  let outerInDouble = false;
  const subStack = [];
  const outerSpans = [];
  const extractedBodies = [];

  function recordClosedSpan(frame, endIdx) {
    const body = buildBodyWithoutOverlap(
      text,
      frame.bodyStart,
      endIdx,
      frame.childSpans,
      frame.type === "tick" && frame.openedInDouble
    );
    if (body.trim().length > 0 && !SUBSHELL_PLACEHOLDER_ONLY_RE.test(body)) {
      extractedBodies.push(body);
    }

    const span = { start: frame.start, end: frame.closeEnd !== undefined ? frame.closeEnd : endIdx };
    if (subStack.length > 0) {
      subStack[subStack.length - 1].childSpans.push(span);
    } else {
      outerSpans.push(span);
    }
  }

  for (let i = 0; i < len; i++) {
    const ch = text[i];
    const top = subStack.length > 0 ? subStack[subStack.length - 1] : null;

    if (top !== null) {
      // Active POSIX backtick frame (`...` or escaped \`...\`)
      if (top.type === "tick") {
        if (top.escapedTick) {
          if (ch === "\\" && i + 1 < len && text[i + 1] === "`") {
            const popped = subStack.pop();
            popped.closeEnd = i + 1;
            recordClosedSpan(popped, i);
            i++;
            continue;
          }
          if (ch === "\\" && i + 1 < len) {
            i++;
            continue;
          }
          continue;
        }
        // Unescaped POSIX backtick frame: handle nested $(...) or escaped \`...\`
        if (ch === "\\" && i + 1 < len) {
          if (text[i + 1] === "`" && !top.inSingle) {
            subStack.push({
              type: "tick",
              start: i,
              bodyStart: i + 2,
              escapedTick: true,
              openedInDouble: true,
              inDouble: false,
              inSingle: false,
              parenDepth: 0,
              childSpans: [],
            });
            i++;
            continue;
          }
          i++;
          continue;
        }
        if (ch === "`") {
          const popped = subStack.pop();
          popped.closeEnd = i;
          recordClosedSpan(popped, i);
          continue;
        }
        if (ch === "$" && i + 1 < len && text[i + 1] === "(") {
          subStack.push({
            type: "subshell",
            start: i,
            bodyStart: i + 2,
            inDouble: false,
            inSingle: false,
            parenDepth: 0,
            childSpans: [],
          });
          i++;
        }
        continue;
      }

      // Active $(...) or @(...) subshell frame
      if (top.inDouble) {
        if (dialect === "posix" && ch === "\\" && i + 1 < len) {
          if (text[i + 1] === "`") {
            subStack.push({
              type: "tick",
              start: i,
              bodyStart: i + 2,
              escapedTick: true,
              openedInDouble: true,
              inDouble: false,
              inSingle: false,
              parenDepth: 0,
              childSpans: [],
            });
            i++;
            continue;
          }
          i++;
          continue;
        }
        if (dialect === "windows" && ch === "`" && i + 1 < len) {
          i++;
          continue;
        }
        if (ch === '"') {
          if (dialect === "windows" && i + 1 < len && text[i + 1] === '"') {
            i++;
            continue;
          }
          top.inDouble = false;
          continue;
        }
        if (ch === "$" && i + 1 < len && text[i + 1] === "(") {
          subStack.push({
            type: "subshell",
            start: i,
            bodyStart: i + 2,
            inDouble: false,
            inSingle: false,
            parenDepth: 0,
            childSpans: [],
          });
          i++;
          continue;
        }
        if (dialect === "posix" && ch === "`") {
          subStack.push({
            type: "tick",
            start: i,
            bodyStart: i + 1,
            escapedTick: false,
            openedInDouble: true,
            inDouble: false,
            inSingle: false,
            parenDepth: 0,
            childSpans: [],
          });
        }
        continue;
      }

      if (top.inSingle) {
        if (ch === "'") {
          top.inSingle = false;
        }
        continue;
      }

      if (dialect === "posix" && ch === "\\" && i + 1 < len) {
        i++;
        continue;
      }
      if (ch === '"') {
        top.inDouble = true;
        continue;
      }
      if (ch === "'") {
        top.inSingle = true;
        continue;
      }
      if (
        (ch === "$" || (dialect === "windows" && ch === "@")) &&
        i + 1 < len &&
        text[i + 1] === "("
      ) {
        subStack.push({
          type: "subshell",
          start: i,
          bodyStart: i + 2,
          inDouble: false,
          inSingle: false,
          parenDepth: 0,
          childSpans: [],
        });
        i++;
        continue;
      }
      if (dialect === "posix" && ch === "`") {
        subStack.push({
          type: "tick",
          start: i,
          bodyStart: i + 1,
          escapedTick: false,
          openedInDouble: false,
          inDouble: false,
          inSingle: false,
          parenDepth: 0,
          childSpans: [],
        });
        continue;
      }
      if (ch === "(") {
        top.parenDepth++;
        continue;
      }
      if (ch === ")") {
        if (top.parenDepth > 0) {
          top.parenDepth--;
        } else {
          const popped = subStack.pop();
          popped.closeEnd = i;
          recordClosedSpan(popped, i);
        }
      }
      continue;
    }

    // Outside any active subshell/tick frame
    if (outerInSingle) {
      if (ch === "'") {
        outerInSingle = false;
      }
      continue;
    }

    if (outerInDouble) {
      if (dialect === "posix" && ch === "\\" && i + 1 < len) {
        if (text[i + 1] === "`") {
          subStack.push({
            type: "tick",
            start: i,
            bodyStart: i + 2,
            escapedTick: true,
            openedInDouble: true,
            inDouble: false,
            inSingle: false,
            parenDepth: 0,
            childSpans: [],
          });
          i++;
          continue;
        }
        i++;
        continue;
      }
      if (dialect === "windows" && ch === "`" && i + 1 < len) {
        i++;
        continue;
      }
      if (ch === '"') {
        if (dialect === "windows" && i + 1 < len && text[i + 1] === '"') {
          i++;
          continue;
        }
        outerInDouble = false;
        continue;
      }
      if (ch === "$" && i + 1 < len && text[i + 1] === "(") {
        subStack.push({
          type: "subshell",
          start: i,
          bodyStart: i + 2,
          inDouble: false,
          inSingle: false,
          parenDepth: 0,
          childSpans: [],
        });
        i++;
        continue;
      }
      if (dialect === "posix" && ch === "`") {
        subStack.push({
          type: "tick",
          start: i,
          bodyStart: i + 1,
          escapedTick: false,
          openedInDouble: true,
          inDouble: false,
          inSingle: false,
          parenDepth: 0,
          childSpans: [],
        });
      }
      continue;
    }

    if (dialect === "posix" && ch === "\\" && i + 1 < len) {
      i++;
      continue;
    }
    if (ch === "'") {
      outerInSingle = true;
      continue;
    }
    if (ch === '"') {
      outerInDouble = true;
      continue;
    }
    if (
      (ch === "$" || (dialect === "windows" && ch === "@")) &&
      i + 1 < len &&
      text[i + 1] === "("
    ) {
      subStack.push({
        type: "subshell",
        start: i,
        bodyStart: i + 2,
        inDouble: false,
        inSingle: false,
        parenDepth: 0,
        childSpans: [],
      });
      i++;
      continue;
    }
    if (dialect === "posix" && ch === "`") {
      subStack.push({
        type: "tick",
        start: i,
        bodyStart: i + 1,
        escapedTick: false,
        openedInDouble: false,
        inDouble: false,
        inSingle: false,
        parenDepth: 0,
        childSpans: [],
      });
    }
  }

  if (outerSpans.length === 0) {
    return { rawOuter: text, tokOuter: text, extractedBodies };
  }

  const rawChunks = [];
  const tokChunks = [];
  let cursor = 0;

  for (const span of outerSpans) {
    if (span.start < cursor) continue;
    if (span.start > cursor) {
      const prefix = text.slice(cursor, span.start);
      rawChunks.push(prefix);
      tokChunks.push(prefix);
    }

    const rawSpan = text.slice(span.start, span.end + 1);
    const neutralized = rawSpan.replace(SUBSHELL_HELP_RE, "$1__SUBSHELL_HELP__");
    rawChunks.push(neutralized);
    tokChunks.push(neutralized.replace(/\s+/g, "_"));
    cursor = span.end + 1;
  }

  if (cursor < len) {
    const suffix = text.slice(cursor);
    rawChunks.push(suffix);
    tokChunks.push(suffix);
  }

  return {
    rawOuter: rawChunks.join(""),
    tokOuter: tokChunks.join(""),
    extractedBodies,
  };
}

/**
 * Separate attached non-fd-merge < and > redirects (e.g. publish>out.txt,
 * approve<in.txt) while preserving fd-merge redirects (2>&1, >&2, <&0, &>file).
 * Single-pass O(N).
 */
function separateAttachedRedirects(text) {
  if (text.indexOf("<") === -1 && text.indexOf(">") === -1) {
    return text;
  }
  const chunks = [];
  const len = text.length;
  let chunkStart = 0;

  for (let i = 0; i < len; i++) {
    const ch = text[i];
    if (ch === ">" || ch === "<") {
      const prev = i > 0 ? text[i - 1] : "";
      const next = i + 1 < len ? text[i + 1] : "";
      if (next === "&" || prev === "&") {
        continue;
      }
      const opStart = i;
      let op = ch;
      if (next === ch) {
        op += next;
        i++;
      }
      const prevIsFdDigit =
        ch === ">" &&
        prev >= "0" &&
        prev <= "9" &&
        (opStart === 1 || /[\s;|&{(]/.test(text[opStart - 2] || ""));
      if (opStart > chunkStart) {
        chunks.push(text.slice(chunkStart, opStart));
      }
      chunks.push((prevIsFdDigit ? "" : " ") + op + " ");
      chunkStart = i + 1;
    }
  }
  if (chunkStart === 0) {
    return text;
  }
  if (chunkStart < len) {
    chunks.push(text.slice(chunkStart));
  }
  return chunks.join("");
}

/**
 * Build the 4 normalized shell variants [rawNorm, rawNoEsc, tokNorm, tokNoEsc]
 * plus extracted subshell bodies for a single dialect ("posix" or "windows").
 * Strictly O(N).
 */
export function buildDialectVariants(cmdStr, dialect) {
  // 1. Normalize Unicode smart quotes to ASCII quotes before comment/quote handling.
  const smartNormalized = cmdStr
    .replace(/[\u2018-\u201b]/g, "'")
    .replace(/[\u201c-\u201e]/g, '"');

  // 2. Strip comments according to dialect.
  const commentStripped = stripShellComments(smartNormalized, dialect);

  // 3. Collapse POSIX \, PowerShell `, and cmd.exe ^ line continuations.
  const uncontinued = commentStripped
    .replace(/(?:\\|`|\^)\r?\n/g, " ")
    .replace(DOT_SOURCE_QUOTE_RE, "$1. ")
    .replace(QUOTED_HELP_RE, "__QUOTED_HELP__");

  // 4. Extract balanced subshells and neutralize/collapse outer subshell spans.
  const { rawOuter, tokOuter, extractedBodies } = extractAndTransformSubshells(
    uncontinued,
    dialect
  );

  // 5. Collapse whitespace inside quoted spans (dialect-specific) and ${...}
  //    BEFORE replacing newlines with " ; " so unmatched quotes never cross lines.
  const quoteRe = dialect === "windows" ? WINDOWS_QUOTES_RE : POSIX_QUOTES_RE;
  const escSpaceRe =
    dialect === "windows" ? WINDOWS_ESCAPED_SPACE_RE : POSIX_ESCAPED_SPACE_RE;
  const collapsedTok = tokOuter
    .replace(quoteRe, (m) => (m.length > 2 ? m.replace(/\s+/g, "_") : m))
    .replace(PARAM_EXP_RE, (m) => m.replace(/\s+/g, "_"));

  const joinedRaw = separateAttachedRedirects(
    rawOuter.replace(/\r?\n|\r/g, " ; ")
  );
  const rawNorm = joinedRaw.replace(/\t/g, " ").replace(/["']/g, "");
  const rawNoEsc = rawNorm.replace(/[\\`^]/g, "");

  const joinedTok = separateAttachedRedirects(
    collapsedTok
      .replace(escSpaceRe, "_")
      .replace(/\r?\n|\r/g, " ; ")
  );
  const tokNorm = joinedTok.replace(/\t/g, " ").replace(/["']/g, "");
  const tokNoEsc = tokNorm.replace(/[\\`^]/g, "");

  return {
    variants: [rawNorm, rawNoEsc, tokNorm, tokNoEsc],
    extractedBodies,
  };
}

/**
 * Convenience export returning the 4 POSIX-dialect variants for callers/tests.
 */
export function buildShellVariants(cmdStr) {
  return buildDialectVariants(cmdStr, "posix").variants;
}

/**
 * Split a shell string into clauses on &&, ||, ;, |, single background &,
 * and non-${...} scriptblock braces { }, while preserving fd redirects
 * (2>&1, >&2, <&0, &>file, &>>file) and ${...} parameter expansions.
 * Strictly single-pass O(N).
 */
export function splitShellClauses(text) {
  const clauses = [];
  const len = text.length;
  let start = 0;
  const braceIsParam = [];

  for (let i = 0; i < len; i++) {
    const ch = text[i];
    if (ch === ";") {
      clauses.push(text.slice(start, i));
      start = i + 1;
      continue;
    }
    if (ch === "$" && i + 1 < len && text[i + 1] === "{") {
      braceIsParam.push(true);
      i++;
      continue;
    }
    if (ch === "{") {
      braceIsParam.push(false);
      clauses.push(text.slice(start, i));
      start = i + 1;
      continue;
    }
    if (ch === "}") {
      const isParam = braceIsParam.length > 0 ? braceIsParam.pop() : false;
      if (!isParam) {
        clauses.push(text.slice(start, i));
        start = i + 1;
      }
      continue;
    }
    if (ch === "|") {
      clauses.push(text.slice(start, i));
      if (i + 1 < len && text[i + 1] === "|") {
        i++;
      }
      start = i + 1;
      continue;
    }
    if (ch === "&") {
      if (i + 1 < len && text[i + 1] === "&") {
        clauses.push(text.slice(start, i));
        i++;
        start = i + 1;
        continue;
      }
      const prev = i > 0 ? text[i - 1] : "";
      const next = i + 1 < len ? text[i + 1] : "";
      if (prev === ">" || prev === "<" || next === ">") {
        continue;
      }
      clauses.push(text.slice(start, i));
      start = i + 1;
    }
  }

  clauses.push(text.slice(start));
  return clauses;
}

function trimLeadingChars(str, chars) {
  let start = 0;
  while (start < str.length && chars.includes(str[start])) {
    start++;
  }
  return start === 0 ? str : str.slice(start);
}

function trimTrailingChars(str, chars) {
  let end = str.length;
  while (end > 0 && chars.includes(str[end - 1])) {
    end--;
  }
  return end === str.length ? str : str.slice(0, end);
}

function isRdyProgramToken(tok) {
  const cleaned = trimTrailingChars(trimLeadingChars(tok, "@($!"), ")`");
  if (!cleaned) {
    return false;
  }
  const lastSlash = Math.max(cleaned.lastIndexOf("/"), cleaned.lastIndexOf("\\"));
  const base = lastSlash >= 0 ? cleaned.slice(lastSlash + 1) : cleaned;
  return RDY_PROGRAM_BASENAME_RE.test(base);
}

function stripTrailingParens(tok) {
  return trimTrailingChars(tok, ")");
}

function isHelpToken(tok) {
  const clean = stripTrailingParens(tok);
  return clean === "--help" || clean === "-h";
}

function isDisputeListSubcommand(tokens, verbIdx) {
  let j = verbIdx + 1;
  while (j < tokens.length) {
    const t = stripTrailingParens(tokens[j]);
    if (t.toLowerCase() === "list") {
      return true;
    }
    if (t.startsWith("-") && t.length > 1) {
      j++;
      if (!t.includes("=") && !KNOWN_BOOL_FLAGS.has(t)) {
        if (
          j < tokens.length &&
          !tokens[j].startsWith("-") &&
          stripTrailingParens(tokens[j]).toLowerCase() !== "list"
        ) {
          j++;
        }
      }
      continue;
    }
    return false;
  }
  return false;
}

/**
 * Evaluate a single shell clause in strict O(K) linear time.
 * Returns null | "relay_or_land" | "direct".
 */
function evaluateClause(clause) {
  const trimmed = clause.trim();
  if (!trimmed) {
    return null;
  }
  const tokens = trimmed.split(/\s+/);
  let verdict = null;

  for (let i = 0; i < tokens.length; i++) {
    if (!isRdyProgramToken(tokens[i])) {
      continue;
    }

    let j = i + 1;
    let matchedVerb = null;
    let matchedVerbIdx = -1;
    let sawHelpBeforeVerb = false;

    while (j < tokens.length) {
      const rawTok = tokens[j];
      if (isHelpToken(rawTok)) {
        sawHelpBeforeVerb = true;
        break;
      }

      const candidate = stripTrailingParens(rawTok).toLowerCase();
      if (GUARDED_SHELL_VERBS.has(candidate)) {
        matchedVerb = candidate;
        matchedVerbIdx = j;
        break;
      }

      if (REDIRECT_TOKEN_RE.test(rawTok)) {
        j++;
        if (
          j < tokens.length &&
          !isRdyProgramToken(tokens[j]) &&
          !GUARDED_SHELL_VERBS.has(stripTrailingParens(tokens[j]).toLowerCase())
        ) {
          j++;
        }
        continue;
      }

      if (rawTok.startsWith("-") && rawTok.length > 1) {
        j++;
        if (!rawTok.includes("=") && !KNOWN_BOOL_FLAGS.has(rawTok)) {
          if (
            j < tokens.length &&
            !tokens[j].startsWith("-") &&
            !isRdyProgramToken(tokens[j]) &&
            !GUARDED_SHELL_VERBS.has(stripTrailingParens(tokens[j]).toLowerCase())
          ) {
            j++;
          }
        }
        continue;
      }

      break;
    }

    // Advance outer index so every token is visited at most once (strict O(N)).
    if (j > i + 1) {
      i = j - 1;
    }

    if (sawHelpBeforeVerb || !matchedVerb) {
      continue;
    }

    let hasHelpAfterVerb = false;
    let hasRelayedBy = false;
    let hasDryRun = false;
    let sawDoubleDash = false;

    for (let k = matchedVerbIdx + 1; k < tokens.length; k++) {
      const arg = stripTrailingParens(tokens[k]);
      if (arg.startsWith("#") || arg.startsWith("<#")) {
        break;
      }
      if (arg === "--") {
        sawDoubleDash = true;
        continue;
      }
      if (!sawDoubleDash) {
        if (isHelpToken(arg)) {
          hasHelpAfterVerb = true;
          continue;
        }
        if (arg === "--relayed-by" || arg.startsWith("--relayed-by=")) {
          hasRelayedBy = true;
          if (arg === "--relayed-by" && k + 1 < tokens.length) {
            k++;
          }
          continue;
        }
        if (arg === "--dry-run") {
          hasDryRun = true;
          continue;
        }
        if (VALUE_TAKING_FLAGS.has(arg) && !arg.includes("=")) {
          if (k + 1 < tokens.length) {
            k++;
          }
          continue;
        }
      }
    }

    if (hasHelpAfterVerb) {
      continue;
    }

    if (matchedVerb === "dispute" && isDisputeListSubcommand(tokens, matchedVerbIdx)) {
      continue;
    }

    if (matchedVerb === "land") {
      if (verdict !== "direct") {
        verdict = "relay_or_land";
      }
      continue;
    }

    if (matchedVerb === "redact" && hasDryRun) {
      if (verdict !== "direct") {
        verdict = "relay_or_land";
      }
      continue;
    }

    if (
      hasRelayedBy &&
      matchedVerb !== "sign" &&
      matchedVerb !== "publish"
    ) {
      if (verdict !== "direct") {
        verdict = "relay_or_land";
      }
      continue;
    }

    verdict = "direct";
  }

  return verdict;
}

function classifyShellWrapper(token) {
  if (typeof token !== "string" || token.length === 0) return null;
  const cleaned = trimTrailingChars(
    trimLeadingChars(token, "@($!.&\"'"),
    ")`'\" ;"
  );
  if (!cleaned) return null;
  const lastSlash = Math.max(cleaned.lastIndexOf("/"), cleaned.lastIndexOf("\\"));
  const base = lastSlash >= 0 ? cleaned.slice(lastSlash + 1) : cleaned;
  if (POSIX_WRAPPER_RE.test(base)) return "posix";
  if (PS_WRAPPER_RE.test(base)) return "powershell";
  if (CMD_WRAPPER_RE.test(base)) return "cmd";
  return null;
}

function decodeEncodedCommand(token) {
  if (typeof token !== "string") return null;
  const clean = token.trim().replace(/\s+/g, "");
  if (clean.length < 8 || clean.length > MAX_ENCODED_CMD_LEN) return null;
  if (!BASE64_RE.test(clean)) return null;
  try {
    const buf = Buffer.from(clean, "base64");
    if (buf.length < 2) return null;
    const decoded = buf
      .toString("utf16le")
      .replace(/^\uFEFF/, "")
      .replace(/\u0000/g, "");
    return decoded.trim().length > 0 ? decoded : null;
  } catch {
    return null;
  }
}

/**
 * Single-pass O(N) quote-aware tokenizer for shell wrapper unwrapping.
 * Preserves clause separators as `{ sep: true }` and unescapes outer quotes
 * according to `quoteMode` ("posix" or "windows").
 */
function tokenizeForWrappers(text, quoteMode) {
  const tokens = [];
  const len = text.length;
  let i = 0;

  while (i < len) {
    const ch = text[i];
    if (ch === " " || ch === "\t") {
      i++;
      continue;
    }
    if (ch === "\r" || ch === "\n" || ch === ";" || ch === "|" || ch === "{" || ch === "}") {
      tokens.push({ sep: true, value: "", quoteType: "none" });
      if ((ch === "|" && i + 1 < len && text[i + 1] === "|") || (ch === "\r" && i + 1 < len && text[i + 1] === "\n")) {
        i += 2;
      } else {
        i++;
      }
      continue;
    }
    if (ch === "&") {
      const prev = i > 0 ? text[i - 1] : "";
      const next = i + 1 < len ? text[i + 1] : "";
      if (next === "&") {
        tokens.push({ sep: true, value: "", quoteType: "none" });
        i += 2;
        continue;
      }
      if (prev !== ">" && prev !== "<" && next !== ">") {
        tokens.push({ sep: true, value: "", quoteType: "none" });
        i++;
        continue;
      }
    }

    if (ch === "'") {
      const start = i + 1;
      const close = text.indexOf("'", start);
      if (close === -1) {
        tokens.push({ sep: false, value: text.slice(start), quoteType: "single" });
        break;
      }
      tokens.push({ sep: false, value: text.slice(start, close), quoteType: "single" });
      i = close + 1;
      continue;
    }

    if (ch === '"') {
      const chunks = [];
      let segStart = i + 1;
      let closed = false;
      i++;
      while (i < len) {
        const c = text[i];
        if (quoteMode === "posix") {
          if (c === "\\" && i + 1 < len) {
            const nxt = text[i + 1];
            if (nxt === '"' || nxt === "\\" || nxt === "$" || nxt === "`") {
              if (i > segStart) chunks.push(text.slice(segStart, i));
              chunks.push(nxt);
              i += 2;
              segStart = i;
              continue;
            }
            i += 2;
            continue;
          }
          if (c === '"') {
            if (i > segStart) chunks.push(text.slice(segStart, i));
            i++;
            closed = true;
            break;
          }
          i++;
        } else {
          // windows mode: ` escapes next char, "" is doubled quote, \ is literal
          if (c === "`" && i + 1 < len) {
            if (i > segStart) chunks.push(text.slice(segStart, i));
            chunks.push(text[i + 1]);
            i += 2;
            segStart = i;
            continue;
          }
          if (c === '"') {
            if (i + 1 < len && text[i + 1] === '"') {
              if (i > segStart) chunks.push(text.slice(segStart, i));
              chunks.push('"');
              i += 2;
              segStart = i;
              continue;
            }
            if (i > segStart) chunks.push(text.slice(segStart, i));
            i++;
            closed = true;
            break;
          }
          i++;
        }
      }
      if (!closed && segStart < len) {
        chunks.push(text.slice(segStart));
      }
      tokens.push({ sep: false, value: chunks.join(""), quoteType: "double" });
      continue;
    }

    // Bare unquoted word
    const wordStart = i;
    while (i < len) {
      const c = text[i];
      if (
        c === " " ||
        c === "\t" ||
        c === "\r" ||
        c === "\n" ||
        c === ";" ||
        c === "|" ||
        c === "&" ||
        c === "{" ||
        c === "}" ||
        c === '"' ||
        c === "'"
      ) {
        break;
      }
      i++;
    }
    if (i > wordStart) {
      tokens.push({ sep: false, value: text.slice(wordStart, i), quoteType: "none" });
    } else {
      i++;
    }
  }

  return tokens;
}

function extractWrappedFromTokens(tokens, { fromArgv = false } = {}) {
  const results = [];
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].sep) continue;
    const kind = classifyShellWrapper(tokens[i].value);
    if (!kind) continue;

    let j = i + 1;
    while (j < tokens.length && !tokens[j].sep) {
      const val = tokens[j].value;
      if (kind === "posix") {
        if (POSIX_EXEC_FLAG_RE.test(val)) {
          if (j + 1 < tokens.length && !tokens[j + 1].sep) {
            const payloadTok = tokens[j + 1];
            if (fromArgv || payloadTok.quoteType !== "none") {
              results.push(payloadTok.value);
            }
            i = j + 1;
          }
          break;
        }
        if (val === "-o" || val === "+o") {
          j += 2;
          continue;
        }
        if (val.startsWith("-") || val.startsWith("+")) {
          j++;
          continue;
        }
        break;
      }

      if (kind === "powershell") {
        if (PS_ENCODED_FLAG_RE.test(val)) {
          if (j + 1 < tokens.length && !tokens[j + 1].sep) {
            const decoded = decodeEncodedCommand(tokens[j + 1].value);
            if (decoded) {
              results.push(decoded);
            }
            i = j + 1;
          }
          break;
        }
        if (PS_EXEC_FLAG_RE.test(val)) {
          if (j + 1 < tokens.length && !tokens[j + 1].sep) {
            const payloadTok = tokens[j + 1];
            if (fromArgv || payloadTok.quoteType !== "none") {
              results.push(payloadTok.value);
            }
            i = j + 1;
          }
          break;
        }
        if (PS_VALUE_FLAGS.has(val.toLowerCase())) {
          j += 2;
          continue;
        }
        if (val.startsWith("-") || val.startsWith("/")) {
          j++;
          continue;
        }
        break;
      }

      if (kind === "cmd") {
        if (CMD_EXEC_FLAG_RE.test(val)) {
          if (j + 1 < tokens.length && !tokens[j + 1].sep) {
            const payloadTok = tokens[j + 1];
            if (fromArgv || payloadTok.quoteType !== "none") {
              results.push(payloadTok.value);
            }
            i = j + 1;
          }
          break;
        }
        if (CMD_SKIP_FLAG_RE.test(val)) {
          j++;
          continue;
        }
        break;
      }
    }
  }
  return results;
}

function extractWrappedScripts(cmdStr) {
  if (!WRAPPER_FAST_RE.test(cmdStr)) {
    return [];
  }
  const smartNormalized = cmdStr
    .replace(/[\u2018-\u201b]/g, "'")
    .replace(/[\u201c-\u201e]/g, '"');
  const scripts = [];
  for (const mode of ["posix", "windows"]) {
    const tokens = tokenizeForWrappers(smartNormalized, mode);
    const extracted = extractWrappedFromTokens(tokens, { fromArgv: false });
    for (const s of extracted) {
      if (s && s.trim().length > 0) {
        scripts.push(s);
      }
    }
  }
  return scripts;
}

function evaluateShellTool(payload) {
  if (!isPlainObject(payload.tool_input)) {
    return deny(CORRUPT_DENY_REASON);
  }

  const commandStrings = [];
  const arrayWrappedScripts = [];

  for (const key of ["command", "cmd"]) {
    if (hasOwn(payload.tool_input, key) && payload.tool_input[key] !== undefined) {
      const value = payload.tool_input[key];
      if (Array.isArray(value)) {
        for (const el of value) {
          if (typeof el !== "string") {
            return deny(CORRUPT_DENY_REASON);
          }
        }
        commandStrings.push(value.join(" "));
        commandStrings.push(
          value
            .map((el) =>
              /\s/.test(el) && !/["']/.test(el) ? '"' + el + '"' : el
            )
            .join(" ")
        );
        const argvTokens = value.map((el) => ({
          sep: false,
          value: el,
          quoteType: "none",
        }));
        for (const s of extractWrappedFromTokens(argvTokens, { fromArgv: true })) {
          if (s && s.trim().length > 0) {
            arrayWrappedScripts.push(s);
          }
        }
      } else if (typeof value === "string") {
        commandStrings.push(value);
      } else {
        return deny(CORRUPT_DENY_REASON);
      }
    }
  }

  for (const key of ["CommandLine", "commandLine"]) {
    if (hasOwn(payload.tool_input, key) && payload.tool_input[key] !== undefined) {
      const value = payload.tool_input[key];
      if (typeof value === "string") {
        commandStrings.push(value);
      } else {
        return deny(CORRUPT_DENY_REASON);
      }
    }
  }

  let stickyVerdict = null;
  const seenScripts = new Set();

  function applyVariants(variants) {
    for (const variant of variants) {
      const clauses = splitShellClauses(variant);
      for (const clause of clauses) {
        const clauseVerdict = evaluateClause(clause);
        if (clauseVerdict === "direct") {
          stickyVerdict = "direct";
          return;
        }
        if (clauseVerdict === "relay_or_land" && stickyVerdict !== "direct") {
          stickyVerdict = "relay_or_land";
        }
      }
    }
  }

  function evaluateCommandString(cmdStr, depth) {
    if (stickyVerdict === "direct") return;
    const dedupeKey = `${depth}:${cmdStr}`;
    if (seenScripts.has(dedupeKey)) return;
    seenScripts.add(dedupeKey);

    for (const dialect of ["posix", "windows"]) {
      const { variants, extractedBodies } = buildDialectVariants(cmdStr, dialect);
      applyVariants(variants);
      if (stickyVerdict === "direct") return;
      for (const body of extractedBodies) {
        if (depth < MAX_WRAPPER_DEPTH) {
          evaluateCommandString(body, depth + 1);
        } else {
          const inner = buildDialectVariants(body, dialect);
          applyVariants(inner.variants);
        }
        if (stickyVerdict === "direct") return;
      }
    }

    if (depth < MAX_WRAPPER_DEPTH) {
      const wrapped = extractWrappedScripts(cmdStr);
      for (const innerScript of wrapped) {
        evaluateCommandString(innerScript, depth + 1);
        if (stickyVerdict === "direct") return;
      }
    }
  }

  for (const cmdStr of commandStrings) {
    evaluateCommandString(cmdStr, 0);
    if (stickyVerdict === "direct") break;
  }

  if (stickyVerdict !== "direct") {
    for (const script of arrayWrappedScripts) {
      evaluateCommandString(script, 1);
      if (stickyVerdict === "direct") break;
    }
  }

  if (stickyVerdict === "direct") {
    return deny(SHELL_DIRECT_DENY_REASON);
  }
  if (stickyVerdict === "relay_or_land") {
    return deny(SHELL_RELAY_DENY_REASON);
  }
  return ALLOW;
}

export function evaluatePayloadObject(payload) {
  if (!isPlainObject(payload)) {
    return deny(CORRUPT_DENY_REASON);
  }

  if (typeof payload.tool_name !== "string" || payload.tool_name.length === 0) {
    return deny(CORRUPT_DENY_REASON);
  }

  const toolName = payload.tool_name;

  if (toolName.startsWith("mcp__")) {
    const rest = toolName.slice(5);
    const lastSep = rest.lastIndexOf("__");
    if (lastSep <= 0) {
      return ALLOW;
    }
    const server = rest.slice(0, lastSep);
    const tool = rest.slice(lastSep + 2);
    if (!RDY_SERVER_RE.test(server)) {
      return ALLOW;
    }
    const baseTool = canonicalizeRdyTool(tool);
    if (!baseTool) {
      return ALLOW;
    }
    return evaluateRdyMcp(baseTool, payload);
  }

  const bareBaseTool = canonicalizeRdyTool(toolName);
  if (bareBaseTool) {
    return evaluateRdyMcp(bareBaseTool, payload);
  }

  if (SHELL_TOOLS.has(toolName)) {
    return evaluateShellTool(payload);
  }

  return ALLOW;
}

export function evaluateRawInput(rawText) {
  try {
    if (typeof rawText !== "string" || rawText.trim().length === 0) {
      return deny(CORRUPT_DENY_REASON);
    }
    const payload = JSON.parse(rawText);
    return evaluatePayloadObject(payload);
  } catch {
    return deny(CORRUPT_DENY_REASON);
  }
}

export function runMain({
  readStdin = () => fs.readFileSync(0, "utf8"),
  writeStdout = (text) => process.stdout.write(text),
} = {}) {
  try {
    const raw = readStdin();
    const result = evaluateRawInput(raw);
    if (result && result.decision === "deny") {
      writeStdout(formatDenyOutput(result.reason));
    }
    return 0;
  } catch (err) {
    try {
      const msg =
        err && typeof err.message === "string" && err.message.trim().length > 0
          ? `rdy: PreToolUse guard runtime error (${err.message.trim()}); failing closed.`
          : "rdy: unexpected PreToolUse guard runtime error; failing closed.";
      writeStdout(formatDenyOutput(msg));
    } catch {
      // Last-resort stdout fallback if custom writer fails
      try {
        process.stdout.write(formatDenyOutput(CORRUPT_DENY_REASON));
      } catch {
        // Ignore broken pipe
      }
    }
    return 0;
  }
}

function resolveRealPath(p) {
  try {
    if (typeof fs.realpathSync.native === "function") {
      return fs.realpathSync.native(p);
    }
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

function isDirectCliRun() {
  try {
    if (!process.argv[1]) {
      return false;
    }
    const argPath = resolveRealPath(process.argv[1]);
    const selfPath = resolveRealPath(fileURLToPath(import.meta.url));
    if (process.platform === "win32") {
      return argPath.toLowerCase() === selfPath.toLowerCase();
    }
    return argPath === selfPath;
  } catch {
    return false;
  }
}

if (isDirectCliRun()) {
  try {
    const exitCode = runMain();
    process.exit(exitCode);
  } catch {
    try {
      process.stdout.write(formatDenyOutput(CORRUPT_DENY_REASON));
    } catch {
      // Ignore
    }
    process.exit(0);
  }
}
