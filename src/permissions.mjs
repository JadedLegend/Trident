// How much the agents ask before acting, chosen on the Settings screen.
//
//   ask   every command and file change outside a worker's own copy waits for you (Trident's old behaviour)
//   edits Claude accepts project edits; Codex keeps its workspace and command checks
//   auto  a safety check decides; you're asked only when it can't tell (like Claude Code's auto mode)
//   off   nothing asks; agents just do it
//
// Checkers can't use the file-editing tools at any level (team.mjs refuses them).
import { win32 } from "node:path";
import { statSync } from "node:fs";

export const LEVELS = ["ask", "edits", "auto", "off"];
export const DEFAULT_LEVEL = "auto";

// Options for a Claude session at this level. bypassPermissions is always unlocked, so the
// long-lived Lead can switch to "off" later without restarting.
export function claudePermissions(level, { readOnly = false } = {}) {
  let mode = "default";
  if (level === "edits" && !readOnly) mode = "acceptEdits";
  if (level === "auto" || (level === "off" && readOnly)) mode = "auto";
  if (level === "off" && !readOnly) mode = "bypassPermissions";
  return { permissionMode: mode, allowDangerouslySkipPermissions: true };
}

// Options for a Codex thread at this level.
export function codexPermissions(level, { readOnly = false } = {}) {
  const askCommands = level === "ask" || level === "edits";
  if (readOnly) return { sandbox: "read-only", approvalPolicy: askCommands ? "untrusted" : "never" };
  if (level === "off") return { sandbox: "danger-full-access", approvalPolicy: "never" };
  return { sandbox: "workspace-write", approvalPolicy: askCommands ? "untrusted" : "on-request" };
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
// Options that never take a value, so the word after them is still the sub-command ("git --no-pager log").
// Any other option before the sub-command may take a value ("git -C dir status"), so the command is exact-only.
const FLAG_ONLY = new Set(["-y", "--yes", "-q", "--quiet", "--silent", "--no-pager", "--no-color", "--no-install"]);
// A command with more programs than this is a script: "always" then covers only that exact script.
const MAX_KINDS = 6;

// `pwsh.exe -NoProfile -Command '...'`, `bash -c "..."`, `cmd /c ...` -> the command inside.
// `cmd` says whether cmd.exe runs it: there, single quotes are ordinary characters.
const WRAPPER = /^"?[^"\s]*?\b(pwsh|powershell|bash|sh|cmd)(?:\.exe)?"?\s+(?:-(?:NoProfile|NoLogo|NonInteractive|ExecutionPolicy\s+\S+|lc?)\s+)*(?:-Command|-c|\/c)\s+([\s\S]+)$/i;
function unwrap(command) {
  let c = String(command).trim(), cmd = false;
  for (let i = 0; i < 3; i++) {
    const m = c.match(WRAPPER);
    if (!m) break;
    if (m[1].toLowerCase() === "cmd") cmd = true;
    c = m[2].trim();
    if (c.length > 1 && (c[0] === "'" || c[0] === '"') && c.at(-1) === c[0]) c = c.slice(1, -1);
  }
  return { text: c, cmd };
}

// Split a command into pieces at ; & && || | newlines { } ( ). Quoted text stays together. Returns null when
// the command can't be read safely: a quote left open, or "$(...)" inside double quotes (both shells run a
// command there). Under cmd.exe single quotes are ordinary characters. "&" next to ">" is a redirect
// ("2>&1", "&> log"), not a new command.
function splitCommand(text, { singleQuotes = true } = {}) {
  const parts = [];
  let cur = "", quote = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) quote = null;
      else if (quote === '"' && ch === "$" && text[i + 1] === "(") return null;
      cur += ch;
    } else if (ch === '"' || (ch === "'" && singleQuotes)) {
      quote = ch;
      cur += ch;
    } else if (ch === "&" && (text[i - 1] === ">" || text[i + 1] === ">")) {
      cur += ch;
    } else if (";|&{}()\r\n".includes(ch)) {
      parts.push(cur);
      cur = "";
      if ((ch === "&" || ch === "|") && text[i + 1] === ch) i++;
    } else cur += ch;
  }
  if (quote) return null;
  parts.push(cur);
  return parts;
}

