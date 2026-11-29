// Spike: do picked models really run? One short turn each.
//   node spikes/pick-model.mjs
// Codex on a non-default model, Claude on Sonnet with an effort level, Claude on Haiku 4.5 (no effort levels) with one.
import { startCodex } from "../src/codex.mjs";
import { claudeSession } from "../src/claude.mjs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "trident-pick-"));
const ASK = "Reply with exactly one word: ready";

const codex = startCodex({ emit: () => {} });
const models = await codex.listModels();
console.log("codex rows where id != model:", models.filter((m) => m.id !== m.model).map((m) => [m.id, m.model]));
const pick = models.find((m) => !m.isDefault);
try {
  const t = await codex.thread({ cwd: dir, sandbox: "read-only", model: pick.id, onRequest: async () => ({ decision: "decline" }) });
  console.log(`codex on ${pick.id}:`, (await t.run(ASK)).trim());
} catch (e) {
  console.log(`codex on ${pick.id} FAILED:`, e.message);
}
codex.stop();

for (const [model, effort] of [["sonnet", "high"], ["claude-haiku-4-5-20251001", "high"]]) {
  let used = null;
  const s = claudeSession({ cwd: dir, instructions: "", allowedTools: [], model, effort, canUseTool: async () => ({ behavior: "deny", message: "no" }) });
  try {
    const out = await Promise.race([s.run(ASK), new Promise((_, rej) => setTimeout(() => rej(new Error("timed out")), 90000))]);
    console.log(`claude on ${model} (effort ${effort}):`, String(out).trim().slice(0, 80));
  } catch (e) {
    console.log(`claude on ${model} FAILED:`, e.message);
  }
  s.close?.();
}
process.exit(0);
