// The models each service offers you right now, for the pickers on the Settings screen.
// Each list comes from the service itself (nothing is hard-coded), and is kept for an hour.
//   claude      your Claude sign-in (also used by the Lead)
//   codex       your ChatGPT plan, through Codex
//   openrouter  OpenRouter's public list, only models that can use tools
import { query } from "@anthropic-ai/claude-agent-sdk";
import { subscriptionEnv } from "./claude.mjs";
import { toolModels } from "./openrouter.mjs";

const HOUR = 60 * 60 * 1000;

// Claude's list needs a session; this one is started only to ask, and closed straight after.
async function claudeModels() {
  let stop;
  async function* idle() { await new Promise((r) => (stop = r)); }
  const q = query({ prompt: idle(), options: { settingSources: [], env: subscriptionEnv() } });
  try {
    const all = await q.supportedModels();
    const def = all.find((m) => m.value === "default");
    return {
      default: def ? all.find((m) => m.value !== "default" && m.resolvedModel === def.resolvedModel)?.displayName ?? def.resolvedModel : null,
      list: all.filter((m) => m.value !== "default").map((m) => ({ id: m.value, name: m.displayName })),
    };
  } finally {
    stop?.();
    q.close?.();
  }
}

async function codexModels(codex) {
  const all = await codex.listModels();
  return { default: all.find((m) => m.isDefault)?.displayName ?? null, list: all.map((m) => ({ id: m.id, name: m.displayName })) };
}

async function openrouterModels() {
  const per = (p) => (p == null || isNaN(Number(p)) ? null : Math.round(Number(p) * 1e6 * 100) / 100); // $ per million tokens
  const list = (await toolModels()).map((m) => ({ id: m.id, name: m.name, in: per(m.pricing?.prompt), out: per(m.pricing?.completion) }));
  return { default: null, list: list.sort((a, b) => a.id.localeCompare(b.id)) };
}

export function openCatalog({ codex }) {
  const cache = {};
  async function get(name, load) {
    const c = cache[name];
    if (c?.value && Date.now() - c.at < HOUR) return c.value;
    if (c?.pending) return c.pending;
    const pending = load().then((value) => ((cache[name] = { value, at: Date.now() }), value)).finally(() => { if (cache[name]?.pending) delete cache[name].pending; });
    cache[name] = { ...c, pending };
    return pending;
  }
  return async function catalog() {
    const [claude, codexList, openrouter] = await Promise.allSettled([get("claude", claudeModels), get("codex", () => codexModels(codex)), get("openrouter", openrouterModels)]);
    const pick = (r, what) => (r.status === "fulfilled" ? r.value : { default: null, list: [], error: `Couldn't get ${what}'s models right now.` });
    return { claude: pick(claude, "Claude"), codex: pick(codexList, "Codex"), openrouter: pick(openrouter, "OpenRouter") };
  };
}
