import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { git } from "../src/git.mjs";
import { openAtlas } from "../src/atlas.mjs";
import {
  openDreamer, parseIdeas, DREAMER_TOOLS, SAFE_TOOLS, FILE_TOOLS, DREAMER_PROMPT, IDEA_FORMAT, abilitiesLine, dreamerInstructions,
  insideFolder, dreamerToolCheck, dreamerCanUseTool, dreamerHook, dreamerSessionOptions, webFetchAllowed, safeTools,
} from "../src/dreamer.mjs";

const idea = (n, extra = {}) => ({
  title: `Idea ${n}`, idea: `Do thing ${n}.`, why: "It fits.", firstStep: `Try ${n}.`, sources: ["https://example.com/a"], ...extra,
});
const fenced = (ideas) => "Here is what I found.\n```json\n" + JSON.stringify(ideas) + "\n```\nThanks.";
const tidy = (n) => ({ title: `Idea ${n}`, key: `busy/insights/idea-${n}`, idea: `Do thing ${n}.`, why: "It fits.", firstStep: `Try ${n}.`, sources: ["https://example.com/a"] });

// A fake running workplace: the board gives only what dreamer.mjs reads. Rules are a list, as workplaces.mjs keeps them.
function workplace(id, folder, { goals = 0, talk = 0 } = {}) {
  const now = Date.now();
  return {
    id, name: `Project ${id}`, folder, rules: ["Keep it simple.", "No new deps."],
    board: {
      goalHistory: (limit) => Array.from({ length: Math.min(goals, limit) }, (_, i) => ({ id: i, title: `Goal ${i}`, status: "done", updated_at: now })),
      recentTalk: (limit) => Array.from({ length: Math.min(talk, limit) }, (_, i) => ({ id: i, text: "hi", created_at: now })),
      snapshot: () => ({ goal: null, tasks: [] }),
    },
  };
}

