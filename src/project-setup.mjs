// Project setup: look at a folder before it becomes a workplace, clone one from a link,
// open the computer's own folder picker, and keep a workplace's rules and knowledge files.
// (Modelled on PandaOS's Project Setup; see docs/pandaos-canvas-atlas-setup.md.)
import { existsSync, readFileSync, readdirSync, statSync, mkdirSync, writeFileSync } from "node:fs";
import { join, basename, extname } from "node:path";
import { execFile, execFileSync } from "node:child_process";

const CODE_FILES = new Set([
  "package.json", "cargo.toml", "go.mod", "pyproject.toml", "requirements.txt", "setup.py", "pipfile",
  "gemfile", "composer.json", "pom.xml", "build.gradle", "build.gradle.kts", "package.swift", "deno.json",
  "cmakelists.txt", "makefile", "pubspec.yaml",
]);
const CODE_EXTENSIONS = [".csproj", ".sln", ".gemspec"];
const FRAMEWORKS = [ // first match wins, so the specific ones come first
  ["next", "Next.js"], ["astro", "Astro"], ["@sveltejs/kit", "SvelteKit"], ["nuxt", "Nuxt"], ["vite", "Vite"],
  ["react", "React"], ["vue", "Vue"], ["svelte", "Svelte"], ["express", "Express"], ["electron", "Electron"],
];

function gitQuiet(cwd, ...args) {
  try { return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return null; }
}

// What's in a folder, in the terms the setup screen shows. Never changes anything.
export function scanFolder(folder) {
  if (!existsSync(folder)) return { exists: false, name: basename(folder) };
  const names = readdirSync(folder);
  const lower = names.map((n) => n.toLowerCase());
  let pkg = null;
  try { pkg = JSON.parse(readFileSync(join(folder, "package.json"), "utf8")); } catch {}
  const deps = { ...pkg?.dependencies, ...pkg?.devDependencies };
  const framework = FRAMEWORKS.find(([dep]) => dep in deps)?.[1] ?? null;
  const scripts = pkg?.scripts ?? {};
  const devScript = ["dev", "start", "serve"].find((s) => scripts[s]);
  const hasGit = existsSync(join(folder, ".git"));
  const repoTop = hasGit ? folder : gitQuiet(folder, "rev-parse", "--show-toplevel");
  const unsaved = hasGit ? (gitQuiet(folder, "status", "--porcelain") ?? "").split("\n").filter(Boolean).length : 0;
  const python = lower.includes("pyproject.toml") || lower.includes("requirements.txt") || lower.includes("setup.py");
  return {
    exists: true,
    name: pkg?.name && !pkg.name.startsWith("@") ? pkg.name : basename(folder),
    empty: names.length === 0,
    files: names.filter((n) => !n.startsWith(".")).length,
    hasGit,
    insideOtherRepo: !hasGit && repoTop ? repoTop : null,
    branch: hasGit ? gitQuiet(folder, "branch", "--show-current") : null,
    unsaved,
    hasClaudeMd: lower.includes("claude.md"),
    hasAgentsMd: lower.includes("agents.md"),
    hasPackageJson: !!pkg,
    framework,
    devCommand: devScript ? `npm run ${devScript}` : null,
    python,
    looksLikeCode: hasGit || !!pkg || python || lower.some((n) => CODE_FILES.has(n) || CODE_EXTENSIONS.some((e) => n.endsWith(e))),
  };
}

// Copy a project from its link into `target` (which must not exist yet).
export function cloneRepo(url, target) {
  url = String(url ?? "").trim();
  if (!/^(https:\/\/|git@)[^\s]+$/.test(url)) return Promise.resolve({ error: "Paste the repository's link, starting with https:// (for example https://github.com/name/project)." });
  if (existsSync(target)) return Promise.resolve({ error: `There's already a folder at ${target}. Pick another place, or use "Open a folder you have" instead.` });
  return new Promise((done) => {
    execFile("git", ["clone", "--quiet", url, target], { timeout: 10 * 60 * 1000 }, (err, _out, stderr) => {
      if (!err) return done({ folder: target });
      const why = String(stderr || err.message).split("\n").find((l) => l.trim()) ?? "unknown problem";
      done({ error: `The copy didn't work: ${why.replace(/^fatal:\s*/, "")}` });
    });
  });
}

