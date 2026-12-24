import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openAtlas, slugify } from "../src/atlas.mjs";

function folder(t) {
  const dir = mkdtempSync(join(tmpdir(), "trident-atlas-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const put = (file, text) => { mkdirSync(join(file, ".."), { recursive: true }); writeFileSync(file, text); };
// A 70-character title whose 60-character cut lands just after a space, so older Trident gave it a key ending in "-".
const LONG = `${"a".repeat(59)} bbbbbbbbbb`;
const OLD = `${"a".repeat(59)}-`;
const NEW = "a".repeat(59);

test("a long title cut just after a space gets a key without a dash at the end", () => {
  assert.equal(slugify(LONG), NEW);
  assert.equal(slugify("x".repeat(70)), "x".repeat(60));
  assert.equal(slugify("Use plain words"), "use-plain-words");
});

test("new pages with a long title are saved under the name without the dash", (t) => {
  const dir = folder(t);
  const atlas = openAtlas({ dir, emit: () => {} });
  assert.deepEqual(atlas.write({ scope: "global", kind: "decisions", title: LONG, text: "Mine." }), { key: `global/decisions/${NEW}` });
  assert.deepEqual(atlas.propose({ scope: "wp", kind: "insights", title: LONG, text: "Idea.", by: "dreamer" }), { key: `wp/insights/${NEW}` });
});

test("a page saved with a dash at the end moves to the new name, with its waiting change, and its old key still opens it", (t) => {
  const dir = folder(t);
  put(join(dir, "global", "decisions", `${OLD}.md`), `# ${LONG}\n\nThe page.\n`);
  put(join(dir, ".review", "global", "decisions", `${OLD}.md`), `# ${LONG}\n\nA change.\n`);
  put(join(dir, ".review", "index.json"), JSON.stringify({ [`global/decisions/${OLD}`]: { by: "claude", why: "Better", at: 1 } }));

  const atlas = openAtlas({ dir, emit: () => {} });
  assert.equal(existsSync(join(dir, "global", "decisions", `${OLD}.md`)), false);
  assert.match(readFileSync(join(dir, "global", "decisions", `${NEW}.md`), "utf8"), /The page\./);
  assert.match(readFileSync(join(dir, ".review", "global", "decisions", `${NEW}.md`), "utf8"), /A change\./);
  const snap = atlas.snapshot();
  assert.deepEqual(snap.pages.map((p) => p.key), [`global/decisions/${NEW}`]);
  assert.deepEqual(snap.review.map((p) => [p.key, p.by, p.isNew]), [[`global/decisions/${NEW}`, "claude", false]]);
  assert.match(snap.log[0].text, /^Renamed .*\(page names no longer end in a dash\)$/);

  const byOld = atlas.read(`global/decisions/${OLD}`);
  assert.equal(byOld.key, `global/decisions/${NEW}`);
  assert.match(byOld.text, /The page\./);
  assert.equal(byOld.pendingInfo.by, "claude");

  // Editing it under its own title keeps it where it is now: no second copy.
  atlas.write({ key: byOld.key, scope: "global", kind: "decisions", title: LONG, text: "Edited." });
  assert.deepEqual(atlas.snapshot().pages.map((p) => p.key), [`global/decisions/${NEW}`]);
  // Opening Atlas again finds nothing more to move, and writes nothing more to the log.
  const again = openAtlas({ dir, emit: () => {} });
  assert.equal(again.snapshot().log.filter((l) => /Renamed/.test(l.text)).length, 1);
});

test("a page with a dash at the end stays where it is when the new name is already taken", (t) => {
  const dir = folder(t);
  put(join(dir, "global", "decisions", `${OLD}.md`), "# Old\n\nOld one.\n");
  put(join(dir, "global", "decisions", `${NEW}.md`), "# New\n\nNew one.\n");
  const atlas = openAtlas({ dir, emit: () => {} });
  assert.match(atlas.read(`global/decisions/${OLD}`).text, /Old one\./);
  assert.match(atlas.read(`global/decisions/${NEW}`).text, /New one\./);
  assert.equal(atlas.snapshot().pages.length, 2);
});

test("an old key that ended in a dash is still reported missing when no page is under either name", (t) => {
  const atlas = openAtlas({ dir: folder(t), emit: () => {} });
  const r = atlas.read(`global/decisions/${OLD}`);
  assert.equal(r.missing, true);
  assert.match(r.error, new RegExp(OLD));
});

test("an old key never opens a different page that only shares the shorter name", (t) => {
  const dir = folder(t);
  put(join(dir, "global", "decisions", `${OLD}.md`), "# Old\n\nOld one.\n");
  put(join(dir, "global", "decisions", `${NEW}.md`), "# New\n\nNew one.\n");
  const atlas = openAtlas({ dir, emit: () => {} }); // the shorter name is taken, so the old page isn't moved
  assert.deepEqual(atlas.remove(`global/decisions/${OLD}`), {});
  const r = atlas.read(`global/decisions/${OLD}`);
  assert.equal(r.missing, true);
  assert.equal(r.text, undefined);
});

test("a move that stopped half way is finished the next time Atlas opens", (t) => {
  const dir = folder(t);
  // The waiting change was moved, then the page's own move failed (say, a locked file).
  put(join(dir, ".moved.json"), JSON.stringify({ [`global/decisions/${OLD}`]: `global/decisions/${NEW}` }));
  put(join(dir, "global", "decisions", `${OLD}.md`), `# ${LONG}\n\nThe page.\n`);
  put(join(dir, ".review", "global", "decisions", `${NEW}.md`), `# ${LONG}\n\nA change.\n`);
  put(join(dir, ".review", "index.json"), JSON.stringify({ [`global/decisions/${OLD}`]: { by: "claude", why: "Better", at: 1 } }));

  const atlas = openAtlas({ dir, emit: () => {} });
  assert.equal(existsSync(join(dir, "global", "decisions", `${OLD}.md`)), false);
  assert.match(readFileSync(join(dir, "global", "decisions", `${NEW}.md`), "utf8"), /The page\./);
  const snap = atlas.snapshot();
  assert.deepEqual(snap.pages.map((p) => p.key), [`global/decisions/${NEW}`]);
  assert.deepEqual(snap.review.map((p) => [p.key, p.by, p.isNew]), [[`global/decisions/${NEW}`, "claude", false]]);
  assert.match(snap.log[0].text, /^Renamed .*\(page names no longer end in a dash\)$/);
  const byOld = atlas.read(`global/decisions/${OLD}`);
  assert.equal(byOld.key, `global/decisions/${NEW}`);
  assert.match(byOld.pending, /A change\./);
});

test("a .moved.json that loops back on itself doesn't send read() round in circles", (t) => {
  const dir = folder(t);
  const a = `global/decisions/${OLD}`;
  const b = "global/decisions/other-";
  put(join(dir, ".moved.json"), JSON.stringify({ [a]: b, [b]: a }));
  const atlas = openAtlas({ dir, emit: () => {} });
  const r = atlas.read(a);
  assert.equal(r.missing, true);
  assert.match(r.error, new RegExp(OLD));
});

test("read takes one argument, and anything extra (even null) is ignored", (t) => {
  const dir = folder(t);
  const atlas = openAtlas({ dir, emit: () => {} });
  atlas.write({ scope: "global", kind: "decisions", title: "Keep it simple", text: "Yes." });
  assert.match(atlas.read("global/decisions/keep-it-simple", null).text, /Yes\./);
  assert.match(atlas.read("global/decisions/keep-it-simple", { follow: false }).text, /Yes\./);
});
