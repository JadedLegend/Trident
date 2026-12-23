// Run with: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { commandKinds, rulesFor, covered, blocked, upgradeRule } from "../src/permissions.mjs";
import { openSettings } from "../src/settings.mjs";
import { createGate } from "../src/gate.mjs";
import { LEVELS, claudePermissions, codexPermissions } from "../src/permissions.mjs";

test("four permission choices survive restart and preserve checker limits", () => {
  const file = join(mkdtempSync(join(tmpdir(), "trident-modes-")), "settings.json");
  const load = () => openSettings({ file, emit: () => {} });
  assert.equal(load().get().permissions, "auto");
  assert.deepEqual(LEVELS, ["ask", "edits", "auto", "off"]);
  assert.deepEqual(LEVELS.map(l => claudePermissions(l).permissionMode), ["default", "acceptEdits", "auto", "bypassPermissions"]);
  assert.deepEqual(LEVELS.map(l => codexPermissions(l).approvalPolicy), ["untrusted", "untrusted", "on-request", "never"]);
  for (const permissions of LEVELS) {
    load().set({ permissions });
    assert.equal(load().get().permissions, permissions);
    assert.equal(codexPermissions(permissions, {readOnly:true}).sandbox, "read-only");
    assert.ok(["auto", "default"].includes(claudePermissions(permissions, {readOnly:true}).permissionMode));
  }
});

test("the background choice survives restart and refuses unknown colours", () => {
  const file = join(mkdtempSync(join(tmpdir(), "trident-bg-")), "settings.json");
  const load = () => openSettings({ file, emit: () => {} });
  assert.equal(load().get().background, "neutral");
  for (const background of ["warm", "blue", "indigo", "neutral"]) {
    assert.ok(!load().set({ background }).error);
    assert.equal(load().get().background, background);
  }
  const s = load();
  assert.ok(s.set({ background: "pink", maxAgents: 5 }).error);
  assert.equal(load().get().background, "neutral"); // all or nothing: nothing changed
  assert.equal(load().get().maxAgents, 3);
  writeFileSync(file, JSON.stringify({ background: "purple", maxAgents: 4 }));
  assert.equal(load().get().background, "neutral"); // an unknown saved colour isn't passed on
  assert.equal(load().get().maxAgents, 4);
});

const allowed = (rules, command, tool = "PowerShell") => covered(rules, tool, { command });

test("remember each npm script, keep quoted paths exact and separate CR commands", () => {
  for (const command of ['"C:\\Program Files\\Tool.exe" build', 'npm run build', 'npm run-script build']) {
    const { rules } = rulesFor("Command", { command });
    if (command.startsWith('"')) assert.deepEqual(rules, [`Exact: ${command}`]);
    else assert.equal(allowed(rules, `${command} -- --verbose`), true);
    assert.equal(allowed(rules, command.replace("build", "test")), false);
  }
  assert.deepEqual(commandKinds("echo hello\rgit status"), ["echo", "git status"]);
  assert.equal(blocked(["Command: npm run"], "Command", {command:"npm run build"}), true);
});

test("ordinary commands are named by the programs they run", () => {
  assert.deepEqual(commandKinds("git status"), ["git status"]);
  assert.deepEqual(commandKinds("git status; Get-ChildItem -Name"), ["get-childitem", "git status"]);
  assert.deepEqual(commandKinds("npm test && git diff"), ["git diff", "npm test"]);
  assert.deepEqual(commandKinds("Get-ChildItem | Where-Object { $_.Name -like '*.md' }"), ["get-childitem", "where-object"]);
  assert.deepEqual(commandKinds("Get-ChildItem | % { $_.Name }"), ["foreach-object", "get-childitem"]);
  assert.deepEqual(commandKinds("(Get-ChildItem).Count"), ["get-childitem"]);
  assert.deepEqual(commandKinds("$files = Get-ChildItem; foreach ($f in $files) { Write-Output $f }"), ["foreach", "get-childitem", "write-output"]);
  assert.deepEqual(commandKinds(`pwsh.exe -NoProfile -Command 'git log --oneline'`), ["git log"]);
  // redirects are not new commands, and quoted text stays together
  assert.deepEqual(commandKinds("git status 2>&1"), ["git status"]);
  assert.deepEqual(commandKinds("npm test 2>&1 | Select-Object -Last 20"), ["npm test", "select-object"]);
  assert.deepEqual(commandKinds("npm test &> log.txt"), ["npm test"]);
  assert.deepEqual(commandKinds('git commit -m "tidy (x); rm old"'), ["git commit"]);
  assert.deepEqual(commandKinds('node -e "console.log(1)"'), ["node"]);
  // options before the sub-command
  assert.deepEqual(commandKinds("npx -y prettier --check ."), ["npx prettier"]);
  assert.deepEqual(commandKinds("git --no-pager log -5"), ["git log"]);
  assert.deepEqual(commandKinds("git --git-dir=x status"), ["git status"]);
  assert.deepEqual(commandKinds("git -C dir status"), []); // -C takes a value: exact-only, never "git dir"
  assert.deepEqual(commandKinds("git -c core.pager=cat log"), []);
    // text in single quotes is plain text in both shells
  assert.deepEqual(commandKinds("Write-Output 'a; b | c'"), ["write-output"]);
});

