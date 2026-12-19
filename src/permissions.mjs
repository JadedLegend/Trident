// How much the agents ask before acting, chosen on the Settings screen.
//
//   ask   every command and file change outside a worker's own copy waits for you (Trident's old behaviour)
//   auto  a safety check decides; you're asked only when it can't tell (like Claude Code's auto mode)
//   off   nothing asks; agents just do it
//
// Checkers can't use the file-editing tools at any level (team.mjs refuses them).
import { dirname } from "node:path";

export const LEVELS = ["ask", "auto", "off"];
export const DEFAULT_LEVEL = "auto";

// Options for a Claude session at this level. bypassPermissions is always unlocked, so the
// long-lived Lead can switch to "off" later without restarting.
export function claudePermissions(level, { readOnly = false } = {}) {
  const mode = level === "ask" ? "default" : level === "off" && !readOnly ? "bypassPermissions" : "auto";
  return { permissionMode: mode, allowDangerouslySkipPermissions: true };
}

// Options for a Codex thread at this level.
export function codexPermissions(level, { readOnly = false } = {}) {
  if (readOnly) return { sandbox: "read-only", approvalPolicy: level === "ask" ? "untrusted" : "never" };
  if (level === "off") return { sandbox: "danger-full-access", approvalPolicy: "never" };
  return { sandbox: "workspace-write", approvalPolicy: level === "ask" ? "untrusted" : "on-request" };
}

// ---- What "always allow" covers ---------------------------------------------------
// An answer covers a KIND of action, so it applies again later:
//   commands      each program in the command, e.g. "git status", "get-childitem", "rg"
//   file changes  everything inside that folder
//   other tools   the whole tool (WebFetch, an MCP tool, ...)

const SHELL_TOOLS = new Set(["Bash", "PowerShell", "Command"]);
const FILE_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
// Programs whose second word says what they do ("git status" vs "git push").
const TWO_WORD = new Set(["git", "npm", "npx", "pnpm", "yarn", "bun", "cargo", "go", "dotnet", "docker", "gh", "pip", "uv", "winget", "choco"]);
// A command with more programs than this is a script: "always" then covers only that exact script.
const MAX_KINDS = 6;

// `pwsh.exe -NoProfile -Command '...'`, `bash -c "..."`, `cmd /c ...` -> the command inside.
const WRAPPER = /^"?[^"\s]*?\b(?:pwsh|powershell|bash|sh|cmd)(?:\.exe)?"?\s+(?:-(?:NoProfile|NoLogo|NonInteractive|ExecutionPolicy\s+\S+|lc?)\s+)*(?:-Command|-c|\/c)\s+([\s\S]+)$/i;
function unwrap(command) {
  let c = String(command).trim();
  for (let i = 0; i < 3; i++) {
    const m = c.match(WRAPPER);
    if (!m) break;
    c = m[1].trim();
    if (c.length > 1 && (c[0] === "'" || c[0] === '"') && c.at(-1) === c[0]) c = c.slice(1, -1);
  }
  return c;
}

// Split a command into pieces at ; && || | newlines { } ( ), but not inside quoted text.
function splitOutsideQuotes(text) {
  const parts = [];
  let cur = "", quote = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) quote = null;
      cur += ch;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
    } else if (";|{}()\n".includes(ch) || (ch === "&" && text[i + 1] === "&")) {
      parts.push(cur);
      cur = "";
      if (ch === "&" || (ch === "|" && text[i + 1] === "|")) i++;
    } else cur += ch;
  }
  parts.push(cur);
  return parts;
}

