// Workplaces: separate studios, each with its own folder, board, Lead, chat and team.
// They share the approval gate, the Codex process and the OpenRouter key, but nothing else.
//
// The list lives in data/workplaces.json. The first workplace ("Main") keeps the original
// data/ files and workspace folder, so nothing from before workplaces existed is lost.
import { readFileSync, writeFileSync, mkdirSync, existsSync, statSync, readdirSync, renameSync } from "node:fs";
import { join, resolve, parse, isAbsolute, sep, basename } from "node:path";
import { randomUUID } from "node:crypto";
import { startLead } from "./lead.mjs";
import { openBoard } from "./board.mjs";
import { startTeam, worktreeRootFor } from "./team.mjs";
import { ensureRepo } from "./git.mjs";
import { startCompare } from "./compare.mjs";
import { projectBrief, saveKnowledge, listKnowledge, scanFolder } from "./project-setup.mjs";
import { NAMES } from "./team.mjs";
import { EFFORTS } from "./party.mjs";
import { DEFAULT_LEVEL } from "./permissions.mjs";

const KNOWN_WORKERS = ["claude", "codex", "openrouter"];
// How hard each agent thinks until the user changes it on its card. Claude's default is high; Codex ran at medium before.
const DEFAULT_EFFORT = { lead: "high", claude: "high", codex: "medium" };

