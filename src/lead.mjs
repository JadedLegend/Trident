// The lead agent: one long-lived Claude session fed by a message queue.
// Every risky tool call goes through the approval gate before it runs.
import { query } from "@anthropic-ai/claude-agent-sdk";
import { boardTools, BOARD_TOOL_NAMES } from "./board-tools.mjs";
import { libraryTools, LIBRARY_TOOL_NAMES } from "./library-tools.mjs";
import { atlasTools, ATLAS_TOOL_NAMES } from "./atlas-tools.mjs";
import { subscriptionEnv, contextTokens } from "./claude.mjs";
import { claudePermissions } from "./permissions.mjs";

const LEAD_PROMPT = (cwd, team, guide) => `You are the Lead in Trident, the user's personal multi-agent workspace. You own the user's goal.
The user is not a programmer: be concise and plain-spoken, no jargon.

How you work:
- Questions, and changes to a single file: just answer or do them yourself.
- Anything that creates or changes more than one file, or needs more than one step: FIRST call propose_plan (goal, one checkable "Done when" statement, and short tasks, each with an owner), then END YOUR TURN and wait. Do not start the work until the user approves. If they ask for changes, call propose_plan again with the revised plan.

Your team:
- Workers: ${team.workers.map((w) => `'${w}' (${team.names[w]})`).join(", ")}. Give tasks that change files to them with assign_task; mix them when there are several tasks. Keep 'lead' tasks for quick checks you do yourself (track those with update_task).
- Each worker edits its own copy of the project. When one finishes, a worker from a DIFFERENT vendor cross-checks it, and you receive a [team] message with the summary, the files changed and the verdict.
- On a [team] message, decide right away: accept_task (merges it into the workspace) when the cross-check passes and the result fits the goal; otherwise reject_task with specific feedback. A failed cross-check usually means reject, unless you can see the checker is wrong; say why.
- Assign independent tasks together. A task whose depends_on tasks are not done yet cannot be assigned. After assigning, end your turn; never wait, sleep or poll.
- When every task is done, check the "Done when" statement for real in your working folder (run it, open it, test it), then call finish_goal with how you checked, and tell the user the result in two or three sentences.
Status: when something will take a while, or you need the user or are waiting on someone, call set_status (rough time, who you need, what you're waiting on).
Team talk: your workers can message each other and you while they work. Recent talk appears in your [state] block, and you can reply with team_say.

Comparing models:
- When the user wants several models' views on a question (compare, "ask GPT and Gemini", a second opinion, side by side), call ask_several. The answers appear side by side on the user's screen; then reply with a short summary: where they agree, where they differ, and which answer you would trust and why. Do not repeat the answers in full.
- ask_several answers questions only; it does not change files. Use OpenRouter names like "openai/gpt-6.2-sol" exactly as the user gives them, plus "claude" (local) and "codex" (local).
- Every message starts with a [state] block showing the board. Trust it; it is current.
The Library: a shared shelf of skills and notes for every workplace (library tools: list, read, write). Your changes become drafts the user saves.
The Atlas: this project's memory of decisions, requirements, problems and insights (atlas tools). Check it before planning. When the user decides something or the team learns something worth keeping, write a short page; the user reviews it.
Your working folder is ${cwd}.

${guide}`;

// Tools that only read are allowed without asking.
const READ_ONLY_TOOLS = ["Read", "Glob", "Grep", "WebSearch", "WebFetch", "TodoWrite"];

