// Team talk tools for workers that run in the Claude harness (Claude and OpenRouter workers).
//
// Every message carries a label (idea, feedback, question, blocker, fyi). Messages go to the whole
// team unless they name one teammate, or "user" for something only the user needs to see.
// A message normally waits until its reader next looks. Two things can deliver it sooner:
//   - the workplace's cross-talk setting can wake the Lead for labels that expect a reply
//   - steering: a sender whose earlier message to a busy teammate is still unread can push it into
//     that teammate's running task (see team.mjs talk()). Codex can receive but not send yet.
import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";

const text = (t) => ({ content: [{ type: "text", text: t }] });
export const TALK_TOOL_NAMES = ["say", "read", "status"].map((n) => `mcp__team__${n}`);
export const LABELS = ["idea", "feedback", "question", "blocker", "fyi"];

// The shape of a message, shared by the workers' "say" and the Lead's "team_say".
export const SAY_SCHEMA = (recipients) => ({
  text: z.string().describe("What you want to say, in plain words."),
  label: z.enum(LABELS).describe("What kind of message: idea, feedback, question, blocker (you're stuck without it) or fyi (no reply needed)."),
  to: z.enum([...recipients, "user"]).optional().describe("One teammate, 'user' for something only the user needs to see, or leave empty for the whole team."),
  steer: z.boolean().optional().describe("Push it into a busy teammate's running task. Only after they left an earlier message from you unread, and only when it matters to what they're doing right now."),
});
export const SAY_HELP =
  "Talk with your team in this workplace. By default everyone sees it; name a teammate for one person, or 'user' when only the user needs it. " +
  "Only send something that adds what isn't said yet. Busy teammates see it when they next look.";

// `who` is this participant's name ("claude", "openrouter"); `talk` is the team's delivery (team.mjs).
export function talkTools(board, who, seen, { onStatus, talk } = {}) {
  return createSdkMcpServer({
    name: "team",
    version: "1.0.0",
    tools: [
      tool("say", SAY_HELP, SAY_SCHEMA(["lead", "claude", "codex", "openrouter"]), async (m) => text(await talk(who, m))),
      tool(
        "status",
        "Show on your card how your task stands: a rough time, who you need (a teammate or the user, or nobody), and what you're waiting on. Call it when you start, and again if that changes.",
        {
          eta: z.string().describe("Rough time, like 'about 10 minutes'."),
          needs: z.string().optional().describe("Who you need: 'the user', a teammate, or leave empty."),
          waiting: z.string().optional().describe("What you're waiting on, or leave empty."),
        },
        async ({ eta, needs, waiting }) => {
          onStatus?.({ eta, needs, waiting });
          return text("Shown on your card.");
        },
      ),
      tool(
        "read",
        "Read new messages from your teammates in this workplace (anything you haven't seen yet).",
        {},
        async () => {
          const msgs = board.talkFor(who, 20, seen.get(who) ?? 0);
          if (!msgs.length) return text("No new messages.");
          seen.set(who, msgs.at(-1).id);
          return text(msgs.map(board.talkLine).join("\n"));
        },
      ),
    ],
  });
}

// New messages for a participant as a short block to put in front of their next instruction.
export function talkDigest(board, who, seen) {
  const msgs = board.talkFor(who, 12, seen.get(who) ?? 0);
  if (!msgs.length) return "";
  seen.set(who, msgs.at(-1).id);
  return `[team talk since you last looked]\n${msgs.map(board.talkLine).join("\n")}\n\n`;
}
