# Trident

A personal multi-agent workspace that runs on your own computer. You say what you want once; a team of AI models from different companies plans it, builds it, checks each other's work, and shows you only what needs your decision.

It runs as a small local web page at `http://127.0.0.1:4317`, visible only on your machine.

## What it does

- **A Lead that plans.** Ask for something and the Lead writes a plan: the goal, one checkable "Done when" line, and short tasks with an owner each. Nothing starts until you approve it.
- **Workers from different vendors.** Claude, Codex, and any model on OpenRouter can take tasks. Each works in its own copy of the project (a git worktree), so they never trip over each other.
- **Cross-checking.** When a worker finishes, a model from a *different* company reviews it. Different models have different blind spots, which is the point.
- **Team talk.** Agents can message each other and the Lead while they work. Messages never interrupt anyone; they're read the next time an agent looks, so nobody gets stuck waiting.
- **Workplaces.** Separate studios, each with its own folder, team, board and chat. Removing one keeps its files.
- **Project setup.** A new workplace can start fresh, open a folder you already have (Browse picks it), or copy a project from its link.
  - Trident looks inside the folder and says what it found: git history, CLAUDE.md or AGENTS.md, the framework and how it starts.
  - You can add rules and knowledge files (notes, briefs, PDFs, images). Every agent in that workplace follows the rules and can read the files.
- **Overview.** Each workplace has an Overview page with tabs for Team, Rules, Knowledge, Folder and Goals. Change any of them later; rule and knowledge changes reach the agents from their next message or task.
- **The Atlas.** Each workplace has its own Atlas of short pages (requirements, goals, decisions, problems, sessions, insights), plus a Global one for everything else.
  - When a goal is finished, Trident writes down what was done.
  - When you decide something or the team learns something, the Lead writes a page. It waits in Review until you accept it.
  - You can write and edit pages yourself, and the Overview shows each project's pages.
- **Canvas.** Each workplace has a zoomable board of cards you can drag and resize: the chat with the Lead, the goal, team talk, activity, a browser (for example your dev server), notes, text, images, and frames that group cards.
  - Keep several canvases per workplace as tabs; each remembers its own layout.
- **Ask several.** Put one question to several models and see their answers side by side.
- **The Library.** A shared shelf of plain-text notes and skills, sorted into sections (frontend, backend, music, ideas, research), plus a guide every model reads when it starts. Agents can change any note, but only as a draft: you press Save, and the old version is kept.
- **Approvals.** Any risky command waits for you: allow once, deny, always allow, always deny.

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

### Adding OpenRouter (optional)

Type your key yourself; Trident never asks for it:

```powershell
setx OPENROUTER_API_KEY "your-key"
setx OPENROUTER_MODEL "qwen/qwen3-coder"
```

Restart Trident afterwards. The model setting is optional (`qwen/qwen3-coder` is the default).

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

Early and personal. Working: planning, workers, cross-checks, team talk, workplaces with project setup, Ask several, approvals, the Library, and a Settings page (how many agents work at once, old Library versions).

Not there yet:

- **No place in the app to add models or paste an API key.** OpenRouter is set up only by typing the commands above in a terminal.
- **The online copy doesn't work.** `trident.braynesnax.workers.dev` holds only the page, not the engine, so the Lead never answers there. Trident has to run on your own computer.

## Where it's headed

Today Trident is a working base: a Lead and its workers, a Library, separate workplaces, and one chat with the Lead in each. The goal is closer to Band's rooms and agents, plus PandaOS's Atlas and Canvas, with its own twists. Full notes: [docs/ideas-room.md](docs/ideas-room.md).

- **Party cards.** One card per AI across the top, each with its own account, showing how much of its plan and conversation memory is left, and a reasoning slider (low to xhigh).
- **A shared room.** Agents talk to the whole team by default, and mark a message "just for you" when it's only your business.
- **A cross-talk setting.** Turn the agents' discussion, feedback and brainstorming up or down. Each message is labelled (idea, feedback, question, blocker, FYI, for you), and the setting decides which labels get a reply.
- **Status on every reply.** Each agent says roughly how long it will take, who it needs, and what it's waiting on, so nobody sits idle without you knowing why.
- **Steering.** An agent can push an important message into another agent's running task, within limits so they don't keep interrupting each other.
- **Models and keys in the app.** Add agents, pick models, and enter keys from the interface.
- **More for the Canvas:** a terminal card, and a browser an agent can drive. See [docs/pandaos-canvas-atlas-setup.md](docs/pandaos-canvas-atlas-setup.md).

## Privacy

Everything runs locally. Prompts go only to the AI services you've signed in to (Anthropic, OpenAI and, if set up, OpenRouter). Trident always uses your own Claude sign-in and ignores any leftover settings that would send Claude traffic elsewhere.