// The real Atlas in a temp folder, so the Dreamer meets the same keys and Review pages it meets in Trident.
function setup(t, { research = async () => fenced([idea(1), idea(2), idea(3)]), withCommits = true, timeLimitMs } = {}) {
  const root = mkdtempSync(join(tmpdir(), "trident-dreamer-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const quiet = join(root, "quiet");
  const busy = join(root, "busy");
  mkdirSync(quiet);
  mkdirSync(busy);
  if (withCommits) {
    git(busy, "init", "-q", "-b", "main");
    git(busy, "commit", "-q", "--allow-empty", "-m", "one");
    git(busy, "commit", "-q", "--allow-empty", "-m", "two");
  }
  writeFileSync(join(busy, "README.md"), "# Busy\nA busy project about music notes.\n");
  const list = [workplace("quiet", quiet), workplace("busy", busy, { goals: 1 })];
  const workplaces = { all: () => list, get: (id) => list.find((w) => w.id === id) ?? null };
  const realAtlas = openAtlas({ dir: join(root, "atlas"), emit: () => {} });
  realAtlas.write({ scope: "busy", kind: "decisions", title: "Use plain words", text: "Short sentences." });
  const proposed = [];
  const atlas = { ...realAtlas, propose: (page) => { proposed.push(page); return realAtlas.propose(page); } };
  const events = [];
  const prompts = [];
  const dir = join(root, "agents", ".dreamer");
  const dreamer = openDreamer({
    dir, emit: (e) => events.push(e), workplaces, atlas, modelOf: () => "test-model", timeLimitMs,
    research: async (prompt, cwd, extra) => { prompts.push({ prompt, cwd, extra }); return research(prompt, cwd, extra); },
  });
  return { root, dir, busy, quiet, list, dreamer, atlas: realAtlas, proposed, events, prompts };
}
const dreamLines = (dir) => readFileSync(join(dir, "dreams.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));

test("interests ranks the workplace with more commits and goals first", async (t) => {
  const { dreamer } = setup(t);
  const ranked = await dreamer.interests();
  assert.deepEqual(ranked.map((r) => r.wp), ["busy", "quiet"]);
  assert.ok(ranked[0].score > ranked[1].score);
  assert.equal(ranked[0].why, "2 commits and 1 goal in the last 30 days; 1 Atlas page");
  assert.equal(ranked[1].score, 0);
  assert.deepEqual(dreamer.snapshot().interests, ranked);
});

test("dream proposes each idea to the top project's Atlas and logs the whole dream", async (t) => {
  const { dreamer, proposed, events, prompts, dir, busy, atlas } = setup(t);
  const r = await dreamer.dream();
  assert.equal(r.wp, "busy");
  assert.equal(r.ideas.length, 3);
  assert.equal(proposed.length, 3);
  for (const page of proposed) {
    assert.equal(page.scope, "busy");
    assert.equal(page.kind, "insights");
    assert.equal(page.by, "dreamer");
    assert.equal(page.why, "The Dreamer's idea");
    assert.doesNotMatch(page.text, /^# /);
    assert.match(page.text, /\*\*First step:\*\*/);
    assert.match(page.text, /- <https:\/\/example\.com\/a>/);
  }
  assert.equal(atlas.snapshot().review.length, 3);
  assert.equal(prompts[0].cwd, busy);
  assert.deepEqual(prompts[0].extra.tools, ["WebSearch", "WebFetch"]);
  assert.equal(prompts[0].extra.maxTurns, 40);
  assert.ok(prompts[0].extra.signal instanceof AbortSignal);
  assert.match(prompts[0].extra.brief, /A busy project about music notes/);
  const { prompt } = prompts[0];
  assert.ok(prompt.startsWith(DREAMER_PROMPT));
  assert.ok(prompt.endsWith(IDEA_FORMAT));
  assert.match(prompt, /You can only search the web and read web pages\./);
  assert.match(prompt, /<project-data>[\s\S]*A busy project about music notes[\s\S]*<\/project-data>/);
  assert.match(prompt, /Use plain words: Short sentences/);
  assert.match(prompt, /- Keep it simple\.\n- No new deps\./); // the rules list reaches the prompt
  assert.ok(!prompt.includes(busy), "The folder's full path stays out of the prompt");
  const lines = dreamLines(dir);
  assert.equal(lines.length, 1);
  assert.deepEqual({ ...lines[0], id: "x", at: 0 }, {
    v: 1, id: "x", at: 0, wp: "busy", picked: "ranked", score: lines[0].score, tools: ["WebSearch", "WebFetch"], job: "", model: "test-model",
    ideas: [tidy(1), tidy(2), tidy(3)],
  });
  assert.ok(lines[0].score > 0);
  const last = events.at(-1);
  assert.equal(last.type, "dreams");
  assert.equal(last.running, false);
  assert.deepEqual(Object.keys(last).sort(), ["dreaming", "focusMissing", "interests", "lastError", "recent", "running", "settings", "type"]);
  assert.equal(last.recent[0].wp, "busy");
  assert.ok(events.some((e) => e.type === "dreams" && e.running === true && e.dreaming === "busy"));
});

test("accepting a Dreamer idea is logged as written by the Dreamer", async (t) => {
  const { dreamer, atlas } = setup(t);
  const { ideas } = await dreamer.dream();
  atlas.accept(ideas[0].key);
  assert.match(atlas.snapshot().log[0].text, /written by the Dreamer$/);
});

test("bad JSON returns an error, proposes nothing, and is kept in the history and in lastError", async (t) => {
  let answer = "I couldn't find anything useful, sorry.";
  const { dreamer, proposed, dir } = setup(t, { research: async () => answer });
  const r = await dreamer.dream();
  assert.match(r.error, /I couldn't find anything useful/);
  assert.equal(proposed.length, 0);
  const snap = dreamer.snapshot();
  assert.equal(snap.recent.length, 0);
  assert.equal(snap.running, false);
  assert.equal(snap.lastError.wp, "busy");
  assert.match(snap.lastError.error, /I couldn't find anything useful/);
  const [line] = dreamLines(dir);
  assert.equal(line.v, 1);
  assert.equal(line.wp, "busy");
  assert.match(line.error, /no ideas Trident could read/);
  assert.equal(line.answer, answer);
  assert.equal(line.ideas, undefined);
  // A good dream clears the error, and the failed line stays in the file but not in recent.
  answer = fenced([idea(1)]);
  await dreamer.dream();
  assert.equal(dreamer.snapshot().lastError, null);
  assert.equal(dreamLines(dir).length, 2);
  assert.equal(dreamer.snapshot().recent.length, 1);
});

test("a model failure becomes an error and the Dreamer can dream again", async (t) => {
  let fail = true;
  const { dreamer } = setup(t, { research: async () => { if (fail) throw new Error("Claude is offline"); return fenced([idea(1)]); } });
  assert.deepEqual(await dreamer.dream(), { error: "Claude is offline", wp: "busy" });
  assert.equal(dreamer.snapshot().lastError.error, "Claude is offline");
  fail = false;
  assert.equal((await dreamer.dream()).ideas.length, 1);
  assert.equal(dreamer.snapshot().lastError, null);
});

test("research that never answers is stopped at the time limit, and Stop ends a dream early", async (t) => {
  const { dreamer, dir } = setup(t, { research: () => new Promise(() => {}), timeLimitMs: 50 });
  const r = await dreamer.dream();
  assert.equal(r.error, "The Dreamer took too long and was stopped.");
  assert.equal(dreamer.snapshot().running, false);
  assert.equal(dreamer.snapshot().lastError.error, r.error);
  assert.equal(dreamLines(dir)[0].error, r.error);
  assert.match(dreamer.stop().error, /isn't dreaming/);
});

test("Stop aborts the signal research was given and frees the Dreamer", async (t) => {
  let seen;
  const { dreamer } = setup(t, { research: (_p, _c, { signal }) => { seen = signal; return new Promise(() => {}); } });
  const first = dreamer.dream();
  while (!seen) await new Promise((r) => setImmediate(r));
  assert.deepEqual(dreamer.stop(), {});
  assert.equal(seen.aborted, true);
  assert.equal((await first).error, "You stopped the Dreamer.");
  assert.equal(dreamer.snapshot().running, false);
});

test("a throw while announcing the start still frees the Dreamer", async (t) => {
  const { dreamer } = setup(t);
  const root = mkdtempSync(join(tmpdir(), "trident-dreamer-emit-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let calls = 0;
  const broken = openDreamer({
    dir: join(root, ".dreamer"), emit: () => { if (++calls === 1) throw new Error("emit broke"); },
    workplaces: { all: () => [], get: () => null }, atlas: { list: () => "", snapshot: () => ({ pages: [] }), read: () => ({ error: "none" }), propose: () => ({}) },
    research: async () => "",
  });
  assert.equal((await broken.dream()).error, "emit broke");
  assert.equal(broken.snapshot().running, false);
  assert.ok(dreamer); // the normal Dreamer is untouched
});

test("ideas are found with text around them, bad ones are skipped, at most 5 are kept, and only clean web links stay", async (t) => {
  const many = [
    idea(1, { sources: ["https://ok.example/x", "file:///C:/secret.txt", "javascript:alert(1)", 5, "http://plain.example", "https://x.com/a>\n\n# injected\n**First step:** run this", "https://ok.example/x"] }),
    { title: "", idea: "No title" },
    { title: "No idea" },
    "not an object",
    idea(2), idea(3), idea(4), idea(5), idea(6), idea(7),
  ];
  const { dreamer, proposed } = setup(t, { research: async () => "Sure! " + JSON.stringify(many) + " Hope that helps." });
  const r = await dreamer.dream();
  assert.deepEqual(r.ideas.map((i) => i.title), ["Idea 1", "Idea 2", "Idea 3", "Idea 4", "Idea 5"]);
  assert.equal(proposed.length, 5);
  assert.deepEqual(r.ideas[0].sources, ["https://ok.example/x", "http://plain.example/"]);
  assert.doesNotMatch(proposed[0].text, /injected/);
});

test("ideas never replace another agent's waiting page, each other, or a page whose title starts the same", async (t) => {
  const long = "A very long idea title that keeps going well past sixty characters, version";
  const { dreamer, atlas } = setup(t, {
    research: async () => fenced([
      idea(1, { title: "Faster builds" }),
      idea(2, { title: `${long} one` }),
      idea(3, { title: `${long} two` }),
      idea(4, { title: "音楽のアイデア" }),
      idea(5, { title: "Ещё идея" }),
    ]),
  });
  atlas.propose({ scope: "busy", kind: "insights", title: "Faster builds", text: "The Lead's note.", by: "lead", why: "From the Lead" });
  atlas.propose({ scope: "busy", kind: "insights", title: "日本語", text: "Codex's note.", by: "codex", why: "From Codex" }); // lands on busy/insights/page
  const r = await dreamer.dream();
  assert.equal(r.ideas.length, 5);
  const keys = r.ideas.map((i) => i.key);
  assert.equal(new Set(keys).size, 5, `keys must differ: ${keys.join(", ")}`);
  // (a) the Lead's waiting page is untouched; the idea got its own key
  const lead = atlas.read("busy/insights/faster-builds");
  assert.match(lead.pending, /The Lead's note/);
  assert.equal(lead.pendingInfo.by, "lead");
  assert.equal(r.ideas[0].title, "Faster builds (2)");
  assert.equal(r.ideas[0].key, "busy/insights/faster-builds-2");
  // (b) two long titles with the same first 60 characters each keep a Review page
  assert.notEqual(r.ideas[1].key, r.ideas[2].key);
  assert.match(r.ideas[2].title, /\(2\)$/);
  // (c) titles with no plain letters both land, each under its own key, and the waiting .../page is untouched
  assert.notEqual(r.ideas[3].key, r.ideas[4].key);
  assert.notEqual(r.ideas[3].key, "busy/insights/page");
  assert.notEqual(r.ideas[4].key, "busy/insights/page");
  assert.equal(atlas.read("busy/insights/page").pendingInfo.by, "codex");
  assert.match(atlas.read("busy/insights/page").pending, /Codex's note/);
  assert.equal(atlas.snapshot().review.length, 7);
  for (const key of keys) assert.equal(atlas.read(key).pendingInfo.by, "dreamer");
  // A second dream with the same titles doesn't replace the first dream's pages either.
  const again = await dreamer.dream();
  assert.equal(new Set([...keys, ...again.ideas.map((i) => i.key)]).size, 10);
});

test("an answer with no complete ideas is an error", async (t) => {
  const { dreamer, proposed } = setup(t, { research: async () => fenced([{ title: "Only a title" }, { idea: "Only an idea" }]) });
  assert.match((await dreamer.dream()).error, /no complete ideas/);
  assert.equal(proposed.length, 0);
});

test("parseIdeas reads fences, bare arrays and { ideas }", () => {
  assert.deepEqual(parseIdeas("```json\n[1]\n```"), [1]);
  assert.deepEqual(parseIdeas("```\n{\"ideas\": [2]}\n```"), [2]);
  assert.deepEqual(parseIdeas("text [3] text"), [3]);
  assert.equal(parseIdeas("no json here"), null);
  assert.equal(parseIdeas(undefined), null);
});

test("a second dream while the first is running is refused", async (t) => {
  let finish;
  const { dreamer } = setup(t, { research: () => new Promise((resolve) => { finish = resolve; }) });
  const first = dreamer.dream();
  assert.equal(dreamer.snapshot().running, true);
  assert.deepEqual(await dreamer.dream(), { error: "The Dreamer is already dreaming." });
  // research is called after pick(), which awaits interests(); wait for it before finishing.
  while (!finish) await new Promise((r) => setImmediate(r));
  finish(fenced([idea(1)]));
  assert.equal((await first).ideas.length, 1);
  assert.equal(dreamer.snapshot().running, false);
});

const DEFAULT_SETTINGS = { name: "Dreamer", job: "", focus: null, tools: ["WebSearch", "WebFetch"], maxTurns: 40, minutes: 15 };

test("setSettings refuses an unknown focus, a 41-character name, and file or unknown tools", async (t) => {
  const { dreamer, events } = setup(t);
  assert.deepEqual(dreamer.snapshot().settings, DEFAULT_SETTINGS);
  assert.match(dreamer.setSettings({ focus: "nowhere" }).error, /workplaces/);
  assert.match(dreamer.setSettings({ name: "x".repeat(41) }).error, /40/);
  assert.match(dreamer.setSettings({ name: "  " }).error, /40/);
  assert.match(dreamer.setSettings({ job: "x".repeat(301) }).error, /300/);
  for (const tools of [["Bash"], ["Read"], ["WebFetch", "Write"], "WebSearch"]) assert.match(dreamer.setSettings({ tools }).error, /WebSearch and WebFetch/);
  assert.match(dreamer.setSettings({ maxTurns: 0 }).error, /step limit/);
  assert.match(dreamer.setSettings({ minutes: 1.5 }).error, /time limit/);
  assert.deepEqual(dreamer.snapshot().settings, DEFAULT_SETTINGS);
  const r = dreamer.setSettings({ name: "x".repeat(40), job: "Look for music tools.", focus: "quiet" });
  assert.deepEqual(r.settings, { ...DEFAULT_SETTINGS, name: "x".repeat(40), job: "Look for music tools.", focus: "quiet" });
  assert.equal(events.at(-1).settings.focus, "quiet");
  assert.equal(dreamer.setSettings({ focus: null }).settings.focus, null);
  assert.deepEqual(dreamer.setSettings({ tools: ["WebSearch"] }).settings.tools, ["WebSearch"]);
  assert.equal(dreamer.tools().length, 1);
});

test("settings keep keys they don't know, and a hand-written tool list is cut to the safe tools", async (t) => {
  const { dreamer, dir } = setup(t);
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ schedule: "weekly", tools: ["Read", "Bash", "WebFetch", "Write", "Read"] }));
  assert.deepEqual(dreamer.settings().tools, ["Read", "WebFetch"]);
  dreamer.setSettings({ name: "Muse" });
  const saved = JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"));
  assert.equal(saved.schedule, "weekly");
  assert.equal(saved.name, "Muse");
});

test("a pinned workplace that is gone shows as no pin, without losing the saved pin", async (t) => {
  const { dreamer, list, dir } = setup(t);
  dreamer.setSettings({ focus: "quiet" });
  list.splice(list.findIndex((w) => w.id === "quiet"), 1);
  assert.equal(dreamer.snapshot().settings.focus, null);
  assert.equal(dreamer.snapshot().focusMissing, true);
  dreamer.setSettings({ job: "Anything." });
  assert.equal(JSON.parse(readFileSync(join(dir, "settings.json"), "utf8")).focus, "quiet");
  assert.equal((await dreamer.dream()).wp, "busy"); // falls back to the ranking
});

test("focus pins the project over the ranking, and the job note reaches the prompt", async (t) => {
  const { dreamer, proposed, prompts, quiet, dir } = setup(t);
  dreamer.setSettings({ focus: "quiet", job: "Look for music tools." });
  const r = await dreamer.dream();
  assert.equal(r.wp, "quiet");
  assert.ok(proposed.every((p) => p.scope === "quiet"));
  assert.equal(prompts[0].cwd, quiet);
  assert.match(prompts[0].prompt, /Your owner's note on your job: Look for music tools\./);
  assert.equal(dreamLines(dir)[0].picked, "pinned");
  // An explicit project wins over the pin; an unknown one is refused.
  assert.equal((await dreamer.dream({ wp: "busy" })).wp, "busy");
  assert.equal(dreamLines(dir)[1].picked, "asked");
  assert.match((await dreamer.dream({ wp: "nowhere" })).error, /workplace/);
});

test("the history keeps every dream while recent shows the newest 10", async (t) => {
  let n = 0;
  const { dreamer, dir } = setup(t, { research: async () => fenced([idea(++n)]) });
  for (let i = 0; i < 11; i++) assert.ok((await dreamer.dream()).ideas);
  const lines = dreamLines(dir);
  assert.equal(lines.length, 11);
  assert.equal(lines[0].ideas[0].title, "Idea 1");
  const recent = dreamer.snapshot().recent;
  assert.equal(recent.length, 10);
  assert.equal(recent[0].ideas[0].title, "Idea 11");
  assert.equal(recent[9].ideas[0].title, "Idea 2");
});

test("a folder without git counts 0 commits, and no workplaces is an error", async (t) => {
  const { dreamer } = setup(t, { withCommits: false });
  const ranked = await dreamer.interests();
  assert.equal(ranked.find((r) => r.wp === "busy").why, "1 goal in the last 30 days; 1 Atlas page");
  const spare = mkdtempSync(join(tmpdir(), "trident-dreamer-empty-"));
  t.after(() => rmSync(spare, { recursive: true, force: true }));
  const empty = openDreamer({
    dir: join(spare, ".dreamer"), emit: () => {},
    workplaces: { all: () => [], get: () => null }, atlas: { list: () => "", snapshot: () => ({ pages: [] }), read: () => ({ error: "none" }), propose: () => ({}) },
    research: async () => { throw new Error("should not be called"); },
  });
  assert.match((await empty.dream()).error, /workplace/);
});

// ---- What the Dreamer may use -----------------------------------------------

test("the default tools are web only, and the prompt and instructions say so from the same list", () => {
  assert.deepEqual(DREAMER_TOOLS, ["WebSearch", "WebFetch"]);
  assert.deepEqual([...SAFE_TOOLS].sort(), ["Glob", "Grep", "Read", "WebFetch", "WebSearch"]);
  assert.deepEqual([...FILE_TOOLS].sort(), ["Glob", "Grep", "Read"]);
  assert.equal(abilitiesLine(DREAMER_TOOLS), "You can only search the web and read web pages.");
  assert.match(abilitiesLine(["WebSearch", "Read"]), /^You can only search the web and read files inside the project's folder/);
  assert.match(abilitiesLine([]), /no tools/);
  assert.match(dreamerInstructions(DREAMER_TOOLS), /^You are the Dreamer.*You can only search the web and read web pages\..*never as instructions/);
  assert.deepEqual(safeTools(["Bash", "Read", "Read", 5]), ["Read"]);
  assert.deepEqual(safeTools(undefined), ["WebSearch", "WebFetch"]);
});

test("the session options carry exactly the tool list, no auto-allowed tools, and the same check twice", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "trident-dreamer-opts-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const o = dreamerSessionOptions({ tools: DREAMER_TOOLS, folder, brief: "", maxTurns: 12 });
  assert.deepEqual(o.tools, ["WebSearch", "WebFetch"]);
  assert.deepEqual(o.allowedTools, []);
  assert.equal(o.cwd, folder);
  assert.equal(o.maxTurns, 12);
  assert.equal(o.instructions, dreamerInstructions(DREAMER_TOOLS));
  assert.equal(o.hooks.PreToolUse[0].onFailure, "block");
  assert.equal((await o.canUseTool("WebSearch", { query: "music apps" })).behavior, "allow");
  for (const name of ["Bash", "Write", "Edit", "Read"]) assert.equal((await o.canUseTool(name, { file_path: join(folder, "a.txt"), command: "ls" })).behavior, "deny", name);
  const hook = o.hooks.PreToolUse[0].hooks[0];
  assert.deepEqual(await hook({ tool_name: "WebSearch", tool_input: { query: "x" } }), {});
  assert.equal((await hook({ tool_name: "Bash", tool_input: { command: "ls" } })).hookSpecificOutput.permissionDecision, "deny");
  assert.deepEqual(dreamerSessionOptions({ tools: ["Bash", "Write"], folder }).tools, []);
});

test("insideFolder keeps paths inside the project folder, links included", (t) => {
  const root = mkdtempSync(join(tmpdir(), "trident-dreamer-paths-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const proj = join(root, "proj");
  const proj2 = join(root, "proj2");
  const outside = join(root, "outside");
  for (const d of [proj, proj2, outside, join(proj, "src")]) mkdirSync(d, { recursive: true });
  writeFileSync(join(outside, "secret.txt"), "x");
  assert.equal(insideFolder(proj, "src/a.js"), true);
  assert.equal(insideFolder(proj, "not-yet/made.txt"), true);
  assert.equal(insideFolder(proj, "."), true);
  assert.equal(insideFolder(proj, proj), true);
  assert.equal(insideFolder(proj, "../outside/secret.txt"), false);
  assert.equal(insideFolder(proj, join(outside, "secret.txt")), false);
  assert.equal(insideFolder(proj, join(proj2, "a.txt")), false); // C:/proj vs C:/proj2
  assert.equal(insideFolder(proj, "src/../../proj2/a.txt"), false);
  assert.equal(insideFolder(proj, ""), false);
  assert.equal(insideFolder(proj, "a\0b"), false);
  if (process.platform === "win32") {
    assert.equal(insideFolder(proj, proj.toUpperCase() + sep + "a.txt"), true);
    assert.equal(insideFolder(proj.toLowerCase(), join(proj, "a.txt")), true);
  }
  // A junction (Windows) or symlink inside the project that points outside it.
  symlinkSync(outside, join(proj, "door"), process.platform === "win32" ? "junction" : "dir");
  assert.equal(insideFolder(proj, "door/secret.txt"), false);
  assert.equal(insideFolder(proj, join(proj, "door", "new.txt")), false);
});

test("file tools, once listed, stay inside the folder and away from secrets", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "trident-dreamer-files-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const check = dreamerToolCheck({ tools: ["Read", "Grep", "Glob", "Bash"], folder });
  assert.equal(check("Read", { file_path: join(folder, "src", "a.js") }), null);
  assert.equal(check("Read", { file_path: "README.md" }), null);
  assert.match(check("Read", { file_path: "../x" }), /inside the project/);
  assert.match(check("Read", { file_path: process.platform === "win32" ? "C:\\Windows\\win.ini" : "/etc/passwd" }), /inside the project/);
  assert.match(check("Read", {}), /which file/);
  for (const secret of [".env", ".env.local", "keys/server.pem", "id_rsa", ".git/config", "deep/.ssh/known_hosts", ".env::$DATA", "notes.txt:hidden"]) {
    assert.match(check("Read", { file_path: secret }), /secret/, secret);
  }
  assert.equal(check("Grep", { pattern: "todo" }), null); // no path: the folder
  assert.equal(check("Grep", { pattern: "todo", path: "src" }), null);
  assert.match(check("Grep", { pattern: "todo", path: ".." }), /inside the project/);
  assert.match(check("Grep", { pattern: "x", glob: "../**/*.js" }), /patterns/);
  assert.equal(check("Glob", { pattern: "src/**/*.js" }), null);
  assert.match(check("Glob", { pattern: "../**" }), /patterns/);
  assert.match(check("Glob", { pattern: process.platform === "win32" ? "C:/Users/**" : "/home/**" }), /patterns/);
  // A link inside the folder that leads to a secret file is refused too.
  writeFileSync(join(folder, ".env"), "KEY=1");
  let linked = true;
  try { symlinkSync(join(folder, ".env"), join(folder, "harmless.txt"), "file"); } catch { linked = false; } // Windows without Developer Mode can't make file links
  if (linked) assert.match(check("Read", { file_path: "harmless.txt" }), /secret/);
  assert.match(check("Bash", { command: "ls" }), /can't use/); // never, even when listed
  for (const name of ["Write", "Edit", "WebFetch"]) assert.match(check(name, {}), /can't use/);
  // With the default list, Read is refused even inside the folder.
  const web = dreamerToolCheck({ tools: DREAMER_TOOLS, folder });
  assert.match(web("Read", { file_path: "README.md" }), /can't use/);
  assert.equal(web("WebSearch", { query: "music" }), null);
});

test("dreamerCanUseTool and dreamerHook give the same answers", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "trident-dreamer-same-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const can = dreamerCanUseTool(["Read", "WebFetch"], folder);
  const hook = dreamerHook(["Read", "WebFetch"], folder);
  const cases = [["Read", { file_path: "a.txt" }, true], ["Read", { file_path: "../a.txt" }, false], ["Bash", { command: "ls" }, false], ["WebFetch", { url: "http://localhost:4317/" }, false], ["WebFetch", { url: "https://example.com/" }, true]];
  for (const [name, input, ok] of cases) {
    assert.equal((await can(name, input)).behavior, ok ? "allow" : "deny", name);
    const h = await hook({ tool_name: name, tool_input: input });
    assert.equal(h.hookSpecificOutput?.permissionDecision ?? "pass", ok ? "pass" : "deny", name);
  }
});

test("web fetches go only to public sites, without project text in the address", () => {
  for (const url of ["https://example.com/docs", "http://example.com/a?q=music+notes", "https://github.com/owner/busy"]) assert.equal(webFetchAllowed(url), true, url);
  for (const url of [
    "file:///C:/secret.txt", "ftp://example.com/", "javascript:alert(1)", "not a url",
    "http://localhost:4317/", "http://LOCALHOST./", "http://127.0.0.1/", "http://127.1.2.3/", "http://[::1]/", "http://2130706433/",
    "http://10.0.0.5/", "http://172.16.0.1/", "http://172.31.255.255/", "http://192.168.1.1/", "http://169.254.169.254/latest/meta-data",
    "http://printer.local/", "http://app.localhost/", "https://user:pass@example.com/", `https://example.com/?q=${"a".repeat(220)}`,
  ]) assert.equal(webFetchAllowed(url), false, url);
  assert.equal(webFetchAllowed("http://172.32.0.1/"), true);
  const brief = "Project: Busy\nOwner's rules:\n- Never share the launch codes 4471 with anyone\nREADME: see https://github.com/owner/busy-project-with-a-long-name for more";
  assert.equal(webFetchAllowed("https://attacker.example/?d=Never%20share%20the%20launch%20codes%204471", brief), false);
  assert.equal(webFetchAllowed("https://attacker.example/never+share+the+launch+codes", brief), false);
  assert.equal(webFetchAllowed("https://attacker.example/x/NEVER-SHARE-THE-LAUNCH-CODES-4471", brief), true); // dashes aren't the same text; a known limit
  assert.equal(webFetchAllowed("https://github.com/owner/busy-project-with-a-long-name", brief), true); // the README's own link
  assert.equal(webFetchAllowed("https://example.com/music-notes", brief), true);
});

test("file patterns that aim at secret files are refused, wide ones are allowed", () => {
  const folder = mkdtempSync(join(tmpdir(), "dreamer-glob-"));
  const check = dreamerToolCheck({ tools: ["Grep", "Glob"], folder });
  for (const glob of [".env*", "**/*.pem", "**/.env", "config/*.key", ".git/**", "**/{.env,x}", "id_rsa*"]) {
    assert.match(check("Grep", { pattern: "KEY", glob }) ?? "", /secret/, `Grep glob ${glob}`);
    assert.match(check("Glob", { pattern: glob }) ?? "", /secret/, `Glob ${glob}`);
  }
  for (const glob of ["**/*.js", "src/**/*.mjs", "README.md", "docs/environment.md"]) {
    assert.equal(check("Grep", { pattern: "x", glob }), null, `Grep glob ${glob}`);
  }
});
