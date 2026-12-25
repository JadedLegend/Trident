// Trident engine: a local web server on 127.0.0.1 only. Changes are taken only from Trident's own page (guard.mjs).
//   GET  /            the interface
//   GET  /events      live updates for every workplace (server-sent events); replays history on connect
//   POST /workplaces  { name, folder?, members?, mode?, rules?, knowledge? }   make a new workplace
//   GET  /fonts/*.woff2   the page's own fonts
//   GET  /canvas.js, /canvas/image?wp=&file=   POST /canvas/get|save|image   the Canvas
//   POST /overview/info|update|knowledge/add|knowledge/remove   a workplace's overview
//   POST /folder/pick|scan|clone                   project setup: choose, check or copy a folder
//   POST /message     { wp, text }                 send a message to that workplace's Lead
//   POST /approval    { id, decision }             answer a pending approval
//   POST /plan/approve { wp }                       approve the plan waiting on that workplace's board
//   POST /interrupt   { wp }                       stop that Lead's current turn
//   POST /atlas/read|accept|discard|write|remove|refresh   each project's Atlas, plus Global (see atlas.mjs)
//   POST /library/read|save|discard|write|restore|old/delete   the shared Library (see library.mjs)
//   POST /agents/read|write|save|discard|draft|improve|principles|install|refresh   007's agent builder (draft: { direction, name? };
//        write/save/discard/improve/principles take the rev from read, and answer 409 when the agent changed meanwhile)
//   POST /dreamer/dream|stop|settings|interests|refresh   the Dreamer, 007's research colleague (dream: { wp? }; see dreamer.mjs)
//   POST /promptmarry/improve|explain|council   PromptMarry: rewrite a prompt, explain a reply, or ask a few models
//   Closing Trident (Ctrl+C, closing its window, a polite stop) first writes down a dream that is running.
//   POST /settings    { maxAgents?, permissions?, background?, models? }  change Trident-wide settings (permissions: ask | auto | off; models: { lead, claude, codex, openrouter })
//   GET  /models                                   the models each service offers you right now
//   POST /keys/openrouter { key }   POST /keys/openrouter/remove   add (checked first) or remove the OpenRouter key
//   GET  /about                                    { app: "trident", root }: which Trident this is (for the shortcut)
import { constants as osConstants, tmpdir } from "node:os";
import { createServer } from "node:http";
import { readFileSync, appendFileSync, mkdirSync, existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { join, dirname, resolve, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { createGate } from "./gate.mjs";
import { startCodex } from "./codex.mjs";
import { openParty } from "./party.mjs";
import { openRouterConfig, saveKey, removeKey } from "./openrouter.mjs";
import { openCatalog } from "./models.mjs";
import { openWorkplaces } from "./workplaces.mjs";
import { openLibrary } from "./library.mjs";
import { openAgents } from "./agents.mjs";
import { openDreamer, dreamerSessionOptions } from "./dreamer.mjs";
import { claudeSession } from "./claude.mjs";
import { openAtlas } from "./atlas.mjs";
import { openSettings } from "./settings.mjs";
import { scanFolder, cloneRepo, pickFolder } from "./project-setup.mjs";
import { guard } from "./guard.mjs";
import { openPromptMarry, PROMPT_MARRY_CODEX } from "./promptmarry.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dataDir = join(root, "data");
const PORT = Number(process.env.PORT ?? 4317);
mkdirSync(dataDir, { recursive: true });

// Everything that happens is an event: kept for replay, logged to disk, pushed to open pages.
// Events from a workplace carry its id as `wp`; events without one belong to every workplace.
const history = [];
const clients = new Set();
const transcript = join(dataDir, "transcript.jsonl");
function emit(event) {
  const e = { ...event, at: Date.now() };
  if (e.type !== "delta") {
    history.push(e);
    appendFileSync(transcript, JSON.stringify(e) + "\n");
  }
  const line = `data: ${JSON.stringify(e)}\n\n`;
  for (const res of clients) res.write(line);
}

const settings = openSettings({ file: join(dataDir, "settings.json"), emit });
const gate = createGate({ rulesFile: join(dataDir, "rules.json"), emit, level: () => settings.get().permissions });
// OpenRouter can change while Trident runs (a key added or removed, another model), so everyone reads it through getOpenrouter.
let openrouter = openRouterConfig({ model: settings.get().models.openrouter }); // null until there's a key
const getOpenrouter = () => openrouter;
// What the screen may know about the key: whether there is one, and its last four characters. Never the key.
const announceKeys = () => emit({ type: "keys", openrouter: openrouter ? { set: true, last4: openrouter.last4, model: openrouter.model } : { set: false } });
const party = openParty({ emit, openrouter: getOpenrouter });
const codex = startCodex({ emit, onRateLimits: (r) => party.codexUsage(r) });
const library = openLibrary({ dir: join(root, "library"), emit });
const agents = openAgents({ dir: join(root, "agents"), emit, ask: async (prompt) => {
  const session = claudeSession({
    cwd: root,
    instructions: "You write agent definition files. Reply with only the file.",
    model: settings.get().models?.claude || undefined,
    allowedTools: [],
    // An empty allow list alone leaves built-in tools available; tools: [] gives the session none.
    permissions: { permissionMode: "default" },
    tools: [],
    canUseTool: async () => ({ behavior: "deny", message: "Answer without tools." }),
  });
  try {
    return await session.run(prompt);
  } finally {
    session.close();
  }
} });
const atlas = openAtlas({ dir: join(root, "atlas"), emit });
const workplaces = openWorkplaces({ root, dataDir, emit, gate, codex, openrouter: getOpenrouter, library, atlas, party, settings });
// The Dreamer. A dream is three Claude sessions (plan, research, write; see dreamer.mjs), and this runs one of them.
// The web and the project's private details are never in the same session: research gets web tools and only the
// checked questions, plan and write get the project details and no web. What each stage may use comes from one place,
// the Dreamer's `tools` setting cut to that stage's share, and dreamerSessionOptions checks every tool call: no tool
// outside that list, nothing beyond web and read-only file tools ever, file reads only inside the project and away
// from secrets, web searches and fetches only to public sites and without the project's details (`keepOut`) in them.
const dreamer = openDreamer({ dir: join(root, "agents", ".dreamer"), emit, workplaces, atlas, modelOf: () => settings.get().models?.claude || null, research: async (prompt, cwd, { stage, tools, keepOut, maxTurns, signal } = {}) => {
  if (signal?.aborted) throw signal.reason;
  const stopper = new AbortController();
  const session = claudeSession({
    ...dreamerSessionOptions({ stage, tools, folder: cwd, keepOut, maxTurns }),
    model: settings.get().models?.claude || undefined,
    abortController: stopper,
  });
  // Stop (or the time limit) ends the Claude process, not just the conversation.
  const stop = () => { stopper.abort(); session.close(); };
  signal?.addEventListener("abort", stop, { once: true });
  try {
    return await session.run(prompt);
  } finally {
    signal?.removeEventListener("abort", stop);
    session.close();
  }
} });
// Plan usage for the party cards: Codex and OpenRouter at start and every ten minutes (Claude reports through its Lead).
const refreshPlans = () => { codex.refreshUsage(); party.openrouterUsage(); };
refreshPlans();
setInterval(refreshPlans, 10 * 60 * 1000).unref();
party.changed();
atlas.changed();
library.changed();
agents.changed();
dreamer.refresh().catch((err) => console.error("Dreamer:", err.message)); // works out which project it would dream about next, so the card isn't empty at start
settings.announce();
announceKeys();
const catalog = openCatalog({ codex });
// PromptMarry asks a model with your own sign-in. Claude is started with no tools.
// Codex is started with local tools switched off, in an empty folder, so pasted text cannot make it read files.
async function askPromptMarry(engine, system, user) {
  if (engine === "claude") {
    const session = claudeSession({
      cwd: root,
      instructions: system,
      model: settings.get().models?.claude || undefined,
      allowedTools: [],
      tools: [],
      permissions: { permissionMode: "default" },
      canUseTool: async () => ({ behavior: "deny", message: "Answer without tools." }),
    });
    try {
      return await session.run(user);
    } finally {
      session.close();
    }
  }
  if (engine === "codex") {
    const why = codex.unavailableReason();
    if (why) throw new Error(why);
    const cwd = await mkdtemp(join(tmpdir(), "trident-promptmarry-"));
    try {
      const t = await codex.thread({
        cwd,
        ...PROMPT_MARRY_CODEX,
        onRequest: async () => ({ decision: "decline" }),
        model: settings.get().models?.codex || undefined,
      });
      try {
        return await t.run(`${system}\n\n${user}`);
      } finally {
        t.close();
      }
    } finally {
      await rm(cwd, { recursive: true, force: true }).catch(() => {});
    }
  }
  if (engine === "openrouter") {
    if (!openrouter?.key) throw new Error("OpenRouter needs a key. Add it in Settings.");
    const model = settings.get().models?.openrouter || openrouter.model;
    const r = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      redirect: "error",
      headers: { authorization: `Bearer ${openrouter.key}`, "content-type": "application/json", "x-title": "Trident" },
      body: JSON.stringify({
        model,
        max_tokens: 2000,
        messages: [{ role: "system", content: system }, { role: "user", content: user }],
      }),
    });
    const answer = await r.json().catch(() => ({}));
    if (!r.ok || answer.error) throw new Error(String(answer.error?.message ?? `HTTP ${r.status}`).slice(0, 200));
    return answer.choices?.[0]?.message?.content ?? "";
  }
  throw new Error("Pick Claude, Codex, or OpenRouter.");
}
const promptMarry = openPromptMarry({ ask: askPromptMarry });
// Check the OpenRouter key and model once at startup, without generating anything.
openrouter?.check().then((problem) => problem && emit({ type: "error", agent: "openrouter", text: problem })).catch(() => {});