// PowerShell's short names for the two programs that run a block for each item.
const ALIASES = { "%": "foreach-object", "?": "where-object" };

// The programs a command runs, lower-cased: "git status; Get-ChildItem -Name" -> ["get-childitem", "git status"].
// Commands inside loops, blocks, (sub-expressions) and "$(...)" count too. When Trident can't be sure what a
// command runs, it gets no kinds and "always" covers only that exact command. That is the case for:
//   - escaped quotes and backticks, which PowerShell and bash read differently, or a quote left open
//   - "$(...)" inside double quotes
//   - a program run from a variable (& $cmd, & "$cmd", . $script)
//   - .NET calls that can do anything ([IO.File]::Delete(...), $file.Delete(), (Get-Item x).Delete())
//   - any piece that doesn't start with a plain program name
export function commandKinds(command) {
  const { text, cmd } = unwrap(command);
  if (/`|\\["']/.test(text)) return [];
  if (/(^|[\s;|&({])[&.]\s*["'(]?\s*\$/.test(text)) return [];
  if (/\[[\w.]+\]::/.test(text) || /(\$[\w:]+|\))(\.\w+)*\.\w+\s*\(/.test(text)) return [];
  const segments = splitCommand(text, { singleQuotes: !cmd });
  if (!segments) return [];
  const kinds = new Set();
  for (let seg of segments) {
    seg = seg.trim().replace(/^\$\w+\s+in\s+/i, "").replace(/^\$[\w:{}()]+\s*=\s*/, "").replace(/^(?:@\s*|\.\s+)+/, ""); // "$f in $list", "$x = prog", "@(", ". script"
    if (!seg || /^["']+$/.test(seg)) continue;
    if (/^\$[\w:]+(\.\w+)*(\s|$)/.test(seg) || /^\.\w+(\s|$)/.test(seg)) continue; // a value ($_.Name -like ..., .Count), not a program
    if (/^["'][^"']*\s/.test(seg)) return [];
    const words = seg.split(/\s+/);
    if (/["']/.test(words[0])) return []; // A quoted executable may span several words.
    const name = words[0].replace(/^["']+|["']+$/g, "").split(/[\\/]/).pop().toLowerCase().replace(/\.(exe|cmd|bat)$/, "");
    const first = ALIASES[name] ?? name;
    if (!/^[a-z][\w.-]*$/.test(first)) return [];
    if (!TWO_WORD.has(first)) { kinds.add(first); continue; }
    const at = words.findIndex((w, i) => i > 0 && !w.startsWith("-"));
    const before = words.slice(1, at === -1 ? undefined : at);
    if (before.some((w) => !FLAG_ONLY.has(w.toLowerCase()) && !w.includes("="))) return []; // "git -C dir status"
    const second = (at === -1 ? "" : words[at]).toLowerCase(); // npx -y pkg -> "npx pkg"
    if (first === "npm" && (second === "run" || second === "run-script")) {
      const script = words[at + 1];
      if (!/^[\w][\w:.-]*$/.test(script ?? "")) return [];
      kinds.add(`npm ${second} ${script}`);
      continue;
    }
    kinds.add(/^[a-z@][\w@./-]*$/.test(second) ? `${first} ${second}` : first);
  }
  return [...kinds].sort();
}

const filePaths = (input) => String(input.file_path ?? input.notebook_path ?? "").split(", ").filter(Boolean);
const isFolder = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };

// A folder or file path in one form: backslashes, ".." worked out, no trailing slash, lower case.
const norm = (p) => win32.normalize(p.replace(/\//g, "\\")).replace(/\\+$/, "").toLowerCase();

// The rules one "always" answer adds, and a plain description of what they cover.
export function rulesFor(toolName, input = {}) {
  if (SHELL_TOOLS.has(toolName) && input.command) {
    const kinds = commandKinds(input.command);
    if (!kinds.length || kinds.length > MAX_KINDS) return { rules: [`Exact: ${String(input.command)}`], covers: "only this exact command" };
    return { rules: kinds.map((k) => `Kind: ${k}`), covers: `${kinds.join(", ")} commands` };
  }
  if (FILE_TOOLS.has(toolName)) {
    const paths = filePaths(input);
    // Codex sometimes asks for a whole folder (one that exists), otherwise a path is a file: its folder counts.
    // The disk says which, so a folder named like "app.v2" isn't taken for a file (which would cover its parent).
    // Only full paths make a rule, because only full paths are matched later (see covered). Without one,
    // "always" can't cover anything safely, so it counts for this change only.
    if (!paths.length || !paths.every((p) => win32.isAbsolute(p))) return { rules: [], covers: "only this change (it doesn't name a full path)" };
    const dirs = [...new Set(paths.map((p) => norm(isFolder(p) ? p : win32.dirname(p))))];
    return { rules: dirs.map((d) => `Edit in: ${d}`), covers: `file changes in ${dirs.join(", ")}` };
  }
  return { rules: [`Tool: ${toolName}`], covers: `every ${toolName}` };
}

// Whether a set of saved rules covers this action.
export function covered(list, toolName, input = {}) {
  if (SHELL_TOOLS.has(toolName) && input.command) {
    if (list.includes(`Exact: ${String(input.command)}`)) return true;
    const kinds = commandKinds(input.command);
    return kinds.length > 0 && kinds.length <= MAX_KINDS && kinds.every((k) => list.includes(`Kind: ${k}`));
  }
  if (FILE_TOOLS.has(toolName)) {
    const folders = list.filter((r) => r.startsWith("Edit in: ")).map((r) => r.slice(9) + "\\");
    const paths = filePaths(input);
    // Only full paths count, with ".." worked out first, so a path can't step out of an approved folder.
    return paths.length > 0 && paths.every((p) => win32.isAbsolute(p) && folders.some((f) => (norm(p) + "\\").startsWith(f)));
  }
  return list.includes(`Tool: ${toolName}`);
}

// Whether any saved rule blocks this action ("always deny" on one program blocks every command using it).
// When Trident can't tell what a command runs, a denied program named anywhere in it blocks it.
export function blocked(list, toolName, input = {}) {
  if (SHELL_TOOLS.has(toolName) && input.command) {
    if (list.includes(`Exact: ${String(input.command)}`)) return true;
    const kinds = commandKinds(input.command);
    const denied = list.filter((r) => r.startsWith("Kind: ") || r.startsWith("Command: ")).map((r) => r.slice(r.indexOf(": ") + 2));
    if (kinds.length) return kinds.some((k) => denied.includes(k) || (k.startsWith("npm run") && denied.includes(k.split(" ", 2).join(" "))));
    const words = String(input.command).toLowerCase();
    return denied.some((d) => new RegExp(`(^|[^\\w-])${d.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s+")}($|[^\\w-])`).test(words));
  }
  return covered(list, toolName, input);
}

// Older releases used Command: for both exact commands and kinds. Never widen an
// ambiguous approval or narrow an existing program-wide denial.
const NEW_RULE = /^(?:Kind: npm run(?:-script)? [\w][\w:.-]*|Kind: [a-z][\w.-]*(?: [a-z@][\w@./-]*)?|Exact: [\s\S]*|Edit in: .*|Tool: .*)$/;
export function upgradeRule(rule, deny = false) {
  if (deny && /^Command: [a-z][\w.-]*(?: [a-z@][\w@./-]*)?$/.test(rule)) return [rule];
  if (NEW_RULE.test(rule)) return [rule];
  const m = rule.match(/^([^:]+): ([\s\S]*)$/);
  if (!m) return [];
  const [, tool, summary] = m;
  // An old approval covered one exact command, so it still does (it never grows into a whole program).
  if (SHELL_TOOLS.has(tool)) return [`Exact: ${summary}`];
  if (FILE_TOOLS.has(tool)) return rulesFor(tool, { file_path: summary }).rules;
  return [`Tool: ${tool}`];
}
