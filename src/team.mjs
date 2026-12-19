// The team: workers (Claude, Codex, and OpenRouter when a key is set) that take tasks from the Lead.
//
//   assign -> worker edits its own copy -> the OTHER vendor cross-checks it -> Lead accepts or sends it back
//
// Accepting merges the worker's copy into the workspace (M4 adds conflict help and the final report).
import { resolve, sep, join, relative } from "node:path";
import { talkTools, talkDigest, TALK_TOOL_NAMES } from "./talk-tools.mjs";
import { libraryTools, LIBRARY_TOOL_NAMES } from "./library-tools.mjs";
import { atlasTools, ATLAS_TOOL_NAMES } from "./atlas-tools.mjs";
import { claudeSession } from "./claude.mjs";
import { createWorktree, changes, mergeBranch, removeWorktree } from "./git.mjs";
import { claudePermissions, codexPermissions, DEFAULT_LEVEL } from "./permissions.mjs";

export const NAMES = { claude: "Claude", codex: "Codex", openrouter: "OpenRouter" };
const EDIT_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
const READ_TOOLS = ["Read", "Glob", "Grep", "TodoWrite"];

const VERDICT_SCHEMA = {
  type: "object",
  properties: { verdict: { type: "string", enum: ["pass", "fail"] }, notes: { type: "string" } },
  required: ["verdict", "notes"],
  additionalProperties: false,
};

