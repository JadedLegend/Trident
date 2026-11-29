// Spike: can a message reach Claude and Codex while they are in the middle of a turn?
//   node spikes/steer.mjs claude    |    node spikes/steer.mjs codex
// Each is asked to run a slow command; a few seconds in, a second message asks it to end with BANANA.
// Pass means: one turn result only, and that result ends with BANANA.
import { query } from "@anthropic-ai/claude-agent-sdk";
import { subscriptionEnv } from "../src/claude.mjs";
import { startCodex } from "../src/codex.mjs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const which = process.argv[2] ?? "claude";
const dir = mkdtempSync(join(tmpdir(), "trident-steer-"));
const ASK = "Run this shell command and wait for it: node -e \"setTimeout(()=>console.log('slow done'),12000)\" . Then tell me in one sentence what it printed.";
const STEER = "One more thing from a teammate: end your reply with the word BANANA.";
const t0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);

if (which === "claude") {
  const inbox = [];
  let wake = null;
  let closed = false;
  async function* messages() {
    while (!closed) {
      while (inbox.length) yield inbox.shift();
      await new Promise((r) => (wake = r));
    }
  }
  const push = (text, priority) => { inbox.push({ type: "user", message: { role: "user", content: text }, parent_tool_use_id: null, ...(priority && { priority }) }); wake?.(); };
  const q = query({ prompt: messages(), options: { cwd: dir, env: subscriptionEnv(), settingSources: [], allowedTools: ["Bash"], permissionMode: "bypassPermissions" } });
  push(ASK);
  setTimeout(() => { log("steer sent"); push(STEER, "next"); }, 5000);
  let results = 0;
  for await (const m of q) {
    if (m.type === "assistant") for (const b of m.message.content) if (b.type === "text") log("assistant:", b.text.slice(0, 160));
    if (m.type === "user" && !m.parent_tool_use_id && typeof m.message?.content === "string") log("user echo:", m.message.content.slice(0, 80));
    if (m.type === "result") {
      results++;
      log(`RESULT ${results}:`, String(m.result).slice(0, 200));
      // Wait a little for a possible second result, then stop.
      setTimeout(() => { closed = true; wake?.(); log(results === 1 && /BANANA/.test(m.result) ? "PASS" : "CHECK: results=" + results); process.exit(0); }, 15000);
    }
  }
} else {
  const codex = startCodex({ emit: (e) => log("codex event", e.type, e.state ?? "") });
  const t = await codex.thread({
    cwd: dir,
    sandbox: "workspace-write",
    onRequest: async () => ({ decision: "accept" }),
    onItem: (i) => i.type === "commandExecution" && log("command:", i.command),
  });
  setTimeout(async () => log("steer sent, busy =", t.busy, "accepted =", await t.steer(STEER)), 5000);
  try {
    const out = await t.run(ASK);
    log("RESULT:", out.slice(0, 200));
    log(/BANANA/.test(out) ? "PASS" : "CHECK");
  } catch (e) {
    log("ERROR", e.message);
  }
  codex.stop();
  process.exit(0);
}
