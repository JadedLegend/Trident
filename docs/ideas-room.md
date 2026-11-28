# Ideas: the shared room (from the user, 2026-11-28)

Kept here so none of it gets dropped. Nothing below is built yet.

## Look
- Party cards across the top, one per AI, each with its own account (inspired by a screenshot of someone's self-built multi-AI app).
- Bars on each card: plan usage left (HP-style) and conversation memory left (MP-style).
- Reasoning slider per agent: low / medium / high / xhigh.
- Dark, starry, glowing style.

## Messaging
- **Shared by default.** An agent's message goes to every agent in the project, not only the one it @mentions.
- **Private when it's only for the user.** The agent marks it "just for you" (a question, a decision, a heads-up).

## Cross-talk setting
- A setting for how much the agents talk to each other: turn cross-talk, feedback, discussion and ideation up or down.
- **Markers** on each message say what kind it is, for example: idea, feedback, question, blocker, FYI, for-you.
- The setting decides which kinds start a reply. Low: only blockers and questions. High: ideas and feedback get answered too.
- Guard against loops: "only reply if you add something new", and a limit on rounds before checking in with the user.

## Status on every reply
Each agent says, when it picks something up:
- **How long** it expects to take (rough guess).
- **Who it needs**, if anyone: another agent or the user.
- **What it's waiting on**, if anything.

Purpose: no agent sits idle waiting without anyone knowing why. Show this on the party card.

## Steering
- If agent A messages agent B while B is busy, the first time B just gets the message as normal.
- A can also choose to **steer** B's running session: "this is important to what you're doing", which reaches B mid-task.
- Needs a limit so agents don't keep interrupting each other (for example, steering only for blockers, or with user approval depending on the cross-talk setting).
- To check: Claude's SDK can take new messages into a running session; whether Codex can be steered mid-turn is not yet confirmed.

## Still to study
- PandaOS (Atlas, Canvas) and Band screens, properly this time. The user is reinstalling PandaOS and has a stronger reverse-engineering skill (`reverse-engineer-anything`).
