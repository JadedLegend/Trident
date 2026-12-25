# Trident hand-off (for opencode or any next agent)

Written 2026-12-24 by Claude Code (Opus 5.5). Read this first, then `docs/specs/apps-shelf-and-keeper.md` for the next feature.

## Overview
Trident is Michael's local multi-agent workspace: one Node server (`src/server.mjs`, 127.0.0.1:4317) and one page
(`public/index.html`). He states a goal; a Lead plans, workers (Claude, Codex, OpenRouter models) build in git
worktrees and cross-review; he approves. Pages: workplaces, Canvas, Atlas, Library, Ask several, 007's (agent builder
+ the Dreamer), Settings. Repo `JadedLegend/Trident`. No build step, no Releases.

## Run, test, update
| What | How |
|---|---|
| Start | Desktop shortcut (from `scripts\Install-Shortcut.ps1`), or `npm start` |
| Test | `npm test` (node --test, 132 passing at `d3574a9`) |
| Try without touching his copy | `PORT=4399 node src/server.mjs` in a worktree |
| Update his copy | Close Trident, then `git merge --ff-only origin/main` in `C:\Users\aLLIEDiNTENT\TridentIGuess\Trident` |

## Where things are
| Area | Files |
|---|---|
| Server routes (list at top of file) | `src/server.mjs` |
| Who may call the server (own page only) | `src/guard.mjs` + `test/guard.test.mjs` |
| Lead, team, board, workers | `src/lead.mjs`, `team.mjs`, `board.mjs`, `party.mjs`, `claude.mjs`, `codex.mjs` |
| Permissions (ask / auto / off) | `src/permissions.mjs`, `gate.mjs` |
| Atlas (pages, Review, `.old`, `.moved.json`) | `src/atlas.mjs`, `atlas-tools.mjs` |
| Library | `src/library.mjs`, `library-tools.mjs` |
| 007's agents and Dreamer | `src/agents.mjs`, `src/dreamer.mjs` |
| Ask several | `src/compare.mjs` |
| The whole UI | `public/index.html` (CRLF line endings), `public/*.css`, `canvas.js`, local fonts |

## Patterns to copy (don't invent new paths)
- **AI makes, Michael approves.** Atlas Review, Library drafts, 007's drafts, Dreamer ideas all wait for his yes.
- **Stale saves refused.** Edits carry a `rev`; the server answers 409 and the page offers "Load the newest version".
- **Old versions kept** (`.old/`), history files append-only, nothing deleted silently.
- **Dreamer safety:** plan (no internet) → research (web only) → write (no internet), so project details never reach a search.
  File reading exists but is off; turning it on is one list change.

## Tests that bite
- `test/page.test.mjs`: the page may not ask any other site for anything.
- `test/page-editors.test.mjs`: runs real functions cut from `index.html`; Atlas state changes only through `atlasShow`/`atlasAfter`/`openAtlas`.
- Keep CRLF in `index.html` or edits fail to match.

## Open problems
1. A real dream has never run end to end (needs his signed-in Claude). Ask him to press **Dream now** once.
2. Live agent drafting in 007's unverified for the same reason.
3. First start took ~7 minutes on his PC (2026-12-22); cause unknown.
4. Permission levels were reported to disagree across sources (2026-12-22); not re-checked.
5. Reviewers: Copilot and Codex out of quota; CodeRabbit doesn't auto-review (repo < 10 stars). Kody, Graphify, Cursor do run.

## Next
The Apps shelf → promptmarry inside Trident → an app-making keeper. Full plan, safety model and questions:
`docs/specs/apps-shelf-and-keeper.md`. It needs Michael's OK on the order and the name before building.

## How Michael works (his rules; full text in `~/.claude/CLAUDE.md` and his vault's `Atlas/Working with Michael.md`)
- Plain words, one task at a time, say what you checked. Give options and the smallest next step, not a build log.
- Every change goes through a pull request you open; give him the link; he merges. Push when a piece is ready.
  He doesn't use git himself: handle branches and explain plainly.
- Trace the closest working feature and wire new ones through the same paths. Switch on what you add and check it
  running; merged isn't done. Clean up after yourself; ask before deleting his things.
- **Leave his Claude Code login alone** ("carefully sequestered").
- Don't cut off long-term improvement for a shortcut. Don't steer him away from what he asks to build.
- Neutral default themes; purple as an accent only.
- End every session with: (1) what changed, (2) issues, (3) questions and proposed direction. Tell his keeper the same
  (`mine2ndmind-keeper` MCP, or `node C:\Users\aLLIEDiNTENT\TridentIGuess\Mine2ndMind\.agents\skills\mine2ndmind-notes\scripts\note-agent.mjs tell "..."`).
