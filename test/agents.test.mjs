import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanName, grade, openAgents, PRINCIPLES } from "../src/agents.mjs";

const sample = `---
name: music-notes-keeper
description: "Keeps music notes tidy when a new session is added."
tools: Read, Grep, Glob, Edit
model: sonnet
---
# Music notes keeper
## Job
Keep session notes easy to find.
## How it works
Read the session notes and add tags that match the index.
## Tools and limits
Edit only the notes the person names.
## Stop and ask when
- A note would need to be moved.
- The owner of a note is unclear.
## Done means
The note has tags and the index links back to it.
## Test task
Tag sessions/demo.md with rehearsal and add a link to it in sessions/index.md.
## Principles
- **Say what you checked** — Report the notes you opened.
- **Credit your sources** — Link to the original session note.
`;

const missingStop = sample.replace(/## Stop and ask when\n[\s\S]*?(?=## Done means)/, "");
const name = "music-notes-keeper";

function setup(t, ask = async () => sample) {
  const root = mkdtempSync(join(tmpdir(), "trident-agents-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "agents");
  const events = [];
  return { root, dir, events, agents: openAgents({ dir, emit: (event) => events.push(event), ask }) };
}

test("grade checks each section and gives a fix when one is missing", () => {
  assert.equal(grade(sample).letter, "A");
  assert.equal(grade(sample).score, 100);
  assert.equal(grade(sample.replaceAll("\n", "\r\n")).score, 100);
  const report = grade(missingStop);
  assert.ok(report.score < grade(sample).score);
  const stop = report.checks.find(({ id }) => id === "stop-and-ask-when");
  assert.equal(stop.ok, false);
  assert.match(stop.fix, /add.*stop and ask when/i);
  assert.equal(report.checks.find(({ id }) => id === "stop-items").ok, false);
});

test("name checks refuse paths, spaces, uppercase, empty and Windows device names", async (t) => {
  let calls = 0;
  const { agents, root } = setup(t, async () => { calls++; return sample; });
  for (const invalid of ["../x", "a/b", "Bad Name", "", "a\\b", "a\n", "a".repeat(61), "con"]) {
    assert.equal(cleanName(invalid), null);
    for (const action of [
      agents.read(invalid), agents.write(invalid, sample), agents.save(invalid),
      agents.discard(invalid), await agents.improve(invalid),
      agents.addPrinciples(invalid, ["checked"]), agents.install(invalid, root),
    ]) assert.match(action.error, /name/);
  }
  assert.equal(calls, 0, "Invalid names must never reach the model");
  assert.equal(cleanName("a".repeat(60)), "a".repeat(60));
  assert.deepEqual(agents.snapshot().agents, []);
});

test("Claude's answer becomes a draft with a unique name and no code fences", async (t) => {
  const { agents, events, dir } = setup(t, async (prompt) => {
    assert.match(prompt, /score A on this checklist/);
    assert.match(prompt, /Keep secrets private/);
    assert.match(prompt, /Keep my music notes tidy/);
    return "```markdown\n" + sample + "```";
  });
  assert.deepEqual(await agents.draftFromDirection("Keep my music notes tidy"), { name });
  assert.deepEqual(await agents.draftFromDirection("Keep my music notes tidy"), { name: `${name}-2` });
  const first = agents.read(name);
  assert.equal(first.text, null);
  assert.equal(first.draft, sample);
  assert.equal(first.draftInfo.by, "you");
  assert.equal(typeof first.draftInfo.at, "number");
  assert.match(agents.read(`${name}-2`).draft, /^name: music-notes-keeper-2$/m);
  assert.ok(existsSync(join(dir, ".drafts", `${name}.md`)));
  assert.equal(existsSync(join(dir, `${name}.md`)), false);
  assert.deepEqual(events.at(-1), {
    type: "agents",
    agents: [name, `${name}-2`].map((name) => ({
      name, description: "Keeps music notes tidy when a new session is added.", model: "sonnet", tools: 4, grade: "A", draft: true, isNew: true,
    })),
    principles: PRINCIPLES,
  });
});

test("drafting uses the direction for an invalid name and reports model failures", async (t) => {
  const { agents } = setup(t, async (prompt) => {
    if (prompt.endsWith("Fail")) throw new Error("Claude is offline");
    return sample.replace(name, "../x");
  });
  assert.match((await agents.draftFromDirection("  ")).error, /direction/);
  assert.deepEqual(await agents.draftFromDirection("Music Notes!"), { name: "music-notes" });
  assert.match(agents.read("music-notes").draft, /^name: music-notes$/m);
  assert.deepEqual(await agents.draftFromDirection("Fail"), { error: "Claude is offline" });
});

test("an optional name replaces the model's, gets -2 on a clash, and a bad one never reaches the model", async (t) => {
  let calls = 0;
  const { agents } = setup(t, async () => { calls++; return sample; });
  assert.deepEqual(await agents.draftFromDirection("Keep my music notes tidy", "you", " tidy-notes "), { name: "tidy-notes" });
  assert.match(agents.read("tidy-notes").draft, /^name: tidy-notes$/m);
  assert.deepEqual(await agents.draftFromDirection("Keep my music notes tidy", "you", "tidy-notes"), { name: "tidy-notes-2" });
  for (const blank of [undefined, null, "", "   "]) {
    assert.equal((await agents.draftFromDirection("Keep my music notes tidy", "you", blank)).name.startsWith(name), true);
  }
  calls = 0;
  for (const invalid of ["Bad Name", "../x", "con", "a".repeat(61), 5]) {
    assert.match((await agents.draftFromDirection("Keep my music notes tidy", "you", invalid)).error, /name/);
  }
  assert.equal(calls, 0, "Invalid names must never reach the model");
});

test("Save promotes the draft and archives every replaced version", (t) => {
  const { agents, dir } = setup(t);
  for (const text of [sample, missingStop, sample + "\n"]) {
    assert.deepEqual(agents.write(name, text, "you", "Edited by you"), { name });
    assert.deepEqual(agents.save(name), { name });
    assert.equal(readFileSync(join(dir, `${name}.md`), "utf8"), text);
    assert.equal(agents.read(name).draft, null);
    assert.equal(agents.read(name).draftInfo, null);
    assert.equal(existsSync(join(dir, ".drafts", `${name}.md`)), false);
  }
  const old = readdirSync(join(dir, ".old"));
  assert.equal(old.length, 2);
  assert.deepEqual(new Set(old.map((file) => readFileSync(join(dir, ".old", file), "utf8"))), new Set([sample, missingStop]));
  agents.write(name, missingStop);
  assert.deepEqual(agents.discard(name), {});
  assert.equal(agents.read(name).text, sample + "\n");
  assert.equal(agents.read(name).draft, null);
});

test("Improve sends the failed fixes and leaves the saved copy alone", async (t) => {
  const { agents } = setup(t, async (prompt) => {
    assert.match(prompt, /List at least two situations/);
    assert.match(prompt, /Tag sessions\/demo\.md/);
    return sample.replace(/^name: .*$/m, "name: unwanted-rename");
  });
  agents.write(name, missingStop);
  agents.save(name);
  assert.deepEqual(await agents.improve(name), { name });
  const result = agents.read(name);
  assert.equal(result.text, missingStop);
  assert.equal(result.draft, sample);
  assert.equal(result.report.letter, "A");
});

test("adding principles skips matching titles and leaves other sections alone", (t) => {
  const { agents } = setup(t);
  const original = sample + "\n## Extra\nOther notes.\n";
  agents.write(name, original);
  agents.save(name);
  assert.deepEqual(agents.addPrinciples(name, ["checked", "secrets", "secrets"]), { name });
  const draft = agents.read(name).draft;
  assert.equal(draft.match(/^\- \*\*Say what you checked\*\*/gm).length, 1);
  assert.match(draft, /\n- \*\*Keep secrets private\*\* — [^\n]+\n\n## Extra\nOther notes\.\n$/);
  agents.addPrinciples(name, ["checked", "secrets"]);
  assert.equal(agents.read(name).draft, draft);
  assert.equal(agents.read(name).text, original);
  agents.write(name, sample.split("## Principles")[0]);
  agents.addPrinciples(name, ["checked"]);
  assert.match(agents.read(name).draft, /## Principles\n- \*\*Say what you checked\*\* — /);
});

test("install copies the saved file and backs it up only on confirmed overwrite", (t) => {
  const { agents, dir, root } = setup(t);
  const folder = join(root, "workplace");
  mkdirSync(folder);
  const path = join(folder, ".claude", "agents", `${name}.md`);
  agents.write(name, sample);
  assert.match(agents.install(name, folder).error, /save/i);
  assert.equal(existsSync(path), false);
  agents.save(name);
  assert.match(agents.install(name, join(root, "missing")).error, /folder/);
  assert.deepEqual(agents.install(name, folder), { path });
  assert.equal(readFileSync(path, "utf8"), sample);
  agents.write(name, missingStop);
  assert.match(agents.install(name, folder, { overwrite: true }).error, /draft/);
  assert.equal(readFileSync(path, "utf8"), sample);
  agents.save(name);
  assert.deepEqual(agents.install(name, folder), { error: "already installed", exists: true });
  assert.equal(readFileSync(path, "utf8"), sample);
  assert.deepEqual(agents.install(name, folder, { overwrite: true }), { path });
  assert.equal(readFileSync(path, "utf8"), missingStop);
  const backups = readdirSync(join(dir, ".old")).filter((file) => file.startsWith(`installed-${name}--`));
  assert.equal(backups.length, 1);
  assert.equal(readFileSync(join(dir, ".old", backups[0]), "utf8"), sample);
});

const named = (text, newName) => text.replace(/^name: .*$/m, `name: ${newName}`);

test("a reply that isn't an agent file changes nothing, and improve keeps the replaced draft", async (t) => {
  let reply = "Sorry, I can't write that agent.";
  const { agents, dir } = setup(t, async () => reply);
  const notAgent = { error: "Claude didn't return an agent file. Your draft is unchanged." };
  assert.deepEqual(await agents.draftFromDirection("Keep my music notes tidy"), notAgent);
  assert.deepEqual(agents.snapshot().agents, []);
  agents.write(name, missingStop);
  const draftBackups = () => readdirSync(join(dir, ".old")).filter((file) => file.startsWith(`${name}-draft--`));
  reply = "Here you go:\n```\nnot an agent file\n```";
  assert.deepEqual(await agents.improve(name), notAgent);
  assert.equal(agents.read(name).draft, missingStop);
  assert.equal(draftBackups().length, 0);
  reply = sample;
  assert.deepEqual(await agents.improve(name), { name });
  assert.equal(agents.read(name).draft, sample);
  assert.equal(draftBackups().length, 1);
  assert.equal(readFileSync(join(dir, ".old", draftBackups()[0]), "utf8"), missingStop);
});

test("the agent file is found inside a fence anywhere in the reply", async (t) => {
  const withCode = sample.replace("## Principles", "```bash\nls sessions\n```\n## Principles");
  const replies = [
    "Here is your agent:\n\n```markdown\n" + sample + "```\n\nLet me know if you want changes.",
    "First run this:\n```bash\nls\n```\nThen save this:\n~~~md\n" + sample + "~~~",
    "````markdown\n" + withCode + "````",
  ];
  const { agents } = setup(t, async () => replies.shift());
  assert.deepEqual(await agents.draftFromDirection("Keep my music notes tidy"), { name });
  assert.deepEqual(await agents.draftFromDirection("Keep my music notes tidy"), { name: `${name}-2` });
  assert.deepEqual(await agents.draftFromDirection("Keep my music notes tidy"), { name: `${name}-3` });
  assert.equal(agents.read(name).draft, sample);
  assert.equal(agents.read(`${name}-2`).draft, named(sample, `${name}-2`));
  assert.equal(agents.read(`${name}-3`).draft, named(withCode, `${name}-3`));
  assert.equal(agents.read(`${name}-3`).report.score, 100);
});

test("an empty, broken or wrong-shaped index.json never stops read, write, save or discard", (t) => {
  for (const broken of ["", "{bad", "null", "[]", "{\"music-notes-keeper\": "]) {
    const { agents, dir } = setup(t);
    const indexFile = join(dir, ".drafts", "index.json");
    writeFileSync(indexFile, broken);
    assert.deepEqual(agents.write(name, sample), { name });
    writeFileSync(indexFile, broken);
    assert.equal(agents.read(name).draft, sample);
    assert.equal(agents.read(name).draftInfo, null);
    assert.deepEqual(agents.save(name), { name });
    agents.write(name, missingStop);
    writeFileSync(indexFile, broken);
    assert.deepEqual(agents.discard(name), {});
    assert.equal(agents.read(name).text, sample);
    assert.equal(agents.read(name).draft, null);
    assert.deepEqual(JSON.parse(readFileSync(indexFile, "utf8")), {});
    assert.equal(existsSync(`${indexFile}.tmp`), false);
  }
});

test("the grade ties the frontmatter name to the file, and write fixes the name", (t) => {
  const report = grade(sample, "other-name");
  const match = report.checks.find(({ id }) => id === "name-matches");
  assert.equal(match.ok, false);
  assert.equal(match.fix, "Set name: other-name in the frontmatter.");
  assert.equal(report.letter, "C");
  assert.equal(grade(sample, name).letter, "A");
  assert.equal(grade(sample).checks.some(({ id }) => id === "name-matches"), false);
  const noName = sample.replace(/^name: .*\n/m, "");
  assert.equal(grade(noName).letter, "C");
  assert.equal(grade(noName, name).letter, "C");
  assert.equal(grade(sample.replace(/^description: .*\n/m, "")).letter, "C");
  assert.equal(grade(sample.replace(/^tools: .*\n/m, "")).letter, "C");

  const { agents, dir } = setup(t);
  writeFileSync(join(dir, "other-name.md"), sample);
  assert.equal(agents.snapshot().agents[0].grade, "C");
  assert.equal(agents.read("other-name").report.letter, "C");
  agents.write("fixed-name", sample);
  assert.equal(agents.read("fixed-name").draft, named(sample, "fixed-name"));
  assert.equal(agents.read("fixed-name").report.letter, "A");
  agents.write("no-name", noName);
  assert.match(agents.read("no-name").draft, /^---\nname: no-name\ndescription: /);
  assert.equal(agents.read("no-name").report.letter, "A");
});

test("adding principles rewrites a loose title line into the strict format", (t) => {
  const { agents } = setup(t);
  const loose = sample.replace("- **Say what you checked** — Report the notes you opened.", "**Say what you checked**");
  assert.equal(grade(loose).checks.find(({ id }) => id === "two-principles").ok, false);
  agents.write(name, loose);
  assert.deepEqual(agents.addPrinciples(name, ["checked"]), { name });
  const draft = agents.read(name).draft;
  assert.equal(draft, sample.replace("Report the notes you opened.", PRINCIPLES[0].text));
  assert.equal(agents.read(name).report.letter, "A");
});

test("code fences count as section content and # inside them is not a heading", () => {
  const fenced = sample.replace(
    "## Test task\nTag sessions/demo.md with rehearsal and add a link to it in sessions/index.md.\n",
    "## Test task\n```bash\n# tag the demo session\ntag sessions/demo.md rehearsal && link sessions/index.md\n```\n",
  );
  const report = grade(fenced);
  assert.equal(report.score, 100);
  assert.equal(report.checks.find(({ id }) => id === "concrete-test").ok, true);
});

test("block scalar descriptions are read", (t) => {
  const folded = sample.replace(/^description: .*$/m, "description: >\n  Keeps music notes tidy\n  when a new session is added.");
  const literal = sample.replace(/^description: .*$/m, "description: |\n  Keeps music notes tidy.\n  Runs when a session is added.");
  assert.equal(grade(folded).score, 100);
  assert.equal(grade(literal).score, 100);
  const { agents } = setup(t);
  agents.write(name, folded);
  agents.write("literal-keeper", literal);
  const descriptions = Object.fromEntries(agents.snapshot().agents.map((agent) => [agent.name, agent.description]));
  assert.equal(descriptions[name], "Keeps music notes tidy when a new session is added.");
  assert.equal(descriptions["literal-keeper"], "Keeps music notes tidy.\nRuns when a session is added.");
});

test("read returns Windows line endings as plain newlines", (t) => {
  const { agents, dir } = setup(t);
  writeFileSync(join(dir, `${name}.md`), sample.replaceAll("\n", "\r\n"));
  writeFileSync(join(dir, ".drafts", `${name}.md`), missingStop.replaceAll("\n", "\r\n"));
  const result = agents.read(name);
  assert.equal(result.text, sample);
  assert.equal(result.draft, missingStop);
  assert.deepEqual(result.report, grade(missingStop, name));
  agents.discard(name);
  assert.equal(agents.read(name).report.letter, "A");
});

test("install refuses while a draft is waiting, and 'constructor' has no stray draft info", async (t) => {
  const { mkdtempSync, mkdirSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { openAgents } = await import("../src/agents.mjs");
  const dir = mkdtempSync(join(tmpdir(), "agents-guard-"));
  const ws = mkdtempSync(join(tmpdir(), "agents-ws-"));
  const a = openAgents({ dir, emit: () => {}, ask: async () => "" });
  const file = "---\nname: guard\ndescription: \"A test agent that only exists for this check.\"\ntools: Read\n---\n# Guard\n";
  a.write("guard", file); a.save("guard");
  a.write("guard", file + "\nmore\n");
  const r = a.install("guard", ws);
  if (!/draft/.test(r.error ?? "")) throw new Error("expected a draft refusal, got " + JSON.stringify(r));
  a.write("constructor", file.replace("name: guard", "name: constructor"));
  a.save("constructor");
  mkdirSync(join(dir, ".drafts"), { recursive: true });
  const { writeFileSync } = await import("node:fs");
  writeFileSync(join(dir, ".drafts", "constructor.md"), file);
  const c = a.read("constructor");
  if (c.draftInfo !== null) throw new Error("constructor draftInfo should be null, got " + typeof c.draftInfo);
});

test("the roster shows each agent's model and how many tools it lists", (t) => {
  const { agents } = setup(t);
  agents.write(name, sample);
  agents.write("list-keeper", sample.replace(/^tools: .*$/m, "tools:\n  - Read\n  - Grep\n  - Edit").replace(/^model: .*\n/m, ""));
  agents.write("bracket-keeper", sample.replace(/^tools: .*$/m, "tools: [Read, Glob]"));
  agents.write("bare-keeper", sample.replace(/^tools: .*$/m, "tools: []"));
  const byName = Object.fromEntries(agents.snapshot().agents.map((a) => [a.name, a]));
  assert.equal(byName[name].model, "sonnet");
  assert.equal(byName[name].tools, 4);
  assert.equal(byName["list-keeper"].model, null);
  assert.equal(byName["list-keeper"].tools, 3);
  assert.equal(byName["bracket-keeper"].tools, 2);
  assert.equal(byName["bare-keeper"].tools, 0);
});
