# Trident

A personal multi-agent workspace that runs on your own computer. You say what you want once; a team of AI models from different companies plans it, builds it, checks each other's work, and shows you only what needs your decision.

It runs as a small local web page at `http://127.0.0.1:4317`, visible only on your machine.

## What it does

- **A Lead that plans.** Ask for something and the Lead writes a plan: the goal, one checkable "Done when" line, and short tasks with an owner each. Nothing starts until you approve it.
- **Workers from different vendors.** Claude, Codex, and any model on OpenRouter can take tasks. Each works in its own copy of the project (a git worktree), so they never trip over each other.
- **Cross-checking.** When a worker finishes, a model from a *different* company reviews it. Different models have different blind spots, which is the point.
- **Team talk.** Agents talk to the whole team by default, name one teammate, or send something "just for you" that only you see (it appears in your chat). Every message has a label: idea, feedback, question, blocker or FYI.
  - **Cross-talk** (Quiet, Normal, Lively, above Team talk) decides which labels get answers and how much the team may talk before checking in with you.
  - A busy teammate sees a message when they next look. If an earlier message is still unread and it matters now, the sender can **steer** it into their running work (blockers and questions; once per 10 minutes).
  - Codex can receive messages but can't send them yet.
- **Workplaces.** Separate studios, each with its own folder, team, board and chat. Removing one keeps its files.
- **Project setup.** A new workplace can start fresh, open a folder you already have (Browse picks it), or copy a project from its link.
  - Trident looks inside the folder and says what it found: git history, CLAUDE.md or AGENTS.md, the framework and how it starts.
  - You can add rules and knowledge files (notes, briefs, PDFs, images). Every agent in that workplace follows the rules and can read the files.
- **Party cards.** One card per agent: its account, plan left, memory left, a reasoning setting, and what it says about its work (time, who it needs, what it waits on).
- **Overview.** Each workplace has an Overview page with tabs for Team, Rules, Knowledge, Folder and Goals. Change any of them later; rule and knowledge changes reach the agents from their next message or task.
- **The Atlas.** Each workplace has its own Atlas of short pages (requirements, goals, decisions, problems, sessions, insights), plus a Global one for everything else.
  - When a goal is finished, Trident writes down what was done.
  - When you decide something or the team learns something, the Lead writes a page. It waits in Review until you accept it.
  - You can write and edit pages yourself, and the Overview shows each project's pages.
- **Canvas.** Each workplace has a zoomable board of cards you can drag and resize: the chat with the Lead, the goal, team talk, activity, a browser (for example your dev server), notes, text, images, and frames that group cards.
  - Keep several canvases per workplace as tabs; each remembers its own layout.
- **Ask several.** Put one question to several models and see their answers side by side.
- **PromptMarry.** A page in the sidebar. Improve a rough prompt, ask a few models about an idea, or paste a reply to have it explained in plain words. Copy the result, or put it in Message to Lead. You still press Send. It uses the same Claude, Codex and OpenRouter sign-ins as the rest of Trident.
- **The Library.** A shared shelf of plain-text notes and skills, sorted into sections (frontend, backend, music, ideas, research), plus a guide every model reads when it starts. Agents can change any note, but only as a draft: you press Save, and the old version is kept.
- **007's.** Give Claude a direction and get an agent draft with a grade and a checklist. Edit it, add principles, and save it before installing it for Claude Code in a workplace.
  - **Dreamer.** 007's built-in research colleague. Press Dream now and it picks the project you're most invested in (recent commits, goals, team talk, Atlas pages), researches outside it, and puts 3 to 5 ideas in that project's Atlas for you to accept or discard. It runs only when you press the button. A dream stops on its own after 15 minutes, when you press Stop, or when its workplace is removed. An idea never replaces a page or a waiting change that is already in Atlas: it gets its own numbered title instead.
    - **Three steps, so the web session never gets your project's details.** A dream is three separate Claude sessions. *Plan* reads the project's details (name, rules, README, Atlas, recent goals) with no web access, and writes 3 to 6 general research questions. Trident checks each question in code and drops any that name the project or copy a stretch of its details (24 characters or more in a row). Other short private words, such as a code name, aren't caught by that check, so the Plan step is also told never to use them. *Research* searches the web with only those questions and a one-line description of the kind of project. It never gets the project's details, and it runs in an empty folder with its own short instructions, so it can't see the project's folder or git history either. *Write* gets the project's details and the findings, has no tools, and turns them into ideas whose sources are only links the research actually opened. As a second wall, every web search and web address is checked for text copied from the project's details, even with dashes or other punctuation in between, and searches are kept to 200 characters.
    - **The history.** Every dream is kept in `agents/.dreamer/dreams.jsonl`, and that file is only ever added to, never shortened. Each dream writes a line when it starts, then the questions it sent to the web, what it found, the ideas it wrote, each idea as it reaches Atlas, and one last line: finished, failed or stopped. If Trident is closed while a dream runs (Ctrl+C, closing its window), that last line is written first. If Trident is forced to quit, the dream is marked interrupted the next time Trident starts.
    - **Widening it later.** What the Dreamer may use is one list, `tools` in `agents/.dreamer/settings.json` (default `["WebSearch", "WebFetch"]`). Only WebSearch, WebFetch, Read, Grep and Glob can ever be on it. Web tools only ever go to the Research step, and Read, Grep and Glob only ever to the Plan step, which has no web. The checks for Read, Grep and Glob are built and tested on their own (stay inside the project folder, refuse secret files such as `.env`), but they haven't been tried with real Claude yet. Grep can still match text inside a `.env` that git doesn't ignore, and the questions are checked against the project's details, not against files Plan read. Don't switch them on until that is checked. The same file holds `maxTurns` (40) and `minutes` (15).
