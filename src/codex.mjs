// Codex, through one long-lived `codex app-server` process (JSON-RPC over stdio).
// Starting it once avoids the ~70s cost per turn of the one-shot SDK mode.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// Keep Trident's Codex free of the user's global plugins and MCP servers:
// they add ~35s to every start and some of them fail to sign in.
function isolationArgs() {
  const args = [];
  for (const f of ["plugins", "apps", "hooks", "memories", "guardian_approval"]) args.push("--disable", f);
  let config = "";
  try { config = readFileSync(join(process.env.CODEX_HOME ?? join(homedir(), ".codex"), "config.toml"), "utf8"); } catch {}
  for (const [, name] of config.matchAll(/^\[mcp_servers\.([^\].]+)\]/gm)) args.push("-c", `mcp_servers.${name}.enabled=false`);
  return args;
}

// Codex's own error text is long and includes upgrade offers; reduce it to one plain line.
function plainError(msg) {
  if (/usage limit/i.test(msg)) {
    const when = msg.match(/try again (?:at|after|in) ([^.]+)/i)?.[1];
    return { text: `Codex is out of usage${when ? ` until ${when.trim()}` : " for now"}.`, outOfUsage: true, when };
  }
  return { text: msg.split("\n")[0].slice(0, 200), outOfUsage: false };
}

