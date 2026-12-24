// Run with: npm test
// The page's editors (007's agents and Atlas pages) must never lose what you typed.
// There is no DOM library here, so the real functions are cut out of index.html and run
// in a sandbox with small stand-ins for the page around them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const html = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "public", "index.html"), "utf8");
const lines = html.split(/\r?\n/);

// A top-level function from the page's script, from its first line to the "}" that closes it.
function source(name) {
  const start = lines.findIndex((l) => l.startsWith(`function ${name}(`) || l.startsWith(`async function ${name}(`));
  assert.ok(start >= 0, `index.html has no function ${name}`);
  const end = lines.indexOf("}", start);
  return lines.slice(start, end + 1).join("\n");
}
// A one-line `const name = ...;` from the page's script.
function constant(name) {
  const line = lines.find((l) => l.startsWith(`const ${name} = `));
  assert.ok(line, `index.html has no const ${name}`);
  return line;
}

// Stand-ins for page elements: just the properties the functions read and write.
const element = (value = "") => ({ value, hidden: false, disabled: false, textContent: "", isConnected: true });

// ---- 007's: every change carries the revision this page read ----

function agentPage(replies) {
  const calls = [];
  const els = { "agents-editor": element("edited text") };
  const ctx = {
    calls,
    els,
    asked: [],
    answer: true,
    messages: [],
    loads: [],
    $: (id) => els[id] ?? null,
    document: { activeElement: null },
    confirm(question) { ctx.asked.push(question); return ctx.answer; },
    // Each request takes the next reply: [status, body].
    async post(path, data) {
      calls.push({ path, data: JSON.parse(JSON.stringify(data ?? {})) });
      const [status, body] = replies.shift() ?? [200, {}];
      return { ok: status >= 200 && status < 300, status, text: async () => (typeof body === "string" ? body : JSON.stringify(body)) };
    },
    updateAgentButtons() {},
    restoreAgentFocus() {},
    agentMessage(status = "", error = "") { ctx.messages.push({ status, error }); },
    selectAgent(name) { ctx.openAgent = name; ctx.agentFile = null; ctx.agentSelection++; },
    async loadAgent(name, status) { ctx.loads.push({ name, status }); return true; },
  };
  vm.createContext(ctx);
  vm.runInContext(`
    var agentBusy = false, agentStale = false, agentSelection = 0, openAgent = "helper";
    var agentFile = { name: "helper", text: "saved text", draft: null, rev: "rev-1" };
    ${constant("lf")}
    ${source("agentDirty")}
    ${source("leaveAgentOk")}
    ${source("agentRequest")}
    ${source("changeAgent")}
    ${source("reloadAgent")}
  `, ctx);
  return ctx;
}

const stale = [409, { error: "This agent changed in another tab or by an agent. Reload it to see the newest version; your text is still in the editor.", stale: true }];

test("Save with edits is one request carrying the text and the revision", async () => {
  const page = agentPage([[200, { name: "helper", rev: "rev-2" }]]);
  await page.changeAgent("save");
  assert.deepEqual(page.calls.map((c) => c.path), ["/agents/save"]);
  assert.equal(page.calls[0].data.text, "edited text");
  assert.equal(page.calls[0].data.rev, "rev-1");
  assert.deepEqual(page.loads, [{ name: "helper", status: "Saved." }]);
});

test("Save of an unedited draft, Discard and principles all send the revision", async () => {
  for (const [action, data] of [["save", {}], ["discard", {}], ["principles", { ids: ["privacy"] }]]) {
    const page = agentPage([[200, { name: "helper", rev: "rev-2" }]]);
    page.agentFile.draft = "edited text"; // the editor matches the draft, so nothing to write first
    await page.changeAgent(action, data);
    assert.deepEqual(page.calls.map((c) => c.path), [`/agents/${action}`], action);
    assert.equal(page.calls[0].data.rev, "rev-1", action);
    assert.equal(page.calls[0].data.text, undefined, `${action} has nothing to write`);
    if (data.ids) assert.deepEqual(page.calls[0].data.ids, data.ids);
  }
});

test("Improve with edits writes first, then improves with the revision that write gave back", async () => {
  const page = agentPage([[200, { name: "helper", rev: "rev-2" }], [200, { name: "helper", rev: "rev-3" }]]);
  await page.changeAgent("improve");
  assert.deepEqual(page.calls.map((c) => c.path), ["/agents/write", "/agents/improve"]);
  assert.equal(page.calls[0].data.rev, "rev-1");
  assert.equal(page.calls[1].data.rev, "rev-2");
});