test("a command can't hide behind an approved one", () => {
  const rules = ["Kind: echo", "Kind: git status"];
  // a PowerShell backtick-escaped quote (the shell runs Remove-Item; the old splitter thought it was quoted)
  assert.equal(allowed(rules, 'echo `"; Remove-Item -Recurse C:\\data; echo "'), false);
  // a program run from a variable, with or without quotes
  assert.equal(allowed(rules, 'git status; & "$p"'), false);
  assert.equal(allowed(rules, "git status; & $p"), false);
  assert.equal(allowed(rules, "git status; . $script"), false);
  // a single & runs the next command in bash and cmd
  assert.equal(allowed(rules, "echo ok & rm important-file", "Bash"), false);
  // commands inside double quotes still run ("$(...)", and backticks in bash), and an open quote can't hide one
  assert.equal(allowed(rules, 'echo "; Remove-Item x'), false);
  assert.equal(allowed(rules, 'echo "$(Remove-Item x)"'), false);
  assert.equal(allowed(rules, 'echo "`rm x`"', "Bash"), false);
  // a single quote inside double quotes is plain text, so it can't start a hiding place
  assert.equal(allowed(rules, `echo "it's"; Remove-Item x; echo "'"`), false);
  // a bash backslash-escaped quote
  assert.equal(allowed(rules, "echo \\'; rm x; echo \\'", "Bash"), false);
  // .NET calls that can do anything
  assert.equal(allowed(rules, "git status; [IO.File]::Delete('x')"), false);
  assert.equal(allowed(rules, "git status; $f.Delete()"), false);
  assert.equal(allowed(rules, "git status; (Get-Item x).Delete()"), false);
  // in cmd.exe single quotes are ordinary characters
  assert.equal(allowed(rules, "cmd /c echo 'a & del x '"), false);
  // and the plain approved commands still are
  assert.equal(allowed(rules, "echo hi"), true);
  assert.equal(allowed(rules, "git status; echo done"), true);
});

test("folder approvals don't reach outside the folder", () => {
  const rules = rulesFor("Write", { file_path: "C:\\work\\project\\sub\\a.txt" }).rules;
  assert.deepEqual(rules, ["Edit in: c:\\work\\project\\sub"]);
  assert.equal(covered(rules, "Write", { file_path: "C:\\work\\project\\sub\\b.txt" }), true);
  assert.equal(covered(rules, "Write", { file_path: "C:/work/project/sub/deep/c.txt" }), true);
  assert.equal(covered(rules, "Write", { file_path: "C:\\work\\project\\sub\\..\\secret.txt" }), false);
  assert.equal(covered(rules, "Write", { file_path: "C:\\work\\project\\sub2\\x.txt" }), false);
  assert.equal(covered(rules, "Write", { file_path: "sub\\a.txt" }), false); // not a full path
  // a change without a full path makes no rule that would never match again (or match too much)
  assert.deepEqual(rulesFor("Write", { file_path: "sub\\a.txt" }).rules, []);
  assert.deepEqual(rulesFor("Write", {}).rules, []);
  assert.deepEqual(rulesFor("Edit", { file_path: "C:\\work\\a.txt, rel\\b.txt" }).rules, []);
});