export function startCodex({ emit, onRateLimits }) {
  let unavailable = null; // { until, reason } while Codex is out of usage
  let proc = null;
  let ready = null;
  let nextId = 1;
  const pending = new Map(); // our requests waiting for a reply
  const threads = new Map(); // threadId -> handlers for that thread's events

  function start() {
    proc = spawn("codex", ["app-server", ...isolationArgs()], { shell: process.platform === "win32", stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    proc.stderr.on("data", () => {}); // Codex logs noise here; ignore it.
    proc.on("exit", (code) => {
      for (const { rej } of pending.values()) rej(new Error(`Codex stopped (exit ${code})`));
      pending.clear();
      for (const h of threads.values()) h.onExit?.();
      proc = null;
      ready = null;
    });
    createInterface({ input: proc.stdout }).on("line", onLine);
    ready = (async () => {
      await request("initialize", { clientInfo: { name: "trident", title: "Trident", version: "0.3" }, capabilities: null });
      send({ method: "initialized" });
      // How much of the ChatGPT plan is used; later changes arrive as account/rateLimits/updated.
      request("account/rateLimits/read").then((r) => onRateLimits?.(r?.rateLimits)).catch(() => {});
    })();
    return ready;
  }

  const send = (msg) => proc.stdin.write(JSON.stringify(msg) + "\n");
  function request(method, params) {
    return new Promise((res, rej) => {
      const id = nextId++;
      pending.set(id, { res, rej });
      send({ id, method, params });
    });
  }

  function onLine(line) {
    let m;
    try { m = JSON.parse(line); } catch { return; }
    if (m.id != null && !m.method) {
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      return m.error ? p.rej(new Error(m.error.message ?? JSON.stringify(m.error))) : p.res(m.result);
    }
    const h = threads.get(m.params?.threadId);
    if (m.id != null && m.method) {
      // Codex is asking permission. Unknown requests are declined.
      Promise.resolve(h?.onRequest?.(m.method, m.params) ?? { decision: "decline" })
        .then((result) => send({ id: m.id, result }))
        .catch(() => send({ id: m.id, result: { decision: "decline" } }));
      return;
    }
    if (h) h.onEvent?.(m.method, m.params);
    else if (m.method === "account/rateLimits/updated") onRateLimits?.(m.params?.rateLimits);
  }

  // One conversation with Codex. `run(text)` resolves with Codex's final message for that turn.
  // approvalPolicy: "untrusted" asks about almost every command; "on-request" only when Codex wants to step
  // outside its sandbox; "never" not at all (see permissions.mjs).
  async function thread({ cwd, sandbox = "workspace-write", approvalPolicy = "untrusted", onRequest, onItem, onUsage, effort = "medium", model, config, developerInstructions }) {
    await (ready ?? start());
    const { thread } = await request("thread/start", {
      ...(model && { model }),
      cwd,
      sandbox,
      approvalPolicy,
      approvalsReviewer: "user",
      ephemeral: true,
      ...(config && { config }),
      ...(developerInstructions && { developerInstructions }),
    });
    let finish = null;
    let last = "";
    let lastError = "";
    let turnId = null; // the turn running now, so a teammate's message can be steered into it
    threads.set(thread.id, {
      onRequest,
      onExit: () => finish?.reject(new Error("Codex stopped")),
      onEvent(method, params) {
        if (method === "error") lastError = params.error?.message ?? "";
        if (method === "turn/started") turnId = params.turn?.id ?? null;
        // How full this conversation is: the last request's tokens against the model's window.
        if (method === "thread/tokenUsage/updated" && params.tokenUsage?.modelContextWindow) onUsage?.((params.tokenUsage.last.totalTokens / params.tokenUsage.modelContextWindow) * 100);
        if (method === "item/completed") {
          if (params.item.type === "agentMessage") last = params.item.text;
          onItem?.(params.item);
        } else if (method === "turn/completed") {
          turnId = null;
          const t = params.turn;
          if (t.status === "completed") finish?.resolve(last);
          else {
            const e = plainError(t.error?.message || lastError || `Codex turn ${t.status}`);
            if (e.outOfUsage) {
              // "Nov 22nd, 2026 12:30 AM" -> drop the "nd" so it parses; unknown times retry in 30 minutes.
              const until = Date.parse((e.when ?? "").replace(/(\d)(st|nd|rd|th)/, "$1")) || Date.now() + 30 * 60 * 1000;
              unavailable = { until, reason: e.text };
              emit({ type: "status", agent: "codex", state: "unavailable", reason: e.text });
            }
            finish?.reject(new Error(e.text));
          }
        }
      },
    });
    return {
      id: thread.id,
      async run(text, { outputSchema } = {}) {
        last = "";
        const done = new Promise((resolve, reject) => (finish = { resolve, reject }));
        await request("turn/start", { threadId: thread.id, effort, outputSchema: outputSchema ?? null, input: [{ type: "text", text, text_elements: [] }] });
        return done;
      },
      interrupt: () => turnId && request("turn/interrupt", { threadId: thread.id, turnId }).catch(() => {}),
      get busy() {
        return !!turnId;
      },
      // Add a message to the turn that is running now. Returns false when no turn is running.
      async steer(text) {
        if (!turnId) return false;
        try {
          await request("turn/steer", { threadId: thread.id, expectedTurnId: turnId, input: [{ type: "text", text, text_elements: [] }] });
          return true;
        } catch {
          return false;
        }
      },
      close: () => threads.delete(thread.id),
    };
  }

  // Why Codex cannot take work right now, or null when it can (it is tried again once the wait is over).
  function unavailableReason() {
    if (unavailable && Date.now() > unavailable.until) {
      unavailable = null;
      emit({ type: "status", agent: "codex", state: "idle" });
    }
    return unavailable?.reason ?? null;
  }

  // Ask for the plan limits now (starts Codex if it isn't running yet).
  async function refreshUsage() {
    try {
      await (ready ?? start());
      onRateLimits?.((await request("account/rateLimits/read"))?.rateLimits);
    } catch {}
  }

  // The models your ChatGPT plan can use in Codex (starts Codex if it isn't running yet).
  async function listModels() {
    await (ready ?? start());
    const out = [];
    let cursor = null;
    do {
      const r = await request("model/list", { cursor, limit: 50 });
      out.push(...(r?.data ?? []));
      cursor = r?.nextCursor ?? null;
    } while (cursor && out.length < 200);
    return out.filter((m) => !m.hidden);
  }

  return { thread, unavailableReason, refreshUsage, listModels, stop: () => proc?.kill() };
}