test("a failed improve after your write leaves your text as the draft, so the next Save isn't stale against yourself", async () => {
  const page = agentPage([[200, { name: "helper", rev: "rev-2" }], [400, "Claude couldn't improve it."], [200, { name: "helper", rev: "rev-3" }]]);
  await page.changeAgent("improve");
  assert.equal(page.agentFile.draft, "edited text");
  assert.equal(page.agentFile.rev, "rev-2");
  assert.equal(page.agentBusy, false);
  await page.changeAgent("save");
  assert.equal(page.calls[2].path, "/agents/save");
  assert.equal(page.calls[2].data.rev, "rev-2");
  assert.equal(page.calls[2].data.text, undefined, "the draft on disk is already your text");
});

test("a stale answer keeps your text, never reads the agent again, and offers Load the newest version", async () => {
  for (const action of ["save", "discard", "improve", "principles"]) {
    const page = agentPage([stale]);
    await page.changeAgent(action, action === "principles" ? { ids: ["privacy"] } : {});
    assert.equal(page.els["agents-editor"].value, "edited text", action);
    assert.deepEqual(page.loads, [], `${action} must not reload over your text`);
    assert.equal(page.agentFile.rev, "rev-1", `${action} keeps the revision you read`);
    assert.equal(page.agentFile.text, "saved text");
    assert.equal(page.agentBusy, false);
    assert.equal(page.agentStale, true);
    assert.match(page.messages.at(-1).error, /changed in another tab/);
    assert.ok(!page.messages.some((m) => m.status === "Saved."));
  }
});

test("other errors don't offer Load the newest version", async () => {
  const page = agentPage([[400, "There's no draft to save."]]);
  page.agentFile.draft = "edited text";
  await page.changeAgent("save");
  assert.equal(page.agentStale, false);
  assert.equal(page.messages.at(-1).error, "There's no draft to save.");
});

test("install still asks before replacing an installed copy, and sends no revision", async () => {
  const page = agentPage([[409, { exists: true, error: "Already installed." }], [200, { path: "C:/x/.claude/agents/helper.md" }]]);
  page.els["agents-editor"].value = "saved text";
  await page.changeAgent("install", { wp: "wp1" });
  assert.equal(page.asked.length, 1);
  assert.deepEqual(page.calls.map((c) => c.path), ["/agents/install", "/agents/install"]);
  assert.equal(page.calls[0].data.rev, undefined);
  assert.equal(page.calls[1].data.overwrite, true);
});

test("Load the newest version asks before dropping unsaved edits", async () => {
  const page = agentPage([]);
  page.answer = false;
  await page.reloadAgent();
  assert.equal(page.asked.length, 1);
  assert.deepEqual(page.loads, [], "said no, so the edits stay");
  page.answer = true;
  await page.reloadAgent();
  assert.deepEqual(page.loads.map((l) => l.name), ["helper"]);
  // With nothing unsaved it just reloads.
  const clean = agentPage([]);
  clean.els["agents-editor"].value = "saved text";
  await clean.reloadAgent();
  assert.equal(clean.asked.length, 0);
  assert.equal(clean.loads.length, 1);
});

test("loadAgent takes the revision only together with the text, and a refresh never replaces text mid-edit or after a stale answer", () => {
  const body = source("loadAgent");
  const skip = body.indexOf("if (refresh && (agentBusy || agentStale || agentDirty())) return true;");
  const take = body.indexOf("agentFile = file;");
  assert.ok(skip > 0 && take > skip, "the mid-edit refresh must return before agentFile (and its rev) is replaced");
  // A background refresh after a stale answer leaves the editor alone, even when it looks clean.
  const ctx = { loads: [], view: "agents", openAgent: "helper", agentBusy: false, agentStale: true,
    agentFile: { text: "x" }, agentData: { agents: [{ name: "helper" }] },
    agentDirty: () => false, loadAgent(name) { ctx.loads.push(name); } };
  vm.createContext(ctx);
  vm.runInContext(source("refreshOpenAgent"), ctx);
  ctx.refreshOpenAgent();
  assert.deepEqual(ctx.loads, []);
  ctx.agentStale = false;
  ctx.refreshOpenAgent();
  assert.deepEqual(ctx.loads, ["helper"]);
});

// ---- 007's: an action on the open agent keeps "Add principles" as you left it ----

