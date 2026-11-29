# PandaOS study: Canvas, Project Setup, Atlas (2026-11-29)

Read from PandaOS 1.2.3's shipped files (`resources/app.asar`, extracted to scratch, never run). The interface code ships **unminified, with the developers' comments**, so most of this is read straight from source.

Tags: `[code]` read in the bundle, `[screen]` seen in your screenshots, `[inferred]` my reading, not checked.

## At a glance

| Feature | What it is | Built on | Fit for Trident |
|---|---|---|---|
| Canvas | A zoomable board of cards: chats, apps, browser, terminal, notes | React Flow (`@xyflow/react`) | High: this is the "see everything at once" screen |
| Project Setup | A dialog when you add a folder: scans it, sets rules, team, skills | Folder scan + git | High, and small to build |
| Atlas | A knowledge base of pages built from your code and past sessions, shown as a map | Markdown pages, graph layout, WebGL map | Medium: Trident's Library is a start |

## Canvas

- **Cards you can drag and resize**, with dashed alignment lines when edges line up. `[code: HelperLines]`
- **"+ Add" menu:** Chat (new or existing session), Apps (Gmail, Supabase, Vercel…), Browser (agent, dev server or web), Utility (terminal, files, viewer), Image, Note (sticky), Text (label), Frame (group cards). `[code: MainMenu]` `[screen]`
- **Several canvases per project** as tabs ("Workspace", +). Each keeps its own layout. `[code: canvas-intro tour, step 3]`
- **Zoom bar, fit-to-screen, layers and minimap** at the bottom. `[screen]`
- **First-time sample board** with a mocked browser, terminal and image. The tutorial points at real cards, and "Start your own" swaps in an empty canvas. `[code: CanvasDemoNode, SURFACE_INTRO_TOURS]`
- Also a **Director canvas** (`DirectorCanvas`) for the routing agent's view. `[code]` I haven't read it yet.

## Project Setup (the "git initialization space")

When you add a folder, PandaOS scans it and fills in the dialog. `[code: ProjectManager.scanFolder]`

- **Detects:**
  - Git repo (its own or a parent's)
  - CLAUDE.md
  - package.json and framework
  - Dev command and port, with a warning if another project already uses that port
  - Python environments and `.env` files
- **Coding tools switch.** It's on when the folder looks like code: it has git, a package.json, a framework, a Python env, or a build file such as Cargo.toml, go.mod or a .csproj. When it's off, chats are lighter (writing, research) and the terminal and dev server stay hidden. `[code: looksLikeCode]`
- **Sets up git if missing**, then offers git skills. `[code: setUpRepo]`
- **Optional sections:**
  - Project Knowledge: drop files or paste text.
  - Rules: these apply to every session.
  - Activation command: runs at the start of each session.
- **Start with a template, Hire agents, Add skills.**
  - Hired agents become `.claude/agents/<name>.md` files in the project, plus a team file in `.pandaos/`. `[code]`
  - All of it is written into each tool's own config ("injectAllHarnesses"), so Claude, Codex and the rest all see the same rules and team. `[code]` `[inferred: which tools exactly]`

## Atlas

- **Pages, not a database.** Knowledge lives as markdown pages grouped into domains, with index pages that link them. `[code: atlas-* modules]` Your own `Mine2ndMind/Atlas` folder looks like this. `[inferred]`
- **Fed from three places:**
  - Your code: it reads repo signals and top-level definitions in JS, Python and Go.
  - Your past work sessions: a "dream" pass turns session summaries into pages.
  - Connectors (outside apps). `[code]`
- **Keeps itself tidy:**
  - Merges pages with near-identical names after asking a model whether they're the same thing.
  - A "deepen" pass rewrites thin pages from the file they came from.
  - Keeps old versions. `[code]`
- **Ask Atlas** answers only from the pages, and says so when they don't cover the question. `[code: atlas-ask prompt]`
- **Skill proposals:** when it sees you repeat the same steps across sessions, it drafts a skill. `[code: atlas-skill-proposals]`
- **The map** is a 3D/WebGL graph of pages. `[code: AtlasMapWebgl, atlas-layout.worker]`
- **The Atlas screen** `[screen, 2026-11-29]`:
  - **Sidebar:** Search, Home, Knowledge map, Inbox, Review, and a page tree grouped by scope (Global). Inside a scope, pages sort by kind: requirements, goals, decisions, problems, sessions, insights.
  - **Home:** "Your knowledge, <date>", page counts, and buttons for Run maintenance and Check published pages.
    - A status box such as "Atlas is up to date. 25 pages checked."
    - "Written recently" cards, each tagged with its kind.
    - "Every page, by project", with tabs per kind.
    - "What Atlas changed": a dated log of dream cycles and session reconciles.
  - **Free plan limit:** only one project is indexed.
  - **Example pages:** it had already written decisions from our own sessions, such as "Keep building on Trident, do not restart" and "Study PandaOS properly before building Atlas and Canvas".
- **One Atlas per project, plus a whole one.** Pages are grouped by scope: each project has its own, and "Global" holds everything not tied to a project. `[screen]`
- **Project overview** `[screen, 2026-11-29]`: a page per project that links to that project's Atlas. Its tabs are Apps, Integrations, Agents (with a count), Skills, Rules, Knowledge (with an Add button) and Design system. Below the tabs are "Recent sessions" and a chat box for that project.
- **Its New Project screen** offers three choices: New project (templates optional), Open existing folder, and Clone a repository by URL. `[screen]`

## Not read yet

- Director canvas, steering (`chats-steer`), Brain dashboard, templates.
- The 15 MB interface file was searched by keyword, not read in full.
- Native parts (node-pty, onnx) were not read.

## What it means for Trident

- **Canvas** fits Trident's idea of one shared room. Party cards go on top, and below them each agent's chat, its terminal and the app preview sit on one board.
- **Project Setup** is the cheapest win. A workplace "Add folder" dialog that scans, offers git, rules and a team covers the gap in "no place to add models".
- **Atlas** grows out of the Library. The dream pass, the merge step and Ask-only-from-pages can come later.
