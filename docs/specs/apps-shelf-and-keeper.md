# Hand-off spec: an Apps shelf in Trident, promptmarry on it, then an app-making keeper

Written 2026-12-24 by Claude Code (Opus 5.5) for whoever builds this next (opencode, Codex or Claude). Michael is
switching tools because his Claude weekly limit is nearly used up. Read this whole file before starting.

## 1. Where Trident is now

- **Repo:** `JadedLegend/Trident`. Michael's own copy is `C:\Users\aLLIEDiNTENT\TridentIGuess\Trident`, on `main`,
  up to date with GitHub as of `d3574a9` (2026-12-24). He starts Trident with the desktop shortcut that
  `scripts\Install-Shortcut.ps1` makes (it runs `npm start` = `node src/server.mjs` in that folder). There are no
  GitHub Releases: **updating Trident means `git merge --ff-only origin/main` in that folder while Trident is
  closed.**
- **Just merged:** PR 5, the 007's page (agent builder) and the Dreamer; PR 6, Atlas page names no longer end in a
  dash. All 132 tests pass (`npm test`).
- **Not verified yet:** a real dream from start to finish, and live agent drafting. Both need a signed-in Claude;
  the test copies weren't signed in, and Michael's Claude Code login must be left alone ("carefully sequestered").
  First thing for Michael: open Trident, go to 007's, press **Dream now** once, and report what happens.
- **Michael's rules (from his CLAUDE.md, summarised; read his file for the exact words):** plain words; one task at
  a time; say what you checked. Changes go through a pull request you open yourself; give him the link; he merges.
  Push when a piece is ready, not after every small change. Handle git yourself and tell him in plain words.
  Before building a feature, trace the closest working example and wire the new one through the same paths for
  permissions, spending, saved records, retries and what people see. Switch on what you add and check it where it
  runs. Ask before deleting his material. At the end of a session: (1) what changed, (2) issues, (3) questions and
  proposed direction, and tell the keeper (`mine2ndmind-keeper`) the same.
