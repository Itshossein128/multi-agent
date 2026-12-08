#!/usr/bin/env node
/**
 * Deterministic resumable CLI fixture for Agent Conversations (Feature 024).
 *
 * Supports:
 * - session creation and `--resume <sessionId>` persistence under MOCK_CLI_STATE_DIR
 * - unique per-session tag recall
 * - side-effect counter increments
 * - workspace file writes via `--write <path>` or prompt instruction
 * - configurable sleep delay (`--sleep-ms` / MOCK_CLI_SLEEP_MS)
 * - fault injection: session_not_found | session_busy | approval_required
 *
 * Usage examples:
 *   node mockResumableCli.cjs exec --json
 *   node mockResumableCli.cjs exec --json --resume <sessionId>
 *   node mockResumableCli.cjs exec --json --fault session_not_found
 */

"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const readline = require("node:readline");

function parseArgs(argv) {
  const args = {
    resume: undefined,
    sessionId: undefined,
    json: false,
    sleepMs: Number(process.env.MOCK_CLI_SLEEP_MS || 0) || 0,
    fault: process.env.MOCK_CLI_FAULT || undefined,
    writePath: undefined,
    tag: process.env.MOCK_CLI_TAG || undefined,
    prompt: undefined,
    raw: argv.slice(),
  };

  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--json") args.json = true;
    else if (a === "--resume" || a === "-r") args.resume = argv[++i];
    else if (a === "--session-id") args.sessionId = argv[++i];
    else if (a === "--conversation") args.resume = argv[++i];
    else if (a === "--sleep-ms") args.sleepMs = Number(argv[++i]) || 0;
    else if (a === "--fault") args.fault = argv[++i];
    else if (a === "--write") args.writePath = argv[++i];
    else if (a === "--tag") args.tag = argv[++i];
    else if (a === "-") {
      // stdin prompt marker (Codex-style)
    } else if (!a.startsWith("-") && args.prompt === undefined && a !== "exec" && a !== "resume") {
      // trailing free-form prompt sometimes appears as arg
      args.prompt = a;
    }
  }

  // Codex resume form: exec ... resume <id> -
  const resumeIdx = argv.indexOf("resume");
  if (resumeIdx >= 0 && argv[resumeIdx + 1] && !argv[resumeIdx + 1].startsWith("-")) {
    args.resume = argv[resumeIdx + 1];
  } else if (resumeIdx >= 0) {
    args.resume = argv.slice(resumeIdx + 1).filter((value) => !value.startsWith("-")).at(-1);
  }

  return args;
}

function stateDir() {
  const dir = process.env.MOCK_CLI_STATE_DIR
    || path.join(require("node:os").tmpdir(), "mock-resumable-cli");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function sessionPath(sessionId) {
  return path.join(stateDir(), `${sessionId}.json`);
}

function loadSession(sessionId) {
  const file = sessionPath(sessionId);
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function saveSession(session) {
  fs.writeFileSync(sessionPath(session.sessionId), JSON.stringify(session, null, 2));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function readStdin() {
  if (process.stdin.isTTY) return "";
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

function emitJson(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function fail(message, code = 1) {
  process.stderr.write(`${message}\n`);
  process.exit(code);
}

function extractWritePath(text, fallback) {
  if (fallback) return fallback;
  const match = String(text || "").match(/write(?:\s+it)?\s+to\s+([^\s"'`]+)/i);
  return match?.[1];
}

function extractReportedPaths(text) {
  const paths = [];
  const re = /(?:^|\s)((?:[A-Za-z]:)?(?:\/|\\)[^\s"'`]+|[A-Za-z0-9._\-]+\/[A-Za-z0-9._\-\/]+)/g;
  let m;
  while ((m = re.exec(String(text || ""))) !== null) {
    if (m[1].includes("/") || m[1].includes("\\")) paths.push(m[1]);
  }
  return paths;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const promptText = (await readStdin()) || args.prompt || "";

  if (args.fault === "session_busy" || args.fault === "SESSION_BUSY") {
    fail("Error: session is busy / locked by another process", 2);
  }

  let sessionId = args.resume || args.sessionId;
  let session = sessionId ? loadSession(sessionId) : null;

  if (args.resume) {
    if (!session || args.fault === "session_not_found" || args.fault === "SESSION_UNAVAILABLE") {
      fail(`Error: session not found: ${args.resume}`, 3);
    }
  }

  if (!session) {
    sessionId = sessionId || `sess_${crypto.randomBytes(8).toString("hex")}`;
    const tag = args.tag || `tag_${crypto.randomBytes(4).toString("hex")}`;
    session = {
      sessionId,
      tag,
      turnCount: 0,
      sideEffectCount: 0,
      history: [],
      createdAt: new Date().toISOString(),
    };
  }

  if (args.fault === "approval_required" || args.fault === "APPROVAL_REQUIRED") {
    fail("Error: approval required before continuing", 4);
  }

  if (args.sleepMs > 0) {
    await sleep(args.sleepMs);
  }

  session.turnCount += 1;
  session.sideEffectCount += 1;
  session.history.push({
    turn: session.turnCount,
    prompt: promptText,
    at: new Date().toISOString(),
  });

  const writePath = extractWritePath(promptText, args.writePath);
  const reportedPaths = [];
  if (writePath) {
    const resolved = path.isAbsolute(writePath)
      ? writePath
      : path.resolve(process.cwd(), writePath);
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    fs.writeFileSync(resolved, `tag=${session.tag}\nturn=${session.turnCount}\n`, "utf8");
    reportedPaths.push(resolved);
  }

  const reply = [
    `session=${session.sessionId}`,
    `tag=${session.tag}`,
    `turn=${session.turnCount}`,
    `sideEffects=${session.sideEffectCount}`,
    promptText.trim() ? `echo=${promptText.trim().slice(0, 200)}` : "echo=",
    reportedPaths.length ? `wrote=${reportedPaths.join(",")}` : null,
  ].filter(Boolean).join("\n");

  saveSession(session);

  if (args.json) {
    emitJson({
      type: "thread.started",
      thread_id: session.sessionId,
      session_id: session.sessionId,
    });
    emitJson({
      type: "agent.message",
      session_id: session.sessionId,
      text: reply,
      reported_paths: reportedPaths,
      tag: session.tag,
      side_effect_count: session.sideEffectCount,
    });
    emitJson({ type: "item.completed", item: { type: "agent_message", text: reply } });
    emitJson({
      type: "result",
      session_id: session.sessionId,
      result: reply,
      reported_paths: reportedPaths.length ? reportedPaths : extractReportedPaths(promptText),
    });
  } else {
    process.stdout.write(`${reply}\n`);
  }
}

main().catch((err) => {
  fail(String(err?.stack || err), 1);
});
