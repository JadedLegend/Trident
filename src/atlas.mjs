// The Atlas: what each project has learned, kept as short pages (Markdown), one Atlas per workplace
// plus a Global one for everything not tied to a project. (Modelled on PandaOS's Atlas; see
// docs/pandaos-canvas-atlas-setup.md.)
//
//   atlas/<scope>/<kind>/<name>.md   a page. scope is a workplace id or "global"
//   atlas/.review/...                pages an agent wrote or changed, waiting for the user to accept
//   atlas/.old/...                   the version an accept, edit or removal replaced, so nothing is lost
//   atlas/.log.jsonl                 what changed, newest last ("What Atlas changed")
//
// Agents write only to Review. The user's own edits, and Trident's record of each finished goal,
// are saved straight away. It's a plain folder, so Obsidian can open it too.
import { readFileSync, writeFileSync, appendFileSync, mkdirSync, existsSync, readdirSync, rmSync, renameSync, copyFileSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { createHash } from "node:crypto";

export const KINDS = ["requirements", "goals", "decisions", "problems", "sessions", "insights"];

// A page title becomes the last part of its key. Exported so others (the Dreamer) can tell which key a title will get.
// A title with no a-z or 0-9 in it (all accents, another alphabet, emoji) gets "page-" and a short hash of the title,
// so two such pages don't share one key.
export const slugify = (t) => String(t).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60)
  || `page-${createHash("sha1").update(String(t).trim().toLowerCase()).digest("hex").slice(0, 8)}`;

