// OpenRouter: any model it hosts, run inside the same Claude Agent SDK harness as the Claude worker
// (same tools, same approval gate), through OpenRouter's Anthropic-compatible endpoint.
//
// The key: you type it yourself, on the Settings screen or with `setx OPENROUTER_API_KEY "your-key"`.
// Agents never ask for it. Trident keeps it in your Windows user environment (where setx puts it),
// never in its own files, and only ever shows its last four characters.
// The model: picked on the Settings screen (kept in data/settings.json), else OPENROUTER_MODEL, else the default.
import { execFileSync } from "node:child_process";

export const DEFAULT_MODEL = "qwen/qwen3-coder";
const KEY_VAR = "OPENROUTER_API_KEY";

// Read a setting from this process, or from the Windows user environment (so `setx` works without a reboot).
function setting(name) {
  if (process.env[name]) return process.env[name];
  if (process.platform !== "win32") return "";
  try {
    const out = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `[Environment]::GetEnvironmentVariable('${name}','User')`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    return out.trim();
  } catch {
    return "";
  }
}

// Write (or with null, clear) a Windows user environment variable. The value travels in the child's
// environment, never on its command line, so it doesn't show up in process lists.
export function writeUserSetting(name, value) {
  if (!/^[A-Z_]+$/.test(name)) throw new Error("Bad setting name.");
  if (value == null) delete process.env[name];
  else process.env[name] = value;
  if (process.platform !== "win32") return false; // kept for this run only
  const script = `[Environment]::SetEnvironmentVariable('${name}', $(if ($env:TRIDENT_VALUE) { $env:TRIDENT_VALUE } else { $null }), 'User')`;
  execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { stdio: "ignore", windowsHide: true, env: { ...process.env, TRIDENT_VALUE: value ?? "" } });
  return true;
}

export const saveKey = (key) => writeUserSetting(KEY_VAR, key);
export const removeKey = () => writeUserSetting(KEY_VAR, null);

// The public model list, models that can use tools only (a worker that can't use tools can't edit files).
let catalog = null;
export async function toolModels() {
  if (!catalog || Date.now() - catalog.at > 60 * 60 * 1000) {
    const data = (await (await fetch("https://openrouter.ai/api/v1/models")).json()).data ?? [];
    catalog = { at: Date.now(), list: data.filter((m) => (m.supported_parameters ?? []).includes("tools")) };
  }
  return catalog.list;
}

export function openRouterConfig({ key, model } = {}) {
  key ||= setting(KEY_VAR);
  if (!key) return null;
  model ||= setting("OPENROUTER_MODEL") || DEFAULT_MODEL;
  return {
    model,
    key,
    last4: key.slice(-4),
    // Environment for the worker's Claude process. ANTHROPIC_API_KEY must be set and empty (OpenRouter's guide),
    // and every model slot points at the chosen model so nothing falls back to an Anthropic model.
    env: {
      ...process.env,
      ANTHROPIC_BASE_URL: "https://openrouter.ai/api",
      ANTHROPIC_AUTH_TOKEN: key,
      ANTHROPIC_API_KEY: "",
      ANTHROPIC_MODEL: model,
      ANTHROPIC_DEFAULT_SONNET_MODEL: model,
      ANTHROPIC_DEFAULT_OPUS_MODEL: model,
      ANTHROPIC_DEFAULT_HAIKU_MODEL: model,
      ANTHROPIC_SMALL_FAST_MODEL: model,
      CLAUDE_CODE_SUBAGENT_MODEL: model,
    },
    // Is the key accepted, with credit left? No cost to ask.
    async checkKey() {
      const r = await fetch("https://openrouter.ai/api/v1/key", { headers: { authorization: `Bearer ${key}` }, redirect: "error" });
      if (!r.ok) return `OpenRouter didn't accept that key (HTTP ${r.status}). Check it and try again.`;
      const { data } = await r.json();
      if (data?.limit_remaining != null && data.limit_remaining <= 0) return "That OpenRouter key has no credit left.";
      return null;
    },
    // Does the model exist, and can it use tools?
    async checkModel() {
      const all = (await (await fetch("https://openrouter.ai/api/v1/models")).json()).data ?? [];
      const m = all.find((x) => x.id === model);
      if (!m) return `OpenRouter has no model "${model}" (renamed or retired). Pick another one.`;
      if (!(m.supported_parameters ?? []).includes("tools")) return `The model "${model}" can't use tools, so it can't edit files. Pick another one.`;
      return null;
    },
    async check() {
      return (await this.checkKey()) ?? (await this.checkModel());
    },
  };
}
