// Run with: node --test test/promptmarry.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { openPromptMarry, parseChainSteps, parseExplain, improvePromptParts, PONYTAIL_REVIEW, PROMPT_MARRY_CODEX } from "../src/promptmarry.mjs";

test("chain steps split on the PromptMarry headers", () => {
  const steps = parseChainSteps("=== STEP 1: Look ===\nRead the file.\n\n=== STEP 2: Change ===\nEdit one line.\n");
  assert.equal(steps.length, 2);
  assert.equal(steps[0].title, "Look");
  assert.match(steps[1].prompt, /Edit one line/);
});

test("a chain step with an empty title still keeps its text", () => {
  const steps = parseChainSteps("=== STEP 1: ===\nKeep this line.\n=== STEP 2: Next ===\nThen this.\n");
  assert.equal(steps.length, 2);
  assert.equal(steps[0].title, "");
  assert.match(steps[0].prompt, /Keep this line/);
  assert.equal(steps[1].title, "Next");
});

test("plain-English answers need the three fields", () => {
  assert.deepEqual(parseExplain('{"meaning":"It worked.","options":"Wait.","reply":"Please check again."}').meaning, "It worked.");
  assert.throws(() => parseExplain('{"meaning":"only this"}'));
  assert.equal(parseExplain('```json\n{"meaning":"A","options":"B","reply":"C"}\n```').reply, "C");
});

test("improve asks the chosen engine and keeps an empty draft from being sent", async () => {
  const calls = [];
  const marry = openPromptMarry({
    ask: async (engine, system, user) => {
      calls.push({ engine, system, user });
      return "Please list the files, then stop.";
    },
  });
  assert.equal((await marry.improve({ rough: "  " })).error, "Write what you want help with first.");
  assert.equal(calls.length, 0);
  const out = await marry.improve({ rough: "list files", engine: "codex", style: "natural", technique: "auto", ponytail: "off" });
  assert.equal(out.improved, "Please list the files, then stop.");
  assert.equal(calls[0].engine, "codex");
  assert.match(calls[0].user, /list files/);
  assert.match(calls[0].system, /plain sentences/);
});

test("prompt chaining returns the steps the model wrote", async () => {
  const marry = openPromptMarry({
    ask: async () => "=== STEP 1: Read ===\nOpen README.\n=== STEP 2: Say ===\nSummarize it.",
  });
  const out = await marry.improve({ rough: "summarize readme", technique: "prompt_chaining" });
  assert.equal(out.chain.length, 2);
  assert.equal(out.chain[1].title, "Say");
});

test("explain returns the three plain parts", async () => {
  const marry = openPromptMarry({
    ask: async () => JSON.stringify({ meaning: "The bill is $5.", options: "Ask for the receipt.", reply: "Please send the receipt." }),
  });
  const out = await marry.explain({ reply: "Total due: 5 USD", engine: "claude" });
  assert.equal(out.meaning, "The bill is $5.");
  assert.equal(out.reply, "Please send the receipt.");
});

test("council asks each chosen model and can skip the wrap-up", async () => {
  const seen = [];
  const marry = openPromptMarry({
    ask: async (engine, system, user) => {
      seen.push(engine);
      return `${engine} says ${user.includes("ship it") ? "yes" : "no"}`;
    },
  });
  const out = await marry.council({ idea: "ship it", engines: ["claude", "codex"], mode: "standard", synthesize: false });
  assert.deepEqual(seen.sort(), ["claude", "codex"]);
  assert.equal(out.responses.length, 2);
  assert.equal(out.synthesis, null);
  assert.equal((await marry.council({ idea: "x", engines: [] })).error, "Pick at least one model.");
  const one = await marry.council({ idea: "ship it", engines: "codex", mode: "standard", synthesize: false });
  assert.equal(one.responses.length, 1);
  assert.equal(one.responses[0].engine, "codex");
});

test("PromptMarry asks Codex with local tools switched off", () => {
  assert.equal(PROMPT_MARRY_CODEX.sandbox, "read-only");
  assert.equal(PROMPT_MARRY_CODEX.approvalPolicy, "never");
  assert.equal(PROMPT_MARRY_CODEX.config.web_search, "disabled");
  assert.equal(PROMPT_MARRY_CODEX.config.features.shell_tool, false);
  assert.equal(PROMPT_MARRY_CODEX.config.features.view_image, false);
  assert.match(PROMPT_MARRY_CODEX.developerInstructions, /Do not read files/);
});

test("council wrap-up uses a model that answered, not one that failed", async () => {
  const marry = openPromptMarry({
    ask: async (engine, system) => {
      if (engine === "claude") throw new Error("Claude is not signed in.");
      if (system.startsWith("Synthesize")) return "Keep the first step small.";
      return "Codex take";
    },
  });
  const out = await marry.council({ idea: "ship it", engines: ["claude", "codex"], mode: "standard", synthesize: true });
  assert.equal(out.responses[0].error, "Claude is not signed in.");
  assert.equal(out.synthesis, "Keep the first step small.");
});

test("a model failure becomes a plain error and does not throw", async () => {
  const marry = openPromptMarry({ ask: async () => { throw new Error("Claude is not signed in."); } });
  const out = await marry.improve({ rough: "hello", engine: "claude" });
  assert.match(out.error, /not signed in/);
});

test("the review request stays a copyable sentence, and style names stay known", () => {
  assert.match(PONYTAIL_REVIEW, /\[yagni\]/);
  const parts = improvePromptParts({ rough: "x", style: "claude_xml", technique: "cot", ponytail: "lite" });
  assert.match(parts.system, /XML tags/);
  assert.match(parts.system, /step-by-step/);
  assert.match(parts.system, /Ponytail Lite/);
});
