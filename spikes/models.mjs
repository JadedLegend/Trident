// Spike: which models can Claude (your sign-in) and Codex (your ChatGPT plan) use right now?
//   node spikes/models.mjs
import { query } from "@anthropic-ai/claude-agent-sdk";
import { subscriptionEnv } from "../src/claude.mjs";
import { startCodex } from "../src/codex.mjs";

let stop;
async function* idle() { await new Promise((r) => (stop = r)); }
const q = query({ prompt: idle(), options: { settingSources: [], env: subscriptionEnv() } });
const claude = await q.supportedModels();
console.log("CLAUDE", JSON.stringify(claude.map((m) => [m.value, m.displayName, m.resolvedModel, m.supportedEffortLevels])));
stop(); q.close?.();
const codex = startCodex({ emit: () => {} });
console.log("CODEX", JSON.stringify((await codex.listModels()).map((m) => [m.id, m.displayName, m.isDefault, m.supportedReasoningEfforts?.map((e) => e.reasoningEffort ?? e)])));
codex.stop();
process.exit(0);
