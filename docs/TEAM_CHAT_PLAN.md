# Team delegations in chats and Sessions: redesign plan

Status: proposed 2026-12-26. Max chose the count line for Sessions and is
trying the clickable demo; build once Max says go (WORK.md
`team-chat-redesign`). Nothing here is built. Once built, fold this
into [AGENT_TEAMS_PLAN.md](AGENT_TEAMS_PLAN.md) §8 and delete the file.

Max: "On mobile, if a agent is delegated to in a chat, that agent is pinned on
the bottom forever… clicking it opens the FULL session in the chat instead of
just switching to only that chat session… A started session nested under a
chat is not the same as a delegation from a team."

## The idea

A delegation is a conversation of its own. The lead's chat mentions it in one
line, and every place that shows it opens that conversation.

## What is wrong today

- **Phone, pinned forever.** `TeamTasks` renders every task the team ever had,
  after the last turn, whatever its state.
- **Desktop, opens inline.** `TeamTaskCard` expands to the agent's whole turn
  inside the lead's chat, and a working task is docked over the conversation.
- **A delegation's own chat is unfinished.** The desktop calls it "New
  conversation" and shows Ambio's instructions to the agent under "You".
- **Sessions.** The desktop leaves delegations out. The phone lists them as
  loose conversations: the host sends no link to the lead.

## The design

1. **In the lead's chat: one line per delegation**, under the lead's turn that
   handed it out: agent logo, role, title, a still dot and time while it works,
   a tick and how long it took when done. It stays there; it never moves, docks
   or expands. Failed, stopped and out of usage say so in words. A click or tap
   opens the delegation's conversation. An approval it waits on still shows its
   card under the line, so it can be answered without leaving the lead.
2. **Running now.** The Background tasks button counts running delegations too.
   Its list has a Team part and a Background tasks part. A row opens the
   conversation and has its own Stop. A finished delegation leaves the list, and
   with nothing running the button is gone. It turns gold when one needs you.
3. **The delegation's conversation** has the task's title, the lead's title
   above it as the way back, its own agent in the composer, and the lead's
   brief labelled "From the lead" without Ambio's instructions. Who took over
   after running out of usage, and where changes wait in a worktree, show here.
4. **Sessions: one count line** (Max, 2026-12-26, over a tinted team block).
   The first thing under the lead, "1 of 7 team tasks working", or
   "7 team tasks" when none is, in gold when one needs you.
   - It hangs on the same tree line as started sessions, with clear space
     between it and the lead's highlight: 5px above a 30px row on the desktop,
     a 46px row on the phone, which gains tree lines for started sessions too.
   - A click unfolds the tasks one level deeper on a line of their own, without
     logos: working and waiting first, then the newest finished, dimmer, each
     with its time. 29px rows on the desktop, 42px on the phone (44px to touch).
   - Opening a delegation unfolds it, and its row is highlighted.
   - **Phone rows** (after Max found the first demo cramped; needs Max's yes).
     Every title is one line, cut with an ellipsis. Under it go the status and
     how long, or when it last spoke. The unread dot is on the right, so it
     never moves the tree. A plain chevron folds, with no count or pill; a
     folded row says "3 sessions" beside its status. Only sessions that start
     nothing are separated by rules.
   - **Phone widths** (Max: horizontal space was still wasted). Cards sit 8px
     from the screen's edges with 10px inside; icons are 24px, nested ones 20px.
     A nested row's words start 60px into the card at every depth, so the
     team's tasks cost no more width than started sessions. Chats keep 14px at
     the sides, the composer 8px, with 2px between its buttons, so the agent's
     name has room.
5. **Motion:** a line fades in once. No sweeping light, no pulsing, no sliding.

## Build order

1. **Shared model.** Place each task by when it was handed out (replaces
   `taskPlaces`, which places by finish). The count line's words, order and folding as
   one tested function in `src/shared`, used by the desktop and the phone.
2. **Host.** `TeamTaskView` gains `client`, `createdAt`, `endedAt` and what the
   agent does now. A task's `ConversationSummary` gains its lead's id, role and
   state, kept apart from `parentId`. An older phone ignores the new fields; a
   newer phone with an older computer lists tasks as it does now.
3. **Delegation's conversation.** Title from the task; the brief split from
   `taskNote` by a marker stored with the message, not by matching words, with
   the known wording recognized for conversations already saved.
4. **Desktop.** The line, the Running now list, the header, the count line.
   Remove the dock, inline expansion, `ChatTaskActivity`, `CliTaskActivity` and
   their styles.
5. **Phone.** The same four, in the same release. Remove `TeamTasks`.
6. **Tests and docs.** Shared and renderer unit tests, `agent-teams.spec.ts`,
   host tests for old and new phones, DECISIONS, ARCHITECTURE, CHANGELOG.

## To settle while building

- Renaming, pinning and deleting a delegation from Sessions: rename only at
  first. Deleting the lead's conversation keeps doing what it does today.
- Unread: a finished delegation is not marked unread by itself, since the lead
  reports it. One that needs you marks the lead, folded or not.