// The computer's own "choose a folder" window. Trident runs on this machine, so this opens here.
export function pickFolder() {
  if (process.platform !== "win32") return Promise.resolve({ error: "Choosing with a window works on Windows only for now. Paste the folder's path instead." });
  const script =
    "Add-Type -AssemblyName System.Windows.Forms;" +
    "$d = New-Object System.Windows.Forms.FolderBrowserDialog;" +
    "$d.Description = 'Choose a project folder for Trident';" +
    "$d.UseDescriptionForTitle = $true;" +
    "$top = New-Object System.Windows.Forms.Form -Property @{TopMost=$true};" +
    "if ($d.ShowDialog($top) -eq 'OK') { [Console]::Out.Write($d.SelectedPath) }";
  return new Promise((done) => {
    execFile("powershell.exe", ["-NoProfile", "-STA", "-Command", script], { timeout: 10 * 60 * 1000, windowsHide: true }, (err, out) => {
      if (err) return done({ error: "The folder window couldn't open. Paste the folder's path instead." });
      done({ folder: String(out).trim() || null });
    });
  });
}

// ---- Rules and knowledge -----------------------------------------------------
// Kept in Trident's own data folder for the workplace, never written into the project.
const KNOWLEDGE_TYPES = new Set([".md", ".txt", ".json", ".csv", ".yaml", ".yml", ".html", ".xml", ".pdf", ".png", ".jpg", ".jpeg", ".webp", ".gif"]);
const MAX_FILE = 10 * 1024 * 1024;

export function saveKnowledge(dir, items) {
  mkdirSync(dir, { recursive: true });
  const saved = [];
  for (const item of items ?? []) {
    let name = basename(String(item.name ?? "")).replace(/[<>:"/\\|?*\x00-\x1f]/g, "-").slice(0, 80);
    if (!name) continue;
    if (!extname(name)) name += ".md";
    if (!KNOWLEDGE_TYPES.has(extname(name).toLowerCase())) return { error: `"${name}" isn't a kind of file Trident keeps as knowledge. Use text, Markdown, PDF or an image.` };
    const bytes = item.base64 != null ? Buffer.from(String(item.base64), "base64") : Buffer.from(String(item.text ?? ""), "utf8");
    if (bytes.length > MAX_FILE) return { error: `"${name}" is larger than 10 MB.` };
    let file = join(dir, name);
    for (let n = 2; existsSync(file); n++) file = join(dir, `${basename(name, extname(name))} ${n}${extname(name)}`);
    writeFileSync(file, bytes);
    saved.push(basename(file));
  }
  return { saved };
}

export function listKnowledge(dir) {
  try { return readdirSync(dir).filter((n) => statSync(join(dir, n)).isFile()); } catch { return []; }
}

// What every agent in the workplace is told about the project, added to its instructions.
export function projectBrief({ folder, rules, knowledgeDir }) {
  const parts = [];
  const scan = scanFolder(folder);
  const guides = [scan.hasClaudeMd && "CLAUDE.md", scan.hasAgentsMd && "AGENTS.md"].filter(Boolean);
  if (guides.length) parts.push(`This project has its own guide (${guides.join(" and ")}) in its folder. Read it before changing files, and follow it.`);
  const r = (rules ?? []).map((x) => String(x).trim()).filter(Boolean);
  if (r.length) parts.push(`The user's rules for this project (always follow them):\n${r.map((x) => `- ${x}`).join("\n")}`);
  const files = listKnowledge(knowledgeDir);
  if (files.length) parts.push(`Reference files the user added for this project, in ${knowledgeDir} (read the ones that matter for your task):\n${files.map((f) => `- ${f}`).join("\n")}`);
  return parts.length ? `\n\nAbout this project:\n${parts.join("\n\n")}` : "";
}
