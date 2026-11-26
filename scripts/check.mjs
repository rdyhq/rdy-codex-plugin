#!/usr/bin/env node
/**
 * scripts/check.mjs — Offline validator for rdy-codex-plugin v0.3.0.
 *
 * Checks:
 *   1. OpenAI Codex Directory plugin manifest (.codex-plugin/plugin.json),
 *      no hooks key, no hooks/hooks.json anywhere in repo, 512x512 logo.png,
 *      relative asset resolution inside plugin root, UTF-8 without BOM on all JSON.
 *   2. Marketplace catalog (.agents/plugins/marketplace.json) & stdio .mcp.json.
 *   3. Skills bundle (skills/{rdy-start,rdy-loop,rdy-doctor}/SKILL.md): frontmatter,
 *      kebab-case names, 0.54.0 floor, W_KUNGFU reload rules, rdy-doctor fs.existsSync
 *      stale-path check, zero hardcoded kf-... hashes in skills or guard.
 *   4. Guard & installer unit test suite (tests/guard.test.mjs).
 *   5. Strict leak scan (with planted-sample self-test) across working tree,
 *      git history blobs, commit messages, and commit author/committer metadata.
 *      Supports optional --words <external-file> for private word lists kept outside the repo.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

let failures = 0;
let warnings = 0;

function ok(msg) {
  console.log(`ok    ${msg}`);
}

function fail(msg) {
  console.error(`FAIL  ${msg}`);
  failures++;
}

function warn(msg) {
  console.error(`WARN  ${msg}`);
  warnings++;
}

function hasUtf8Bom(buf) {
  return buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
}

function readJsonNoBom(relPath) {
  const abs = path.join(REPO_ROOT, relPath);
  if (!fs.existsSync(abs)) {
    fail(`${relPath} does not exist`);
    return null;
  }
  const buf = fs.readFileSync(abs);
  if (hasUtf8Bom(buf)) {
    fail(`${relPath} contains UTF-8 BOM (forbidden)`);
    return null;
  }
  try {
    return JSON.parse(buf.toString("utf8"));
  } catch (err) {
    fail(`${relPath} is invalid JSON: ${err.message}`);
    return null;
  }
}

function assertRelativeInsideRoot(relRef, ownerFile) {
  if (typeof relRef !== "string" || relRef.length === 0) {
    fail(`${ownerFile}: missing relative path reference`);
    return null;
  }
  if (path.isAbsolute(relRef)) {
    fail(`${ownerFile}: path must be relative, got "${relRef}"`);
    return null;
  }
  const resolved = path.resolve(REPO_ROOT, relRef);
  const rel = path.relative(REPO_ROOT, resolved);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    fail(`${ownerFile}: path escapes plugin root: "${relRef}"`);
    return null;
  }
  if (!fs.existsSync(resolved)) {
    fail(`${ownerFile}: referenced path does not exist on disk: "${relRef}"`);
    return null;
  }
  return resolved;
}

function walkFiles(dir, result = []) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === ".git" || entry.name === "node_modules") {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, result);
    } else if (entry.isFile()) {
      result.push(full);
    }
  }
  return result;
}

function parseFrontmatter(mdText) {
  const match = mdText.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return null;
  const fm = {};
  for (const line of match[1].split(/\r?\n/)) {
    const idx = line.indexOf(":");
    if (idx > 0) {
      const k = line.slice(0, idx).trim();
      const v = line.slice(idx + 1).trim();
      fm[k] = v;
    }
  }
  return fm;
}

function checkManifestAndAssets(allFiles) {
  console.log("== Check 1: manifest, marketplace, .mcp.json, assets & UTF-8 without BOM");

  // No hooks/hooks.json anywhere in repo
  for (const file of allFiles) {
    const rel = path.relative(REPO_ROOT, file).replace(/\\/g, "/");
    if (rel === "hooks/hooks.json" || rel.endsWith("/hooks/hooks.json")) {
      fail(`forbidden bundled hooks file present: ${rel}`);
    }
  }

  // All .json files must be valid UTF-8 without BOM
  const jsonFiles = allFiles.filter((f) => f.toLowerCase().endsWith(".json"));
  let jsonBomErrors = 0;
  for (const f of jsonFiles) {
    const rel = path.relative(REPO_ROOT, f).replace(/\\/g, "/");
    const buf = fs.readFileSync(f);
    if (hasUtf8Bom(buf)) {
      fail(`${rel} has UTF-8 BOM`);
      jsonBomErrors++;
      continue;
    }
    try {
      JSON.parse(buf.toString("utf8"));
    } catch (err) {
      fail(`${rel} invalid JSON: ${err.message}`);
      jsonBomErrors++;
    }
  }
  if (jsonBomErrors === 0) {
    ok(`all ${jsonFiles.length} JSON files are valid UTF-8 without BOM`);
  }

  // .codex-plugin/plugin.json
  const plugin = readJsonNoBom(".codex-plugin/plugin.json");
  if (plugin) {
    if (plugin.name !== "rdy") fail(`plugin.json name must be "rdy", got ${plugin.name}`);
    if (plugin.version !== "0.3.0") fail(`plugin.json version must be "0.3.0", got ${plugin.version}`);
    if (Object.prototype.hasOwnProperty.call(plugin, "hooks")) {
      fail('plugin.json must omit "hooks" completely');
    }
    if (plugin.license !== "MIT") fail(`plugin.json license must be "MIT"`);
    if (plugin.homepage !== "https://getrdy.dev") fail(`plugin.json homepage mismatch`);
    if (plugin.repository !== "https://github.com/rdyhq/rdy-codex-plugin") {
      fail(`plugin.json repository mismatch`);
    }
    if (!plugin.author || plugin.author.name !== "rdy" || plugin.author.url !== "https://getrdy.dev") {
      fail(`plugin.json author mismatch`);
    }
    if (plugin.skills !== "./skills/") fail(`plugin.json skills must be "./skills/"`);
    if (plugin.mcpServers !== "./.mcp.json") fail(`plugin.json mcpServers must be "./.mcp.json"`);
    assertRelativeInsideRoot(plugin.skills, ".codex-plugin/plugin.json");
    assertRelativeInsideRoot(plugin.mcpServers, ".codex-plugin/plugin.json");

    const iface = plugin.interface;
    if (!iface || typeof iface !== "object") {
      fail("plugin.json missing interface metadata");
    } else {
      if (iface.displayName !== "rdy") fail('interface.displayName must be "rdy"');
      if (typeof iface.shortDescription !== "string" || iface.shortDescription.trim().length < 10) {
        fail("interface.shortDescription missing or too short");
      }
      if (typeof iface.longDescription !== "string" || iface.longDescription.trim().length < 20) {
        fail("interface.longDescription missing or too short");
      }
      if (iface.developerName !== "rdy") fail('interface.developerName must be "rdy"');
      if (iface.category !== "Developer Tools") fail('interface.category must be "Developer Tools"');
      const caps = Array.isArray(iface.capabilities) ? iface.capabilities : [];
      for (const reqCap of ["Interactive", "Read", "Write"]) {
        if (!caps.includes(reqCap)) fail(`interface.capabilities missing "${reqCap}"`);
      }
      if (iface.websiteURL !== "https://getrdy.dev") fail("interface.websiteURL mismatch");
      if (iface.privacyPolicyURL !== "https://getrdy.dev/privacy") {
        fail("interface.privacyPolicyURL must be https://getrdy.dev/privacy");
      }
      if (
        !Array.isArray(iface.defaultPrompt) ||
        iface.defaultPrompt.length < 1 ||
        iface.defaultPrompt.length > 3
      ) {
        fail("interface.defaultPrompt must have 1 to 3 concise prompts");
      }
      if (iface.composerIcon !== "./assets/logo.svg") {
        fail('interface.composerIcon must be "./assets/logo.svg"');
      }
      if (iface.logo !== "./assets/logo.png") {
        fail('interface.logo must be "./assets/logo.png"');
      }
      if (!Array.isArray(iface.screenshots)) fail("interface.screenshots must be an array");
      if (iface.brandColor !== "#111111") fail('interface.brandColor must be "#111111"');

      assertRelativeInsideRoot(iface.composerIcon, ".codex-plugin/plugin.json");
      const logoPath = assertRelativeInsideRoot(iface.logo, ".codex-plugin/plugin.json");
      if (logoPath) {
        const png = fs.readFileSync(logoPath);
        const pngMagic = "89504e470d0a1a0a";
        if (png.length < 24 || png.subarray(0, 8).toString("hex") !== pngMagic) {
          fail("assets/logo.png is not a valid PNG");
        } else {
          const w = png.readUInt32BE(16);
          const h = png.readUInt32BE(20);
          if (w !== 512 || h !== 512) {
            fail(`assets/logo.png must be 512x512, got ${w}x${h}`);
          } else {
            ok("assets/logo.png verified as 512x512 PNG");
          }
        }
      }
    }
    ok(".codex-plugin/plugin.json OpenAI Directory schema verified");
  }

  // .agents/plugins/marketplace.json
  const mkt = readJsonNoBom(".agents/plugins/marketplace.json");
  if (mkt) {
    if (mkt.name !== "rdy") fail('marketplace.json name must be "rdy"');
    if (!mkt.interface || mkt.interface.displayName !== "rdy") {
      fail('marketplace.json interface.displayName must be "rdy"');
    }
    if (!Array.isArray(mkt.plugins) || mkt.plugins.length !== 1) {
      fail("marketplace.json must declare exactly one plugin entry");
    } else {
      const p = mkt.plugins[0];
      if (p.name !== "rdy") fail('marketplace.json plugins[0].name must be "rdy"');
      if (!p.source || p.source.source !== "local" || p.source.path !== ".") {
        fail('marketplace.json plugins[0].source must be { source: "local", path: "." }');
      } else {
        assertRelativeInsideRoot(p.source.path, ".agents/plugins/marketplace.json");
      }
      if (
        !p.policy ||
        p.policy.installation !== "AVAILABLE" ||
        p.policy.authentication !== "ON_INSTALL"
      ) {
        fail("marketplace.json plugins[0].policy mismatch");
      }
      if (p.category !== "Developer Tools") {
        fail('marketplace.json plugins[0].category must be "Developer Tools"');
      }
      ok(".agents/plugins/marketplace.json verified");
    }
  }

  // .mcp.json
  const mcp = readJsonNoBom(".mcp.json");
  if (mcp) {
    const srv = mcp.mcpServers && mcp.mcpServers.rdy;
    if (
      !srv ||
      srv.command !== "rdy" ||
      !Array.isArray(srv.args) ||
      srv.args.length !== 1 ||
      srv.args[0] !== "mcp"
    ) {
      fail('.mcp.json must declare mcpServers.rdy = { command: "rdy", args: ["mcp"] }');
    } else {
      ok('.mcp.json stdio server ("rdy mcp") verified');
    }
  }
}

function checkSkills() {
  console.log("== Check 2: skills bundle");
  const expectedSkills = ["rdy-start", "rdy-loop", "rdy-doctor"];
  const hardcodedHashRe = /\bkf-[0-9a-f]{8}\b/;

  for (const name of expectedSkills) {
    const rel = `skills/${name}/SKILL.md`;
    const abs = path.join(REPO_ROOT, rel);
    if (!fs.existsSync(abs)) {
      fail(`missing skill file: ${rel}`);
      continue;
    }
    const content = fs.readFileSync(abs, "utf8");
    const fm = parseFrontmatter(content);
    if (!fm) {
      fail(`${rel}: missing YAML frontmatter`);
      continue;
    }
    if (fm.name !== name) {
      fail(`${rel}: frontmatter name "${fm.name}" does not match directory "${name}"`);
    }
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(fm.name || "")) {
      fail(`${rel}: frontmatter name must be kebab-case`);
    }
    if (!fm.description || fm.description.length < 15) {
      fail(`${rel}: frontmatter description missing or too short`);
    }
    if (!content.includes("0.54.0")) {
      fail(`${rel}: must document rdy >= 0.54.0 floor`);
    }
    if (!content.includes("W_KUNGFU")) {
      fail(`${rel}: must document W_KUNGFU stop/reload rule`);
    }
    if (hardcodedHashRe.test(content)) {
      fail(`${rel}: must never hardcode a rotating kf-<8 hex> hash`);
    }
    if (name === "rdy-doctor") {
      if (!content.includes("fs.existsSync")) {
        fail(`${rel}: must verify referenced rdy-guard.mjs path via fs.existsSync`);
      }
      if (!content.includes("codex mcp list")) {
        fail(`${rel}: must check codex mcp list`);
      }
    }
  }

  // Also ensure scripts/rdy-guard.mjs never hardcodes a rotating kf-<8 hex> hash
  const guardContent = fs.readFileSync(
    path.join(REPO_ROOT, "scripts", "rdy-guard.mjs"),
    "utf8"
  );
  if (hardcodedHashRe.test(guardContent)) {
    fail("scripts/rdy-guard.mjs must never hardcode a rotating kf-<8 hex> hash");
  }

  ok("skills/{rdy-start,rdy-loop,rdy-doctor}/SKILL.md verified");
}

function checkGuardSuite() {
  console.log("== Check 3: guard & installer test suite");
  const testPath = path.join(REPO_ROOT, "tests", "guard.test.mjs");
  const res = spawnSync(process.execPath, [testPath], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    timeout: 60000,
  });
  if (res.stdout) process.stdout.write(res.stdout);
  if (res.stderr) process.stderr.write(res.stderr);
  if (res.error || res.status !== 0) {
    fail(`tests/guard.test.mjs failed (exit ${res.status})`);
  }
}

function buildLeakRules(externalWordsPath) {
  const rules = [
    {
      category: "user-paths",
      regex: /(?:C:[\\/]+Users[\\/]+[A-Za-z0-9._-]+|\/Users\/[A-Za-z0-9._-]+|\/home\/[A-Za-z0-9._-]+)/i,
      sample: ["C:", "\\", "Users", "\\", "alice", "\\", "file.txt"].join(""),
    },
    {
      category: "emails",
      regex: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/i,
      sample: ["alice", "@", "personalmail", ".", "org"].join(""),
    },
    {
      category: "phones",
      regex: /(?:^|[^\dA-Za-z_.-])(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}(?:[^\dA-Za-z_.-]|$)/,
      sample: ["555", "-", "867", "-", "5309"].join(""),
    },
    {
      category: "secret-tokens",
      regex: /(?:ghp_[A-Za-z0-9]{20,}|github[_]pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9]{20,}|sk-ant-[A-Za-z0-9_-]{20,}|sk_live_[A-Za-z0-9]{16,}|rdy_[A-Za-z0-9]{24,}|AIza[0-9A-Za-z_-]{30,}|xox[baprs]-[0-9A-Za-z-]{10,}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----)/,
      sample: ["sk", "_live_", "00000000000000000000"].join(""),
    },
    {
      category: "forbidden-phrases",
      regex: new RegExp(
        [
          ["<", "owner", ">"].join(""),
          ["<", "install page", ">"].join(""),
          ["TODO", "_SECRET"].join(""),
        ].join("|"),
        "i"
      ),
      sample: ["<", "owner", ">"].join(""),
    },
  ];

  if (externalWordsPath) {
    const resolvedWords = path.resolve(externalWordsPath);
    const rel = path.relative(REPO_ROOT, resolvedWords);
    if (!rel.startsWith("..") && !path.isAbsolute(rel)) {
      fail("--words file must live outside the repository");
      return rules;
    }
    if (!fs.existsSync(resolvedWords)) {
      fail(`--words file not found: ${resolvedWords}`);
      return rules;
    }
    const lines = fs.readFileSync(resolvedWords, "utf8").split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const parts = line.split("\t");
      if (parts.length < 3) continue;
      rules.push({
        category: `words:${parts[0].trim()}`,
        regex: new RegExp(parts[1], "i"),
        sample: parts[2],
      });
    }
  }

  return rules;
}

const ALLOWLIST_EMAIL_RE =
  /^(?:noreply@getrdy\.dev|noreply@anthropic\.com|noreply@openai\.com|[^@\s]+@example\.(?:com|test))$/i;

function lineMatchesRule(line, rule) {
  if (rule.category === "emails") {
    const matches = line.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/gi);
    if (!matches) return false;
    return matches.some((m) => !ALLOWLIST_EMAIL_RE.test(m));
  }
  return rule.regex.test(line);
}

function isLikelyBinary(buf) {
  const sampleLen = Math.min(buf.length, 4096);
  for (let i = 0; i < sampleLen; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function checkLeakScan(allFiles, externalWordsPath) {
  console.log("== Check 4: strict leak scan (working tree + git log + self-test)");
  const rules = buildLeakRules(externalWordsPath);

  // 1. Planted-sample self-test
  let selfTestOk = true;
  for (const rule of rules) {
    if (!lineMatchesRule(rule.sample, rule)) {
      fail(`leak self-test failed: rule "${rule.category}" missed its planted sample`);
      selfTestOk = false;
    }
  }
  if (selfTestOk) {
    ok(`leak self-test: all ${rules.length} categories caught their planted samples`);
  }

  // 2. Scan working tree text files
  let treeHits = 0;
  for (const filePath of allFiles) {
    const buf = fs.readFileSync(filePath);
    if (isLikelyBinary(buf)) continue;
    const rel = path.relative(REPO_ROOT, filePath).replace(/\\/g, "/");
    const lines = buf.toString("utf8").split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      for (const rule of rules) {
        if (lineMatchesRule(lines[i], rule)) {
          fail(`leak [${rule.category}] in ${rel}:${i + 1}`);
          treeHits++;
        }
      }
    }
  }
  if (treeHits === 0) {
    ok(`working tree leak scan: 0 hits across ${allFiles.length} files`);
  }

  // 3. Scan git commit log (messages, authors/committers, and committed blobs)
  const gitDir = path.join(REPO_ROOT, ".git");
  if (!fs.existsSync(gitDir)) {
    ok("git leak scan: skipped (no .git directory)");
    return;
  }

  const revsRes = spawnSync("git", ["-C", REPO_ROOT, "rev-list", "--all"], {
    encoding: "utf8",
  });
  const revs = (revsRes.stdout || "")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);

  if (revs.length === 0) {
    ok("git leak scan: 0 commits yet");
    return;
  }

  const msgRes = spawnSync(
    "git",
    ["-C", REPO_ROOT, "log", "--all", "--format=%B"],
    { encoding: "utf8" }
  );
  let msgHits = 0;
  for (const line of (msgRes.stdout || "").split(/\r?\n/)) {
    for (const rule of rules) {
      if (lineMatchesRule(line, rule)) {
        fail(`leak [${rule.category}] in git commit message`);
        msgHits++;
      }
    }
  }
  if (msgHits === 0) {
    ok(`git commit messages: 0 hits (${revs.length} commits)`);
  }

  const authorRes = spawnSync(
    "git",
    ["-C", REPO_ROOT, "log", "--all", "--format=%an <%ae>%n%cn <%ce>"],
    { encoding: "utf8" }
  );
  let authorHits = 0;
  for (const line of (authorRes.stdout || "").split(/\r?\n/)) {
    for (const rule of rules) {
      if (lineMatchesRule(line, rule)) {
        fail(`leak [${rule.category}] in git author/committer: ${line}`);
        authorHits++;
      }
    }
  }
  if (authorHits === 0) {
    ok(`git commit author/committer metadata: 0 hits (neutral identity)`);
  }

  // Scan all committed blob contents across history
  let blobHits = 0;
  const objsRes = spawnSync(
    "git",
    ["-C", REPO_ROOT, "rev-list", "--all", "--objects"],
    { encoding: "utf8" }
  );
  const seenBlobs = new Set();
  for (const line of (objsRes.stdout || "").split(/\r?\n/)) {
    const space = line.indexOf(" ");
    if (space <= 0) continue;
    const oid = line.slice(0, space);
    const objPath = line.slice(space + 1);
    if (seenBlobs.has(oid)) continue;
    seenBlobs.add(oid);

    const typeRes = spawnSync("git", ["-C", REPO_ROOT, "cat-file", "-t", oid], {
      encoding: "utf8",
    });
    if ((typeRes.stdout || "").trim() !== "blob") continue;

    const blobRes = spawnSync("git", ["-C", REPO_ROOT, "cat-file", "-p", oid]);
    if (!blobRes.stdout || isLikelyBinary(blobRes.stdout)) continue;
    const textLines = blobRes.stdout.toString("utf8").split(/\r?\n/);
    for (let i = 0; i < textLines.length; i++) {
      for (const rule of rules) {
        if (lineMatchesRule(textLines[i], rule)) {
          fail(`leak [${rule.category}] in git history blob ${oid.slice(0, 8)} (${objPath}:${i + 1})`);
          blobHits++;
        }
      }
    }
  }
  if (blobHits === 0) {
    ok(`git history blobs: 0 hits (${seenBlobs.size} objects scanned)`);
  }
}

function main() {
  const argv = process.argv.slice(2);
  let wordsPath = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--words") {
      wordsPath = argv[i + 1] || null;
      i++;
    } else if (argv[i].startsWith("--words=")) {
      wordsPath = argv[i].slice("--words=".length);
    } else if (argv[i] === "--help" || argv[i] === "-h") {
      console.log("Usage: node scripts/check.mjs [--words <external-word-list>]");
      process.exit(0);
    } else {
      console.error(`Unknown option: ${argv[i]}`);
      process.exit(2);
    }
  }

  const allFiles = walkFiles(REPO_ROOT);
  checkManifestAndAssets(allFiles);
  checkSkills();
  checkGuardSuite();
  checkLeakScan(allFiles, wordsPath);

  console.log("");
  if (failures === 0 && warnings === 0) {
    console.log("ALL CHECKS PASSED (0 failures, 0 warnings)");
    process.exit(0);
  }
  console.error(`CHECKS FAILED (${failures} failures, ${warnings} warnings)`);
  process.exit(1);
}

main();
