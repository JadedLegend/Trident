// Run with: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openLibrary } from "../src/library.mjs";

function folder(t) {
  const dir = mkdtempSync(join(tmpdir(), "trident-library-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const put = (file, text) => {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, text);
};

test("opening a Library writes the default guide once and leaves a saved guide alone", (t) => {
  const dir = folder(t);
  const first = openLibrary({ dir, emit: () => {} });
  assert.match(first.guide(), /Welcome to Trident/);
  assert.ok(existsSync(join(dir, "music")));
  writeFileSync(join(dir, "guide.md"), "# Kept guide\n");
  const again = openLibrary({ dir, emit: () => {} });
  assert.equal(again.guide(), "# Kept guide\n");
});

test("a draft stays off the live note until Save, and Discard leaves the live note", (t) => {
  const dir = folder(t);
  put(join(dir, "music", "mixing.md"), "# Mixing\n\nLive.\n");
  const events = [];
  const library = openLibrary({ dir, emit: (e) => events.push(e) });

  assert.deepEqual(library.draft("music/mixing.md", "# Mixing\n\nDraft.\n", "claude", "Clearer"), { path: "music/mixing.md" });
  const waiting = library.read("music/mixing.md");
  assert.equal(waiting.text, "# Mixing\n\nLive.\n");
  assert.equal(waiting.draft, "# Mixing\n\nDraft.\n");
  assert.equal(waiting.draftInfo.by, "claude");
  assert.equal(readFileSync(join(dir, "music", "mixing.md"), "utf8"), "# Mixing\n\nLive.\n");
  assert.equal(library.snapshot().notes.find((n) => n.path === "music/mixing.md").draft, true);

  assert.deepEqual(library.discard("music/mixing.md"), {});
  const after = library.read("music/mixing.md");
  assert.equal(after.text, "# Mixing\n\nLive.\n");
  assert.equal(after.draft, null);
  assert.equal(library.snapshot().notes.find((n) => n.path === "music/mixing.md").draft, false);
  assert.ok(events.every((e) => e.type === "library"));
});

test("Save writes the draft, keeps the replaced version, and a new note has no old copy", (t) => {
  const dir = folder(t);
  const library = openLibrary({ dir, emit: () => {} });

  library.draft("ideas/fresh", "# Fresh\n\nNew note.\n", "you", "Start");
  assert.equal(library.snapshot().notes.find((n) => n.path === "ideas/fresh.md").isNew, true);
  assert.deepEqual(library.save("ideas/fresh.md"), { path: "ideas/fresh.md" });
  assert.equal(readFileSync(join(dir, "ideas", "fresh.md"), "utf8"), "# Fresh\n\nNew note.\n");
  assert.deepEqual(library.snapshot().old, []);

  put(join(dir, "music", "mixing.md"), "# Mixing\n\nLive.\n");
  library.draft("music/mixing.md", "# Mixing\n\nChanged.\n", "lead", "Tighter");
  assert.deepEqual(library.save("music/mixing.md"), { path: "music/mixing.md" });
  assert.equal(readFileSync(join(dir, "music", "mixing.md"), "utf8"), "# Mixing\n\nChanged.\n");
  const old = library.snapshot().old;
  assert.equal(old.length, 1);
  assert.match(old[0].path, /^music\/mixing--\d{8}-\d{6}\.md$/);
  assert.equal(readFileSync(join(dir, ".old", ...old[0].path.split("/")), "utf8"), "# Mixing\n\nLive.\n");
  assert.equal(library.read("music/mixing.md").draft, null);
});

test("Restore brings an old version back as a draft, so Save is still required", (t) => {
  const dir = folder(t);
  put(join(dir, "music", "mixing.md"), "# Mixing\n\nNow.\n");
  put(join(dir, ".old", "music", "mixing--20261122-170500.md"), "# Mixing\n\nThen.\n");
  const library = openLibrary({ dir, emit: () => {} });

  assert.deepEqual(library.restore("music/mixing--20261122-170500.md"), { path: "music/mixing.md" });
  const note = library.read("music/mixing.md");
  assert.equal(note.text, "# Mixing\n\nNow.\n");
  assert.equal(note.draft, "# Mixing\n\nThen.\n");
  assert.equal(note.draftInfo.why, "Brought back an old version");
  assert.equal(readFileSync(join(dir, "music", "mixing.md"), "utf8"), "# Mixing\n\nNow.\n");
  assert.deepEqual(library.restore("music/missing--20261122-170500.md"), { error: "That old version isn't there anymore." });
});

test("paths that would leave the Library are refused and write nothing outside it", (t) => {
  const base = mkdtempSync(join(tmpdir(), "trident-library-out-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const dir = join(base, "library");
  mkdirSync(dir);
  writeFileSync(join(base, "secret.md"), "keep me\n");
  const library = openLibrary({ dir, emit: () => {} });

  for (const path of ["../secret.md", "music/../../secret.md", "..\\secret.md", ".drafts/index.json", ".old/guide.md", "", null, "music/mix@ing.md"]) {
    assert.deepEqual(library.draft(path, "# Stolen\n", "claude", "no"), { error: "Use a path like music/mixing.md." });
    assert.deepEqual(library.read(path), { error: "That isn't a Library note." });
    assert.deepEqual(library.save(path), { error: "There's no draft to save." });
  }
  assert.equal(readFileSync(join(base, "secret.md"), "utf8"), "keep me\n");
  assert.equal(existsSync(join(base, "secret.md")), true);
  assert.deepEqual(readdirSync(base).sort(), ["library", "secret.md"]);
});

test("a usable path is cleaned, a missing .md is added, and a leading slash stays inside the Library", (t) => {
  const dir = folder(t);
  const library = openLibrary({ dir, emit: () => {} });

  assert.deepEqual(library.draft("  music/mixing  ", "# Mixing\n", "you", "Trim"), { path: "music/mixing.md" });
  assert.deepEqual(library.draft("foo/../ideas/album-names.md", "# Names\n", "you", "Fold"), { path: "ideas/album-names.md" });
  assert.deepEqual(library.draft("/etc/passwd", "# Inside\n", "you", "Slash"), { path: "etc/passwd.md" });
  assert.equal(library.read("music/mixing").path, "music/mixing.md");
  assert.equal(existsSync(join(dir, "etc", "passwd.md")), false);
  assert.equal(readFileSync(join(dir, ".drafts", "etc", "passwd.md"), "utf8"), "# Inside\n");
  assert.deepEqual(library.read("nope.md"), { error: "There's no note called nope.md." });
});

test("the reason on a draft is cut to 300 characters", (t) => {
  const library = openLibrary({ dir: folder(t), emit: () => {} });
  library.draft("research/notes.md", "# Notes\n", "claude", "x".repeat(400));
  assert.equal(library.read("research/notes.md").draftInfo.why, "x".repeat(300));
});

test("old versions can be deleted one at a time or all at once", (t) => {
  const dir = folder(t);
  put(join(dir, ".old", "music", "mixing--20261122-170500.md"), "# Then.\n");
  put(join(dir, ".old", "ideas", "fresh--20261122-170501.md"), "# Fresh then.\n");
  const library = openLibrary({ dir, emit: () => {} });
  assert.equal(library.snapshot().old.length, 2);

  assert.deepEqual(library.deleteOld("music/mixing--20261122-170500.md"), {});
  assert.deepEqual(library.snapshot().old.map((o) => o.path), ["ideas/fresh--20261122-170501.md"]);
  assert.deepEqual(library.deleteOld("../secret.md"), { error: "That isn't an old version." });
  assert.deepEqual(library.deleteOld("all"), {});
  assert.deepEqual(library.snapshot().old, []);
  assert.ok(existsSync(join(dir, ".old")));
});