// The programs a command runs, lower-cased: "git status; Get-ChildItem -Name" -> ["get-childitem", "git status"].
// Commands inside loops, blocks and (sub-expressions) count too. A program run from a variable (& $cmd) can't be
// named, so such a command gets no kinds and "always" covers only that exact command.
export function commandKinds(command) {
  const kinds = new Set();
  const text = unwrap(command);
  if (/(^|[\s;|&({])[&.]\s*\$/.test(text)) return [];
  for (let seg of splitOutsideQuotes(text)) {
    seg = seg.trim().replace(/^\$\w+\s+in\s+/i, "").replace(/^\$[\w:{}()]+\s*=\s*/, "").replace(/^(?:[&@(]\s*|\.\s+)+/, ""); // "& prog", ". script"; ".Count" after ( ) is not a program
    const words = seg.split(/\s+/);
    const first = (words[0] ?? "").replace(/^["']|["']$/g, "").split(/[\\/]/).pop().toLowerCase().replace(/\.(exe|cmd|bat)$/, "");
    if (!/^[a-z][\w.-]*$/.test(first)) continue;
    const second = (words.slice(1).find((w) => !w.startsWith("-")) ?? "").toLowerCase(); // npx -y pkg -> "npx pkg"
    kinds.add(TWO_WORD.has(first) && /^[a-z@][\w@./-]*$/.test(second) ? `${first} ${second}` : first);
  }
  return [...kinds].sort();
}

const filePaths = (input) => String(input.file_path ?? input.notebook_path ?? "").split(", ").filter(Boolean);
const norm = (p) => p.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();

// The rules one "always" answer adds, and a plain description of what they cover.
export function rulesFor(toolName, input = {}) {
  if (SHELL_TOOLS.has(toolName) && input.command) {
    const kinds = commandKinds(input.command);
    if (!kinds.length || kinds.length > MAX_KINDS) return { rules: [`Exact: ${String(input.command)}`], covers: "only this exact command" };
    return { rules: kinds.map((k) => `Command: ${k}`), covers: `${kinds.join(", ")} commands` };
  }
  if (FILE_TOOLS.has(toolName)) {
    const paths = filePaths(input);
    // Codex reports its own folder when it asks for edits, so a path may already be a folder.
    const dirs = [...new Set(paths.map((p) => norm(/\.[\w]+$/.test(p) ? dirname(p) : p)))];
    if (dirs.length) return { rules: dirs.map((d) => `Edit in: ${d}`), covers: `file changes in ${dirs.join(", ")}` };
  }
  return { rules: [`Tool: ${toolName}`], covers: `every ${toolName}` };
}

// Whether a set of saved rules covers this action.
export function covered(list, toolName, input = {}) {
  if (SHELL_TOOLS.has(toolName) && input.command) {
    if (list.includes(`Exact: ${String(input.command)}`)) return true;
    const kinds = commandKinds(input.command);
    return kinds.length > 0 && kinds.length <= MAX_KINDS && kinds.every((k) => list.includes(`Command: ${k}`));
  }
  if (FILE_TOOLS.has(toolName)) {
    const folders = list.filter((r) => r.startsWith("Edit in: ")).map((r) => r.slice(9) + "\\");
    const paths = filePaths(input);
    return paths.length > 0 && paths.every((p) => folders.some((f) => (norm(p) + "\\").startsWith(f)));
  }
  return list.includes(`Tool: ${toolName}`);
}

// Whether any saved rule blocks this action ("always deny" on one program blocks every command using it).
export function blocked(list, toolName, input = {}) {
  if (SHELL_TOOLS.has(toolName) && input.command) {
    if (list.includes(`Exact: ${String(input.command)}`)) return true;
    return commandKinds(input.command).some((k) => list.includes(`Command: ${k}`));
  }
  return covered(list, toolName, input);
}

// Rules saved by older versions held the whole command ("Command: <full text>"). Turn them into kinds.
const NEW_RULE = /^(?:Command: [a-z][\w.-]*(?: [a-z][\w-]*)?|Exact: [\s\S]*|Edit in: .*|Tool: .*)$/;
export function upgradeRule(rule) {
  if (NEW_RULE.test(rule)) return [rule];
  const m = rule.match(/^([^:]+): ([\s\S]*)$/);
  if (!m) return [];
  const [, tool, summary] = m;
  if (SHELL_TOOLS.has(tool)) return rulesFor(tool, { command: summary }).rules;
  if (FILE_TOOLS.has(tool)) return rulesFor(tool, { file_path: summary }).rules;
  return [`Tool: ${tool}`];
}