const html = () => readFileSync(join(root, "public", "index.html"));
// Only plain font file names, so a request can never reach outside public/fonts.
const FONT_FILE = /^\/fonts\/[a-z0-9-]+\.woff2$/;

async function body(req) {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  return raw ? JSON.parse(raw) : {};
}

const server = createServer(async (req, res) => {
  try {
    const send = (code, text) => res.writeHead(code, { "content-type": "text/plain; charset=utf-8" }).end(text ?? "");
    if (guard(req, res, server.address().port)) return; // only Trident's own page may (see guard.mjs)
    if (req.method === "GET" && req.url === "/") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(html());
    } else if (req.method === "GET" && req.url === "/canvas.js") {
      res.writeHead(200, { "content-type": "text/javascript; charset=utf-8" }).end(readFileSync(join(root, "public", "canvas.js")));
    } else if (req.method === "GET" && req.url.startsWith("/canvas/image?")) {
      const q = new URL(req.url, "http://x").searchParams;
      const path = workplaces.canvasImagePath(q.get("wp"), q.get("file"));
      if (!path) return send(404);
      const type = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml" }[extname(path).toLowerCase()];
      // SVGs can carry scripts; this header keeps them inert when shown on their own.
      res.writeHead(200, { "content-type": type, "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'", "cache-control": "max-age=31536000, immutable" }).end(readFileSync(path));
    } else if (req.method === "POST" && req.url.startsWith("/canvas/")) {
      // Canvas: a workplace's boards of cards (get / save) and images placed on them.
      const d = await body(req);
      const action = req.url.slice("/canvas/".length);
      const r =
        action === "get" ? workplaces.getCanvas(d.wp) :
        action === "save" ? workplaces.saveCanvas(d.wp, d.canvas) :
        action === "image" ? workplaces.addCanvasImage(d.wp, d) :
        { error: "Unknown canvas action." };
      if (r.error) return send(400, r.error);
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(r));
    } else if (req.method === "GET" && (req.url === "/ember.css" || req.url === "/cognitive.css")) {
      res.writeHead(200, { "content-type": "text/css; charset=utf-8" }).end(readFileSync(join(root, "public", req.url.slice(1))));
    } else if (req.method === "GET" && FONT_FILE.test(req.url) && existsSync(join(root, "public", req.url))) {
      // The page's own fonts (public/fonts): served from here so the page never asks another site.
      res.writeHead(200, { "content-type": "font/woff2", "cache-control": "max-age=31536000, immutable" }).end(readFileSync(join(root, "public", req.url)));
    } else if (req.method === "GET" && req.url === "/events") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
      for (const e of history) res.write(`data: ${JSON.stringify(e)}\n\n`);
      clients.add(res);
      const beat = setInterval(() => res.write(": keep-alive\n\n"), 25000); // stops idle connections from timing out
      req.on("close", () => clearInterval(beat));
      req.on("close", () => clients.delete(res));
    } else if (req.method === "POST" && req.url === "/workplaces") {
      const r = workplaces.create(await body(req));
      if (r.error) return send(400, r.error);
      res.writeHead(201, { "content-type": "application/json" }).end(JSON.stringify(r.workplace));
    } else if (req.method === "POST" && req.url.startsWith("/folder/")) {
      // Project setup: choose, check or copy a folder before it becomes a workplace.
      const d = await body(req);
      const action = req.url.slice("/folder/".length);
      let r;
      if (action === "pick") r = await pickFolder();
      else if (action === "scan") {
        const folder = String(d.folder ?? "").trim();
        const problem = folder ? workplaces.checkFolder(folder, d.mode === "existing" ? "existing" : "new") : null;
        r = { problem, scan: folder && !problem ? scanFolder(resolve(folder)) : null };
      } else if (action === "clone") {
        const slug = String(d.url ?? "").split(/[/:]/).pop().replace(/\.git$/, "").replace(/[^A-Za-z0-9._-]+/g, "-") || "project";
        const target = resolve(String(d.parent ?? "").trim() || join(root, "workplaces"), slug);
        const problem = workplaces.checkFolder(target, "new");
        r = problem ? { error: problem } : await cloneRepo(d.url, target);
      } else r = { error: "Unknown folder action." };
      if (r.error) return send(400, r.error);
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(r));
    } else if (req.method === "POST" && req.url.startsWith("/overview/")) {
      // A workplace's overview: read it, change its name, team or rules, add or remove knowledge.
      const d = await body(req);
      const action = req.url.slice("/overview/".length);
      const r =
        action === "info" ? workplaces.info(d.wp) :
        action === "update" ? workplaces.update(d.wp, d) :
        action === "knowledge/add" ? workplaces.addKnowledge(d.wp, d.items) :
        action === "knowledge/remove" ? workplaces.removeKnowledge(d.wp, d.name) :
        { error: "Unknown overview action." };
      if (r.error) return send(400, r.error);
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(r));
    } else if (req.method === "POST" && req.url === "/workplaces/remove") {
      const { wp } = await body(req);
      const r = workplaces.remove(wp);
      if (r.error) return send(400, r.error);
      // A dream about it stops, and nothing more goes to its Atlas. The workplace is already gone, so a problem
      // here is logged rather than reported as a failed removal.
      try { dreamer.workplaceRemoved(wp); } catch (err) { console.error("Dreamer:", err?.message ?? err); }
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(r));
    } else if (req.method === "POST" && req.url === "/goal/cancel") {
      const r = workplaces.cancelGoal((await body(req)).wp);
      send(r.error ? 400 : 204, r.error);
    } else if (req.method === "POST" && req.url.startsWith("/atlas/")) {
      // The Atlas: read a page, accept or discard what agents wrote, write or remove your own pages.
      const d = await body(req);
      const action = req.url.slice("/atlas/".length);
      const r =
        action === "read" ? atlas.read(d.key) :
        action === "accept" ? atlas.accept(d.key) :
        action === "discard" ? atlas.discard(d.key) :
        action === "write" ? atlas.write({ key: d.key, scope: d.scope, kind: d.kind, title: d.title, text: d.text }) :
        action === "remove" ? atlas.remove(d.key) :
        action === "refresh" ? (atlas.changed(), {}) :
        { error: "Unknown Atlas action." };
      if (r.error) return send(400, r.error);
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(r));
    } else if (req.method === "POST" && req.url.startsWith("/library/")) {
      const d = await body(req);
      const action = req.url.slice("/library/".length);
      const r =
        action === "read" ? library.read(d.path) :
        action === "save" ? library.save(d.path) :
        action === "discard" ? library.discard(d.path) :
        action === "write" ? library.draft(d.path, String(d.text ?? ""), "you", d.why ?? "") :
        action === "restore" ? library.restore(d.path) :
        action === "old/delete" ? library.deleteOld(d.path) :
        action === "refresh" ? (library.changed(), {}) :
        { error: "Unknown Library action." };
      if (r.error) return send(400, r.error);
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(r));
    } else if (req.method === "POST" && req.url.startsWith("/agents/")) {
      const d = await body(req);
      const action = req.url.slice("/agents/".length);
      const r =
        action === "read" ? agents.read(d.name) :
        // rev is the revision the tab opened; a stale one changes nothing and answers 409 { stale: true }.
        action === "write" ? agents.write(d.name, String(d.text ?? ""), "you", d.why ?? "", { rev: d.rev }) :
        // With text, save writes and saves in one step. Without it, it saves the waiting draft.
        action === "save" ? agents.save(d.name, { text: typeof d.text === "string" ? d.text : undefined, rev: d.rev, why: d.why ?? "Edited by you" }) :
        action === "discard" ? agents.discard(d.name, { rev: d.rev }) :
        action === "draft" ? await agents.draftFromDirection(d.direction, "you", d.name) :
        action === "improve" ? await agents.improve(d.name, "you", { rev: d.rev }) :
        action === "principles" ? agents.addPrinciples(d.name, d.ids, { rev: d.rev }) :
        action === "install" ? agents.install(d.name, workplaces.get(d.wp)?.folder, { overwrite: d.overwrite }) :
        action === "refresh" ? (agents.changed(), {}) :
        { error: "Unknown agent action." };
      if (r.error && !r.exists && !r.stale) return send(400, r.error);
      res.writeHead(r.exists || r.stale ? 409 : 200, { "content-type": "application/json" }).end(JSON.stringify(r));
    } else if (req.method === "POST" && req.url.startsWith("/promptmarry/")) {
      // PromptMarry: rewrite a prompt, explain a reply, or ask a few models. Uses the same
      // Claude, Codex and OpenRouter sign-ins as the rest of Trident. Never sends to the Lead.
      const d = await body(req);
      const action = req.url.slice("/promptmarry/".length);
      const r =
        action === "improve" ? await promptMarry.improve(d) :
        action === "explain" ? await promptMarry.explain(d) :
        action === "council" ? await promptMarry.council(d) :
        { error: "Unknown PromptMarry action." };
      if (r.error) return send(400, r.error);
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(r));
    } else if (req.method === "POST" && req.url.startsWith("/dreamer/")) {
      // The Dreamer: dream now (spends plan usage), change its settings, or work out which project it would pick.
      const d = await body(req);
      const action = req.url.slice("/dreamer/".length);
      const r =
        action === "dream" ? await dreamer.dream({ wp: d.wp }) :
        action === "stop" ? dreamer.stop() :
        action === "settings" ? dreamer.setSettings(d) :
        action === "interests" ? { interests: await dreamer.interests() } :
        action === "refresh" ? await dreamer.refresh() :
        { error: "Unknown Dreamer action." };
      if (r.error) return send(400, r.error);
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(r));
    } else if (req.method === "POST" && req.url === "/settings") {
      const changes = await body(req);
      const before = { ...settings.get().models };
      const beforePermissions = settings.get().permissions;
      // A new OpenRouter model is checked first (it must exist and use tools).
      const orModel = changes.models?.openrouter;
      let nextOr = null;
      if (orModel !== undefined && openrouter && orModel !== before.openrouter) {
        nextOr = openRouterConfig({ key: openrouter.key, model: orModel });
        const problem = await nextOr.checkModel().catch(() => "Couldn't reach OpenRouter to check that model. Try again in a moment.");
        if (problem) return send(400, problem);
      }
      const r = settings.set(changes);
      if (r.error) return send(400, r.error);
      if (nextOr) {
        openrouter = nextOr;
        announceKeys();
        party.openrouterUsage();
      }
      if (r.settings.models.lead !== before.lead) workplaces.leadModelChanged();
      if (r.settings.permissions !== beforePermissions) {
        workplaces.permissionsChanged();
        if (r.settings.permissions === "off") gate.releaseAll(); // nothing waits for you at "off"
      }
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(r.settings));
    } else if (req.method === "GET" && req.url === "/models") {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(await catalog()));
    } else if (req.method === "GET" && req.url === "/about") {
      // Which Trident this is, so the Trident shortcut (scripts/Start-Trident.ps1) can tell it apart
      // from another copy, or another program, on the same port.
      res.writeHead(200, { "content-type": "application/json; charset=utf-8" }).end(JSON.stringify({ app: "trident", root }));
    } else if (req.method === "POST" && req.url === "/keys/openrouter") {
      // The key is checked with OpenRouter before it is kept; a key that doesn't work is never saved.
      const key = String((await body(req)).key ?? "").trim();
      if (!key) return send(400, "Paste your OpenRouter key first.");
      if (key.length > 200 || /\s/.test(key)) return send(400, "That doesn't look like an OpenRouter key.");
      const next = openRouterConfig({ key, model: settings.get().models.openrouter });
      const problem = await next.checkKey().catch(() => "Couldn't reach OpenRouter to check the key. Try again in a moment.");
      if (problem) return send(400, problem);
      const had = !!openrouter;
      saveKey(key);
      openrouter = next;
      announceKeys();
      party.openrouterUsage();
      // A replaced key changes no team (workers read the key when a task starts), so only a new one restarts workplaces.
      if (!had) workplaces.providersChanged("OpenRouter was added: its key works.");
      send(204);
    } else if (req.method === "POST" && req.url === "/keys/openrouter/remove") {
      if (!openrouter) return send(204);
      removeKey();
      openrouter = null;
      announceKeys();
      party.openrouterUsage();
      workplaces.providersChanged("The OpenRouter key was removed, so OpenRouter is off the team.");
      send(204);
    } else if (req.method === "POST" && req.url === "/approval") {
      const { id, decision } = await body(req);
      const ok = ["allow", "deny", "always-allow", "always-deny"].includes(decision) && gate.decide(id, decision);
      send(ok ? 204 : 404);
    } else if (req.method === "POST" && ["/message", "/plan/approve", "/interrupt"].includes(req.url)) {
      const data = await body(req);
      const w = workplaces.get(data.wp ?? "main");
      if (!w) return send(404, "No such workplace.");
      const emitWp = (e) => emit({ ...e, wp: w.id });
      if (req.url === "/message") {
        const text = String(data.text ?? "").trim();
        if (!text) return send(400, "empty");
        emitWp({ type: "message", agent: "you", text });
        w.team.userSpoke();
        w.lead.send(text);
      } else if (req.url === "/plan/approve") {
        if (w.board.snapshot().goal?.status !== "proposed") return send(409, "no plan waiting");
        w.board.setGoalStatus("active");
        emitWp({ type: "message", agent: "you", text: "Approved the plan." });
        w.lead.send("I approve the plan. Start the work.");
      } else {
        await w.lead.interrupt();
      }
      send(204);
    } else {
      send(404);
    }
  } catch (err) {
    res.writeHead(500).end(String(err?.message ?? err));
  }
});
server.listen(PORT, "127.0.0.1", () => console.log(`Trident running at http://127.0.0.1:${server.address().port}`));

// Closing Trident: Ctrl+C (SIGINT), closing its window (SIGHUP on Windows), Ctrl+Break (SIGBREAK) or a polite stop
// (SIGTERM). A dream that is running gets its end line written before Trident exits. A forced stop (taskkill /F,
// which the Trident shortcut uses to replace a stuck copy) can't be caught; the Dreamer closes that dream's record
// as "interrupted" the next time Trident starts.
// Only the signals this system has: SIGBREAK exists on Windows alone.
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"].filter((name) => name in osConstants.signals)) {
  process.once(signal, () => {
    try { dreamer.shutdown(); } catch (err) { console.error("Dreamer:", err?.message ?? err); }
    process.exit(0);
  });
}
