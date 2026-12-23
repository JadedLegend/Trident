import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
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
  const { agents, root } = setup(t, () => assert.fail("Invalid names must never reach the model"));
  for (const invalid of ["../x", "a/b", "Bad Name", "", "a\\b", "a\n", "a".repeat(61), "con"]) {
    assert.equal(cleanName(invalid), null);
    for (const action of [
      agents.read(invalid), agents.write(invalid, sample), agents.save(invalid),
      agents.discard(invalid), await agents.improve(invalid),
      agents.addPrinciples(invalid, ["checked"]), agents.install(invalid, root),
    ]) assert.match(action.error, /name/);
  }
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
      name, description: "Keeps music notes tidy when a new session is added.", grade: "A", draft: true, isNew: true,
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
  agents.write(name, missingStop);
  assert.deepEqual(agents.install(name, folder), { path });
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