export function startTeam({ workspace, worktreeRoot, emit, gate, board, codex, openrouter: getOpenrouter = () => null, modelOf = () => null, tellLead, getLead = () => null, crosstalkOf = () => "normal", members, library, atlas, scope, party, effortOf = () => null, settings, brief: getBrief = () => "" }) {
  const brief = () => (typeof getBrief === "function" ? getBrief() : String(getBrief ?? "")); // the project's rules and knowledge, read fresh
  const jobs = new Map(); // task num -> { worker, wt, session }
  const seen = new Map(); // participant -> newest team-talk message already shown to them
  const ALL = { claude: "Claude", codex: "Codex", ...(getOpenrouter() && { openrouter: `OpenRouter (${getOpenrouter().model})` }) };
  // A workplace can choose who is on its team; unknown or unavailable names are ignored.
  const WORKERS = Object.fromEntries(Object.entries(ALL).filter(([k]) => !members?.length || members.includes(k)));
  if (!Object.keys(WORKERS).length) WORKERS.claude = ALL.claude; // a team always has at least one worker
  const workers = Object.keys(WORKERS);
  // Checkers, in order of preference: always a different vendor than the worker, Claude as the last resort.
  const unavailable = (w) => (w === "codex" ? codex.unavailableReason() : null);
  const checkersFor = (w) => [...workers.filter((x) => x !== w && x !== "claude" && !unavailable(x)), ...(w !== "claude" ? ["claude"] : [])];

  // How much agents ask before acting (Settings), read when each task or check starts.
  const permissionLevel = () => settings?.get().permissions ?? DEFAULT_LEVEL;
  const status = (agent, state, task) => emit({ type: "status", agent, state, task });
  const activity = (agent, toolName, summary) => emit({ type: "tool", agent, toolName, summary });

  // ---- Automatic team notes --------------------------------------------------
  // When a worker changes a file, its teammates hear about it. When two workers change the same
  // file in their separate copies, everyone gets a warning early, instead of a clash at merge time.
  const noted = new Set(); // "worker|file" already announced
  const warned = new Set(); // "file|a|b" already warned
  const editors = new Map(); // file -> Set of workers who changed it in the current goal
  function onEdit(worker, dir, path) {
    if (!path) return;
    const file = relative(dir, resolve(dir, path)).split(sep).join("/");
    if (file.startsWith("..")) return;
    if (!noted.has(`${worker}|${file}`)) {
      noted.add(`${worker}|${file}`);
      board.say(worker, "", `changed ${file}`, "auto");
    }
    const who = editors.get(file) ?? new Set();
    who.add(worker);
    editors.set(file, who);
    const active = new Set([...jobs.values()].map((j) => j.worker));
    for (const o of [...who].filter((w) => w !== worker && active.has(w))) {
      const key = `${file}|${[o, worker].sort().join("|")}`;
      if (warned.has(key)) continue;
      warned.add(key);
      board.say("trident", "", `${NAMES[o]} and ${NAMES[worker]} both changed ${file} in their own copies. Agree on it before either is merged.`, "warning");
    }
  }

  // ---- Claude --------------------------------------------------------------
  function claudeWorker(dir, { readOnly, agent = "claude", provider }) {
    const inside = (p) => p && (resolve(dir, p) + sep).toLowerCase().startsWith((resolve(dir) + sep).toLowerCase());
    const teammates = ["lead", ...workers.filter((w) => w !== agent)].join(", ");
    return claudeSession({
      cwd: dir,
      instructions:
        `You are a ${readOnly ? "checker" : "worker"} on Trident, the user's multi-agent team. Your folder is ${dir}.\n` +
        `Your teammates in this workplace: ${teammates}. You can talk with them whenever it helps, with the team tools: say (send) and read (see new messages).\n` +
        (readOnly ? "" : `When you start, call the team tool status once (rough time, who you need, what you're waiting on), and again if that changes.\n`) +
        `The shared Library (library tools: list, read, write) holds skills and notes; use it whenever it helps.\n` +
        (atlas ? `This project's Atlas (atlas tools: list, read, write) holds what was decided and learned before; check it when it matters.\n` : "") +
        `\n${library?.guide() ?? ""}`,
      permissions: claudePermissions(permissionLevel(), { readOnly }),
      ...(readOnly && { disallowedTools: [...EDIT_TOOLS] }), // checkers can't use edit tools at any level
      allowedTools: [...READ_TOOLS, ...TALK_TOOL_NAMES, ...(library ? LIBRARY_TOOL_NAMES : []), ...(atlas ? ATLAS_TOOL_NAMES : [])],
      ...(agent === "claude" && effortOf(agent) && { effort: effortOf(agent) }), // OpenRouter models don't all take an effort level
      onMemory: (used) => party?.memory(scope, agent, used),
      onRateLimit: agent === "claude" ? (i) => party?.claudeRateEvent(i) : undefined,
      mcpServers: { team: talkTools(board, agent, seen, { onStatus: (r) => party?.report(scope, agent, r), talk }), ...(library && { library: libraryTools(library, agent) }), ...(atlas && { atlas: atlasTools(atlas, scope, agent) }) },
      ...(agent === "claude" && modelOf("claude") && { model: modelOf("claude") }), // picked in Settings, from the next task
      ...(provider && { model: provider.model, env: provider.env }),
      onToolUse: (name, input) => {
        if (name.startsWith("mcp__team__") || name === "mcp__library__list" || name === "mcp__library__read" || name === "mcp__atlas__list" || name === "mcp__atlas__read") return;
        activity(agent, name, input.command ?? input.file_path ?? input.pattern ?? "");
        if (!readOnly && EDIT_TOOLS.has(name)) onEdit(agent, dir, input.file_path ?? input.notebook_path);
      },
      async canUseTool(toolName, input, { signal }) {
        // Workers may edit freely inside their own copy; checkers never edit.
        if (EDIT_TOOLS.has(toolName)) {
          if (readOnly) return { behavior: "deny", message: "You are checking, not editing. Report problems instead." };
          if (inside(input.file_path ?? input.notebook_path)) return { behavior: "allow", updatedInput: input };
        }
        return gate.request({ agent, toolName, input, signal });
      },
    });
  }

  // ---- Codex ---------------------------------------------------------------
  async function codexWorker(dir, { readOnly }) {
    const files = new Map(); // fileChange item id -> paths, for approval prompts
    const t = await codex.thread({
      cwd: dir,
      ...codexPermissions(permissionLevel(), { readOnly }),
      effort: effortOf("codex") ?? "medium",
      model: modelOf("codex") || undefined,
      onUsage: (used) => party?.memory(scope, "codex", used),
      onItem(item) {
        if (item.type === "commandExecution") activity("codex", "Command", item.command);
        if (item.type === "fileChange") {
          files.set(item.id, item.changes.map((c) => c.path));
          activity("codex", "Edit", item.changes.map((c) => c.path).join(", "));
          if (!readOnly) for (const c of item.changes) onEdit("codex", dir, c.path);
        }
      },
      async onRequest(method, p) {
        if (method === "item/commandExecution/requestApproval") {
          const r = await gate.request({ agent: "codex", toolName: "Command", input: { command: p.command ?? "", cwd: p.cwd, reason: p.reason } });
          return { decision: r.behavior === "allow" ? "accept" : "decline" };
        }
        if (method === "item/fileChange/requestApproval") {
          if (readOnly) return { decision: "decline" };
          const r = await gate.request({ agent: "codex", toolName: "Edit", input: { file_path: (files.get(p.itemId) ?? []).join(", ") || p.grantRoot || dir, reason: p.reason } });
          return { decision: r.behavior === "allow" ? "accept" : "decline" };
        }
        if (method === "item/permissions/requestApproval") return { permissions: {}, scope: "turn" };
        return { decision: "decline" };
      },
    });
    return {
      steer: (text) => t.steer(text),
      run: (text) => t.run(text),
      check: (text) => t.run(text, { outputSchema: VERDICT_SCHEMA }),
      close: t.close,
    };
  }

  function open(worker, dir, opts) {
    if (worker === "codex") return codexWorker(dir, opts);
    if (worker !== "openrouter") return claudeWorker(dir, opts);
    // Read now, so a model picked in Settings applies from this task. Without a key it must not quietly run on Claude.
    const provider = getOpenrouter();
    if (!provider) throw new Error("OpenRouter has no key now. Add one in Settings, or give this task to someone else.");
    return claudeWorker(dir, { ...opts, agent: "openrouter", provider });
  }

  // ---- Prompts ---------------------------------------------------------------
  // Codex has no team tools yet, so it hears team talk at the start of each instruction instead.
  const withTalk = (worker, text) =>
    talkDigest(board, worker, seen) + text +
    (worker === "codex" ? "\n\n(You can't send team messages yet. Put anything your teammates should know in your summary.)" : "");

  function workPrompt({ goal, task }, dir) {
    return [
      `Your task (#${task.num}): ${task.title}`,
      task.detail && `Details: ${task.detail}`,
      `It is part of the goal "${goal.title}", which is done when: ${goal.done_when}`,
      `Work only inside ${dir}. It is your own copy of the project; other workers have their own.`,
      `Make the change, check that it works, then finish with a plain 2-4 sentence summary of what you changed and how you checked it. Do not commit; Trident does that.`,
    ].filter(Boolean).join("\n") + brief();
  }

  function checkPrompt({ goal, task }, dir, summary, diff) {
    const b = brief();
    const shown = diff.length > 60000 ? diff.slice(0, 60000) + "\n[diff cut short]" : diff;
    return [
      `You are cross-checking another agent's work. Do not change any files.`,
      `Task (#${task.num}): ${task.title}`,
      task.detail && `Details: ${task.detail}`,
      `Goal: ${goal.title}. Done when: ${goal.done_when}`,
      `The worker says: ${summary || "(no summary)"}`,
      `The changes (git diff):\n\`\`\`diff\n${shown || "(no file changes)"}\n\`\`\``,
      `The changed project is in ${dir}. Read files there, and run checks if useful. Judge only this task: is it done correctly and completely, with nothing broken? Small style preferences are not failures.`,
      b && `Check it also follows the project's rules.${b}`,
      `Answer with JSON only: {"verdict": "pass" or "fail", "notes": "one to three plain sentences"}.`,
    ].filter(Boolean).join("\n\n");
  }

  function parseVerdict(text) {
    const m = String(text).match(/\{[\s\S]*\}/);
    try {
      const v = JSON.parse(m?.[0] ?? text);
      if (v.verdict === "pass" || v.verdict === "fail") return { verdict: v.verdict, notes: String(v.notes ?? "") };
    } catch {}
    return { verdict: "fail", notes: `The checker's answer could not be read: ${String(text).slice(0, 200)}` };
  }

  const oneLine = (s, n = 160) => { const t = String(s).replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n - 1) + "…" : t; };

  async function crossCheck(checker, ctx, dir, summary, diff) {
    status(checker, "checking", ctx.task.num);
    let reviewer;
    try {
      reviewer = await open(checker, dir, { readOnly: true });
    } catch (err) {
      status(checker, runningJob(checker) ? "working" : "idle"); // it never started checking
      throw err;
    }
    try {
      const prompt = checkPrompt(ctx, dir, summary, diff);
      return parseVerdict(checker === "codex" ? await reviewer.check(prompt) : await reviewer.run(prompt));
    } finally {
      reviewer.close();
      // A checker may also have its own task running: show that again, not "free".
      const own = runningJob(checker);
      status(checker, own ? "working" : "idle", own?.[0]);
    }
  }

  // ---- Talking: labels, who sees what, waking the Lead, steering -----------------
  // Which labels expect a reply, and how many agent messages may pass between two of the user's,
  // for each cross-talk setting. Past the cap, agents are asked to bring it to the user instead.
  const REPLY = { quiet: ["blocker", "question"], normal: ["blocker", "question", "feedback"], lively: ["blocker", "question", "feedback", "idea"] };
  const CAP = { quiet: 6, normal: 12, lively: 24 };
  const STEER_GAP = 10 * 60 * 1000;
  let sinceUser = 0; // agent messages since the user last wrote
  let capNoted = false;
  const steeredAt = new Map(); // "from|to" -> time of the last steer
  const who = (a) => (a === "lead" ? "the Lead" : WORKERS[a] ?? a);
  const Who = (a) => who(a)[0].toUpperCase() + who(a).slice(1); // at the start of a sentence
  // The running task of a worker, when a message can be steered into it right now.
  const runningJob = (agent) => [...jobs.entries()].find(([, j]) => j.worker === agent && j.running);

  async function talk(from, { text, label, to, steer }) {
    if (to === from) return "That's you. Pick a teammate, 'user', or leave 'to' empty for the whole team.";
    const level = REPLY[crosstalkOf()] ? crosstalkOf() : "normal";
    if (to && to !== "user" && to !== "lead" && !WORKERS[to]) return `${to} isn't on this team. Use one of: lead, ${workers.join(", ")}.`;
    if (to !== "user" && sinceUser >= CAP[level]) {
      if (!capNoted) {
        capNoted = true;
        emit({ type: "message", agent: "team", text: `The team has sent ${sinceUser} messages to each other since your last message (cross-talk: ${level}). They'll bring anything else to you. Write here, or raise cross-talk, to let them talk more.` });
      }
      return `Not sent: the team has already talked ${sinceUser} times since the user last spoke. Bring what matters to the user (to: "user"), or carry on with your task.`;
    }
    // Was an earlier message from this sender to the same teammate still unread? (Steering needs one.)
    const unreadBefore = to && to !== "user" ? board.unreadFrom(from, to, seen.get(to) ?? 0).length : 0;
    const msg = board.say(from, to, text, "note", label);
    if (!msg) return "Nothing to send.";
    if (to === "user") return "Sent to the user only. Your teammates don't see it.";
    sinceUser++;
    const wantsReply = REPLY[level].includes(label);

    // The Lead is always running: wake it for a message that expects a reply, when it's free.
    const lead = getLead();
    if ((!to || to === "lead") && from !== "lead" && wantsReply && lead && !lead.busy) {
      tellLead(`[team talk] ${who(from)} sent a ${label} (see Recent team talk). Answer with team_say if you can add something; otherwise carry on.`);
      return to ? "Sent. The Lead was free and will answer." : "Sent to the whole team. The Lead was free and will answer.";
    }
    if (!to) return "Sent to the whole team. Each teammate sees it when they next look.";

    // One teammate: are they in the middle of something right now?
    const job = to === "lead" ? null : runningJob(to);
    const busyNow = to === "lead" ? !!lead?.busy : !!job;
    const doing = to === "lead" ? "working" : job ? `busy on task ${job[0]}` : "";
    if (!busyNow) return `Sent. ${Who(to)} isn't working on anything right now, so they'll see it when they next start.`;
    if (!steer) return `Sent. ${Who(to)} is ${doing}; they'll see it when they next look. If it matters to what they're doing right now, send it again with steer: true.`;
    if (!unreadBefore) return `Sent normally, not steered: steering needs an earlier message from you that ${who(to)} hasn't read yet. This one counts, so you can steer next time if it still matters.`;
    if (!REPLY[level].includes(label) || label === "idea" && level !== "lively") return `Sent normally, not steered: at this cross-talk setting (${level}) only ${REPLY[level].join(", ")} can be steered.`;
    const pair = `${from}|${to}`;
    if (Date.now() - (steeredAt.get(pair) ?? 0) < STEER_GAP) return `Sent normally: you already steered ${who(to)} in the last 10 minutes.`;
    const note = `[steered in by ${Who(from)}, ${label}] ${text}\nTake this into account in what you're doing now, then carry on.`;
    const ok = to === "lead" ? lead.steer(note) : await job[1].session.steer?.(note);
    if (!ok) return `Sent normally: ${who(to)} finished before it could be steered in.`;
    steeredAt.set(pair, Date.now());
    if (to !== "lead") seen.set(to, Math.max(seen.get(to) ?? 0, msg.id)); // already read, by being steered in
    board.say("trident", "", `${Who(from)} steered a ${label} into ${who(to)}'s running work.`, "auto");
    return `Steered into ${who(to)}'s running work.`;
  }

  // ---- One round: work, then cross-check, then report to the Lead ------------
  async function round(num, message) {
    const job = jobs.get(num);
    const { worker, wt } = job;
    // True once the job was stopped or replaced (goal cancelled, new plan, task re-assigned).
    // Task numbers restart at 1 in every plan, so a stale job must never touch the board again.
    const stale = () => jobs.get(num) !== job;
    try {
      status(worker, "working", num);
      job.running = true; // a teammate can steer a message in only while this is true
      const summary = await job.session.run(withTalk(worker, message)).finally(() => { job.running = false; });
      if (stale()) return; // cancelled while it was working
      status(worker, "idle");
      const { stat, diff } = changes(wt.dir, wt.base);

      const ctx = board.task(num);
      board.updateTask(num, { status: "review", note: oneLine(summary), check_verdict: "", check_note: "" });
      // Try each other vendor in turn; one that is unavailable (for example, out of usage) is skipped and named.
      let checker, v;
      const skipped = [];
      for (const c of checkersFor(worker)) {
        checker = c;
        board.updateTask(num, { check_by: c });
        try {
          v = await crossCheck(c, ctx, wt.dir, summary, diff);
          break;
        } catch (err) {
          skipped.push(`${NAMES[c]} could not check it: ${oneLine(err.message, 100)}`);
        }
      }
      if (stale()) return; // cancelled while it was being checked
      if (!v) v = { verdict: "fail", notes: "No other worker was able to check this." };
      if (skipped.length) v.notes = `(${skipped.join("; ")}) ${v.notes}`;
      board.updateTask(num, { check_verdict: v.verdict, check_note: oneLine(v.notes, 300) });

      emit({ type: "message", agent: "team", text: `${WORKERS[worker]} finished task ${num}. ${WORKERS[checker]} checked it: ${v.verdict === "pass" ? "looks right" : "found a problem"}. ${v.notes}` });
      tellLead(
        `[team] Task ${num} "${ctx.task.title}" has a candidate from ${WORKERS[worker]}.\n` +
          `${WORKERS[worker]}'s summary: ${summary}\n` +
          `Files changed:\n${stat || "(none)"}\n` +
          `Cross-check by ${WORKERS[checker]}: ${v.verdict.toUpperCase()} — ${v.notes}\n` +
          `Decide now: accept_task to merge it, or reject_task with exactly what to fix.`,
      );
    } catch (err) {
      status(worker, "idle");
      if (stale()) return; // stopping a session makes it throw; that is not a task failure
      board.updateTask(num, { status: "blocked", note: oneLine(`Stopped: ${err.message}`) });
      tellLead(`[team] Task ${num} stopped with an error: ${err.message}. You can assign it again.`);
    }
  }

  // ---- How many work at once --------------------------------------------------
  // The user picks the number in Settings. Extra rounds wait in line and start by themselves.
  let running = 0;
  const queue = []; // [num, message]
  const limit = () => settings?.get().maxAgents ?? 3;
  function startRound(num, message) {
    if (running >= limit()) {
      queue.push([num, message]);
      board.updateTask(num, { note: `Waiting for a free spot (${limit()} at once).` });
      return false;
    }
    running++;
    round(num, message).finally(() => {
      running--;
      while (queue.length && running < limit()) {
        const [n, m] = queue.shift();
        if (jobs.has(n)) startRound(n, m);
      }
    });
    return true;
  }

  // ---- What the Lead can do --------------------------------------------------
  return {
    workers,
    names: WORKERS,
    talk,
    // The user wrote: the team may talk again up to the cross-talk cap.
    userSpoke() {
      sinceUser = 0;
      capNoted = false;
    },
    async assign(num, worker, instructions) {
      if (!WORKERS[worker]) return `Unknown worker "${worker}". Use one of: ${workers.join(", ")}.`;
      if (unavailable(worker)) return `${unavailable(worker)} Give this task to another worker, or ask the user whether to wait.`;
      const ctx = board.task(num);
      if (!ctx || ctx.goal.status !== "active") return "There is no approved plan with that task.";
      if (ctx.task.status === "done") return `Task ${num} is already done.`;
      if (jobs.has(num) && ctx.task.status !== "blocked") return `Task ${num} is already with ${WORKERS[jobs.get(num).worker]}.`;
      const waiting = ctx.task.depends_on.filter((d) => ctx.tasks.find((t) => t.num === d)?.status !== "done");
      if (waiting.length) return `Task ${num} has to wait for task ${waiting.join(", ")} to be done first.`;

      let wt;
      try {
        wt = createWorktree(workspace, worktreeRoot, `g${ctx.goal.id}-t${num}`);
      } catch (err) {
        return `Task ${num} could not be started: ${oneLine(err.message, 200)} Tell the user.`;
      }
      jobs.get(num)?.session.close();
      board.updateTask(num, { status: "working", owner: worker, branch: wt.branch, worktree: wt.dir, base: wt.base, note: "", check_by: "", check_verdict: "", check_note: "" });
      let session;
      try {
        session = await open(worker, wt.dir, { readOnly: false });
      } catch (err) {
        board.updateTask(num, { status: "blocked", note: oneLine(err.message) });
        return `Task ${num} could not be started: ${oneLine(err.message, 200)}`;
      }
      jobs.set(num, { worker, wt, session });
      const clashes = wt.conflicts?.length
        ? `\n\nThis is your earlier copy of the task, now updated with work accepted since. These files clashed and still contain <<<<<<< / ======= / >>>>>>> markers: ${wt.conflicts.join(", ")}. Combine both sides so nothing accepted is lost, and remove every marker.`
        : "";
      const prompt = workPrompt(board.task(num), wt.dir) + clashes + (instructions ? `\n\nFrom the Lead: ${instructions}` : "");
      // Runs in the background; the Lead hears back with a [team] message.
      if (!startRound(num, prompt)) return `Task ${num} is with ${worker}, waiting in line: ${limit()} workers are already busy. It starts by itself when one finishes. End your turn now.`;
      return null;
    },

    reject(num, feedback) {
      const job = jobs.get(num);
      const ctx = board.task(num);
      if (!job || ctx?.task.status !== "review") return `Task ${num} is not waiting for review.`;
      board.updateTask(num, { status: "working", check_verdict: "", check_note: "" });
      emit({ type: "message", agent: "team", text: `Sent task ${num} back to ${WORKERS[job.worker]}: ${feedback}` });
      startRound(num, `Your work on task ${num} was not accepted yet. Fix this, then finish with a new summary:\n${feedback}`);
      return null;
    },

    accept(num, note) {
      const ctx = board.task(num);
      if (ctx?.task.status !== "review" || !ctx.task.branch) return `Task ${num} is not waiting for review.`;
      const err = mergeBranch(workspace, ctx.task.branch, `Task ${num}: ${ctx.task.title}`);
      if (err) {
        board.updateTask(num, { status: "blocked", note: oneLine(err) });
        return err;
      }
      jobs.get(num)?.session.close();
      jobs.delete(num);
      removeWorktree(workspace, ctx.task.worktree);
      board.updateTask(num, { status: "done", note: oneLine(note || ctx.task.note) });
      emit({ type: "message", agent: "team", text: `Task ${num} accepted and added to your workspace.` });
      return null;
    },

    // Stop every worker in this workplace (the goal was cancelled or the workplace removed).
    // Their copies stay on disk; nothing is merged.
    stopAll() {
      for (const [num, j] of jobs) {
        j.session.close();
        status(j.worker, "idle");
        jobs.delete(num);
      }
      queue.length = 0;
      noted.clear();
      warned.clear();
      editors.clear();
    },
  };
}

export const worktreeRootFor = (dataDir) => join(dataDir, "worktrees");