test("old one-command approvals stay one command", () => {
  assert.deepEqual(upgradeRule("Bash: python report.py"), ["Exact: python report.py"]);
  assert.equal(allowed(upgradeRule("Bash: python report.py"), "python -c 'import os'"), false);
  assert.deepEqual(upgradeRule("Command: git status"), ["Exact: git status"]);
  assert.equal(allowed(upgradeRule("Command: echo"), "echo hello"), false);
  assert.equal(blocked(upgradeRule("Command: echo", true), "Bash", { command: "echo hello" }), true);
  // every kind commandKinds can make survives a restart unchanged
  for (const c of ["npx @scope/pkg --help", "npm run build", "git log", "Get-ChildItem | % { $_ }", "node x.js"]) {
    for (const rule of rulesFor("Bash", { command: c }).rules) assert.deepEqual(upgradeRule(rule), [rule], rule);
  }
});

test("a denied program blocks even a command Trident can't read", () => {
  const deny = ["Kind: rm"];
  assert.equal(blocked(deny, "Bash", { command: "rm -rf x" }), true);
  assert.equal(blocked(deny, "Bash", { command: 'echo "`rm x`"' }), true);
  assert.equal(blocked(deny, "Bash", { command: 'echo "`ls`"' }), false);
  assert.equal(blocked(deny, "Bash", { command: 'echo "`form x`"' }), false); // "form" isn't "rm"
});

test("a rejected settings change changes nothing", () => {
  const dir = mkdtempSync(join(tmpdir(), "trident-settings-"));
  const file = join(dir, "settings.json");
  const settings = openSettings({ file, emit: () => {} });
  const before = structuredClone(settings.get());
  assert.ok(settings.set({ maxAgents: 5, permissions: "bogus" }).error);
  assert.ok(settings.set({ permissions: "off", models: { unknown: "x" } }).error);
  assert.deepEqual(settings.get(), before);
  assert.ok(!settings.set({ maxAgents: 4, permissions: "ask" }).error);
  assert.equal(settings.get().maxAgents, 4);
  assert.equal(JSON.parse(readFileSync(file, "utf8")).permissions, "ask");
});

test("a damaged rules file doesn't stop Trident from starting", () => {
  const dir = mkdtempSync(join(tmpdir(), "trident-rules-"));
  for (const text of ['{"allow": null, "deny": [1, "Command: rm"]}', "null", "[]"]) {
    const file = join(dir, "rules.json");
    writeFileSync(file, text);
    const gate = createGate({ rulesFile: file, emit: () => {}, level: () => "ask" });
    assert.equal(typeof gate.request, "function");
  }
});

test("a folder with a dot in its name is a folder, not a file", () => {
  const base = mkdtempSync(join(tmpdir(), "trident-dot-"));
  const folder = join(base, "app.v2");
  mkdirSync(folder);
  const rules = rulesFor("Edit", { file_path: folder }).rules; // Codex asking for a whole folder
  assert.deepEqual(rules, [`Edit in: ${folder.toLowerCase()}`]);
  assert.equal(covered(rules, "Write", { file_path: join(folder, "x.js") }), true);
  assert.equal(covered(rules, "Write", { file_path: join(base, "other.js") }), false); // not the parent
  assert.deepEqual(rulesFor("Write", { file_path: join(folder, "new.txt") }).rules, [`Edit in: ${folder.toLowerCase()}`]); // a file: its folder
});

test("an always answer still settles when the rules file can't be written", async () => {
  const dir = mkdtempSync(join(tmpdir(), "trident-ro-"));
  mkdirSync(join(dir, "rules.json")); // a folder where the file should be: every write fails
  const events = [];
  const gate = createGate({ rulesFile: join(dir, "rules.json"), emit: (e) => events.push(e), level: () => "ask" });
  const answer = gate.request({ agent: "lead", toolName: "Bash", input: { command: "git status" } });
  const asked = events.find((e) => e.type === "approval");
  assert.ok(gate.decide(asked.id, "always-allow"));
  assert.equal((await answer).behavior, "allow");
  assert.ok(events.some((e) => e.type === "error"));
  // and it still applies now
  assert.equal((await gate.request({ agent: "lead", toolName: "Bash", input: { command: "git status" } })).behavior, "allow");
});