export function openWorkplaces({ root, dataDir, emit, gate, codex, openrouter = () => null, library, atlas, party, settings }) {
  const modelOf = (agent) => settings?.get().models?.[agent] || null;
  const permissionLevel = () => settings?.get().permissions ?? DEFAULT_LEVEL;
  const listFile = join(dataDir, "workplaces.json");
  let list = [];
  try { list = JSON.parse(readFileSync(listFile, "utf8")); } catch {}
  if (!list.length) {
    list = [{ id: "main", name: "Main", folder: process.env.TRIDENT_WORKSPACE ?? join(root, "workspace"), members: [], created_at: Date.now() }];
  }
  const save = () => writeFileSync(listFile, JSON.stringify(list, null, 2));
  save();

  const live = new Map(); // id -> running workplace

  const wdataOf = (w) => (w.id === "main" ? dataDir : join(dataDir, "workplaces", w.id));
  const knowledgeDirOf = (w) => join(wdataOf(w), "knowledge");

  function start(w) {
    const wdata = wdataOf(w);
    mkdirSync(wdata, { recursive: true });
    mkdirSync(w.folder, { recursive: true });
    ensureRepo(w.folder);
    // Read fresh each time, so rules and knowledge changed on the overview reach the next task.
    const brief = () => projectBrief({ folder: w.folder, rules: w.rules, knowledgeDir: knowledgeDirOf(w) });

    const emitWp = (e) => emit({ ...e, wp: w.id });
    const gateWp = { request: (o) => gate.request({ ...o, wp: w.id }) };
    const board = openBoard(join(wdata, "trident.db"), emitWp);
    const askSeveral = startCompare({ emit: emitWp, codex, openRouterKey: () => openrouter()?.key, cwd: w.folder });
    let lead = null;
    const team = startTeam({
      workspace: w.folder,
      worktreeRoot: worktreeRootFor(wdata),
      emit: emitWp,
      gate: gateWp,
      board,
      codex,
      openrouter,
      modelOf,
      members: w.members,
      library,
      atlas,
      scope: w.id,
      party,
      effortOf: (a) => w.effort?.[a] ?? DEFAULT_EFFORT[a] ?? null,
      settings,
      brief,
      tellLead: (text) => lead.send(text),
      getLead: () => lead,
      crosstalkOf: () => w.crosstalk ?? "normal",
    });
    lead = startLead({ cwd: w.folder, emit: emitWp, gate: gateWp, board, team, askSeveral, library, atlas, scope: w.id, party, effort: w.effort?.lead ?? DEFAULT_EFFORT.lead, model: modelOf("lead") || undefined, permissions: permissionLevel(), brief });

    board.changed();
    for (const m of board.recentTalk(50)) emitWp({ type: "talk", ...m }); // put earlier team talk on screen
    emitWp({ type: "status", agent: "lead", state: "idle" });
    for (const agent of team.workers) emitWp({ type: "status", agent, state: "idle" });
    const running = { ...w, board, lead, team };
    live.set(w.id, running);
    return running;
  }

  // What the screen needs to draw the sidebar.
  const summary = (w) => ({ id: w.id, name: w.name, folder: w.folder, members: live.get(w.id)?.team.workers ?? w.members, effort: { ...DEFAULT_EFFORT, ...w.effort }, crosstalk: w.crosstalk ?? "normal" });
  const announce = () => emit({ type: "workplaces", list: list.map(summary) });

  // Check a folder a person typed, and explain any problem in plain words.
  // mode "new": a fresh or empty folder. mode "existing": a folder you already have, with or without git.
  function checkFolder(folder, mode = "new") {
    if (!isAbsolute(folder)) return "Use a full folder path, starting with a drive letter, like C:\\Users\\you\\Projects\\Name.";
    const f = resolve(folder);
    if (parse(f).root === f) return "That's a whole drive. Pick a folder inside it.";
    const lower = (p) => resolve(p).toLowerCase() + sep;
    const inside = (a, b) => lower(a).startsWith(lower(b));
    if (inside(f, root) && !inside(f, join(root, "workplaces")) && !inside(f, join(root, "workspace"))) return "That folder is part of Trident itself. Pick a different one.";
    const clash = list.find((w) => inside(f, w.folder) || inside(w.folder, f));
    if (clash) return `The workplace "${clash.name}" already uses that folder (or one inside it). Each workplace needs its own folder.`;
    if (existsSync(f) && !statSync(f).isDirectory()) return "That path is a file, not a folder.";
    if (mode === "existing" && !existsSync(f)) return "There's no folder at that path. Check it, or choose it with Browse.";
    if (mode === "new" && existsSync(f) && readdirSync(f).length) return "That folder already has files in it. To work on them, go back and choose \"Open a folder you have\".";
    return null;
  }

  function create({ name, folder, members, mode, rules, knowledge }) {
    name = String(name ?? "").trim().slice(0, 40);
    if (!name) return { error: "Give the workplace a name." };
    if (list.some((w) => w.name.toLowerCase() === name.toLowerCase())) return { error: `There's already a workplace called "${name}".` };
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "workplace";
    const id = `${slug}-${randomUUID().slice(0, 4)}`;
    const target = String(folder ?? "").trim() || join(root, "workplaces", slug);
    const problem = checkFolder(target, mode === "existing" ? "existing" : "new");
    if (problem) return { error: problem };
    const w = {
      id, name, folder: resolve(target),
      members: (members ?? []).filter((m) => KNOWN_WORKERS.includes(m)),
      rules: (Array.isArray(rules) ? rules : []).map((r) => String(r).trim().slice(0, 500)).filter(Boolean).slice(0, 50),
      created_at: Date.now(),
    };
    const kept = saveKnowledge(knowledgeDirOf(w), knowledge);
    if (kept.error) return { error: kept.error };
    list.push(w);
    save();
    start(w);
    announce();
    return { workplace: summary(w) };
  }

  // Take a workplace out of Trident. Its folder and files stay exactly where they are, and its
  // board and chat are kept on disk (archived), so nothing is lost by removing it.
  function remove(id) {
    const w = live.get(id);
    if (!w) return { error: "That workplace doesn't exist." };
    if (id === "main") return { error: "Main can't be removed. It's where Trident starts." };
    w.team.stopAll();
    w.lead.close();
    live.delete(id);
    list = list.filter((x) => x.id !== id);
    save();
    const archiveFile = join(dataDir, "workplaces-archived.json");
    let archived = [];
    try { archived = JSON.parse(readFileSync(archiveFile, "utf8")); } catch {}
    archived.push({ id: w.id, name: w.name, folder: w.folder, members: w.members, removed_at: Date.now() });
    writeFileSync(archiveFile, JSON.stringify(archived, null, 2));
    announce();
    return { folder: w.folder };
  }

  // Stop the current goal: workers stop, nothing more is merged, and the board says Cancelled.
  function cancelGoal(id) {
    const w = live.get(id);
    if (!w) return { error: "That workplace doesn't exist." };
    w.team.stopAll();
    if (!w.board.setGoalStatus("cancelled")) return { error: "There's no goal in progress to cancel." };
    emit({ type: "message", wp: id, agent: "team", text: "Goal cancelled. Workers stopped; anything already added to the folder stays." });
    return {};
  }

  // ---- The overview: what a workplace is set up with, and changing it ----------------
  const entry = (id) => list.find((x) => x.id === id);

  // A workplace's saved name, folder and rules, without scanning its folder (cheap enough to call often).
  function saved(id) {
    const w = entry(id);
    return w ? { id: w.id, name: w.name, folder: w.folder, rules: [...(w.rules ?? [])] } : null;
  }

  function info(id) {
    const w = entry(id);
    const running = live.get(id);
    if (!w || !running) return { error: "That workplace doesn't exist." };
    const goal = running.board.snapshot().goal;
    return {
      id: w.id,
      name: w.name,
      folder: w.folder,
      members: running.team.workers,
      available: ["claude", "codex", ...(openrouter() ? ["openrouter"] : [])],
      rules: w.rules ?? [],
      knowledge: listKnowledge(knowledgeDirOf(w)),
      knowledgeDir: knowledgeDirOf(w),
      scan: scanFolder(w.folder),
      goals: running.board.goalHistory(),
      busy: goal?.status === "active" || goal?.status === "proposed" || running.lead.busy,
    };
  }

  function update(id, { rules, members, name, effort, crosstalk }) {
    const w = entry(id);
    if (!w || !live.get(id)) return { error: "That workplace doesn't exist." };
    if (name !== undefined) {
      const n = String(name).trim().slice(0, 40);
      if (!n) return { error: "Give the workplace a name." };
      if (list.some((x) => x.id !== id && x.name.toLowerCase() === n.toLowerCase())) return { error: `There's already a workplace called "${n}".` };
      w.name = n;
    }
    if (crosstalk !== undefined) {
      if (!["quiet", "normal", "lively"].includes(crosstalk)) return { error: "Cross-talk is quiet, normal or lively." };
      w.crosstalk = crosstalk;
    }
    if (effort && typeof effort === "object") {
      // How hard an agent thinks. The Lead changes from its next turn; workers from their next task.
      for (const [agent, level] of Object.entries(effort)) {
        if (!["lead", "claude", "codex"].includes(agent) || !EFFORTS.includes(level)) return { error: "Pick low, medium, high or xhigh for the Lead, Claude or Codex." };
        w.effort = { ...w.effort, [agent]: level };
        if (agent === "lead") live.get(id).lead.setEffort(level);
      }
    }
    if (rules !== undefined) {
      w.rules = (Array.isArray(rules) ? rules : []).map((r) => String(r).trim().slice(0, 500)).filter(Boolean).slice(0, 50);
    }
    if (members !== undefined) {
      const next = (Array.isArray(members) ? members : []).filter((m) => KNOWN_WORKERS.includes(m));
      if (!next.length) return { error: "Keep at least one agent on the team." };
      const same = next.length === w.members.length && next.every((m) => w.members.includes(m));
      if (!same) {
        // The team is built when the workplace starts, so a new team means restarting it.
        const running = live.get(id);
        if (info(id).busy) return { error: "The team is busy with a goal. Change the team once it's done or cancelled." };
        w.members = next;
        restart(w);
        emit({ type: "message", wp: id, agent: "team", text: `Team changed to ${next.map((m) => NAMES[m] ?? m).join(", ")}. The Lead starts fresh; the board and chat are kept.` });
      }
    }
    save();
    announce();
    return info(id);
  }

  // Stop a workplace and start it again with the same board and chat (the Lead starts fresh).
  function restart(w) {
    const running = live.get(w.id);
    running.team.stopAll();
    running.lead.close();
    running.board.close();
    save();
    start(w);
  }

  // OpenRouter's key was added or removed: teams are built at start, so idle workplaces restart to pick it up.
  // A busy one keeps going and is told; its OpenRouter tasks fail clearly if the key is gone.
  function providersChanged(what) {
    for (const w of list) {
      if (!live.get(w.id)) continue;
      if (w.members?.length && !w.members.includes("openrouter")) continue; // OpenRouter isn't on this team
      if (info(w.id).busy) {
        emit({ type: "message", wp: w.id, agent: "team", text: `${what} It reaches this workplace's team once you change the team, or restart Trident.` });
        continue;
      }
      restart(w);
      emit({ type: "message", wp: w.id, agent: "team", text: `${what} The Lead starts fresh; the board and chat are kept.` });
    }
    announce();
  }

  // The Lead's model, picked in Settings: every running Lead switches from its next turn.
  function leadModelChanged() {
    for (const r of live.values()) r.lead.setModel(modelOf("lead"));
  }

  // How much agents ask (Settings): every running Lead switches now; workers and checkers from their next task.
  function permissionsChanged() {
    for (const r of live.values()) r.lead.setPermissions(permissionLevel());
  }

  function addKnowledge(id, items) {
    const w = entry(id);
    if (!w) return { error: "That workplace doesn't exist." };
    const r = saveKnowledge(knowledgeDirOf(w), items);
    return r.error ? r : info(id);
  }

  function removeKnowledge(id, file) {
    const w = entry(id);
    if (!w) return { error: "That workplace doesn't exist." };
    const name = basename(String(file ?? ""));
    const path = join(knowledgeDirOf(w), name);
    if (!name || !existsSync(path)) return { error: "That file isn't in this workplace's knowledge." };
    // Kept, not erased: moved to a "removed" folder next to it.
    const bin = join(knowledgeDirOf(w), "..", "knowledge-removed");
    mkdirSync(bin, { recursive: true });
    renameSync(path, join(bin, `${Date.now()}-${name}`));
    return info(id);
  }

  // ---- Canvas: each workplace's boards of cards, and the images placed on them ----------
  const canvasFile = (w) => join(wdataOf(w), "canvas.json");
  const canvasFiles = (w) => join(wdataOf(w), "canvas-files");

  function getCanvas(id) {
    const w = entry(id);
    if (!w) return { error: "That workplace doesn't exist." };
    try { return JSON.parse(readFileSync(canvasFile(w), "utf8")); } catch { return { boards: [] }; }
  }

  function saveCanvas(id, canvas) {
    const w = entry(id);
    if (!w) return { error: "That workplace doesn't exist." };
    const boards = Array.isArray(canvas?.boards) ? canvas.boards.slice(0, 20) : null;
    if (!boards) return { error: "Nothing to save." };
    const text = JSON.stringify({ boards, current: canvas.current ?? null });
    if (text.length > 2_000_000) return { error: "The canvas is too large to save." };
    writeFileSync(canvasFile(w), text);
    return {};
  }

  // An image dropped on the canvas, kept in the workplace's own data folder.
  function addCanvasImage(id, { name, base64 }) {
    const w = entry(id);
    if (!w) return { error: "That workplace doesn't exist." };
    const ext = (String(name ?? "").match(/\.(png|jpe?g|gif|webp|svg)$/i)?.[0] ?? "").toLowerCase();
    if (!ext) return { error: "Use a PNG, JPG, GIF, WebP or SVG image." };
    const bytes = Buffer.from(String(base64 ?? ""), "base64");
    if (!bytes.length || bytes.length > 15 * 1024 * 1024) return { error: "The image must be under 15 MB." };
    mkdirSync(canvasFiles(w), { recursive: true });
    const file = `${Date.now()}-${randomUUID().slice(0, 6)}${ext}`;
    writeFileSync(join(canvasFiles(w), file), bytes);
    return { file };
  }

  function canvasImagePath(id, file) {
    const w = entry(id);
    const name = basename(String(file ?? ""));
    if (!w || !/^[\w.-]+\.(png|jpe?g|gif|webp|svg)$/i.test(name)) return null;
    const path = join(canvasFiles(w), name);
    return existsSync(path) ? path : null;
  }

  for (const w of list) start(w);
  announce();

  return {
    getCanvas,
    saveCanvas,
    addCanvasImage,
    canvasImagePath,
    get: (id) => live.get(id) ?? null,
    all: () => [...live.values()],
    create,
    info,
    saved,
    update,
    providersChanged,
    leadModelChanged,
    permissionsChanged,
    addKnowledge,
    removeKnowledge,
    checkFolder,
    remove,
    cancelGoal,
    announce,
  };
}