- **Trident quirks that bite:**
  - `public/index.html` uses CRLF line endings. Edits must keep them.
  - `test/page.test.mjs` fails if the page or its styles ask any other site for anything (fonts are local).
  - `test/page-editors.test.mjs` cuts real functions out of `index.html` and runs them in `node:vm`; Atlas's
    mode/page may only change through `atlasShow`, `atlasAfter` and `openAtlas`. Follow the same style for new
    views.
  - `src/guard.mjs` refuses any request that isn't from Trident's own page. Read its header before adding routes.
  - Agents write to a Review area and Michael accepts (Atlas Review, 007's drafts with a revision `rev` and HTTP
    409 on a stale save, the Dreamer's ideas). New features that let an AI make things should do the same.

## 2. What Michael asked for (his words)

> "what about giving the option to set up a "keeper" or something, for trident, who could.. i mean i dont know how
> much control we can give. but it would be nice if even it could make like little apps that stay in the trident ai
> program. like. id use https://github.com/JadedLegend/promptmarry a lot more if it was in window i think. just an
> idea"

He called it "just an idea"; it has **not** been planned or agreed. Bring him the plan below before building, and
build in this order, one part at a time, each its own pull request:

1. **Apps shelf:** Trident can hold small web apps and show each one inside its own window.
2. **promptmarry on the shelf.**
3. **The keeper** (name not decided) that makes new small apps, which wait for Michael's OK.

## 3. Part 1: the Apps shelf

**Done when:** Michael clicks **Apps** in the sidebar, sees a card per app, opens one, and uses it inside Trident.
An app can't change Trident's settings, read its files or talk to its agents except through the few things its
manifest asks for, and Michael can see what those are.

### Where apps live
- `apps/<id>/` in Trident's root, next to `atlas/`, `agents/` and `library/`. Add `apps/` to `.gitignore`.
- Each app folder: `app.json` plus its built files (plain HTML/JS/CSS, already built; Trident runs no build step).
- `app.json`: `{ "name": "PromptMarry", "entry": "index.html", "description": "...", "abilities": ["ask", "lead-draft", "storage"] }`.
  Reject anything missing `name` or `entry`, or naming an unknown ability.

### The safety rule this design rests on
An app served from Trident's own address with normal page rights could call every Trident route: it could switch
permissions to Off and give the Lead orders. So:
- Show each app in an `<iframe sandbox="allow-scripts allow-forms">` **without `allow-same-origin`**. The app then
  runs with an opaque origin, so its requests to Trident's routes fail `guard.mjs` like any other site's.
- The app talks to Trident only with `postMessage` to the page. The page checks `event.source` is that app's own
  iframe, checks the action is one the app's manifest lists, and runs it through Trident's existing routes.
- Serve app files with a strict `Content-Security-Policy` (no outside sites, `connect-src 'none'`), so an app can't
  reach the internet or Trident directly.
- **Check in a real browser (not assumed):** with an opaque origin, the iframe's requests for its own script and
  style files will probably arrive with `Sec-Fetch-Site: cross-site` and `Origin: null`, which `guard.mjs` refuses
  today. Add one narrow exception: `GET /apps/<id>/<file>` for static files only, nothing else. Add guard tests
  for it, including that `/apps/...` can't reach outside the app's folder (`..`, encoded slashes, absolute paths).
  Also check how CSP `'self'` behaves in a sandboxed iframe in Edge/Chrome before relying on it.

### Abilities, first set (keep it small)
| Ability | What the app can do | Wired through |
|---|---|---|
| `ask` | Send a prompt to a model and get the text back | The same path Compare uses (`src/compare.mjs`: `askClaude`, `askOpenRouter`, Codex), so spending, model choice and usage show the same as elsewhere. Never hand the app a key. |
| `lead-draft` | Put text into the "Message to Lead" box of the open workplace | The page fills the box; **Michael presses Send**. The app never sends on its own. |
| `storage` | Save and load its own small JSON data | A new route that reads/writes `apps/<id>/data.json` only, size-limited, kept old copy like Atlas `.old`. |
| `workplaces` | Read the list of workplaces (name and id only) | Existing `workplaces` summary. No folders, rules or files. |

### What Michael sees
- Sidebar entry **Apps** ("Little tools that live in Trident"), under Library.
- The shelf: one card per app (name, description, the abilities it uses in plain words). Empty state explains how
  to add one.
- Opening an app: it fills the main area, with **Back to Apps** and the app's name at the top.
- **Add an app:** pick a folder (reuse `/folder/pick`), Trident checks `app.json`, shows the abilities it asks for,
  and copies it into `apps/<id>/` only after Michael says yes. Removing an app moves it to `apps/.old/`, like Atlas.

### Tests to add
Guard (the new exception and path escapes), the app file route, manifest checks, each ability refusing when not
listed, the bridge ignoring messages from anywhere but the app's own iframe, and the page's view switching in the
`page-editors` style. Then open Trident and use a tiny test app for real.

## 4. Part 2: promptmarry on the shelf

promptmarry (`JadedLegend/promptmarry`) is a Tauri v2 desktop app: a React + TypeScript UI (Vite) with a Rust
backend. Its UI talks to the backend only through `src/lib/tauri.ts`, 16 commands:

| promptmarry command(s) | Inside Trident |
|---|---|
| `list_target_windows`, `marry_window`, `unmarry_window`, `get_marriage_status`, `inject_prompt_to_married_window` (docking beside other windows and typing into them, Win32) | Not needed: the app already lives inside Trident. Replace "inject" with `lead-draft` (fill the Lead box) and a Copy button. Hide the docking bar in the Trident build. |
| `get_ponytail_review_prompt` | Move the prompt text to the TypeScript side (read `src-tauri/src` to find it). |
| `get_auth_status`, `start_openrouter_oauth`, `disconnect_openrouter` | Trident already holds the OpenRouter key (Settings). The app only learns "connected or not"; signing in happens in Trident's Settings. |
| `list_projects`, `save_project`, `delete_project` | `storage` ability. |
| `improve_prompt`, `run_brainstorm_council` | `ask` ability, with the engines Trident has (Claude, Codex, OpenRouter models). |

Plan:
- In the promptmarry repo, add `src/lib/trident.ts` with the same `api` shape over `postMessage`, and pick it at
  build time (for example `VITE_TARGET=trident`). Build with a relative base (`base: './'`) so it works from
  `/apps/promptmarry/`.
- The prompt-building logic for `improve_prompt` and the council lives in the Rust files (`advisor.rs`,
  `models.rs`, `openrouter.rs`; **not read yet**). It has to be moved to TypeScript so both builds share it.
- **Keep the standalone Tauri app working.** Michael uses it now; the Trident build is an extra target, not a
  replacement. That is a promptmarry pull request of its own, then Trident gets the built files.
- Done when Michael opens promptmarry from the Apps shelf, improves a prompt and sends it to the Lead box.

## 5. Part 3: the keeper that makes apps (after 1 and 2 work)

- A card on the 007's page next to the Dreamer, built the same way as the Dreamer (`src/dreamer.mjs`): one run at
  a time, a Stop button, a time limit, an append-only history file, and failures shown on the card.
- Michael describes a small app; the keeper writes it into a draft folder (`apps/.drafts/<id>/`), never into
  Trident's own code. Its Claude session may write only inside that draft folder (enforce it with the same
  `canUseTool` + `PreToolUse` hook check the Dreamer uses, `dreamerToolCheck` style).
- The draft waits for Michael like a 007's agent draft: he sees what it does and the abilities it asks for, tries
  it, then accepts (moves to `apps/<id>/`) or discards (kept in `apps/.old/`).
- **Name:** Michael said "a keeper or something". His Mine2ndMind assistant is already called the keeper, so ask
  him before naming it.

## 6. Questions for Michael before building

1. Is the order right: shelf first, then promptmarry, then the app-making keeper?
2. Which promptmarry parts matter most inside Trident: the prompt improver, the brainstorm council, or both?
3. What should the app-maker be called, since "keeper" is taken by your Mine2ndMind assistant?
4. Are the four abilities above enough to start, or is there something you'd want an app to do that isn't there?

## 7. Not checked while writing this

- How Edge/Chrome treat a sandboxed iframe's requests (`Sec-Fetch-Site`, `Origin`, CSP `'self'`); test it first.
- promptmarry's Rust prompt logic (only its file names and `src/lib/tauri.ts` were read).
- At startup Trident prints an SDK warning that `canUseTool` is skipped for the Lead's allowed tools (Read, Glob,
  Grep, WebSearch, WebFetch and its board/library/atlas tools). That is how the Lead was set up before 007's, and
  those tools are meant to be allowed; it is not new. Worth a look if an app ability ever adds Lead tools.
