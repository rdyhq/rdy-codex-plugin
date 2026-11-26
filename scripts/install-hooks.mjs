#!/usr/bin/env node
/**
 * install-hooks.mjs — Opt-in local PreToolUse guard installer for OpenAI Codex.
 *
 * Contract:
 *   - Requires explicit --scope user|project (refuses bare no-arg runs).
 *   - Resolves --scope user via process.env.CODEX_HOME || path.join(os.homedir(), ".codex").
 *   - Normalizes Windows guard paths to forward slashes and double-quotes them.
 *   - Registers two PreToolUse matcher groups (shell + MCP) with timeout: 10 and statusMessage.
 *   - Idempotent re-runs deduplicate/update existing rdy-guard.mjs entries in place
 *     (including stale versioned plugin cache paths).
 *   - Preserves all unrelated hooks verbatim; writes a timestamped backup before edits;
 *     strips incoming UTF-8 BOM before JSON.parse; always writes UTF-8 without BOM;
 *     fails closed (non-zero exit, zero writes) on corrupt/malformed existing hooks.json.
 *   - Supports --dry-run and --uninstall.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const SHELL_MATCHER = "^(Bash|PowerShell|exec_command|shell_command)$";
export const MCP_MATCHER = "^mcp__.*__rdy_[a-z0-9_]+$|^rdy_[a-z0-9_]+$";
const RDY_GUARD_CMD_RE = /(?:^|[\s"'/\\])rdy-guard\.mjs(?:[\s"']|$)/i;

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function normalizeGuardCommand(guardPath) {
  const resolved = path.resolve(guardPath).replace(/\\/g, "/");
  return `node "${resolved}"`;
}

export function buildCanonicalMatcherGroups(guardPath) {
  const command = normalizeGuardCommand(guardPath);
  return [
    {
      matcher: SHELL_MATCHER,
      hooks: [
        {
          type: "command",
          command,
          timeout: 10,
          statusMessage: "rdy: checking shell approval boundary",
        },
      ],
    },
    {
      matcher: MCP_MATCHER,
      hooks: [
        {
          type: "command",
          command,
          timeout: 10,
          statusMessage: "rdy: checking kungfu and human approval boundary",
        },
      ],
    },
  ];
}

function isRdyGuardHookEntry(entry) {
  return (
    isPlainObject(entry) &&
    typeof entry.command === "string" &&
    RDY_GUARD_CMD_RE.test(entry.command)
  );
}

function stripUtf8Bom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function parseExistingHooks(filePath) {
  const rawBuf = fs.readFileSync(filePath);
  const hadBom =
    rawBuf.length >= 3 &&
    rawBuf[0] === 0xef &&
    rawBuf[1] === 0xbb &&
    rawBuf[2] === 0xbf;
  const text = stripUtf8Bom(rawBuf.toString("utf8"));

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new Error(
      `Refusing to modify corrupt JSON in ${filePath}: ${err.message}`
    );
  }

  if (!isPlainObject(parsed)) {
    throw new Error(
      `Refusing to modify ${filePath}: top-level JSON value must be an object.`
    );
  }

  if (parsed.hooks !== undefined && !isPlainObject(parsed.hooks)) {
    throw new Error(
      `Refusing to modify ${filePath}: "hooks" field must be an object.`
    );
  }

  if (
    parsed.hooks &&
    parsed.hooks.PreToolUse !== undefined &&
    !Array.isArray(parsed.hooks.PreToolUse)
  ) {
    throw new Error(
      `Refusing to modify ${filePath}: "hooks.PreToolUse" must be an array.`
    );
  }

  return { parsed, hadBom };
}

export function mergeHooksConfig(existingConfig, guardPath, { uninstall = false } = {}) {
  const next = isPlainObject(existingConfig)
    ? JSON.parse(JSON.stringify(existingConfig))
    : {};

  if (!isPlainObject(next.hooks)) {
    next.hooks = {};
  }

  const prevPreToolUse = Array.isArray(next.hooks.PreToolUse)
    ? next.hooks.PreToolUse
    : [];

  const cleanedGroups = [];
  let firstRemovedIndex = -1;
  let removedCount = 0;

  for (let idx = 0; idx < prevPreToolUse.length; idx++) {
    const group = prevPreToolUse[idx];
    if (!isPlainObject(group) || !Array.isArray(group.hooks)) {
      cleanedGroups.push(group);
      continue;
    }

    const keptHooks = [];
    let groupHadRdyGuard = false;
    for (const hook of group.hooks) {
      if (isRdyGuardHookEntry(hook)) {
        groupHadRdyGuard = true;
        removedCount++;
      } else {
        keptHooks.push(hook);
      }
    }

    if (groupHadRdyGuard) {
      if (firstRemovedIndex === -1) {
        firstRemovedIndex = cleanedGroups.length;
      }
      if (keptHooks.length > 0) {
        cleanedGroups.push({ ...group, hooks: keptHooks });
      }
    } else {
      cleanedGroups.push(group);
    }
  }

  if (uninstall) {
    next.hooks.PreToolUse = cleanedGroups;
    return { config: next, removedCount, installedCount: 0 };
  }

  const canonical = buildCanonicalMatcherGroups(guardPath);
  const insertAt =
    firstRemovedIndex >= 0 ? firstRemovedIndex : cleanedGroups.length;
  const finalPreToolUse = [
    ...cleanedGroups.slice(0, insertAt),
    ...canonical,
    ...cleanedGroups.slice(insertAt),
  ];

  next.hooks.PreToolUse = finalPreToolUse;
  return { config: next, removedCount, installedCount: canonical.length };
}

function makeBackupPath(targetPath) {
  const stamp = new Date()
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+Z$/, (m) => m.slice(1));
  let candidate = `${targetPath}.bak.${stamp}`;
  let counter = 1;
  while (fs.existsSync(candidate)) {
    candidate = `${targetPath}.bak.${stamp}.${counter}`;
    counter++;
  }
  return candidate;
}

function writeAtomicUtf8NoBom(targetPath, content) {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpName = `${path.basename(targetPath)}.tmp.${process.pid}.${crypto.randomBytes(4).toString("hex")}`;
  const tmpPath = path.join(dir, tmpName);
  const buf = Buffer.from(content, "utf8");
  fs.writeFileSync(tmpPath, buf);
  fs.renameSync(tmpPath, targetPath);
}

function printUsage(stream) {
  stream.write(
    [
      "Usage: node scripts/install-hooks.mjs --scope <user|project> [--dry-run] [--uninstall] [--project-dir <dir>] [--guard-path <file>]",
      "",
      "Options:",
      "  --scope <user|project>  Required. Target ~/.codex/hooks.json (respecting CODEX_HOME) or <project>/.codex/hooks.json.",
      "  --dry-run               Print the resulting hooks.json without writing or creating backups.",
      "  --uninstall             Remove only rdy-guard.mjs entries while preserving all unrelated hooks.",
      "  --project-dir <dir>     Project root for --scope project (defaults to current working directory).",
      "  --guard-path <file>     Override path to rdy-guard.mjs (defaults to scripts/rdy-guard.mjs next to this script).",
      "",
    ].join("\n")
  );
}

function requirePathFlagValue(flagName, value) {
  if (
    typeof value !== "string" ||
    value.trim().length === 0 ||
    value.startsWith("-")
  ) {
    throw new Error(
      `Invalid or missing value for ${flagName} (expected a non-empty path not starting with '-').`
    );
  }
  return value;
}

function validateGuardPath(value) {
  const checked = requirePathFlagValue("--guard-path", value);
  const base = path.basename(checked.replace(/\\/g, "/"));
  if (base.toLowerCase() !== "rdy-guard.mjs") {
    throw new Error(
      `Invalid --guard-path "${checked}": filename must be "rdy-guard.mjs".`
    );
  }
  return checked;
}

export function parseArgs(argv) {
  const args = {
    scope: null,
    dryRun: false,
    uninstall: false,
    projectDir: process.cwd(),
    guardPath: path.resolve(__dirname, "rdy-guard.mjs"),
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      args.help = true;
    } else if (arg === "--dry-run") {
      args.dryRun = true;
    } else if (arg === "--uninstall") {
      args.uninstall = true;
    } else if (arg === "--scope") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        throw new Error("Missing value for --scope (expected 'user' or 'project').");
      }
      args.scope = next;
      i++;
    } else if (arg.startsWith("--scope=")) {
      args.scope = arg.slice("--scope=".length);
    } else if (arg === "--project-dir") {
      args.projectDir = requirePathFlagValue("--project-dir", argv[i + 1]);
      i++;
    } else if (arg.startsWith("--project-dir=")) {
      args.projectDir = requirePathFlagValue(
        "--project-dir",
        arg.slice("--project-dir=".length)
      );
    } else if (arg === "--guard-path") {
      args.guardPath = validateGuardPath(argv[i + 1]);
      i++;
    } else if (arg.startsWith("--guard-path=")) {
      args.guardPath = validateGuardPath(arg.slice("--guard-path=".length));
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return args;
}

export function resolveTargetPath(scope, { env = process.env, projectDir = process.cwd() } = {}) {
  if (scope === "user") {
    const codexHome =
      typeof env.CODEX_HOME === "string" && env.CODEX_HOME.trim().length > 0
        ? env.CODEX_HOME.trim()
        : path.join(os.homedir(), ".codex");
    return path.join(codexHome, "hooks.json");
  }
  if (scope === "project") {
    return path.join(path.resolve(projectDir), ".codex", "hooks.json");
  }
  throw new Error(`Invalid --scope "${scope}". Must be "user" or "project".`);
}

export function runInstaller(argv = process.argv.slice(2), env = process.env) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    process.stderr.write(`Error: ${err.message}\n`);
    printUsage(process.stderr);
    return 2;
  }

  if (opts.help) {
    printUsage(process.stdout);
    return 0;
  }

  if (opts.scope !== "user" && opts.scope !== "project") {
    process.stderr.write(
      'Error: explicit --scope user or --scope project is required (refusing bare execution).\n'
    );
    printUsage(process.stderr);
    return 2;
  }

  const targetPath = resolveTargetPath(opts.scope, {
    env,
    projectDir: opts.projectDir,
  });

  const fileExists = fs.existsSync(targetPath);

  if (opts.uninstall && !fileExists) {
    process.stdout.write(
      `No hooks file found at ${targetPath}; nothing to uninstall.\n`
    );
    return 0;
  }

  let existingConfig = {};
  if (fileExists) {
    try {
      const loaded = parseExistingHooks(targetPath);
      existingConfig = loaded.parsed;
    } catch (err) {
      process.stderr.write(`Error: ${err.message}\n`);
      return 1;
    }
  }

  const { config: nextConfig, removedCount, installedCount } = mergeHooksConfig(
    existingConfig,
    opts.guardPath,
    { uninstall: opts.uninstall }
  );

  const serialized = JSON.stringify(nextConfig, null, 2) + "\n";

  if (opts.dryRun) {
    process.stdout.write(
      `[dry-run] Target: ${targetPath}\n` +
        `[dry-run] Action: ${opts.uninstall ? "uninstall" : "install"} (replaced/removed=${removedCount}, installed=${installedCount})\n` +
        serialized
    );
    return 0;
  }

  let backupPath = null;
  if (fileExists) {
    backupPath = makeBackupPath(targetPath);
    fs.copyFileSync(targetPath, backupPath);
  }

  writeAtomicUtf8NoBom(targetPath, serialized);

  process.stdout.write(
    `${opts.uninstall ? "Uninstalled" : "Installed"} rdy PreToolUse guard in ${targetPath}` +
      (backupPath ? ` (backup: ${backupPath})` : "") +
      `\n`
  );
  return 0;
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
  const code = runInstaller();
  process.exit(code);
}
