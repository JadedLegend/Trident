// Atlas tools for agents in the Claude harness (the Lead, Claude and OpenRouter workers).
// An agent sees its own workplace's Atlas and the Global one. What it writes waits in Review for the user.
import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { KINDS } from "./atlas.mjs";

const text = (t) => ({ content: [{ type: "text", text: t }] });
export const ATLAS_TOOL_NAMES = ["list", "read", "write"].map((n) => `mcp__atlas__${n}`);

export function atlasTools(atlas, scope, who) {
  return createSdkMcpServer({
    name: "atlas",
    version: "1.0.0",
    tools: [
      tool("list", "List this project's Atlas pages (and the Global ones): what was decided, required, learned and done before.", {}, async () =>
        text(atlas.list([scope, "global"]) || "The Atlas is empty so far.")),
      tool(
        "read",
        "Read one Atlas page by its key, like global/decisions/keep-it-simple.",
        { key: z.string() },
        async ({ key }) => {
          const r = atlas.read(key);
          if (r.error) return text(r.error);
          return text([r.text ?? "(Only a version waiting for review exists so far.)", r.pending && `\n--- waiting for review ---\n${r.pending}`].filter(Boolean).join("\n"));
        },
      ),
      tool(
        "write",
        "Add or change a short Atlas page: a decision the user made, a requirement, a problem and its fix, or an insight worth keeping. " +
          "Write the whole page. Same title means the same page. It waits for the user to accept it.",
        {
          kind: z.enum(KINDS.filter((k) => k !== "sessions")),
          title: z.string().describe("A short title, like 'Keep the site in plain HTML'."),
          text: z.string().describe("The page, in Markdown. Short and dense."),
          global: z.boolean().optional().describe("True if it applies to every project, not just this one."),
          why: z.string().describe("One short sentence for the user: why this is worth keeping."),
        },
        async ({ kind, title, text: t, global, why }) => {
          const r = atlas.propose({ scope: global ? "global" : scope, kind, title, text: t, by: who, why });
          return text(r.error ?? `Waiting for the user's review as ${r.key}.`);
        },
      ),
    ],
  });
}