// The real changeAgent, loadAgent and selectAgent together, so the reload after an action runs for real.
function principlesPage(replies) {
  const ticked = new Set(["privacy"]); // the boxes you ticked in "Add principles"
  const els = {
    "agents-editor": element("draft text"),
    "agents-principles": { open: true },
    "agents-principles-form": { reset() { ticked.clear(); } },
    "agents-checks": { replaceChildren() {} },
  };
  for (const id of ["agents-roster", "agents-page", "agents-create", "agents-detail", "agents-name", "agents-grade", "agents-improve"]) els[id] = element();
  const ctx = {
    els,
    ticked,
    messages: [],
    $: (id) => els[id] ?? null,
    document: { activeElement: null },
    confirm: () => true,
    async post(path) {
      const [status, body] = replies.shift() ?? [200, {}];
      return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) };
    },
    el: () => ({}),
    updateAgentButtons() {},
    restoreAgentFocus() {},
    renderAgents() {},
    renderAgentWorkplaces() {},
    agentMessage(status = "", error = "") { ctx.messages.push({ status, error }); },
  };
  vm.createContext(ctx);
  vm.runInContext(`
    var agentBusy = false, agentStale = false, agentSelection = 0, openAgent = "helper";
    var agentFile = { name: "helper", text: "saved text", draft: "draft text", rev: "rev-1" };
    ${constant("lf")}
    ${source("agentDirty")}
    ${source("agentRequest")}
    ${source("selectAgent")}
    ${source("loadAgent")}
    ${source("changeAgent")}
  `, ctx);
  return ctx;
}

const readBack = (name, draft) => [200, { name, text: "saved text", draft, rev: "rev-2", report: { letter: "B", score: 80, checks: [] } }];

test("Save, Improve and Add principles keep Add principles open with your ticks; another agent or the roster resets it", async () => {
  for (const [action, data] of [["save", {}], ["improve", {}], ["principles", { ids: ["privacy"] }]]) {
    const page = principlesPage([[200, { name: "helper", rev: "rev-2" }], readBack("helper", "new draft")]);
    await page.changeAgent(action, data);
    assert.equal(page.els["agents-editor"].value, "new draft", `${action} read the agent again`);
    assert.equal(page.els["agents-principles"].open, true, `${action} keeps the panel open`);
    assert.deepEqual([...page.ticked], ["privacy"], `${action} keeps your ticks`);
    assert.equal(page.agentBusy, false);
    // Opening another agent starts its panel closed and empty.
    await page.loadAgent("other");
    assert.equal(page.els["agents-principles"].open, false, "another agent closes the panel");
    assert.deepEqual([...page.ticked], [], "another agent clears the ticks");
  }
  // Back to the roster resets it too.
  const page = principlesPage([]);
  page.selectAgent(null);
  assert.equal(page.els["agents-principles"].open, false);
  assert.deepEqual([...page.ticked], []);
});

// ---- Atlas: leaving the editor with unsaved edits asks first ----

function atlasPage({ editing = true } = {}) {
  const els = {
    "atlas-ed-scope": element("global"),
    "atlas-ed-kind": element("decisions"),
    "atlas-ed-title": element("Old title"),
    "atlas-ed-text": element("Line one\nLine two"),
  };
  const ctx = {
    els,
    asked: [],
    answer: false,
    views: [],
    renders: 0,
    $: (id) => els[id] ?? null,
    confirm(question) { ctx.asked.push(question); return ctx.answer; },
    showView(v) { ctx.views.push(v); },
    renderAtlas() { ctx.renders++; },
  };
  vm.createContext(ctx);
  vm.runInContext(`
    var atlasState = { scope: "wp1", page: "wp1/decisions/old-title", mode: "${editing ? "edit" : "page"}", query: "" };
    var atlasEditStart = ${editing ? `["global", "decisions", "Old title", "Line one\\r\\nLine two"]` : "null"};
    ${constant("lf")}
    ${constant("atlasEditFields")}
    ${source("atlasDirty")}
    ${source("leaveAtlasOk")}
    ${source("atlasShow")}
    ${source("atlasAfter")}
    ${source("openAtlas")}
  `, ctx);
  return ctx;
}

test("Atlas only counts real changes as unsaved (line endings don't count)", () => {
  const page = atlasPage();
  assert.equal(page.atlasDirty(), false);
  page.els["atlas-ed-text"].value += " and more";
  assert.equal(page.atlasDirty(), true);
  assert.equal(atlasPage({ editing: false }).atlasDirty(), false);
});