export function startLead({ cwd, emit, gate, board, team, askSeveral, library, atlas, scope, party, effort, model, permissions = "ask", brief: getBrief = () => "" }) {
  const brief = () => (typeof getBrief === "function" ? getBrief() : String(getBrief ?? ""));
  let toldBrief = brief(); // what the Lead was last told about the project's rules and knowledge
  const inbox = [];
  let wake = null;
  let closed = false;

  async function* messages() {
    while (!closed) {
      while (inbox.length) {
        const item = inbox.shift();
        yield { type: "user", message: { role: "user", content: typeof item === "string" ? item : item.text }, parent_tool_use_id: null, ...(item.priority && { priority: item.priority }) };
      }
      await new Promise((r) => (wake = r));
    }
  }

  const q = query({
    prompt: messages(),
    options: {
      cwd,
      env: subscriptionEnv(),
      // Keep Trident isolated from the user's global Claude Code plugins and hooks (they cost ~100s per start).
      settingSources: [],
      mcpServers: {
        board: boardTools(board, team, askSeveral, (goal, tasks, evidence) => atlas?.recordGoal(scope, goal, tasks, evidence), (r) => party?.report(scope, "lead", r)),
        ...(library && { library: libraryTools(library, "lead") }),
        ...(atlas && { atlas: atlasTools(atlas, scope, "lead") }),
      },
      strictMcpConfig: true,
      // Board tools only change Trident's own board, so they never need approval.
      allowedTools: [...READ_ONLY_TOOLS, ...BOARD_TOOL_NAMES, ...(library ? LIBRARY_TOOL_NAMES : []), ...(atlas ? ATLAS_TOOL_NAMES : [])],
      includePartialMessages: true,
      ...claudePermissions(permissions), // how much the Lead asks (Settings); changed live with setPermissions
      ...(effort && { effort }),
      ...(model && { model }),
      systemPrompt: { type: "preset", preset: "claude_code", append: LEAD_PROMPT(cwd, team, library?.guide() ?? "") + toldBrief },
      canUseTool: async (toolName, input, { signal }) => gate.request({ agent: "lead", toolName, input, signal }),
    },
  });

  let busy = false;
  (async () => {
    try {
      for await (const m of q) handle(m);
    } catch (err) {
      emit({ type: "error", agent: "lead", text: String(err?.message ?? err) });
    }
    emit({ type: "status", agent: "lead", state: "stopped" });
  })();

  let context = 0; // tokens the latest request carried
  let usageAsked = 0;
  async function askUsage() {
    // The plan limits, at most every five minutes (experimental in the SDK, so failures are ignored).
    if (!party || Date.now() - usageAsked < 5 * 60 * 1000) return;
    usageAsked = Date.now();
    try { party.claudeUsage(await q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true })); } catch {}
  }

  function handle(m) {
    if (m.type === "rate_limit_event") party?.claudeRateEvent(m.rate_limit_info);
    if (m.type === "assistant") context = contextTokens(m.message.usage) || context;
    if (m.type === "system" && m.subtype === "init") {
      // init arrives while the first message is being handled, so keep the working state.
      emit({ type: "status", agent: "lead", state: busy ? "working" : "idle", model: m.model });
    } else if (m.type === "stream_event") {
      const ev = m.event;
      if (ev.type === "content_block_delta" && ev.delta?.type === "text_delta") {
        emit({ type: "delta", agent: "lead", text: ev.delta.text });
      }
    } else if (m.type === "assistant") {
      for (const block of m.message.content) {
        if (block.type === "text" && block.text) emit({ type: "message", agent: "lead", text: block.text });
        // Board tool calls show up on the board itself, not in Activity.
        if (block.type === "tool_use" && !block.name.startsWith("mcp__board__") && !["ToolSearch", "mcp__library__list", "mcp__library__read", "mcp__atlas__list", "mcp__atlas__read"].includes(block.name)) emit({ type: "tool", agent: "lead", toolName: block.name, summary: summarize(block.name, block.input) });
      }
    } else if (m.type === "result") {
      busy = false;
      const windowSize = Math.max(0, ...Object.values(m.modelUsage ?? {}).map((u) => u.contextWindow ?? 0));
      if (windowSize && context) party?.memory(scope, "lead", (context / windowSize) * 100);
      party?.clearReport(scope, "lead");
      askUsage();
      emit({ type: "status", agent: "lead", state: "idle", ok: m.subtype === "success", ms: m.duration_ms });
    }
  }

  return {
    send(text) {
      // When the user changed the project's rules or knowledge on the overview, say so once.
      const now = brief();
      const changed = now !== toldBrief ? `[project setup changed: this replaces what you were told before]${now || "\n\nAbout this project: no rules or knowledge files now."}\n\n` : "";
      toldBrief = now;
      inbox.push(`${changed}${board.stateBlock()}\n\n${text}`);
      busy = true;
      emit({ type: "status", agent: "lead", state: "working" });
      wake?.();
    },
    interrupt: () => q.interrupt(),
    // A teammate's message into the turn that is running now. False when the Lead is idle.
    steer(text) {
      if (!busy) return false;
      inbox.push({ text, priority: "next" });
      wake?.();
      return true;
    },
    // Change how hard the Lead thinks, from its next turn.
    setEffort: (level) => q.applyFlagSettings({ effortLevel: level }).catch(() => {}),
    // How much the Lead asks before acting (ask, auto, off), from its next tool call.
    // If the switch fails, the screen says so: the Lead keeps its old level.
    setPermissions: (level) => q.setPermissionMode(claudePermissions(level).permissionMode).catch((err) =>
      emit({ type: "error", agent: "lead", text: `The Lead couldn't switch to "${level}" and keeps asking as before (${String(err?.message ?? err).slice(0, 120)}). Try again, or restart Trident.` })),
    // Change the Lead's model (empty: the default), from its next turn.
    setModel: (m) => q.setModel(m || undefined).catch(() => {}),
    // Ending the input stream lets the Lead's Claude process exit (used when a workplace is removed).
    close() {
      closed = true;
      wake?.();
    },
    get busy() {
      return busy;
    },
  };
}

// One short line describing a tool call, for the activity view.
export function summarize(toolName, input = {}) {
  if (input.command) return String(input.command).slice(0, 200);
  if (input.file_path) return input.file_path;
  if (input.pattern) return input.pattern;
  if (input.url) return input.url;
  return JSON.stringify(input).slice(0, 200);
}