- **Permissions.** In **Settings**, pick how much agents ask before they act:
  - **Ask first:** review commands and changes that need approval. Saved rules and workers' own copies still apply.
  - **Accept edits:** Claude accepts routine project edits automatically. Codex can edit its workspace and still asks about untrusted commands, as in Ask first.
  - **Auto** (the default): a safety check decides, and you're asked only when it's unsure.
  - **Full access:** agents can work outside the project without asking. Saving this setting also approves waiting requests.
  - When something does ask, you can allow once, deny, always allow or always deny. "Always" covers a kind of action, such as every `git status` or every change in one folder, and the card says what it covers. Checkers can't use the file-editing tools at any level.

## Requirements

- Windows (other systems likely work but aren't tested)
- [Node.js](https://nodejs.org) 26 or newer (uses the built-in SQLite)
- git
- A signed-in [Claude Code](https://claude.com/claude-code) (`claude` login)
- Optional: the Codex CLI, signed in (`codex login`)
- Optional: an [OpenRouter](https://openrouter.ai) key, for other models

## Getting started

```powershell
npm install
npm start
```

Then open `http://127.0.0.1:4317`.

For local scripts, include `X-Trident-Local: 1` when reading data and `Content-Type: application/json` when sending changes. Use a current browser that sends `Sec-Fetch-Site` for the web interface.

Older `Command:` approvals cover the text saved. With **Always allow**, Trident remembers a named npm script such as `npm run build` across projects and argument changes. Other scripts get their own approvals.

### Open it like a program

To have Trident in the Start menu and on the desktop, run this once in Trident's folder:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\Install-Shortcut.ps1
```

- **Trident** starts Trident in the background (no black window) if it isn't running yet, and opens it in its own window: Microsoft Edge without tabs or an address bar.
- **Stop Trident** (in the Start menu) stops it and the agents it is running. Anything an agent was in the middle of stops too, as when you close Trident's terminal.
- If Trident can't start, a message says why. Its output is kept in `data\server.log` and `data\server-errors.log` (the run before is in the `.previous.log` files).
- If Trident stops while its window is open, a red line at the top says so, and the page reconnects when Trident is back.
- To take the shortcuts away again, run the same command with `-Remove` at the end. Trident itself stays as it is.

The shortcuts open Trident from the folder you ran the command in, so run it in your main Trident folder.

### Models and the OpenRouter key

In **Settings**, pick the model for the Lead, Claude, Codex and OpenRouter. Each list comes from the service itself. Workers switch from their next task, and the Lead from its next message.

To use OpenRouter, paste your key in **Settings → OpenRouter key**. Trident checks it with OpenRouter first and keeps it only if it works. It is stored in your Windows user settings (the same place `setx OPENROUTER_API_KEY` puts it), never in Trident's files, and the screen only ever shows its last four characters. Agents never ask for it. Idle workplaces restart to add or drop OpenRouter; the board and chat are kept.

## Where things live

| Folder | What's in it |
|---|---|
| `src/` | The engine: server, Lead, team, board, Library, workplaces |
| `public/` | The web page |
| `library/` | Your Library notes, drafts and old versions (not committed) |
| `atlas/` | Each project's Atlas pages, pages waiting for review, old versions (not committed) |
| `workspace/` | The Main workplace's project folder (not committed) |
| `workplaces/` | Folders for other workplaces (not committed) |
| `data/` | Boards, chat history, settings (not committed) |
| `docs/` | Design notes |
| `spikes/` | Small test scripts |

## How a piece of work flows

```
You ──ask──▶ Lead ──plan──▶ you approve
                              │
                 ┌────────────┴────────────┐
             Worker A                  Worker B      (each in its own copy)
                 │                          │
          checked by another vendor   checked by another vendor
                 │                          │
                 └──────▶ Lead accepts and merges ──▶ checks "Done when" ──▶ tells you
```

## Status

Early and personal. Working: planning, workers, cross-checks, team talk, workplaces with project setup, Ask several, approvals, the Library, and a Settings page (models for each agent, the OpenRouter key, how many agents work at once, old Library versions).

Not there yet:

- **No place in the app to add models or paste an API key.** OpenRouter is set up only by typing the commands above in a terminal.
- **The online copy doesn't work.** `trident.braynesnax.workers.dev` holds only the page, not the engine, so the Lead never answers there. Trident has to run on your own computer.

## Where it's headed

Today Trident is a working base: a Lead and its workers, a Library, separate workplaces, and one chat with the Lead in each. The goal is closer to Band's rooms and agents, plus PandaOS's Atlas and Canvas, with its own twists. Full notes: [docs/ideas-room.md](docs/ideas-room.md).

- **One room with everyone.** Talk to all the agents yourself, not only through the Lead, and let Codex send team messages too.
- **More agents.** Add several OpenRouter agents, each with its own model.
- **More for the Canvas:** a terminal card, and a browser an agent can drive. See [docs/pandaos-canvas-atlas-setup.md](docs/pandaos-canvas-atlas-setup.md).

## Privacy

Everything runs locally. Only Trident's own page can give it orders: other websites open in your browser can't change its settings, talk to its agents or read what it shows (they can only link to it). Current browsers also stop them from making Trident fetch anything for them. Prompts go only to the AI services you've signed in to (Anthropic, OpenAI and, if set up, OpenRouter). Trident always uses your own Claude sign-in and ignores any leftover settings that would send Claude traffic elsewhere.