export function openAtlas({ dir, emit }) {
  const review = join(dir, ".review");
  const old = join(dir, ".old");
  const logFile = join(dir, ".log.jsonl");
  const reviewIndex = join(review, "index.json");
  for (const d of [dir, review, old]) mkdirSync(d, { recursive: true });

  // Lists and the log are drawn even when one file can't be read, so this one forgives every error.
  const readOr = (f, fallback = null) => { try { return readFileSync(f, "utf8"); } catch { return fallback; } };
  // For read(): null only when the file isn't there. Any other failure (locked, no permission) is thrown, so it is
  // never taken to mean "no page" by someone deciding whether a title is free.
  const readIfThere = (f) => {
    try { return readFileSync(f, "utf8"); }
    catch (err) { if (err.code === "ENOENT" || err.code === "ENOTDIR") return null; throw err; }
  };
  const index = () => { try { return JSON.parse(readFileSync(reviewIndex, "utf8")); } catch { return {}; } };
  const saveIndex = (i) => writeFileSync(reviewIndex, JSON.stringify(i, null, 2));
  const stamp = () => new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);

  // A page's key is "scope/kind/name". Returns null for anything that isn't one.
  function parseKey(key) {
    const m = String(key ?? "").match(/^([a-z0-9-]+)\/([a-z]+)\/([a-z0-9-]+)$/);
    return m && KINDS.includes(m[2]) ? { scope: m[1], kind: m[2], name: m[3], key: m[0] } : null;
  }
  const fileOf = (base, k) => join(base, k.scope, k.kind, `${k.name}.md`);
  const titleOf = (text, name) => text?.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? name.replace(/-/g, " ");
  const excerptOf = (text) => String(text ?? "").replace(/^#.*$/m, "").replace(/[#*`>_-]/g, " ").replace(/\s+/g, " ").trim().slice(0, 220);

  function log(scope, text) {
    appendFileSync(logFile, JSON.stringify({ at: Date.now(), scope, text }) + "\n");
  }
  function recentLog(limit = 30) {
    const lines = (readOr(logFile, "") ?? "").split("\n").filter(Boolean).slice(-limit);
    return lines.map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean).reverse();
  }

  function keepOld(k) {
    const f = fileOf(dir, k);
    if (!existsSync(f)) return;
    const dest = join(old, k.scope, k.kind, `${k.name}--${stamp()}.md`);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(f, dest);
  }

  function pagesIn(base) {
    const out = [];
    if (!existsSync(base)) return out;
    for (const scope of readdirSync(base)) {
      if (scope.startsWith(".")) continue;
      for (const kind of KINDS) {
        const kd = join(base, scope, kind);
        if (!existsSync(kd)) continue;
        for (const f of readdirSync(kd)) {
          if (!f.endsWith(".md")) continue;
          const name = f.slice(0, -3);
          const text = readOr(join(kd, f), "");
          out.push({ key: `${scope}/${kind}/${name}`, scope, kind, title: titleOf(text, name), excerpt: excerptOf(text), updated: statSync(join(kd, f)).mtimeMs });
        }
      }
    }
    return out.sort((a, b) => b.updated - a.updated);
  }

  // Everything the screen needs (page text is fetched when a page is opened).
  function snapshot() {
    const i = index();
    const pending = pagesIn(review).map((p) => ({ ...p, ...i[p.key], isNew: !existsSync(fileOf(dir, parseKey(p.key))) }));
    return { kinds: KINDS, pages: pagesIn(dir), review: pending, log: recentLog() };
  }
  const changed = () => emit({ type: "atlas", ...snapshot() });

  // Put a page in place (user edits and Trident's own records). The old version is kept.
  function save(k, text, why) {
    keepOld(k);
    const f = fileOf(dir, k);
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, text);
    log(k.scope, why);
  }

  function keyFor(scope, kind, title) {
    if (!KINDS.includes(kind)) return { error: `Kind must be one of: ${KINDS.join(", ")}.` };
    if (!/^[a-z0-9-]+$/.test(scope)) return { error: "Unknown scope." };
    return parseKey(`${scope}/${kind}/${slugify(title)}`);
  }
  const withTitle = (title, text) => (/^#\s+/.test(String(text).trim()) ? String(text).trim() : `# ${String(title).trim()}\n\n${String(text).trim()}`) + "\n";

  return {
    snapshot,
    changed,

    // For agents: the pages of their own workplace and Global, as one line each.
    list(scopes) {
      const pages = pagesIn(dir).filter((p) => scopes.includes(p.scope));
      return pages.map((p) => `${p.key} — ${p.title}`).join("\n");
    },

    read(key) {
      const k = parseKey(key);
      if (!k) return { error: "That isn't an Atlas page. Keys look like global/decisions/keep-it-simple." };
      let text, pending;
      try {
        text = readIfThere(fileOf(dir, k));
        pending = readIfThere(fileOf(review, k));
      } catch (err) {
        // `unreadable`: the page may well be there; Trident just couldn't open it right now.
        return { error: `Atlas couldn't open ${k.key} just now (${err.code ?? err.message}). Try again in a moment.`, unreadable: true };
      }
      // `missing`: checked for certain, neither the page nor a waiting change is there.
      if (text === null && pending === null) return { error: `There's no page ${k.key}.`, missing: true };
      return { ...k, text, pending, pendingInfo: index()[k.key] ?? null };
    },

    // An agent's new or changed page. It waits in Review until the user accepts it.
    // `onlyNew`: only make a new page. Refused (with `exists: true`) when the page or a waiting change is already
    // there, even if a check a moment earlier said it wasn't: the Review copy is created exclusively, never replaced.
    propose({ scope, kind, title, text, by, why = "", onlyNew = false }) {
      const k = keyFor(scope, kind, title);
      if (!k || k.error) return k ?? { error: "Give the page a title." };
      const f = fileOf(review, k);
      const taken = { error: `There's already a page or a waiting change at ${k.key}.`, exists: true };
      if (onlyNew && existsSync(fileOf(dir, k))) return taken;
      mkdirSync(dirname(f), { recursive: true });
      try {
        writeFileSync(f, withTitle(title, text), onlyNew ? { flag: "wx" } : undefined);
      } catch (err) {
        if (onlyNew && err.code === "EEXIST") return taken;
        throw err;
      }
      const i = index();
      i[k.key] = { by, why: String(why).slice(0, 300), at: Date.now() };
      saveIndex(i);
      changed();
      return { key: k.key };
    },

    accept(key) {
      const k = parseKey(key);
      const f = k && fileOf(review, k);
      if (!k || !existsSync(f)) return { error: "There's nothing waiting for review there." };
      const info = index()[k.key];
      const isNew = !existsSync(fileOf(dir, k));
      const by = { lead: "the Lead", claude: "Claude", codex: "Codex", openrouter: "OpenRouter", dreamer: "the Dreamer" }[info?.by] ?? info?.by ?? "an agent";
      save(k, readFileSync(f, "utf8"), `${isNew ? "Added" : "Updated"} ${titleOf(readOr(f), k.name)} (${k.kind}), written by ${by}`);
      rmSync(f, { force: true });
      const i = index();
      delete i[k.key];
      saveIndex(i);
      changed();
      return { key: k.key };
    },

    discard(key) {
      const k = parseKey(key);
      if (!k) return { error: "That isn't an Atlas page." };
      rmSync(fileOf(review, k), { force: true });
      const i = index();
      delete i[k.key];
      saveIndex(i);
      changed();
      return {};
    },

    // The user's own page, new or edited: saved straight away. A new title moves the page.
    write({ key, scope, kind, title, text, by = "you" }) {
      const k = keyFor(scope, kind, title);
      if (!k || k.error) return k ?? { error: "Give the page a title." };
      if (!String(text ?? "").trim()) return { error: "Write something on the page first." };
      const prev = key ? parseKey(key) : null;
      if (prev && prev.key !== k.key && existsSync(fileOf(dir, prev))) {
        keepOld(prev);
        rmSync(fileOf(dir, prev), { force: true });
      }
      const isNew = !existsSync(fileOf(dir, k)) && !prev;
      save(k, withTitle(title, text), `${isNew ? "Added" : "Updated"} ${String(title).trim()} (${k.kind}), by ${by === "you" ? "you" : by}`);
      changed();
      return { key: k.key };
    },

    // Take a page out. It goes to the old versions, not the bin.
    remove(key) {
      const k = parseKey(key);
      if (!k || !existsSync(fileOf(dir, k))) return { error: "That page isn't there." };
      const title = titleOf(readOr(fileOf(dir, k)), k.name);
      keepOld(k);
      rmSync(fileOf(dir, k), { force: true });
      log(k.scope, `Removed ${title} (${k.kind}); a copy is kept`);
      changed();
      return {};
    },

    // Trident's own record when a goal is finished: a "sessions" page, saved straight away.
    recordGoal(scope, goal, tasks, evidence) {
      const day = new Date().toISOString().slice(0, 10);
      const k = parseKey(`${scope}/sessions/${slugify(`${day} ${goal.title}`)}`);
      if (!k) return;
      const lines = [
        `# ${goal.title}`,
        "",
        `Finished ${day}.`,
        "",
        `**Done when:** ${goal.done_when}`,
        "",
        `**How it was checked:** ${evidence}`,
        "",
        "## Tasks",
        ...tasks.map((t) => `- ${t.title} (${t.owner})${t.note ? `: ${t.note}` : ""}`),
      ];
      save(k, lines.join("\n") + "\n", `Recorded the finished goal "${goal.title}"`);
      changed();
    },
  };
}
