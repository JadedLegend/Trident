// Trident-wide settings the user changes on the Settings screen, kept in data/settings.json.
// Keys are never kept here (see openrouter.mjs): this whole object is sent to the screen.
import { readFileSync, writeFileSync } from "node:fs";
import { LEVELS, DEFAULT_LEVEL } from "./permissions.mjs";

// maxAgents: how many workers may be working at the same moment, per workplace.
// models: which model each agent uses; empty means that service's default.
// permissions: how much agents ask before acting (see permissions.mjs).
// background: the colour of Trident's dark ground (the accents stay the same in each).
export const BACKGROUNDS = ["neutral", "warm", "blue", "indigo"];
const DEFAULTS = { maxAgents: 3, permissions: DEFAULT_LEVEL, background: "neutral", models: { lead: "", claude: "", codex: "", openrouter: "" } };
export const MODEL_AGENTS = Object.keys(DEFAULTS.models);

export function openSettings({ file, emit }) {
  let s = structuredClone(DEFAULTS);
  try {
    const saved = JSON.parse(readFileSync(file, "utf8"));
    s = { ...s, ...saved, models: { ...s.models, ...saved.models } };
  } catch {}
  // A background the screen doesn't know (a hand-edited file, another version) falls back to the default.
  if (!BACKGROUNDS.includes(s.background)) s.background = DEFAULTS.background;
  const announce = () => emit({ type: "settings", settings: s });
  return {
    get: () => s,
    announce,
    // All or nothing: every change is checked first, and if one is wrong nothing changes.
    set(changes) {
      const next = structuredClone(s);
      if ("maxAgents" in changes) {
        const n = Math.round(Number(changes.maxAgents));
        if (!(n >= 1 && n <= 10)) return { error: "Pick a number from 1 to 10." };
        next.maxAgents = n;
      }
      if ("permissions" in changes) {
        if (!LEVELS.includes(changes.permissions)) return { error: "Pick Ask first, Accept edits, Auto or Full access." };
        next.permissions = changes.permissions;
      }
      if ("background" in changes) {
        if (!BACKGROUNDS.includes(changes.background)) return { error: "Pick Neutral, Warm, Blue night or Indigo." };
        next.background = changes.background;
      }
      if (changes.models && typeof changes.models === "object") {
        for (const [agent, id] of Object.entries(changes.models)) {
          const v = String(id ?? "").trim();
          if (!MODEL_AGENTS.includes(agent)) return { error: `There's no agent called ${agent}.` };
          if (v.length > 120 || !/^[\w.:/@-]*$/.test(v)) return { error: "That doesn't look like a model name." };
          next.models[agent] = v;
        }
      }
      writeFileSync(file, JSON.stringify(next, null, 2));
      s = next;
      announce();
      return { settings: s };
    },
  };
}
