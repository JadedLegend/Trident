// A Claude worker session: one long-lived Claude conversation, fed one message at a time.
// `run(text)` resolves with Claude's final reply for that message.
import { query } from "@anthropic-ai/claude-agent-sdk";

// The environment for a Claude process that should use the user's own Claude sign-in.
// Leftover settings that point Claude somewhere else (another address or key) are left out on purpose.
export function subscriptionEnv() {
  const env = { ...process.env };
  for (const k of ["ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY"]) delete env[k];
  return env;
}

// Tokens one request sent to the model, counting cached parts: the conversation's current size.
export const contextTokens = (u) => (u ? (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.output_tokens ?? 0) : 0);

// `permissions`: { permissionMode, allowDangerouslySkipPermissions } from permissions.mjs; without it every
// unlisted tool goes through canUseTool. `disallowedTools` are refused at every level (checkers' edit tools).
// `tools`: the built-in tools the session has at all ([] means none); left out, it has Claude Code's usual set.
// `hooks`: SDK hooks, such as a PreToolUse check that sees every tool call, even ones that need no approval.
// `maxTurns` caps how many steps one answer may take; `abortController` stops the session from outside.
// `ownPrompt`: use `instructions` as the whole system prompt instead of adding them to Claude Code's own. Claude Code's
// prompt tells the model the working folder and its git status (branch, recent commits); this one tells it nothing.
export function claudeSession({ cwd, instructions, allowedTools, disallowedTools, canUseTool, onToolUse, model, env, mcpServers = {}, effort, onMemory, onRateLimit, permissions = { permissionMode: "default" }, tools, hooks, maxTurns, abortController, ownPrompt = false }) {
  const inbox = [];
  let wake = null;
  let waiting = null; // the run() currently waiting for a reply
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
      settingSources: [], // isolated from the user's global plugins and hooks
      mcpServers,
      strictMcpConfig: true,
      allowedTools,
      ...(disallowedTools && { disallowedTools }),
      ...permissions,
      ...(tools !== undefined && { tools }),
      ...(hooks && { hooks }),
      ...(maxTurns && { maxTurns }),
      ...(abortController && { abortController }),
      systemPrompt: ownPrompt ? instructions : { type: "preset", preset: "claude_code", append: instructions },
      canUseTool,
      ...(model && { model }),
      ...(effort && { effort }),
      env: env ?? subscriptionEnv(),
    },
  });

  (async () => {
    try {
      let context = 0; // tokens the latest request carried: how full the conversation is
      for await (const m of q) {
        if (m.type === "rate_limit_event") onRateLimit?.(m.rate_limit_info);
        if (m.type === "assistant") {
          context = contextTokens(m.message.usage) || context;
          for (const b of m.message.content) if (b.type === "tool_use") onToolUse?.(b.name, b.input);
        } else if (m.type === "result") {
          const windowSize = Math.max(0, ...Object.values(m.modelUsage ?? {}).map((u) => u.contextWindow ?? 0));
          if (windowSize && context) onMemory?.((context / windowSize) * 100);
          const w = waiting;
          waiting = null;
          // An API failure (bad key, no credit) can arrive as a "success" result with is_error set.
          if (m.subtype === "success" && !m.is_error) w?.resolve(m.result ?? "");
          else if (m.subtype === "error_max_turns") w?.reject(new Error("Claude reached its step limit before it finished answering."));
          else w?.reject(new Error(m.is_error ? String(m.result ?? "API error").slice(0, 300) : `Claude stopped: ${m.subtype}`));
        }
      }
      // The stream ended without a result for the message being waited on: say so, instead of waiting forever.
      waiting?.reject(new Error("Claude stopped without answering."));
      waiting = null;
    } catch (err) {
      waiting?.reject(err);
    }
  })();

  return {
    // Add a message to the turn that is running now (it is read at the next step). False when idle.
    steer(text) {
      if (!waiting) return false;
      inbox.push({ text, priority: "next" });
      wake?.();
      return true;
    },
    run(text) {
      return new Promise((resolve, reject) => {
        waiting = { resolve, reject };
        inbox.push(text);
        wake?.();
      });
    },
    // Ending the input stream lets the Claude process exit.
    close() {
      closed = true;
      wake?.();
    },
  };
}