test("Open in Atlas from the Dreamer asks first, and Cancel keeps the editor and shows it", () => {
  const page = atlasPage();
  page.els["atlas-ed-title"].value = "Typed a new title";
  page.openAtlas("wp1", "wp1/insights/dream-idea");
  assert.equal(page.asked.length, 1);
  assert.equal(page.atlasState.mode, "edit");
  assert.equal(page.atlasState.page, "wp1/decisions/old-title");
  assert.equal(page.els["atlas-ed-title"].value, "Typed a new title");
  assert.deepEqual(page.views, ["atlas"], "back on Atlas, showing your editor");
  // Saying yes opens the idea and forgets the editor.
  page.answer = true;
  page.openAtlas("wp1", "wp1/insights/dream-idea");
  assert.equal(page.atlasState.mode, "page");
  assert.equal(page.atlasState.page, "wp1/insights/dream-idea");
  assert.equal(page.atlasEditStart, null);
});

test("the sidebar's Atlas button keeps unsaved edits without asking", () => {
  const page = atlasPage();
  page.els["atlas-ed-text"].value = "Changed";
  page.openAtlas(page.atlasState.scope);
  assert.equal(page.asked.length, 0);
  assert.equal(page.atlasState.mode, "edit");
  assert.deepEqual(page.views, ["atlas"]);
});

test("with nothing unsaved, Open in Atlas goes straight there", () => {
  const page = atlasPage();
  page.openAtlas("wp2", "wp2/goals/ship");
  assert.equal(page.asked.length, 0);
  assert.deepEqual([page.atlasState.scope, page.atlasState.mode, page.atlasState.page], ["wp2", "page", "wp2/goals/ship"]);
});

test("moving inside Atlas asks first; an Accept or Remove that lands while you edit doesn't move you", () => {
  const page = atlasPage();
  page.els["atlas-ed-text"].value = "Changed";
  assert.equal(page.atlasShow("home"), false);
  assert.equal(page.atlasState.mode, "edit");
  page.atlasAfter("home");
  assert.equal(page.atlasState.mode, "edit");
  page.answer = true;
  assert.equal(page.atlasShow("page", "wp1/goals/other"), true);
  assert.deepEqual([page.atlasState.mode, page.atlasState.page], ["page", "wp1/goals/other"]);
});

test("every way to change Atlas's mode or page goes through the guarded switches", () => {
  const script = html.slice(html.indexOf("<script>\r\n") >= 0 ? html.indexOf("<script>\r\n") : html.indexOf("<script>\n"));
  let rest = script;
  for (const name of ["atlasShow", "atlasAfter", "openAtlas"]) rest = rest.replace(source(name).replace(/\n/g, html.includes("\r\n") ? "\r\n" : "\n"), "");
  const left = [...rest.matchAll(/atlasState\.(?:mode|page)\s*=(?!=)[^;]*;/g)].map((m) => m[0]);
  // The editor itself is the only other place: it switches into edit mode.
  assert.deepEqual(left, ['atlasState.mode = "edit";']);
  // And every editor opening records what it started with.
  assert.match(source("drawAtlasEditor"), /atlasEditStart = \[scope\.value, kind\.value, title\.value, text\.value\]/);
  // New page asks before replacing an editor with unsaved edits.
  assert.match(html, /\$\("atlas-new"\)\.addEventListener\("click", \(\) => leaveAtlasOk\(\) && drawAtlasEditor\(/);
  assert.match(html, /\$\("atlas-scope"\)\.addEventListener\("change", \(ev\) => \{\r?\n\s+if \(!leaveAtlasOk\(\)\) \{ ev\.target\.value = atlasState\.scope; return; \}/);
});

test("opening an Atlas page by an old key that has moved shows it under its new key", async () => {
  const ctx = {
    atlasState: { mode: "page", page: "wp1/insights/long-name-", scope: "wp1" },
    renders: 0,
    renderAtlas() { ctx.renders++; },
    $: () => ({ replaceChildren() {} }),
    async post(path, data) {
      ctx.asked = data.key;
      return { ok: true, json: async () => ({ key: "wp1/insights/long-name", scope: "wp1", kind: "insights", name: "long-name", text: "# Long\n", pending: null }) };
    },
  };
  vm.createContext(ctx);
  vm.runInContext(`${source("atlasAfter")}\n${source("drawAtlasPage")}`, ctx);
  await ctx.drawAtlasPage("wp1/insights/long-name-");
  assert.equal(ctx.asked, "wp1/insights/long-name-");
  assert.deepEqual([ctx.atlasState.mode, ctx.atlasState.page, ctx.renders], ["page", "wp1/insights/long-name", 1]);
  // While you are editing, it doesn't take you anywhere.
  ctx.atlasState = { mode: "edit", page: "wp1/insights/long-name-", scope: "wp1" };
  await ctx.drawAtlasPage("wp1/insights/long-name-");
  assert.equal(ctx.atlasState.mode, "edit");
});
