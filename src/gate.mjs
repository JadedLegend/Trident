// The approval gate. An agent's risky tool call waits here until the user answers.
// Choices follow Band's model: allow once, deny, always allow, always deny.
// "Always" answers cover a kind of action (see permissions.mjs): a program such as "git status",
// file changes inside one folder, or a whole tool. At the "off" level nothing waits here.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { summarize } from "./lead.mjs";
import { rulesFor, covered, blocked, upgradeRule } from "./permissions.mjs";

export function createGate({ rulesFile, emit, level = () => "ask" }) {
  let rules = { allow: [], deny: [] };
  try {
    const saved = JSON.parse(readFileSync(rulesFile, "utf8"));
    if (saved && typeof saved === "object") rules = saved;
  } catch {}
  // Returns false when the file can't be written (full disk, read-only folder): the rules still apply until
  // Trident restarts, and nothing that waits on an answer is left hanging.
  const save = () => {
    try {
      mkdirSync(dirname(rulesFile), { recursive: true });
      writeFileSync(rulesFile, JSON.stringify(rules, null, 2));
      return true;
    } catch {
      return false;
    }
  };
  // Older rules held one exact command each, so they never matched again: turn them into kinds.
  // A damaged list (not a list of words) counts as empty.
  const upgrade = (list) => [...new Set((Array.isArray(list) ? list : []).filter((r) => typeof r === "string").flatMap(upgradeRule))];
  const upgraded = { allow: upgrade(rules.allow), deny: upgrade(rules.deny) };
  if (JSON.stringify(upgraded) !== JSON.stringify({ allow: rules.allow, deny: rules.deny })) {
    rules = upgraded;
    save();
  }

  const pending = new Map();

  // `wp` is the workplace asking, so the screen can show which workplace is waiting.
  function request({ wp, agent, toolName, input = {}, signal }) {
    if (blocked(rules.deny, toolName, input)) return Promise.resolve({ behavior: "deny", message: "The user always denies this operation." });
    if (level() === "off" || covered(rules.allow, toolName, input)) return Promise.resolve({ behavior: "allow", updatedInput: input });

    const id = randomUUID().slice(0, 8);
    const always = rulesFor(toolName, input);
    return new Promise((resolve) => {
      pending.set(id, { resolve, input, always, agent, toolName, wp });
      emit({ type: "approval", wp, id, agent, toolName, summary: summarize(toolName, input), input, covers: always.covers });
      signal?.addEventListener("abort", () => {
        if (pending.delete(id)) {
          emit({ type: "approval-closed", wp, id, decision: "cancelled" });
          resolve({ behavior: "deny", message: "Cancelled." });
        }
      });
    });
  }

  // decision: "allow" | "deny" | "always-allow" | "always-deny"
  function decide(id, decision) {
    const p = pending.get(id);
    if (!p) return false;
    pending.delete(id);
    const add = (list) => {
      for (const r of p.always.rules) if (!list.includes(r)) list.push(r);
      if (!save()) emit({ type: "error", agent: "trident", text: "Your \"always\" answer couldn't be saved to data\\rules.json. It applies until Trident restarts." });
    };
    if (decision === "always-allow") add(rules.allow);
    if (decision === "always-deny") add(rules.deny);
    const allowed = decision === "allow" || decision === "always-allow";
    p.resolve(allowed ? { behavior: "allow", updatedInput: p.input } : { behavior: "deny", message: "The user denied this." });
    emit({ type: "approval-closed", wp: p.wp, id, decision });
    // Other agents may be waiting on something this answer now covers: settle those too.
    if (decision === "always-allow" || decision === "always-deny") {
      for (const [otherId, o] of [...pending]) {
        const settled = decision === "always-deny" ? blocked(rules.deny, o.toolName, o.input) : covered(rules.allow, o.toolName, o.input);
        if (settled) decide(otherId, decision === "always-deny" ? "deny" : "allow");
      }
    }
    return true;
  }

  // The level just went to "off": let everything that's waiting go ahead.
  function releaseAll() {
    for (const id of [...pending.keys()]) decide(id, "allow");
  }

  const open = () => [...pending.entries()].map(([id, p]) => ({ type: "approval", id, agent: p.agent, toolName: p.toolName, summary: summarize(p.toolName, p.input), input: p.input, covers: p.always.covers }));

  return { request, decide, open, releaseAll };
}
