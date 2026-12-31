# Changelog

All notable changes to Ambio are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[the rules in RELEASING.md](docs/RELEASING.md#version-numbers). Each release's section is shown
in the app as "What's New" after updating, so write it for users.

Group entries under `### ` headings and write each as `- **Short title.** One
line.`: What's New lays them out that way. Lead with what people can do, and
leave out details they would never look for.

## [Unreleased]

## [0.2.12] - 2026-12-31

### New

- **News from your other projects.** When an agent in a project you don't have open finishes or needs you, Ambio tells you and takes you there. A dot by the project name shows which projects have something for you.

### Fixed

- **Long conversations open on the phone.** A very long one used to cut the phone off from the computer. Now the latest messages come first, which is much faster and uses far less relay data. With its next update, the phone loads older messages as you scroll up, keeps conversations and their images so only what is new is sent, and clears out what you have not opened for 30 days.
- **System notifications only when Ambio is out of sight.** They no longer appear while you can see Ambio on another monitor, for a team's own tasks, or when an agent merely starts. They now say which agent finished or needs you, in which conversation, in plain words.
- **Agents finish their sheets.** Once everything on a sheet is built, the agent resolves it and it leaves your open sheets. A sticky note no longer keeps a sheet open forever, and agents can take back or change what they drew instead of leaving a second copy.
- **Auto opens systems sooner on a small map.** With a panel beside it, a system opens at the same share of the map as it does full screen.
- **Sheets keep their colours.** A system shown on a sheet without its parent is no longer grey.
- **New systems get a colour.** Every system added to the map gets one, whoever adds it, instead of only those from mapping. Systems already on your map without one get theirs when you update.
- **A team's agents start under their lead.** A task an agent hands out no longer appears as a nameless session first, and its pointer waits until the agent is running.
- **Only running tools shimmer.** Thinking and Working… stand still, on the computer and, with its next update, the phone.
- **A smaller project menu.** One line for each project, without its folder path.
- **Colours come along when a branch's map is merged.** A colour changed on a branch used to block the merge.
- **Your own approvals read as yours.** Allowing an agent to message or start a session now shows as "You allowed", and opens that session. It used to look like an update from another session.
- **Notifications show wherever you are.** They no longer depend on the map: with it narrow, closed, or a setup screen in front, they keep their full width on top of the window. An agent's question moves there too when its pointer has no room to ask.
- **Systems no longer overlap.** Systems an agent adds one after another, or that grow as files arrive, each keep a place of their own. A map that already has overlapping systems or files is put right when you open it.
- **Running out of usage closes the turn.** What the agent did folds into its Worked for line, with one quiet line saying when usage resets. The agent's own error is not repeated, and when it continues you see only the new turn. The phone gets this with its next update.
- **Long team lists stay short.** A session's team shows ten tasks, with a button for ten more. Sessions another one started now list the latest first.
- **Queued and steered messages look like your messages.** Both use the same card as everything else you send.

## [0.2.11] - 2026-12-29

### New

- **Messages between agents are easier to read.** A message from another conversation or a team's lead shows who sent it, keeps its formatting, folds when it is long, and opens the conversation it came from. The phone gets this with its next update.

### Fixed

- **Messages to Claude no longer sit at Starting.** When Claude answered a finished background task by starting another, your next message waited until that one ended, however long it took. It now reaches Claude right away.
- **Stop works on a message that has not started.** A message still waiting for its agent can be stopped.

## [0.2.10] - 2026-12-29

### New

- **Approve a whole plan at once.** A sheet with several changes has Approve all, and moves and renames are approved together with the rest.
- **Approve a plan by saying so.** Tell the agent to go ahead, and it records your approval on the sheet and builds.
- **Commands work anywhere in a message.** Type / after or between other words, on the computer or the phone. What you wrote is kept.
- **Agents ask with cards.** A question an agent needs answered before it can go on is a card with buttons too, instead of a line in its reply.

### Fixed

- **An agent's thinking time is the same on the map and in its chat.** Both count from the last thing it did or said.
- **Codex's images show once.** One it puts in its reply is no longer added again at the end.
- **Codex's questions can be answered.** One it asks while it keeps working is a card with its choices, on the computer and the phone, instead of a list in its text.
- **New questions scroll into view.** A chat you are at the end of follows a question or permission request.
- **Updates from other sessions look like updates.** A quiet line names the session and opens it, and says its turn ended instead of that it finished.
- **Messages from other sessions read as messages.** One that arrives while an agent works shows who sent it and what it says, without Ambio's own wrapping.
- **Pointers follow agents working in a copy of the project.** A teammate given its own copy to work in is shown on the map at the same files, instead of waiting in the corner.
- **Agents' pointers are sharp.** Their words and logos are no longer blurred.
- **An agent's thoughts are spaced apart.** Several in a row no longer run together.

## [0.2.9] - 2026-12-28

### New

- **Give a map clash to an agent.** When two branches put the same files in different systems, hand the choice to any conversation, or attach it to a message. Agents can now see and settle clashes themselves.
- **Settle map clashes on your phone.** Files waiting to be placed show above your sessions.

### Changed

- **A simpler agent pointer.** Each conversation has one pointer on the map, from the start of its turn to the end, at the file or system it is working on, with a few words on what it is doing. Point at it for more. It now follows agents that work through commands too.
- **Map clashes are a short table:** each file, and where each branch puts it. Press the one you want.
- **The branch button's arrow points at its menu** when it is open.

### Fixed

- **No second agent appears in a conversation you continue.** Its map changes were shown as another agent, which then stayed after the work was done.
- **Placing a file settles its clash.** The map's button kept asking after an agent had already sorted the files out.
- **Saving the layout no longer fails** when a system was removed at the same moment.
- **Codex conversations with images keep going.** A long conversation, or one with generated images, no longer stops with "Codex did not answer thread/resume" when you send the next message.

## [0.2.8] - 2026-12-26

### New

- **Use images from a conversation.** Right-click an image to copy it or add it to your message, or drag it to the message box. On your phone, hold it to copy, add or share it.

### Changed

- **Quieter, clearer notices.** Each is one line: a small sign, what happened, why, and its buttons beside it. A failure explains itself in plain words and leaves once you have had time to read it, and nothing that failed says Done any more.
- **An agent asks you from its cursor** when you are on its map, with the buttons right there. You get a notice only when its map is not in front of you. Approving a changed value during an investigation now works like any other question from an agent.
- **A clearer view of your team's work,** on the desktop and your phone. Each task the lead hands out is one line in its chat that opens the task's own conversation, where you see what the lead asked for. Running now, beside the agent, lists everything under way, with a Stop for each. Sessions counts a team's tasks on one line you can open.
- **More room on your phone.** Session titles stay on one line with their status under them, started sessions hang on a tree, and lists, chats and the message box use more of the screen's width.
- **The minimap matches the shape of your map,** without dark bars beside the view, and follows as you move the side panels.
- **No more lines racing between systems** when an agent edits code. Changed connections are in Review Changes.
- **Map merges stay out of your way.** A paused merge or a clash to settle shows on the map's button in the lower left, where you can open it whenever you like.
- **A quieter branch menu.** The toolbar shows your branch with a light: green when everything is committed, gold when you have changes, red when you need to merge. Arrows show commits to push and pull. Each worktree keeps all its buttons, without the extra labels and red warnings. Commit and Push sit side by side, and the branch is the menu's title.
- **One mark for new replies:** a small dot on Sessions, gold when an agent is waiting for you. Message Agent no longer shows a number.

### Fixed

- **An agent that is thinking no longer looks stopped.** Ambio shows what Claude is thinking, says when it is still writing a long command, and always says how long it has been quiet, on the desktop and your phone. Its cursor stays on the map until its turn ends.
- **Your team's results no longer appear as a long message from you** when they reach the lead while it works. The finished task shows as one line in the lead's work, at the point it came back, on the desktop and your phone.
- **Agents no longer stay on the map after they finish.** An agent could sit there thinking, without its session's name, when you came back to Ambio after a while in another app.
- **Map changes follow merged code.** They now arrive on whichever branch the code was merged into, also when a file was edited again before or after the merge. Changes from branches you already merged come in by themselves the next time you open the project. If something still waits, the map's button says which file and lets you bring it in now.
- **Files an agent lists for a new system go into it.** They used to be left out, so the system stayed empty.
- **An agent that links its work to a plan you have not approved is told so,** instead of "message not found".
- **Sheets are laid out like the map.** Systems on a sheet sit together at sizes you can read, and never cover each other. They used to be scattered across the space the rest of the map leaves, some of them tiny.
- **A lead remembers its team in long conversations.** When its agent summarises the conversation to make room, your next message reminds it which roles it has. Leads also hand over a little more of the work.
- **An agent changing a system goes to that system** on the map, also when it names it instead of pointing at it.
- **"Could not load notes"** no longer appears when a project is slow to open. Your sticky notes load once the map does, and again after a lost connection.
- **Projects with large folders you left out open faster.** Ambio no longer looks for services and databases inside them.
- **Images open whole, and you can zoom and move them.** Tall images used to be cut off. Scroll or pinch to zoom, drag to move, and double-click to go closer. On your phone, double-tap goes closer too.
- **Sessions always shows every conversation,** in an order that stays put. Older ones could be missing until you loaded earlier messages, and started sessions could change places.
- **Links to files on your computer** in an agent's reply open: videos and images large in Ambio, pages in the Browser panel, documents in their own app. Links to files outside the project used to do nothing. Right-click any link, picture or video to open it, show it in its folder or copy its path.
- **Load earlier messages** loads only the conversation you are reading.
- **Ctrl+K in the search bar** sits evenly between its divider and the edge.
- **Switching branches right after a commit** no longer fails with "The checkout changed".
- **Videos in a reply have one set of controls,** and all of them work: play, position, sound when there is any, and a button that opens the video large, then fills your screen.
- **Automatic team names follow the team's models** for teams made in earlier versions too, on the desktop and the phone. A name you typed stays yours.

## [0.2.7] - 2026-12-25

### New

- **Agents can read each other's maps.** Ask your main session about the maps of the agents it started: it reads each one's branch, as it stands, without changing it or what you see.
- **Switch agents in a team's conversation.** Choose another team or a single agent from the message box, on the desktop or your phone, without starting over. A single agent can take over once the team's tasks have finished.

### Changed

- **No more branch tags on the map.** Other branches' names no longer appear under systems. The branch menu still lists every branch and can show its map.
- **New look for the map label and the map switching notice,** which no longer covers the zoom control and also shows when you switch from the branch menu.

### Fixed

- **Switching maps is much faster in projects with many branches.** It waited behind Ambio's own check of every worktree, which took seconds and grew with each branch. Ambio also uses far less of the computer while such a project is open.
- **"Compacted the conversation" stays where it happened** in an agent's work, on the desktop and the phone. It used to sit at the bottom of the turn.
- **"Compacting the conversation" stays up until it is done.** It could vanish partway when the agent had just used a tool.
- **A folder that becomes a Git repository just as it opens** tracks its branch at once.
- **Tool calls in an agent's turn line up**, on the desktop and the phone. A single call and a run of them look the same, a long one stays on one line until you open it, and a run's calls start under its title.
- **Videos in a reply open large,** as images do, and carry on from the same moment. Full screen from there fills your whole screen.
- **The close button in Memory** has its mark in the middle again.
- **Claude Code's usage limits show again**, on the desktop and your phone, with its latest version.
- **Team edits reach open conversations.** Change a team and the conversations using it follow from the next message. Tasks already under way keep their agents.
- **Suggested team names stay current** when you change the team's models. A name you typed stays yours.

## [0.2.6] - 2026-12-25

### Fixed

- **Dictate for as long as you like.** Dictation no longer stops after a minute.
- **Screenshots in replies show up** when an agent writes a Windows path or one with spaces. Before, only the caption appeared, in brackets.
- **Longer messages.** A message can be up to 50,000 characters, about three times as long as before, in any language.
- **The context details stay on screen** when you open them from the top of the agent panel.
- **Dictation keeps your words.** It carries on when you minimize Ambio or change conversation, and closing the panel puts what you said in your draft.

## [0.2.5] - 2026-12-24

### New

- **Phone notifications** when an agent needs you, finishes or can’t finish. Only your iPhone can read what they say. Needs an Ambio account on your computer.
- **The Dynamic Island follows your work by itself** when you send a message or open a running conversation. Turn it off under Notifications on the phone.
- **Agents can start a session with one of your teams**, not only a single agent. Nobody on it gets more access than the agent that started it.
- **JetBrains AI Assistant and Air** can use Ambio. Turn it on in the IDE’s MCP settings after adding it.
- **A new Getting Started tour** that matches today’s Ambio. Answer an agent’s question on the map, step through a real recorded bug, and see Sessions and Memory. Find it under Help.
- **Follow an agent’s work on the phone as you do on the computer.** What it thinks and its grouped tool calls stay open while it works, then fold away above the answer.

### Fixed

- **Chats on the phone catch up in seconds** after you reopen the app or change networks, and say Updating instead of showing old work as still running.
- **See what the phone is connecting to.** Each computer spins while it connects, then lights up or turns red, in about ten seconds at most.
- **Conversations fade out under the header** on the phone instead of being cut off.
- **Wide tables and code scroll sideways** in replies on the phone. The fix in 0.2.2 didn’t work.
- **Session times line up with the arrow** in the phone’s list.
- **Your apps’ settings stay as you wrote them.** Adding or removing Ambio changes only its own entry, comments included, and tells you when it can’t.
- **The Agents page notices when Ambio is switched off or broken** in another app, and Repair fixes it. Test connection now tries what that app would run.
- **Copilot in VS Code and Devin on Mac** now find Ambio. Setups from earlier versions move over by themselves.
- **On Linux, agents can start Ambio while it is closed** when you use the AppImage.
- **Start Tutorial Over works on Windows** instead of failing to open the tutorial project.
- **Maps you import can be edited right away**, without a review in Source Control first.
- **Memory shows your project’s instruction files** before any agent is installed.
- **Nothing about your computer goes into shared project settings** when you add Ambio to Cursor, Copilot or Antigravity.
- **Less work while agents edit.** Adding a file or renaming a function no longer makes Ambio read the whole project again, so large projects stay quick and use far less CPU.

## [0.2.4] - 2026-12-24

### New

- **Hand a conversation to a team.** Pick a team in an open conversation and its lead carries on from there, on your computer or phone.

### Fixed

- **Teams on the phone** stay selected after the lead replies, and your next message goes to the team.

## [0.2.3] - 2026-12-24

### New

- **Set up agents in one place.** Set Up Agent… in the Agent menu takes you through signing in, a test message and mapping, for Ambio chat and every agent Ambio runs.
- **Agent colors you can trust.** In Settings, Agents, green means you can message it now, yellow has a step left, red can't start and gray isn't installed.
- **Agents stay up to date.** Ambio updates your agent CLIs while they are idle, so new models show up by themselves. Turn it off in Settings, Agents.
- **Exact model versions.** Menus say Opus 5.6 instead of Opus, and each finished turn says which model answered.
- **Map from your own terminal.** Setup shows how, and opens the draft for review when it arrives.
- **Update from the title bar.** When an update is ready, a small button beside the window controls restarts Ambio into it. Nothing covers your map.
- **Updates without the setup wizard.** On Windows, updating installs quietly and reopens Ambio. This starts with the update after this one.
- **Collapse the left sidebar.** The arrow at the end of its title bar closes it, and its icons open it again.
- **Release notes you can scan.** What's New groups each version's changes under short titles.
- **Connected computers come first on the phone.** A dot shows each one's state: green connected, yellow connecting, red offline. Hold one for details.

### Fixed

- **A calmer map drawing in dark mode.** The one on "Your architecture is ready" is no longer bright teal.

## [0.2.2] - 2026-12-24

### On your phone

- **Add a project.** Make a new one, or open a folder on a paired computer.
- **Edit a team.** Change its name, lead and roles, and each member's agent, model and effort.
- **See every paired computer.** Tap one at the top to show or hide its sessions. Hold it for details.
- **Explore from any conversation.** The folder button at the top opens the project's systems and files.
- **Start a conversation from anywhere in the list.** The button floats over your sessions as you scroll.

### Fixed

- **Wide tables and code on the phone.** They scroll sideways again, and table columns line up.
- **Explorer on the phone.** It stays clear of the screen edge and says which computer hasn't indexed the project.
- **Lists and sheets on the phone.** Sessions and tapped rows no longer cut off in straight lines.
- **Mapping reviews.** Finishing one opens the map you reviewed, with the right systems inside each host.
- **Dismissed hosts.** Their systems stay where they were.
- **Signing in with another account.** Approving in the browser after you switch now works.
- **Devices in Settings.** It no longer stays on "Connecting to the relay" for a phone paired over Tailscale.

## [0.2.1] - 2026-12-23

- Showing a system from a review, a search or a link right after closing a side panel now goes all the way in and opens it. It could stop short and leave the system shut.
- The map keeps its place again when a side panel opens or closes after you scroll during a camera move.
- A session started by another agent shows who started it, instead of **Untitled**, when the computer is busy.
- Project setup no longer suggests a linked worktree over the main checkout on Windows accounts with a shortened folder name.

## [0.2.0] - 2026-12-23

- Setting up a project no longer freezes Ambio while it looks through your folders, and both setup and indexing show how far they are. The first index of a project is several times faster.
- Agents can ask you something without stopping. The question sits on the system or sheet it is about while the agent carries on. Answer it there, in the conversation or on your phone, whenever you like, or press **You decide**. The conversation keeps your answer, with a check once the agent has it.

- Agents can see what you have open. Select some lines or a system and ask "what does this do?", or ask "why did that fail?" about your Terminal panel, with nothing to paste. Ask to be shown a system, sheet, file or their changes and it opens in Ambio, without interrupting what you are typing.

- Codex no longer mistakes the notes Ambio adds to a new conversation for part of your question.

- Codex 0.171 works at **Ask me** and **Auto** again. Ambio could not read its version, so turns at **Ask me** failed on Windows and **Auto** was missing.

- Ask an agent to split work into its own session, with any client. The new session is yours to open and steer, and the agent hears back when it finishes. At **Ask me** and **Allow edits** you approve each one first. Sessions sit under the one that started them, on the desktop and your phone, and the starter's name above the title takes you back to it.

- Agents can find and read what was said in your other sessions, with any client: "what did Codex say about the login bug?" They ask you before looking in another project.

- Drawings, Sessions and Infrastructure now share one drawer on the left, with a button for each at the top. Click a button to open its list, and click it again to close the drawer. Code has the same drawer for Systems, Files and Sessions. **Sessions** lists every conversation in the project by name and shows which are working, asking you something or have a new reply. Right-click one to rename, pin or delete it. It replaces the Agents strip beside the map.
- Start a conversation with the + above the Sessions list, or with **New Conversation** in the Agent menu (Ctrl+Shift+N, ⇧⌘N on a Mac).

- Muse Code CLI can use Ambio's tools. Current versions could leave them out of the conversations Ambio starts.

- When Muse Code CLI asks you a question or needs your approval, it appears as a card you can answer in the conversation, on the desktop or your phone. Before, it ended the reply.

- Send Muse Code CLI a correction while it works, from the desktop or your phone. You can also choose a thinking level, attach images it sees directly, run your Muse skills by typing `/`, and see your plan's limits in `/usage`.

- Muse Code CLI replies appear as they are written and are no longer cut short, and its steps show what they ran and what came back. If Muse is signed out, the reply says how to sign in.

- Sign in to Grok Build CLI from Ambio, in Settings → Agents, the agent's guide or a reply that failed because you were signed out. It uses Grok's own sign-in, shared with your terminal. Sending a message while signed out no longer opens a browser page by itself.

- Send Grok Build CLI a correction while it works, from the desktop or your phone.

- Choose a thinking level for Grok Build CLI models that have them, and see your Grok plan's usage in `/usage` and on your phone's Usage page.

- Ambio finds Grok Build 2 when it is installed under its new name, finds Cursor CLI on Windows, and no longer lists Cursor CLI when its command starts Grok Build.

- Sign in to GitHub Copilot CLI from Ambio, in Settings → Agents, the agent's guide or a reply that failed because you were signed out. It uses Copilot's own GitHub sign-in, shared with your terminal, and you can sign out there too.

- The GitHub Copilot CLI model menu lists only the models your account can use, instead of every model Copilot knows.

- `/usage` shows how much of your monthly GitHub Copilot allowance is used and when it resets. Your phone's Usage page shows it too.

- From your phone, send Codex and Antigravity a correction while they work, as you can on the desktop.

- Send GitHub Copilot CLI a correction while it works, from the desktop or your phone, and it adjusts in the same reply. Needs Copilot CLI 1.0.125 or later.

- GitHub Copilot CLI replies end when Copilot finishes speaking. Commands and subagents it leaves running show as background tasks, and you can send another message meanwhile. What its subagents say no longer mixes into the reply.

- Choose how much GitHub Copilot CLI, Grok Build CLI, Antigravity CLI and Muse Code CLI may do without asking: Ask me, Allow edits, Auto or Full access. Each asks you to choose once. A phone allowed full access can choose the level for each of them too.

- When Antigravity, Copilot or Grok asks you a question, it appears as a card you can answer in the conversation, on the desktop or your phone.

- Antigravity uses one connection for every model. You can change model in the middle of a conversation, corrections and approvals always work, and you no longer add Ambio to Antigravity first. Your earlier conversations continue.

- If an agent has lost its own copy of a conversation, Ambio gives it the earlier messages instead of letting it start blank.

- When an agent keeps a to-do list, a button beside the client shows the step it is on and how many are done. Open it for every step. It works on iPhone too.


- **Memory** shows what your agents remember about your project, and the instruction files each one reads, such as `AGENTS.md`, `CLAUDE.md` and Cursor's rules. Add, edit and delete the notes of Claude Code, Codex and Grok Build, and the ones Muse Code keeps in the project. GitHub Copilot and Devin keep theirs online, so Memory links to them. When an agent saves a note, it appears under the reply: click it to open it in Memory, or undo it. It is all on iPhone too, from the conversation menu.

- Codex now remembers across conversations in the sessions Ambio starts. It writes its notes in the background, which uses some of your Codex plan, and uses them in all your projects. Turn it off in Memory, under Codex.

- Grok Build now remembers between conversations in the sessions Ambio starts, unless you turned its memory off in Grok. Turn it off in Memory, under Grok Build.

- Search now finds what was said in your conversations, however old and with any agent. Press Ctrl+K (⌘K on a Mac), type a few words, and open a result to land on them, with arrows to step through the other matches. **Search all projects** looks beyond the open one. On iPhone, **Search sessions** does the same once the desktop app is updated.

- A conversation's top bar shows how full the agent's context is, on your computer and your phone. Open it to see what takes the space and when the agent compacts by itself. When an agent compacts the conversation, a note says so. Works with Claude Code, Codex, Antigravity, Copilot and Ambio chat.
- In a team conversation, a task you opened stays open when it finishes.

- Agents can leave commands and subagents running in the background. The reply ends and you can keep chatting; the turn that started them keeps shimmering and says how many still run. A Background tasks button beside the client, there only while something runs, lists each task with its output and its own Stop. When a task ends, a one-line note says so, and agents that report back do so as a new reply. Your phone shows the same, with the button beside the agent.
- Switching branches in a multi-repository project no longer treats matching files in different repositories as a rename. This prevents a branch-only system from lingering on the map after you switch away.
- On Windows, renaming a repository folder inside a project now preserves file identities for both styles of path separator.
- After an interrupted Git operation, Source Control shows any saved originals and helps you check whether a commit went through. Resuming keeps backups and leaves existing Git locks alone.
- Push sends only the reviewed commit to its tracked branch. If the remote doesn’t confirm the push, check for updates before retrying. Pull checks the branch again after fetching.
- Manual map export, preview and import now pause while Ambio catches up with a branch switch or offline update. If a different clone took the project's place, review it in Source Control first.
- Source Control checks the branch, staged files and edits again before applying a change. A rejected commit keeps your original staging. If a save interrupts a discard, Ambio tells you where to find any copy it couldn't restore.
- When a remote check fails, Source Control shows “Remote status unverified” and hides the cached push and pull counts until a check succeeds.
- Ambio follows a repository renamed inside a project when it can verify the checkout. If a different checkout takes its place, Source Control asks before reconnecting the map. If you removed a repository, you can continue without it. Setup includes independent clones and forks even when they share Git history.
- A folder of Git repositories now shares one map. Switching branches in one repository brings back its systems and file placements while the others stay in place. Shared systems keep their names across branches. Empty automatic repository frames stay hidden.
- Source Control groups changes by repository. Expand a row to switch branches, review files or commit to the named destination. The draft and commit button stay visible while you scroll through files. If the checkout changed since your review, Ambio pauses the commit and keeps your draft.
- When you merge code into a checked-out parent branch, Ambio brings over matching map edits for that repository. Conflicts wait for your choice. Undo checks which branch an edit belongs to, and deleted branches with saved edits can be reviewed on their parent.
- When Git merges a branch, Ambio keeps map edits tied to uncommitted files on that branch. It shows which file is holding them up and retries when both branches have the matching version.
- Agents can leave commands and subagents running in the background. The reply ends, you can keep chatting, and each task stays in a row above the message box with its time, output and its own Stop. When a task ends, agents that report back do so as a new reply. Running tasks also show on your phone.
- Ambio uses Git's local history to find the parent map of a branch created in a terminal. When it detects a reused branch name, it offers the previous map for recovery. A detached checkout remembers separate edits at each commit.

- Branch maps now reject edits sent to missing worktrees. A failed map merge rolls back and shows what went wrong. If a choice has changed since you opened it, Ambio asks you to review it again.

- From a source checkout, you can now use `scripts/portable-map.mjs` to share systems and file assignments as a plaintext JSON file. Preview an import before applying it and undo changes in Review Changes.

- On iPhone, Explorer can now search and open files when your computer uses a shortcut path for the project folder.

- On iPhone, long conversations put less load on your computer. Ambio checks for a lost connection while you’re using the app, catches up without flashing through missed updates, and remembers recent messages when you switch chats quickly.

- On iPhone, Explorer remembers open folders while you switch tabs or search. Keep scrolling to read more code and select lines across pages. If the file changes between pages, Explorer asks you to reload. Replies that arrive behind conversation search stay unread until you return to the latest messages.

- On iPhone, a small **New** divider marks the first reply or message since your last visit. Use **Explore project** from the conversation menu or the composer to browse systems and files, search code and attach a file or line range. **Continue on desktop** opens the conversation and any selected lines on your paired computer. Explorer and handoff need the updated desktop app.

- On iPhone, choose **Follow on Lock Screen** in a running conversation to see the agent, timer and status on the Lock Screen and Dynamic Island. Optional previews let you open a question or send a suggested answer through Ambio. Background updates require a relay with Apple push support.
- Zooming out after selecting a connection on a sheet no longer snaps the camera back to it, and the map zoom shortcuts and Fit view are no longer undone by an automatic fit that was waiting.

- Showing every connection on a large sheet is many times faster; on very large
  maps it no longer hangs Ambio.
- Zooming the map is smoother, most of all with every level open.
- Ambio stays smooth while an agent works, and the map no longer zooms to fit
  new files while you are using it.
- The loading bar shown while switching branch maps moves again.
- Every Settings page now shares one layout, saved teams show the lead
  branching to every role, and MCP servers lists your servers first. Account
  shows how much relay you have used, and dropdowns no longer cut off words.
- Escape closes the New Project dialog, the menu bar keeps its font on the
  Set Up Agent screen, and right-click menus match the other menus.
- Menus, dropdowns, search and dialogs now ease into place like the side
  panels, and still close instantly. They appear without motion when Reduce
  motion is on.
- Every dropdown now opens Ambio's own list, and the interface zoom slider
  matches the map's depth control. On a planned class, each member shows
  whether it is public or private again, and the list names each choice.
- Agent buttons, connection cards and the account card in Settings and agent
  setup now have the same crisp corners as the rest of Ambio, and the menu bar
  and project switcher menus have the same solid shadow as panels on the map.
- Images in a project's READMEs and other Markdown documents now show in the document reader instead of their alt text, when the image is a file in the project.
- The document reader reads READMEs the way GitHub shows them. Links to other files work: documents open in the reader, code opens in the code view (at `#L10-L20` lines), folders in your file manager, and `#section` links jump to the heading. Nested and task lists, footnotes, `> [!NOTE]` callouts, math, `:emoji:` shortcodes, Mermaid diagrams and README HTML (centred logos, `<details>`, `<kbd>`, line breaks) all render. Badges and other images on the web show as their words and open in your browser, since Ambio loads nothing from the internet.
- Fixed **Try again** on failed or unanswered agent turns so clicking it sends a fresh turn in the same conversation with your original attachments, sheet, and options while keeping the failed run in history. Expired Claude Code logins now also show Ambio's sign-in prompt and can be retried in place after signing in via Ambio or the terminal.
- On iPhone, answer a single question from Needs you or tap Write a reply to answer in the conversation. Working shows the current step and elapsed time. Swipe left to pin or archive on this phone, or hold to rename on both devices.
- Agents can make you an interactive page, such as a chart you can hover or a
  clickable mockup, as an HTML file. Its reply shows a button that opens the
  page in the Browser panel, and agents can open such pages there themselves.
- A Browser panel opens beside Message Agent and Terminal. Preview your app
  on a local port (type `5173` or `localhost:5173`) or keep docs open while
  you work, with tabs that each project remembers. Local links in agent
  replies open there, Ctrl+click an address in Terminal to open it, and
  Ctrl+F finds text in the page. New tabs list the dev servers running on
  your computer, the address bar suggests pages you have visited, pages
  zoom with Ctrl+ and Ctrl- per site, and downloads go straight to your
  Downloads folder. Clear the browser's data in Settings, Privacy & Data.
- Agents can use the Browser panel while you watch: open your app, read the
  page, click, type, choose from lists, hover, scroll, wait for something to
  appear, upload a file (you approve each upload), run JavaScript, check the
  page's console and network requests, view it as a phone or tablet or in
  dark mode, and take screenshots they can show you in their reply. Each
  agent works in its own tab, marked with a sparkle, signed out of your
  sites unless you choose otherwise in Settings, Privacy & Data; an agent
  asks before using one of your tabs. Click in an agent's tab, or Take
  control, to drive it yourself, then Hand back.
- Comment on a page in the Browser panel: click an element or drag over an
  area and write what should change; it goes to Message Agent with a picture.
- Pages in the Browser panel can show alert, confirm and prompt dialogs, which
  previously were silently cancelled. Closing the last tab closes the panel.

- On iPhone, see the latest three steps while your agent works. Tap a step for
  details or the elapsed time to revisit earlier work after the reply arrives.

- On iPhone, the first message appears in place of the new conversation artwork.
  If sending fails, the text and attachments return to the composer.

- On iPhone, tap a sent photo to zoom and swipe through the message’s attachments.
  Preview text files or share and save documents. Small phone and laptop icons
  show where you sent each message.

- On iPhone, feel a light tap when you send or approve a request and a
  quieter tick when you change models or drag a client into a new position.

- On iPhone, scroll back while an agent works and tap the down arrow to catch
  up. A small laptop marks messages sent from your computer.
  Search within a conversation, swipe left to reply, or hold a message
  for a pop-up menu to copy, reuse or fork it. Text drafts stay on your
  phone. Code snippets now have syntax highlighting, a copy button and a
  full-screen view.

- Make an agent team from your phone: in the agent picker, open Teams and
  tap New team, name it, choose who leads and who does each role, and it is
  saved on your computer for the phone and desktop alike.
- The phone keeps your conversation list and recently opened conversations,
  so they open at once and stay readable while your computer is out of
  reach; reconnecting fetches only what changed. When the computer can't be
  reached, a quiet line says so instead of a flickering banner, and the
  phone no longer asks you to sign in on every launch when you already are.
  In the camera sheet, pinch to zoom and tap 1× to zoom back out.
- On the phone, the camera opens in a sheet over the conversation, and a
  photo you take joins the message at once. The message box moves with the
  keyboard instead of trailing it. The Add sheet puts Camera, Photos and
  Files on top, with Access, Plan first and Own worktree as switches below.
  The conversation's ⋯ button drops a small menu, and Rename and Changes
  are redrawn.
- On the phone, agent teams set up on your computer show up in the agent
  picker. Pull down on a project to check for new chats. The project menu
  shows recent projects first, a conversation opens with placeholders
  while it loads, and the review cards and session count are gone.
- Drag Message Agent or Terminal all the way left to tuck the map into a
  narrow rail. The Drawings and Infrastructure tabs stay in place as
  the map snaps closed. Use either panel alone or split the space between
  them. Drag any empty part of the rail to the right to reveal the map,
  or click the bottom arrow to return to your saved panel widths.

- In conversations on the desktop, each reply shows when it came, and hovering
  a message or reply shows Copy and Fork from here. Forking a reply starts a
  new conversation that carries the old one up to that reply; forking your
  own message carries what came before it and puts the message back in the
  box to change. Token
  counts and Show output are gone.
- On iPhone, dictating shows a live waveform that moves with your voice,
  with a Done button. The message box is one row under what you type: a plus
  for photos, files, access, Plan first and worktrees, then the model,
  dictation and send. Problems show as an alert instead of coloured text.
- Running out of this month's free relay no longer cuts your phone off
  mid-turn. What your computer is working on keeps streaming to the phone
  until it finishes; then the relay pauses until the reset, and the phone
  still shows your computer as connected. The phone tells you once, in an
  alert, instead of a banner that stays.
- On iPhone, swipe through your agents and hold a logo to drag it into
  place. Choose a model and its reasoning effort in one sheet. Teams show
  the same split logos as on your computer. Three clients appear around a Y
  with the lead on top, and four appear in a grid.

- Settings has an Account section: sign in or create your Ambio account, see
  your plan and this month's relay use, get or manage Ambio Pro, see your ways
  to sign in, sign out, and delete the account.
- The Ambio app opens on signing in or creating your free account, then walks
  you through connecting your computer step by step. Tailscale or your own
  relay, without an account, is still there at the bottom of the first screen.
  Pairing a phone asks nothing: it can use all your projects, and each chat
  chooses what its agent may do.
- The homepage browser tab now shows just “Ambio”.

- [useambio.com](https://useambio.com) now lets you explore the systems and files inside Ambio’s Index Daemon. Open the proposed Rules Engine directly on the map, watch the 30-second desktop walkthrough and replay a debugging session in the desktop Investigations panel.

- Phones can reach your computer without Tailscale, through a relay you set in
  Settings, Devices. Sessions between the phone and the computer are now
  encrypted end to end, so the relay cannot read them. The relay can be
  self-hosted (`relay/`).
- Ambio's relay works with a free Ambio account: sign in on the phone (Apple
  or an email code) and on the computer (Settings, Devices, through the
  browser), to the same account. Free includes a monthly relay allowance;
  Ambio Pro, bought in the iPhone app or on the computer, lifts it, and new
  accounts start with 14 days of Pro. Running out stops only the relay.
  Ambio itself, Tailscale and self-hosted relays need no account.
- The iPhone app can attach photos and files to a message: tap the paperclip to
  choose from your photos, take a photo, or pick a file. Each one uploads to your
  computer while you write, and the agent receives it like an attachment from the desktop.
- The iPhone app has dictation: tap the microphone in the message box and speak.
  Your words appear in the draft as you talk, transcribed on the iPhone itself, and
  nothing is sent until you tap Send.
- The iPhone app can start a conversation with a team and follow its tasks: who
  does each, how it stands, open it, or stop it. A task waiting on you says so,
  on its row and on the team's conversation in the list.
- The iPhone app shows plans agents drew that wait for you; approve them, or say
  what should change, and the agent goes on.
- The iPhone app can be paired with several computers and shows all their
  conversations in one list, each project named with its computer. Start a
  conversation in any computer's project; the Computer screen shows each one and
  when it was last connected.
- The iPhone app can start and continue Ambio chat conversations, choosing the
  connection and model; they show on the desktop like any other.
- While an agent works, the iPhone app can send it a message straight away (for agents
  that take one, such as Claude Code) or queue it for when the agent finishes. Your
  computer sends queued messages itself, and holds them if the turn was stopped or failed.
- The iPhone app marks conversations with something new since you last looked.
- When an agent is signed out, the iPhone app says to sign in on your computer.
- A chat permission answered on the computer now shows on the iPhone as allowed or
  denied rather than cancelled.
- In the iPhone app you can rename a conversation from its menu, and the name shows
  on the desktop too (and a desktop rename shows on the phone).
- Typing / in the iPhone app's message box lists the agent's own commands and skills
  (Codex skills with $), as on the desktop.
- File names in an agent's reply on the iPhone link to that file's change.
- The iPhone app's Computer screen shows each agent's usage and the conversations
  waiting for it to reset; a waiting conversation offers Continue now and Don't continue.
- The iPhone app shows what an agent without access levels may do, such as full access.
- The iPhone app opens on a project with a day or night lookout illustration.
  Switch to All projects for a searchable inbox, or answer a permission
  request from the project screen. Model, access and message options stay
  visible while you chat.
- Closing Ambio ends remote access and stops its agents on all desktop platforms.
  Minimize the window to keep Ambio available.
- On Windows and macOS, Settings > Devices can keep this computer awake while
  it is plugged in and available for remote access. The display can still turn off.
- The iPhone app shows the pictures agents put in their replies, as your
  computer does. Tap one to see it full size. Videos show as a card that says
  they play on your computer, so none are sent to the phone.
- Agents can show you pictures and videos. Ask for a chart, diagram, mockup
  or screen recording and the agent saves it and links it; Message Agent shows
  it in the reply. A click opens an image full size, and videos play in place.
  Every agent Ambio runs is told it can do this, and images Codex generates
  appear at the end of its reply. Images and videos on the web stay links.
- Ambio has a dark mode. Choose System, Light or Dark in Settings, Appearance;
  System follows Windows or macOS. Dark is near-black and grey with Ambio's
  teal for what you can act on, and the map goes dark with it: systems keep
  their colours, files stand out from the systems that hold them, and sheets
  stay blueprint.
- Agent buttons in setup and Settings use one color code: grey when the agent
  is not on this computer, yellow when it is but Ambio is not added or needs
  repair, green when Ambio is added. A CLI no longer shows green just for
  being installed.
- Every CLI Ambio runs has Refresh models in its model list, which asks the
  CLI itself again, so models from an updated CLI show up right away.
- The Windows installer now looks like Ambio and lets you choose where to
  install. It can add the ambio command to PATH, so ambio . in a terminal
  opens that folder in Ambio. Settings > Advanced adds it later, without
  editing PATH by hand.
- The phone app now feels like a chat app: New conversation opens a chat, the
  message box holds the agent, model, access and Plan choices, you can switch
  to any agent your computer offers, and each conversation shows what it
  changed. The access level, model and effort you choose are remembered on your
  computer, so the desktop and the phone start from the same ones.
- The phone now shows every conversation on your computer, not only the ones
  it started: conversations started on the desktop, Ambio chat, and replies
  you send from the desktop into a conversation the phone began, with their
  titles, what they are doing and what they are waiting on. You can stop them
  and answer their questions from the phone.
- The Ambio phone app grew into a full companion. Home shows what needs you,
  what is working and what finished; you can start a conversation with the same
  model, effort, access, plan and worktree choices as on the computer; replies
  read as formatted text; and you can review what a conversation changed, the
  architecture first, then each file's diff.
- When an agent cannot start or stops with an error, the conversation now says
  why, for example that Claude Code needs updating, instead of only that it
  stopped without an answer. An error the agent printed twice is shown once.
- A turn sent with /plan is now recorded as a plan turn everywhere, the
  desktop, the phone and the agents' history, instead of through the old
  Ask, Propose and Build modes. Turns saved before this update are not
  shown as plans.
- An agent that asks for permission or asks you a question now waits until you
  answer, instead of taking no answer as a no after two minutes. Stopping the
  turn still ends the wait.
- Ambio now runs on a current Electron (45, with Node 24), which brings
  Chromium's security and rendering fixes.
- Pressing Redo (or Undo) twice quickly no longer repeats the same map change.
- Escape on a help popover closes only the popover, not the panel behind it.
- Settings, Devices prepares for the Ambio phone app: turn on remote access
  (over Tailscale only), pair a phone by QR code, and choose which projects it
  may use and the most an agent it starts may do.
- Message Agent shows slash commands for the current client and connection,
  with live updates and a refresh action. Standalone commands run once.
  **Send next** queues a command without interrupting the active turn.
- Codex runs `/review` directly and offers `/compact` in ongoing App Server
  conversations. Browse Codex skills with `$`. Muse also offers native
  `/compact`, and Ambio chat can run direct commands from its bundled agent.
- Set up Ambio’s tools for Antigravity and Cursor directly from their CLI
  cards in Settings. The conversation warning opens the right card and
  clears as soon as Message Agent sees the registration.
- Teams and the Message Agent sidebar share the same model lists, so a
  refresh in either picker updates both.
- Settings → Teams lets you create custom roles and edit preset roles. Each
  role's message guides the lead, its assigned agent and its backups. The
  lead and backup leads can also have their own message.
- Files an agent creates and places in a system now show up in that system
  right away, instead of waiting in Unsorted until you reload.
- After the tour, Ambio says once that this is a pre-1.0 preview, with links
  for reporting problems and contributing.

## [0.1.0] - 2026-12-03

The first public preview of Ambio, for early testers.

- A team's tasks now sit open in the conversation like the rest of Message
  Agent, with a rule down their edge instead of boxed rows and panels.
- Teams in the agent menu, and the Message Agent badge for a team
  conversation, now show the lead's and the builder's logos split by a slash
  instead of only the lead's.
- Transcribing dictation now shows a single spinner on the microphone button
  instead of three separate indicators.
- The GitHub README now includes a launch film, screenshots and a quick
  start for installing Ambio and mapping your first project.
- On Windows, opening Investigations, running an investigation or stopping one
  no longer flashes empty terminal windows.
- Message Agent and Terminal now share a compact 34 px top bar, and Message
  Agent replaces its top-left box icon with the conversation's client icon
  (splitting diagonally across multiple clients when a conversation switches
  agents).
- Fixed the black strip along the bottom of the terminal, styled the terminal
  shell profile selector to match the rest of Ambio, and capped sidebar widths
  in Code view so Review Changes and the Systems/Files explorer are never
  covered or squished.
- Mapping a project now gives each top-level system its own color, shown in
  Mapping Review and kept when you approve it; sub-systems take shades of it.
- Saved investigations play back in the investigation card alone: Play/Pause,
  the recorded branch and Exit sit on the card, and the separate timeline bar
  is gone.
- Client icons in agent setup load inline and pre-decoded so they appear right away when opening the page.
- A project no longer shows an agent active after its agent's turn was cut off
  by Ambio closing: the turn ends as soon as Ambio starts again.
- Grok `/plan` and guided setup mapping stop if the read-only sandbox is
  unavailable. On Windows, Ambio asks you to choose another agent for these tasks.
- Ambio chat on a ChatGPT connection now offers each model's thinking levels in
  setup, the message box and Agent Teams, and runs at the level you choose.
- The Ambio chat connection picker in setup now matches the rest of the app.
- The canvas nesting depth control now appears on new and flat maps locked to
  Auto rather than hiding until nested items exist.
- Fixed Antigravity CLI usage checks, model refreshes, and agent starts flashing
  a Windows Terminal window on Windows, and updated Antigravity usage checks to
  use `agy usage --json`.
- Clicking a documentation file chip (such as `README.md`) in an agent reply,
  message attachment, or project search now opens that document directly in
  Documents (or in Code when Code is already open), and unplaced source files
  open in Code instead of failing to focus on the map.
- Before mapping, Ambio explains what the selected agent can read, what may
  reach its model service, and when Claude Code runs with full access.
- Installers package the app and its runtime resources without duplicate
  OpenCode binaries or files from the developer's checkout.
- Teams: one agent plans and others do the work. In Settings → Teams, choose
  a lead (for example Claude Code on Opus) and the agents it can hand work to
  (an executor on Antigravity, a reviewer on Codex), each with backups. Choose
  the team in the message box's agent menu and talk to the lead as usual. It
  hands out tasks with only the brief each needs, and their results come back
  to it. One conversation shows everything: the team under its title, each
  task where the lead started it with its agent's live work, and the results
  going back to the lead. Any agent Ambio runs, and Ambio chat on any
  connection, can lead or execute.
- In the message box, a team is listed by its name. Choosing it hides the
  model and thinking choices, since the team sets its own, and offers Edit
  team, which opens its page in Settings.
- A team's task is one row in the conversation: the agent's logo, its role,
  the title and the state. Open it to see the agent's work. While it works it is
  pinned under the conversation; when it finishes it takes its place there.
  Agents' replies show their client's logo. A reply in
  a team conversation stays with the team. Fixed: a team's helper could never
  start, which showed as its backup being out of usage.
- Each agent on a team runs at the access level you set for that agent in
  Settings → Agents, as it would on its own, so a helper is no longer refused
  because the lead uses a level its client lacks. A helper that could not start
  no longer stays on the agents rail as if it were working.
- A team task's long reply (a code block, a long command) no longer makes the
  whole conversation scroll sideways; it wraps or scrolls inside its card.
- Settings → Teams is one row per role. Each agent is chosen as in the
  message box: client (with its logo), Ambio chat's connection, model and
  thinking, on one line, with backups under it. Saved teams show the lead and
  each role side by side. Choices in Settings open Ambio's own menus, and its
  switches look like switches.
- Running out of usage is handled for every agent. The turn says the agent is
  out and when it resets, and Ambio picks the conversation up again by itself
  once it does (turn off "Continue after a usage reset" in Settings → Agents to
  leave it to you). In a team, a task whose
  agent runs out moves to the next backup in the same conversation, and a lead
  that runs out hands the conversation to its backup lead.
- Selecting infrastructure in the sidebar now highlights the code that uses
  it instead of drawing lines: those boxes are outlined, everything else
  dims, and a count on the edge of the view points to any that are off
  screen. Panning stays smooth on projects with lots of infrastructure, and
  nothing covers the file names. Hover an outlined box to see what it does
  with the resource, in plain words like "Reads or writes its data".

- Scanning code leaves architecture to agents and explicit map edits. Upgrading
  clears unconfirmed automatic groups and keeps indexed files and authored systems.
- Source Control shows branch search and “Up to date” beside the branch name.
  Branch-switch errors stay visible above the scrolling branch list.

- The map stays smooth while agents work. An agent's edits no longer send the
  map back to "Preparing map", a file that changes redraws only its own card,
  and the agent panel no longer re-renders the whole conversation on every
  save. Agent cursors, and the file cards they open, now play one step at a
  time, and panning the map never moves them.
- An agent's changes now appear where its cursor is: it flies to the file it
  edits or creates and the system it adds, and the change shows as it lands,
  with its new connections running out from there. Files no longer carry a
  change label or a coloured dot; the cursor says what the agent is doing.
- Agent cursors set out from their session's square on the strip and fly back
  into it when the turn ends. Their tag names the conversation, says what
  they are doing in one phrase and, while they think, what they are thinking
  or running. The trail follows the cursor, the endless ping is gone, and no
  line is drawn between files hidden inside a closed system.
- The Properties panel now sits beside the agent panel instead of under it,
  and the map's minimap, zoom controls and agent strip move aside for it. A
  link to something on the map in a chat reply just takes you there; open
  Properties from the right-click menu.
- Pin a conversation to the agent strip so it stays, remove one you are done
  with, or bring an older one back: right-click its square, or use the
  conversation's menu in the agent panel. The strip itself is redrawn in
  Ambio's paper style, says under each square whether it is working, ready
  or asking, and its card says what the conversation is doing right now.
- The agent that mapped your project no longer shows up as a conversation or
  lingers on the map once mapping is done.
- Opening or creating a project from Ambio's home screen, Open Folder or Open
  Recent goes through mapping again. Opening a file or folder from your file
  manager or the command line still starts straight in Code.
- Every branch has its own map. An agent working on a branch or in its own
  worktree changes that branch's map, not main's, and its map still picks up
  what changes on main. When the branch's code is merged, its map comes with
  it: changes land as ordinary edits you can review and undo, and the few
  that clash with yours wait for you to pick a side.
- A strip beside the map shows every agent session at once: who is working,
  who needs you (with a count), whose reply is ready, and which branch each
  is on. Click a session to open it; if it works on another branch, the map
  switches to that branch's map without losing your place. The strip stays
  when you fold the agent panel away, so the map can take the whole window.
- Other branches' work shows on the systems it touches, in the colour of the
  agent working there; click it to see that branch's map. Each agent's cursor
  appears on its own branch's map.
- Run as many agents at once as you like: several Ambio chat conversations and
  other agents can all work in the same project, side by side.
- You can watch agents work on the map. Every agent at work has a cursor in
  its own colour, with its name and what it is doing, that glides to each
  file it reads or changes. A file read inside collapsed systems lifts out
  where you can see it, and an agent working off screen waits at the edge of
  the map until you click it to go there. A file changed inside a collapsed
  system is lifted out the same way, showing what was done to it, instead of
  being outlined where it hides.
- Map changes come alive as they happen. A renamed system flips its letters
  over to the new name like a departures board, a system or file moved elsewhere glides there and its new home
  pulses, and a removed system dissolves. Reduced motion turns this off.

- Opening an entry in Review Changes now frames and highlights everything it
  changed, not just its first change. Choose one change to focus on it.

- Automatically placed Floor systems fit their contents when nested, and new
  empty systems start compact. The layout stays consistent after refresh.

- The Floor updates immediately when an agent nests a system. Previously
  placed systems move into their new parent.

- Review Changes reads each map change as a sentence, such as "Moved
  routes.test.js to HTTP Interface", with where it came from underneath. A
  removed system no longer says "ungrouped"; it says what moved out of it, or
  nothing when it was empty.

- Source Control shows a cleaner branch header and larger change rows.
  System names are in file tooltips, the commit box grows as you type,
  and Open in editor takes you to Ambio’s Code workspace.
- Agents and the canvas agree on Unsorted from the first indexed file.
  Assigning files to a system updates the bin immediately. An architecture
  system can use the same name as a Git repository.

- Removed the Hot and Active file badges, heat borders, and Churn readout.
  Use Review Changes to revisit recorded edits.

- Reopening a CLI conversation after choosing Ambio chat restores the CLI
  client and clears the incorrect “Choose an agent” warning.

- Ambio chat uses the shared composer menu with Client, Connection, and
  Model rows. Manage ChatGPT subscriptions, usage, and API keys in
  Settings → Connections.

- Ambio starts with a smaller bundle, loads recent project summaries in the
  background, and avoids redundant map work when reopening a project. Projects
  also open when Ambio’s preferred service ports are already in use.

- Pan with the arrow keys after clicking empty canvas or tabbing to the canvas.

- Drag a Message Agent or Terminal divider near the halfway or two-thirds mark
  to snap it into place. The edge pulses as it snaps. Conversation text and
  terminal rows fit the new width when you release the divider.

- Use the sidebar button in the Drawings header to make room for the canvas.
  Infrastructure stays accessible at the left edge and can open on its own.

- Fixed background Git commands flashing console windows when Ambio gains focus on Windows.

- Open Message Agent and Terminal side by side in Map or Code and resize and
  close them independently. Their headers share the same height and action
  icons. Terminal can narrow to 180 px and keeps scrollback without a visible
  vertical scrollbar.

- The toolbar project title keeps its clean readout look with a subtle hover
  highlight, only lists other projects in the switcher, and closes cleanly when
  clicked again.

- Model thinking summaries in Ambio chat and Codex now render as plain prose
  without bold formatting or `**` markers.

- Click the minimap to jump to an area, drag to pan, or scroll over an area to
  zoom there. Arrow keys pan when the minimap has focus.

- Removed the `AI` badge and file count chip from system folder tabs so more
  room goes to the system name.

- Styled the browser sign-in confirmation page for Ambio chat's ChatGPT
  connection with Ambio branding, light and dark theme support, and clear
  return-to-Ambio instructions for both completed and cancelled sign-ins.

- Fixed Ambio setup and connection repair for Claude Desktop's current Windows
  data folder. Agents connected to a development build can also start the
  backend while Ambio is closed.
  Ambio now also refreshes existing JetBrains and known workspace entries so
  they can start the backend the same way.

- Simplified the Drawings header by removing the sheet count.

- Click the project name in the toolbar to switch projects from Map or Code.

- Dictate messages with the microphone beside Send. A waveform shows your
  microphone input while words appear in the draft. Stop brings back the
  composer immediately while Ambio recognizes the last words on your device.
  Use /worktree to start an eligible new conversation in its own checkout.
- When a system or file leaves a frame, the members Ambio placed close up
  behind it and the frame tightens around what is left, so no empty hole
  remains. Anything you placed or sized yourself stays exactly where it is,
  and Undo puts everything back.

- Fixed a brief flash of reply text while the Working timeline closes.

- Agent turns open their Working timeline automatically and show thinking
  inline. When the turn finishes, the timeline closes before the reply appears.

- The map keeps the same spot centered at the current zoom when you open,
  close, or resize the Message Agent and Terminal sidebars.

- Messages to an agent no longer have an Ask, Propose or Build choice. Write
  what you want and the agent works out whether to answer, plan or make the
  change; how much it may do is set by its access level. Type /plan to have it
  plan first and wait for your go-ahead, for that message only.

- Open folders directly in Code and map them later. The unmapped Floor keeps
  indexed source in Unsorted and offers Map Project.
- Open UTF-8 files directly in Ambio from File → Open File, the command line,
  desktop drops or the desktop’s Open With menu. Code browses project files on
  disk and opens loose files in standalone tabs. On Linux, enable Desktop
  integration in the AppImage’s Advanced settings to add Ambio to Open With.

- Ambio chat now reads your project's `AGENTS.md`, `CLAUDE.md`, or `CONTEXT.md`
  and keeps its built-in coding guidance, so a new conversation starts out
  knowing how the project works.

- Opening an empty sheet while the Floor is still framing no longer leaves
  the camera waiting on the old view.

- Agents use far fewer tokens when adding infrastructure. They search the
  service catalog instead of reading all of it, and a mistyped service gets
  the closest matches back.

- Live agent activity shows each thought and group of tool calls in order.
  Running calls stay visible as the agent moves between thinking and tools.

- Finished agent turns show one reply and one activity disclosure. Open
  **Worked for…** to see thinking, progress updates and tool calls in order.
  Consecutive calls fold together. This also applies to Ambio chat and
  Copilot CLI's print fallback.

- Message agent drops per-turn Accept result and Request changes controls.
  Send feedback as a follow-up in the conversation. Turn details still show
  sent sheet comparisons and saved feedback.

- Antigravity reasoning appears as it streams. Running tool calls shimmer in
  Message agent, including long calls with no output yet.

- Message agent uses one button for Send and Stop. CLI turns show Starting as
  soon as you send. During a turn, Send queues the follow-up below the agent's
  activity. Use Steer now on the queued message to send it immediately.
  Stopped turns keep their messages and activity. Review Changes shows what
  changed across turns.

- In Message agent, thinking and tool details start collapsed for every agent.
  A subtle highlight passes through the live activity text. Click the summary to open the details.

- Claude Code, Codex, and Antigravity sign-in controls now fit their agent
  guides, Settings cards, and failed turns.

- Sign in to Codex with ChatGPT from Ambio. The same account works in the terminal.
- Sign in to Antigravity with Google from Ambio.
- Sign in to Claude Code from Settings → Agents, its guide, or a failed turn.
  The sign-in is shared with Claude Code in your terminal.
- Ambio is now open source under the Mozilla Public License 2.0 instead of
  the GNU AGPL v3.0.

- The branch list also shows branches that are only on GitHub or another
  remote, marked "on origin". Choosing one checks it out on this computer
  and switches the Floor to it. The list updates when Ambio finishes
  checking the remote, and branches deleted there drop out of it.

- Review Changes is now a history you can look back on whenever you want,
  instead of a list to work through. Each agent turn shows what it changed on
  the map and in the code, including edits made by scripts, and opening a file
  shows its diff in Code. Commits and uncommitted work are listed too. It opens
  in Map and in Code, and nothing needs to be marked reviewed.
- Search the project stays beside Terminal in both Map and Code and searches
  the whole project from either view.

- Code fills the workspace with a resizable Systems / Files explorer, a single
  tab strip above the editor and a status bar below. Switch between Map and Code
  while keeping your edits, terminal sessions and agent conversation open.
  Right-click source to save, ask an agent about it or show it on the map.

- Mapping puts your whole app on the host that deploys it. When Railway
  or a similar host builds and serves the project, every part it ships now
  goes inside it, frontend included, not just the server.

- Agent reasoning and tool details show inputs, outputs and changes without
  Show on map buttons.

- An agent's turn no longer jumps around as it starts answering. Its steps
  ease shut instead of snapping closed, and they fold away as soon as the
  answer arrives, rather than springing back open under the answer until the
  run ends.

- Every piece of infrastructure now has a profile that you and your agent
  fill together: a database's tables and schema, a host's services and the
  variables to set, a queue's topics. Each type has its own, and providers add
  what is particular to them, such as an Azure tenant or a DynamoDB partition
  key. Plan a resource before it exists, see who wrote each detail, and keep
  what you wrote when the code changes.

- Agents Ambio runs start on your request straight away. Claude Code, Codex,
  Antigravity, Copilot, Devin, Grok, Muse, Cursor and Ambio chat are given your
  message, attachments, sheet and the conversation so far, with no work-order
  ID to look up first, and their answer is what they write. This saves a few
  steps and tokens on every turn, and no more invented "checks" under Details.
- Agents in other apps, such as Claude Desktop, Cursor or VS Code, are asked in
  those apps. They keep Ambio's tools, and the map updates beside them as they
  work. Message agent no longer copies handoffs or sends to watching sessions.
- Deleting a sheet or discarding an unfinished architecture draft opens an
  Ambio confirmation dialog with Cancel focused first.
- Text boxes, including Message agent, check spelling as you type. Right-click
  for corrections and editing actions in Ambio's own menu style.
- The Floor pings as Ambio chat and connected agents read files, including
  files inside collapsed systems. Read pulses trace the node's outline in
  blueprint ink. Activity labels shrink to a dot, then an outline, as their
  target gets smaller. Click a label or dot to open the conversation step.
  Disk changes animate where they happen.

- Harbor opens through Getting Started and stays out of project lists.
- The Getting Started guide stays in place between Branches and
  Investigations. Going back from Code and terminal closes the terminal
  sidebar before Investigations opens.
- If Terminal fails to load, its sidebar shows the error and can be closed so
  the workspace and Getting Started tour stay available.
- The Tutorial cursor label uses the Ambio logo during the practice conversation.
- Getting Started preserves the Floor camera between the first two lessons,
  supports keyboard panning, and opens centered Search with the guided result
  available as soon as it appears. The practice turn uses the Agent Inbox and
  animates thinking, reads, and an edit preview on the map. The Loyalty review
  shows the built system once, with the original plan in Turn details.
- Getting Started keeps instructions visible alongside Search and Code, and
  guides you to one file and one search result. The Floor shows camera
  controls first, and the file move uses Ambio’s normal drag and drop.
- Getting Started offers a guided tour of Ambio in Harbor, a sample project.
  Move a file on the Floor, send a practice message and watch the agent cursor,
  then approve a proposed system. The tour also shows Code, sheets, Review
  Changes, Source Control, infrastructure and investigations. Open it again
  from Help, or choose Start Tutorial Over to reset Harbor. Skip it during
  setup or use Exit tour at any point, including while a panel or dialog is
  open. The tour keeps its examples in view on compact windows and makes
  the highlighted actions easier to read.
- API Gateway is no longer treated as hosting. It is listed with your services
  as a gateway, never drawn as an empty frame, and mapping places the code
  behind it on what runs it, such as Lambda. A built frontend served by a CDN
  is placed on that CDN.
- A hosting platform with nothing on it is no longer drawn as an empty frame
  after Confirm All. It stays in the Infrastructure sidebar as "not on the
  map", with Show on map for when you want to drop systems into it.
- Dropping a note, file, system or host onto a closed system puts it in that
  system. It used to fall through into a system folded away inside it.
- The Documents reader no longer shows HTML comments, such as the markers
  Ambio keeps around its rules in AGENTS.md. Comments inside code still show.
- In Mapping Review you can drag a host frame, and a host no longer shifts
  when you move a system near it. The Depth fader and Fit are beside the
  minimap there too.
- Mapping Review is quieter: the step label, the key hints, the note beside
  Done Reviewing, the Host tags and the "add a subtitle" prompts are gone, and
  the list draws a line for each level a system sits inside.
- Mapping Review and a newly mapped Floor arrange hosts with the systems
  around them: a host takes the place of the systems it runs, at its real
  size, instead of leaving gaps where those systems would have stood. Review
  now also places connected systems near each other, as the Floor does.
- An agent's thoughts are formatted like its messages: bold, lists, code and
  maths render instead of showing their raw marks, and each of Codex's thoughts
  sits on its own line.
- Docker containers are named "Docker", with which one shown underneath
  ("llm-manager", or the Compose service that builds it) instead of
  "Docker / llm-manager". The mapping agent can give a container a clearer
  subtitle, and you can rename it in the inspector.
- Agents always use the Ambio that is running. Opening Ambio updates where
  each agent finds it, so a moved or second install no longer leaves agents
  on another copy's tools.
- Mapping waits for Ambio to finish reading the project, including its
  infrastructure, so the agent sees where the code runs. It places services
  on their hosts (Railway, Vercel, Docker...), Review shows them inside those
  frames, and dropping a system in or out of a host changes where it runs.
  The first Floor opens with the reviewed hosts already holding their systems.
- Mapping Review opens with its list folded at the top level. Hosts appear in
  the list holding their systems: keep a host to approve it with what it
  runs, or dismiss it and its systems stay on the map without it.
- The home screen scrolls when your recent projects do not fit the window, a
  project's actions menu opens upward near the bottom of the window, and
  searching projects keeps the screen steady without layout shift when the
  list empties.
- When an agent finishes mapping, setup unrolls a blueprint of the map and
  stamps it, with how many systems were proposed, who mapped them and how long
  it took, right above the button that opens the review.
- Open either repository in a multi-repository project to stage changes,
  commit, manage branches, and sync its remote. Review its branches and see
  linked worktree changes on the shared Floor.

- Selecting Antigravity automatically loads your models and slash commands from
  the signed-in CLI. Ambio reuses saved choices for 24 hours, then checks for
  updates the next time you select Antigravity or reopen the agent panel.
  It automatically rebuilds older model lists that could contain only one
  conversation's choices.
- Mapping Review shows how many indexed source files the proposal covers.
  The mapping agent can find missing paths before submitting.
- On the Floor, overlapping inferred repository frames move clear of reviewed
  systems. The Repositories menu can jump to a repository's frame.
- Confirm All lays out Docker, Kubernetes, and other hosts alongside systems
  and notes without overlap. Hosting detection now reads Docker build inputs,
  Azure Static Web Apps upload paths, and Kubernetes workload source evidence.
- Open Codebase on the launcher can open a local folder or clone a Git
  repository into a folder you choose and take you straight to project setup.
  The clone dialog shows when downloading starts and displays Git’s percentage
  when available.
- Build replies complete automatically. Message Agent counts unread replies,
  and View changes opens available code edits and map changes when you want
  to inspect them. Checks-only replies keep their details in the conversation.
- Type /usage to see how much of your agent's plan limits you have used and when
  they reset, or /usage-all for every installed agent at once: Claude Code, Codex and Antigravity read directly, Devin and Cursor
  from their own /usage, and where Copilot, Grok and Muse show theirs. A limit
  past 80% is called out.
- Copilot, Devin and Grok's own commands appear in the / menu, and Copilot gets
  attached images.
- Use the Depth fader beside the minimap to show more or fewer nesting levels
  on the Floor and sheets. Uniform ticks scroll at a fixed spacing on deep maps.
  Auto rests at the top of the rail and the deepest level rests at the bottom.
  Drag slowly to step through levels or flick to move several at once.
  Press the Fit icon below the rail to frame the map.
- Infrastructure detection reads infrastructure as code: AWS CDK, CloudFormation
  and SAM, the Serverless Framework, Terraform, Bicep, Kubernetes and Helm,
  wrangler and firebase.json, plus deploy steps in CI. Functions show the files
  they run, and tables, buckets, queues, routes and schedules appear on their
  nodes.
- About 80 more services are recognised, including Amazon Bedrock, Cognito, API
  Gateway, SNS, EventBridge and Transcribe, Google Cloud Run and Vertex AI, Azure
  OpenAI and Entra ID, Cloudflare D1 and KV, Gemini, Mistral and SQL Server.
- A file that uses several AWS services through boto3 or the AWS SDK now shows
  all of them, and a client Ambio does not know is named instead of guessed at.
- Services called over plain HTTP are found from the URLs in your code, and the
  OpenAI client pointed at Groq, Meta, DeepSeek, Together or another compatible
  provider shows that provider rather than OpenAI.
- Infrastructure detection also reads pyproject.toml dependencies, Django
  settings, compose environment variables and emulators, and migrations in
  deeply nested folders, and lists MongoDB collections from Mongoose models.
- Quarkus and Spring projects show the services their extensions and
  application properties configure, such as Azure OpenAI through LangChain4j
  or MongoDB through Panache, with collections from entity annotations.
- Secret stores are infrastructure: Vault, AWS Secrets Manager, Azure Key Vault
  and Google Secret Manager appear when your code or deployment reads from
  them, listing the secrets it needs by name (never their values).
- APIs Ambio has no entry for still appear, one per vendor, when your code
  calls an api.<vendor> address, with the matching API key. The email provider
  behind an SMTP connection is named (Gmail, Microsoft 365, SendGrid).
- Files that only call an AI or database adapter are shown using it, no longer
  implementing it.
- ROS 2 robotics projects show their topics and which nodes publish and
  subscribe to each, including web pages connected through rosbridge, plus the
  Foxglove bridge.
- Type / in the message box for commands: /ask, /propose and /build switch the
  turn, /new starts a conversation, /attach adds context, and the chosen agent's
  own commands and skills are listed too; the agent runs one before your request.
- Agent replies and sticky notes render inline and display LaTeX math, including
  GitHub's math syntax.
- The code editor has richer Dark Modern syntax colors across all indexed
  source languages, plus matching bracket colors by nesting depth.
- Claude Code, Codex and Antigravity see attached images directly instead of
  opening them from a file. Hover an attached image to see how the chosen agent
  will get it.
- Attachments: the remove button shows on hover. With images attached, the other
  attachments stack three high beside them. The full-size view has arrows (and
  the arrow keys) to step through every attached image.
- Add an MCP server once and every agent gets it. In Settings, MCP servers,
  paste what the server's instructions say to add (its `mcpServers` JSON or a
  `claude mcp add` command), for all projects or the projects you tick. Claude Code,
  Codex, Antigravity and the other agents you've connected to Ambio get its
  tools as Ambio tools while Ambio is open. Each server starts once and is
  shared by all of them. Ambio chat and every agent Ambio runs get them too, and
  each call asks you first. Type /mcp in the message box, or choose Agent > MCP
  Servers…, to open them.
- Attached images show as thumbnails; click one to see it full size. Everything
  attached to a message sits in one row you can scroll sideways, and each item
  has its own remove button.
- Right-click editor sidebar items for contextual actions. Show in Files and
  Show in Systems jump directly to the same file in the other tree.
- Open the editor with **Code** on the toolbar. Its left sidebar groups
  source files and sticky notes by system, with a separate Documents group.
  Branch guides show nesting, and switching tabs keeps the sidebar in place.
- The editor sidebar has a **Files** tab for browsing indexed files and
  documents by their actual project folders.
- The Documents button opens the project reader while you review a proposed map.
- Mapping explains blocked project writes and failed commands. If Antigravity
  stops before submitting while its session is still open, Continue mapping
  picks up with the same conversation and draft. Start over creates a new run.
- Project mapping now uses the same transcript as Message agent, with streamed
  Markdown, collapsible thinking and steps, and expandable tool inputs and results.
- Halved the border thickness on the agent choices in project setup.
- Sticky notes can be drawn and resized much smaller, with text and paper scaling together.
- Drag with the toolbar Note tool to set a sticky note's size as you place it.
- Fixed a canvas crash when deleting a sticky note.
- Sticky notes render Markdown on the canvas. Double-click a note to read or
  edit it with a live preview in the same tab strip as your open code files.
- Attach files, folders and screenshots to a message: drop them on the message
  box, paste them, or choose Files… or Folder… under Attach context. Pasting a
  long block of text attaches it instead of filling the box.
- Attach context in Message agent finds systems, infrastructure, files and
  functions as well as sheets, and is shorter on words.
- Unsorted and Documents open right above their buttons, also when the agent or
  terminal panel is open.
- The Agent Log is gone. What an agent outside Ambio does with Ambio (from a
  handoff, or Claude Code, Cursor or a terminal session on its own) now shows in
  Message agent as steps you can open, with what each call asked and returned,
  and Show on map.
- Find in project (Ctrl/Cmd+K) is simpler and finds more: sheets, what is
  drawn on them, sticky notes, agent conversations and saved investigations,
  alongside systems, infrastructure, files, functions and classes. Each group
  keeps its heading in view as you scroll.
- The + beside Overlay sheets lets you start a blank sheet or a live copy of
  the whole Floor. Naming a new sheet can be cancelled with its × button.
- The toolbar no longer repeats the open sheet's name; the sheet rail shows it.
- A system that grows when files are added to it stays inside the system
  around it: that parent keeps its size and shrinks its contents to fit.
  Systems that had already spilled out are put back when you open the map.
- Opening Message agent no longer flashes the "Copy the handoff myself"
  introduction before your agent is picked.
- A step names a file by its name, with its folder after it, and long steps
  wrap instead of being cut off. A system named inside a bold title stays
  bold and reads as part of the title, still clickable.
- An agent's work is easier to follow while it runs: no more status lights,
  pills or "done" labels, each step says once what it did, and every step,
  Ambio's own calls included, opens to show what it was asked and what came
  back. Thinking is easier to read, failed steps are marked, and the Details
  box reads as plain sentences.
- Commit from Ambio: the Source control panel lists every changed file with
  the system it belongs to, lets you stage, unstage or discard each one, and
  commits with your message (Ctrl+Enter). Click a file to open it.
- Antigravity CLI no longer warns that Ambio must be added to Antigravity in
  a new project when Ambio is already in Antigravity's settings.
- The branch menu is now a compact Source control panel that matches the
  Drawings sidebar: the branch and its switcher at the top, one Push, Pull or
  Publish button, then Remote, Changes and Worktrees sections.
- The top bar is reorganised: your project and branch sit at the left above
  the sheet list, then a Select / Lasso / Note tool switch, Review Changes and
  Investigations, Search in the middle, and Terminal and Message Agent
  together on the right. Fit is now a button under the minimap.
- New Note tool: choose Note, then click the canvas to put a note exactly there.
- Find in project (Ctrl+K) now opens with your systems and infrastructure
  listed, so you can pick one without typing.
- Review Changes shows Hide seen after you mark a change seen. Clear filters
  appears when a filter such as System is active.
- Sheets show only their own scope. New sheets from a selection keep the
  Floor spacing and size of the selected nodes and open centered on them.
- Review Changes has a simpler header, styled filters, and a Hide seen toggle.
  Disclosures across Ambio use the same outlined chevron, and labels use
  spacing and punctuation instead of middle dots.
- Review Changes opens a fresh report in the workbench style. Internal edits
  show when they are the only changes, agent reports fold beside their
  evidence, and Mark reviewed clears the report. Filtering keeps the map
  on the selected change.
- Review Changes distinguishes links added or removed within an existing
  dependency from a dependency that appeared or disappeared.
- Terminal tabs stay on one line with a slim horizontal scrollbar, and the
  active tab stays in view when you switch sessions or resize the sidebar.
- The top title bar's underline now extends all the way across to the right edge
  under the Windows minimize, maximize and close controls without being cut off.
- Removed the passive setup and indexing status indicator from the top title bar.
- Field Agent 04 is gone from project setup. Connector details open beside the
  choices on wide screens and below them on narrow screens.
- Thicker borders make the connector status colors easier to see in project setup.
- Ambio keeps its loading screen visible until the launcher or project view is
  ready, including when reopening the last project.
- For agents whose models have a thinking level, such as Antigravity, you now
  choose the level at the foot of the model menu, and the model button shows
  it. The separate thinking dropdown in the message box is gone.
- An agent's work now happens in the conversation: while it works, what it
  says and does streams into its own reply, in the same style as its answer,
  instead of a small "is working" box. When it answers, the work folds into a
  "Worked for …" line above the answer that you can open. This is the same for
  every agent Ambio runs and for Ambio chat.
- While an agent works, its messages lead and the steps between them fold into
  one line, such as "Thought, ran 3 commands and read 2 files", that opens to
  every step. Thinking is labelled as thinking, and nothing is cut short: long
  replies, thinking and commands show in full, and the conversation follows the
  agent as it works.
- Codex and Antigravity CLI conversations have the same clean message box as
  Claude Code: the "Codex options" panel and Antigravity's "Full access" line
  are gone. To have Codex review your current changes, send `/review`.
- The message box is less crowded: the access menu and the info button are
  gone from it. The first time you pick an agent Ambio runs, its guide asks
  what it may do without asking (Auto is recommended where the agent has it,
  Full access otherwise) and nothing is picked for you. To read a guide again
  or change the level, hover over the agent in the agent menu and press its
  info button, or open Settings → Agents and select the client.
- Antigravity CLI's calls to Ambio's tools now show which tool and what it
  was asked to do (for example "edit_systems · abort_session") in the
  conversation and the mapping log, instead of a bare "call_mcp_tool".
- "Antigravity ACP agent" is gone from the agent list: Antigravity CLI already
  uses Antigravity's interactive connection for the models it offers.
  Conversations started with the old entry continue under Antigravity CLI.
- Project mapping's live log now reads like the conversation: the agent's text
  appears once, as it finishes writing it; each command and file shows whether
  it ran, finished or failed; Claude Code, Codex and Antigravity tools get the
  right badge; and paths are shown inside your project. Mapping with
  Antigravity's Gemini connection no longer waits on a permission request
  setup cannot show.
- Answer Codex's structured questions in the conversation, using its choices or
  your own words. Newer Codex versions keep Auto available from the tested
  0.162.1 baseline; agent discovery no longer holds up the agent list. Long runs
  keep their history while releasing completed activity from the live cache,
  and updates to earlier activity keep the quiet-run notice accurate.

- When Claude Code asks you something, the question appears in the
  conversation with its choices: pick one, several where it allows, or answer
  in your own words. This works at every access level, Full access included.
- A permission request or question goes away when its turn ends or you stop
  it, for every agent, instead of waiting until it times out.
- Claude Code's activity now shows each command with its output and exit code,
  each edit with its diff, and the tokens a turn used, like Codex. Running,
  done and failed read the same for every agent.
- Qualified native Codex versions now offer Auto in the shared access menu,
  with native review decisions shown in activity. Ask me and Auto keep sandbox
  boundaries on Windows; unsupported policies fail without granting Full access.
  Child-agent activity identifies who did the work, scoped mapping enables only
  Ambio's MCP tools, and long runs retain activity beyond the old 400-item limit.

- Antigravity's Gemini conversations now work like Claude Code and Codex:
  choose Ask me or Full access beside the model, watch its reply as it is
  written, and see each command and file edit as one line that updates in
  place, with its output, exit status or diff a click away, plus the tokens
  the turn used.
- Choose how much Claude Code may do without asking, beside the request type:
  Ask me, Allow edits, Auto (Claude's own safety check) or Full access. What
  it asks appears in the conversation for you to allow or refuse.
- While Claude Code works you can keep typing: your message joins the turn
  under way and shows in its activity once Claude has read it. Its reply
  appears as it is written.
- Claude Code runs started from Ambio can now use the MCP servers you set up
  in Claude Code, not only Ambio's.
- Stopping a Claude Code run now asks Claude to end its turn instead of
  killing it, so the conversation continues cleanly on the next turn. A run's
  activity also shows what Claude's subagents are doing.
- Antigravity now chooses its connection from the model you select: supported
  models get thinking controls, approval requests, corrections while working,
  and expandable tool output and file changes. Other models retain the CLI's
  full-access connection. Existing conversations keep their connection, and
  Ambio never silently retries through another one.
- New Codex conversations use the installed CLI's native App Server, with live
  text, corrections during work, command output, diffs and token usage. Codex
  options offers native code review, and Ask me or Full access come from the
  same access menu as Claude Code. Existing conversations
  keep exec; new conversations can choose it explicitly for compatibility.

- Investigations now follow a sequence of animated step cards, with clear
  phase headings and separate finding and suggested-fix cards. New steps queue
  with time to read; browsing pauses following, with previous/next controls,
  a step index and Latest step to catch up. Following no longer pauses on hover,
  focus or evidence clicks; Resume advances queued work immediately. The card
  uses available height above floating controls, with a compact header, one
  bottom control bar and full descriptions. Code links show one clear filename.
  Evidence stays expandable in one scrolling body. Saved recordings expose all
  steps immediately; carousel and timeline navigation, map state and play/pause
  stay synchronized. Pagination dots have a pill-shaped active marker and
  nearby chevrons; replay playback buttons stay in the timeline. Reply in chat keeps delivery status and unsent drafts when a case ends
  or changes.

- Terminal controls now fit in one compact top bar with shell options tucked
  into a menu and no footer. Terminal and agent messages share a saved sidebar
  width and switch in place without overlapping animations. Opening and closing
  either sidebar retain their slide animations.
- Fixed the empty strip during sidebar motion: the canvas now expands and
  contracts with the moving sidebar edge throughout opening and closing.

- Fixed Review Changes appearing selected while closed. Its highlight follows
  the open panel, and clicking it again closes review without accepting changes.
- Added sticky notes on the Floor and sheets with automatic text saving and shared agent access. Notes nest inside systems through the native placement, collision, packing, compression and resize paths; normal note controls are reduced to double-click editing and keyboard deletion. Concurrent drafts stay protected.

### Added
- The agent, its model and how hard it thinks are one button in the message
  box. It shows the model and thinking level; open it to change the agent, the
  model or the level, each in full. Claude Code and Codex now offer thinking
  levels (Claude Code: Low to Max; Codex: the levels each model offers,
  starting at its own default). Mapping a project uses the same control for
  the model and thinking level, in place of two plain drop-downs.
- Integrated terminals in an Ambio-styled, resizable right sidebar. Ctrl+` opens
  or hides it on every platform. Run interactive shells in the project folder,
  keep multiple sessions, pick detected shells or locate another executable;
  hidden sessions keep running until closed or the app exits.
- Double-click a file on the map to open its code. A file's properties are now
  on its right-click menu (Properties).
- Click a file and line an agent mentions in chat, such as `heuristics.py:114`,
  to open that file's source at that line. Works however the agent wrote it.
- Click a function or class an agent names in chat, such as `evaluate_scene()`
  or `Scene.update`, to open it at its definition. Names that could mean more
  than one definition stay plain.
- The editor marks what changed since your last commit, in the margin and on
  the scrollbar, and whose change it is: yours, or an agent's (in violet, with
  what it was doing). Click a mark to see the committed lines and revert them.
- Select code and press Ctrl+I (or Ask agent) to attach it to your next
  message, as a chip beside the text like an attached sheet; with nothing
  selected, the file itself is attached. Ctrl+click a name to jump to its
  definition; Show on map takes you to the file on the map.
- The code editor keeps the files you open as tabs. Closing the editor just
  puts it away: open another file from the map or chat and it joins the
  others. Close a file with its tab's ×, a middle-click, or right-click for
  Close Others and Close All. Following a definition opens it in a new tab,
  Ctrl+Tab moves between tabs, and each project's tabs are still open after
  a restart.
- Right-click in the code editor for Cut, Copy, Paste, Select All, Find, Go
  to Definition, Ask agent, Copy Reference (the file and lines, ready to
  paste), Revert This Change and Show on Map. Unsaved changes show as a dot
  beside the file name.
- A file an agent changes while it is open updates in front of you, and edits
  you have not saved come back after a crash or restart.
- Edit code right in Ambio's source viewer and save with Ctrl+S. If an agent
  or another editor changed the file while you were editing, Ambio shows you
  the differences instead of overwriting them.
- The hero bar shows the current project title beside its branch, with long
  names truncated and the full title available on hover.
- Smooth sheet, system and Connections expansion, plus a gentle upward reveal
  for To review when opening a sheet. Reduced-motion preferences are respected.
- Expand a sheet in the sidebar to find its systems, files and connections,
  including after approval. Sheet rows have readable titles and contextual
  Rename, Discuss or implement, and Delete actions; Ctrl/Cmd-click adds layers.
- To review stays compact at the bottom-left. Inspect changes opens grouped
  additions and connections for individual decisions, or approve the exact
  change together and request changes with a reason. Planned file cards show
  filenames and responsibilities, with symbol editing available on demand.
- Pull, push and publish your branch from the branch chip. The branch menu
  now says where your branch stands (“3 commits to pull from origin/main”),
  checks the remote when you open it, and leads with the one action that
  calls for. Pull only fast-forwards and push is never forced; when Git
  refuses, Ambio says why and what to do. Other worktrees sit below, with
  their actions a click away.
- Switch, find, create and delete branches from the branch menu. Click the
  branch name and the list opens right under it: type to find a branch or name
  a new one, see how each stands against its remote and when it last changed,
  and copy, review or delete a branch from its own row. Every icon button now
  says what it does when you hover it.
- Add Ambio to Grok Build and Meta Muse Code from Settings → Agents or guided
  setup, with mapping, inbox and draw-first workflows. Ambio can start both
  signed-in CLIs, select a model, continue conversations, show activity and
  stop runs. Choose “Map with Grok” or “Map with Muse” during setup.
- Infrastructure found in your code now includes vector databases (Chroma,
  Pinecone, Qdrant, Weaviate, Milvus, LanceDB) and reads Kotlin, Scala,
  Groovy, PHP, Swift and Elixir projects, including composer.json,
  Package.swift, mix.exs and build.sbt. A library that only says what it is
  for, such as faiss or an ORM, is shown as a general “Vector Database” or
  “SQL Database”, or joins the named database your project already uses.
- Project setup reads your .gitignore and recognises other checkouts and
  copies of your repositories: a worktree on another branch or a backup copy
  inside the project folder starts unchecked, so your map does not show every
  system twice. Each row Ambio leaves out says why (“In .gitignore”,
  “Worktree of api (feature/x)”, “Python virtualenv”), and you can check it
  back in.
- Files a code generator wrote (“Code generated … DO NOT EDIT”, protobuf and
  Django migration headers, `@generated`) are no longer drawn on the map.

### Fixed
- Antigravity offers a thinking level only for models that have one (today
  Gemini 3.8 Flash). Before, every Antigravity model showed Gemini's levels.
- The agent guide's close button works again on Windows, where the toolbar
  behind it took the click to move the window.
- The agent's name in the message box is no longer cut off at the bottom
  ("Antigravity"), and a model's ID shows under its name only when it says
  something the name doesn't.
- Investigations cost your agent less. It now debugs in three steps (run the
  repro with its suspicion, fix, run again and conclude) instead of about
  eight, and a run's report stays short even when it watches a whole file.
- Investigation cards, live and in replays, now format the agent's text the
  way the chat does: numbered lists, code and file links instead of every
  sentence on its own line. The Saved investigations help now explains that
  your agent runs your code to debug it, and which languages it can record.
- Letting go of a resize handle on a sheet keeps the size you chose. Before,
  the note or node jumped back to its old size and then grew to the new one.
- The Investigations button is back in the toolbar, and saved investigations
  open in a cleaner, compact popover: newest first, delete on hover, one line
  of language coverage, and setup help behind an ⓘ.
- Letting go of a node on a sheet leaves it where you dropped it. Before, it
  jumped back to where the drag began and then slid over to the drop.
- Setting up a project no longer counts, or indexes, a Python virtualenv or
  coverage report tucked inside a folder you never opened. Before, a backend's
  venv was only left out once you expanded its parent; now setup recognises
  generated folders by what they hold, wherever they are, and leaves your own
  code alone even when it is named “coverage”.
- To review now closes smoothly when leaving a sheet or deciding its final
  proposal. Closing actions are disabled; reopening and sheet switching cancel
  stale exits, and reduced-motion mode removes the box immediately.
- Removed the instruction footer from Stencils; individual tooltips retain help.
- Expanded sheets visually contain their sections with a continuous accent
  frame and shared backing, keeping full-width contents tied to their header.
- Expanded sheet contents fill the sidebar width. Systems have warm headers
  and folder icons; color replaces cumulative indentation, leaving more room
  for names and connections.
- Connections in the sheet sidebar have a compact toolbar with a connection
  icon, count and map-visibility action, distinct from the system tree.
- Sheet connections use charcoal ink with a narrow ivory outline to stay
  visible across amber proposal borders. Individual navigation and showing all
  connections share the same color, dashes, width and outline.
- Sheet connections use separate ports, wider gutters and clean arrowhead
  approaches. Selecting a connection reveals and frames its entire path,
  including from a zoomed-out view, with quieter neighbors during focus.
- Sheet contents omit unchanged context and layout-only shifts; connection
  endpoints remain available under Connections. Stencils now have equal top
  and left spacing, with the Infrastructure tab kept clear.
- Empty editable symbol lists use one compact “+ Add first function” row
  (or variable/class), replacing the separate label and large plus box.
- Sheet proposals keep existing files clear of system titles when fitting new
  contents. Nested frames use the same body clearance at every zoom.
- Proposed system descriptions use the normal Properties inspector. Removed
  the separate information badge from the header ledge; collapsed summaries
  and older agent notes remain available.
- Planned files use the same filename, language and description in their cards
  and Properties. Removed duplicate semantic names and paths from cards; the
  function, variable and class controls stay available beside descriptions.
- Language menus stay above neighboring nodes and within the window, with
  keyboard navigation, Escape and outside-click dismissal.
- Scrolling a planned file's description scrolls its text, including at either
  end, without moving the camera. Invisible compact titles no longer intercept
  detailed file controls.
- Planned file headers show filenames and language icons, including JSON
  fixtures. Filename and language edits preserve directories and the editable
  descriptive name shown in the body.
- Sheet relationships route through gaps around cards and folder titles.
  Lines, dashes and arrowheads keep a consistent size as you zoom.
- Review Changes no longer interrupts coding with recurring review popups.
  Pending changes remain available from the toolbar whenever you want them.
- Automatically arranged sheet systems keep their children below the header
  and inside the frame, including nested and scaled proposals.
- The agent panel's “Here” button is gone. Starting a Build in its own
  worktree is now an option in the Build menu, offered only when a new
  conversation starts, and the panel header shows which branch a conversation
  is working in.
- Mapping with Codex no longer shows only reasoning for minutes at a time: its
  in-memory scripts appear in the activity as “Script” lines, and mapping
  agents now post short progress updates as they work.
- Muse launches plain `serve` and preserves its configured sandbox; protocol
  clients no longer receive Claude Code’s permission-hook tool. Grok reports
  missing/unusable Linux bubblewrap clearly and allows longer MCP startup
  without misreporting it as a sign-in failure.
- Setup again prefers an agent Ambio can run unless you explicitly pick
  another app. Muse-only instruction pointers no longer affect other clients
  or change their repair status when CLAUDE.md appears. Muse keeps project guidance through mixed-client setup
  and removal, and unavailable Ambio tools no longer abort Muse sessions.
- Invalid MCP server-map shapes are flagged for repair with a specific error.
  Grok configuration discovery follows parent folders to the Git root, and
  shared setup inherited from other clients is shown separately.
- Files on the review canvas show their functions, variables and classes again, instead of "No symbols" for every file in the proposed map.
- During review, systems you have already approved can no longer be dragged around the canvas.
- An agent's reasoning keeps its sections: each Codex summary heading shows as its own reasoning line instead of being run together with the next one.
- Project mapping now ends at submission: notes are saved first, the agent session closes before Review opens, and late calls cannot change the submitted map or start work. Review stays on that exact map after reload.
- An error in a setup or review screen no longer takes over the whole window: that screen shows the error with a way back to your projects or canvas.
- A mapping agent that sends a system's files under the wrong name is told so immediately instead of failing at submission, and can clear its draft and redraw the map.
- The setup mapping replay fills its activity panel instead of leaving a blank strip at the bottom of taller windows.
- Showing another checkout on the Floor no longer flashes its files as
  deleted, and Review Changes no longer counts hundreds of changes "by you"
  while the map moves between checkouts.
- The map shows while a project is being indexed for the first time, instead of
  an empty canvas that stays "Updating your map" until the end.
- Infrastructure changes that arrive with a branch switch are no longer listed
  as your changes; after a pull they are Git's.
- Opening a project whose repository has linked worktrees (as agents create)
  no longer indexes it over and over: Ambio's own `git status` polling kept
  waking its Git watcher, and each wake restarted the first index.
- Switching branches, pulling or rebasing is brought into the map in one pass
  instead of one whole-project rebuild per file, without replaying every file
  on the canvas and without counting as your editing activity.
- A branch switch no longer journals relationship changes between files it did
  not touch, and calls no longer resolve to another language's or another
  repository's function of the same name.
- In a folder of several repositories, each repository's frame shows again,
  with its files inside it; a branch switch no longer leaves the new files
  scattered beside the frame while the map catches up.
- A merge, rebase or stash pop that stops on a conflict no longer shows the
  conflicted file's relationships as deleted by you; the file keeps its place
  on the map until you resolve it.
- Renaming the branch you are on keeps its unreviewed changes in Review
  Changes, and is no longer recorded as a branch switch.
- Systems are no longer left stale after a switch when a removed system had a
  sub-system named like another top-level system.
- Dense architecture review omits inactive connection components, reducing
  mouse-pan stalls. Keyboard camera ownership follows pointer events without
  forcing a hit test every frame; selection, resizing and artwork stay intact.
- Opening a large saved map skips unused layout and setup bookkeeping,
  reducing cold-loading input stalls while preserving hand-placed files and
  scene validation.
- Large saved maps avoid repeated source-file classification and project-wide
  lookup work in the closed Review Changes panel, reducing cold-loading input
  stalls. File placement, documentation handling and review actions are preserved.
- Large-map preparation splits scene validation and semantic-index sorting into
  smaller steps. Selection and activity updates reuse unchanged visibility and
  validation work while geometry and membership edits remain fully checked.
- Investigating C or C++ code with lldb (the debugger macOS ships) starts
  instead of timing out waiting for the debugger.
- On a busy Windows machine Ambio chat can stop or recover its previous
  agent process instead of saying it "could not be verified".
- Switching branches no longer sometimes records the new branch's files as
  your edits; this happened most on slower disks, often on Windows.
- Investigating a Rust program on Windows records it even when it was already
  built the ordinary way, and a program that ends with `std::process::exit`
  keeps what it recorded.
- Opening a large saved map prepares its navigation geometry in smaller steps
  and avoids rebuilding it for inactive overlays. Review layout checks no longer
  compare every editable node against every saved row.
- Large maps prepare and transfer their scene in smaller background steps,
  reducing loading hitches. Repeated navigation releases old complete scenes
  instead of retaining them in memory.
- Mouse-drag panning on the first-mapping review page avoids repeated hits on
  every card and unnecessary connection/shadow work. Card shadows return when
  panning stops; approval, selection, dragging and resizing keep their behavior.
- Agent setup mapping activity stream provides technical blueprint styling without emojis, balanced titles, robust retry and agent re-selection, reliable live progress stats, and moved the back control to the screen footer.
- Development canvases, including proposal review, no longer stay blank at
  "Preparing map" after React replays their initial preparation effects.
- For Ambio chat and clients Ambio runs, codebase setup uses a streamlined 3-step
  flow (Choose agent, Map project, Review) without the redundant restart step;
  external apps continue to show the 4-step flow including Restart.
- CLI setup controls and the model dropdown use readable text sizes. The
  session option's help opens in an anchored popup without moving the layout.
- CLI connector details explain direct local runs and native subscription/API
  settings. Executable details and the compact recommended session option sit
  at the bottom, with its explanation available from an info button.
- Settings → Agents separates Ambio chat, clients Ambio runs, and external
  apps. ChatGPT has a clear connection card; API connections use an on-demand
  editor, and client pills open one client's settings at a time.
- Ambio chat setup explains its native workspace experience, API key providers,
  and leads with ChatGPT sign-in using eligible plan limits. Provider links open
  the corresponding connection setup directly.
- Selecting an agent connector opens its details and setup actions in a
  closable sidebar over Field Agent 04, leaving more room for connector pills.
- Agent setup presents supported connectors as compact name-and-logo pills
  grouped into Ambio chat, clients Ambio runs, and external apps, with
  availability-colored outlines and keyboard selection.
- Agent setup and Settings list every supported client, including missing CLIs
  and separate Codex IDE/desktop routes. Locate and remember CLI executables,
  inspect discovered paths, and refresh installation results with Rescan.
- The agent setup card fills the window vertically with matching top and
  bottom spacing, giving the agent list more room.
- Large maps keep their complete geometry outside the interactive canvas and
  prepare Floor and sheet layouts in the background. Search follows current
  geometry through updates, while worker failures retain the map and offer Retry.
- Layout save failures no longer cause repeated saves and repacking. Unchanged
  save echoes and ordinary selections avoid unnecessary geometry and activity work.
- Large maps no longer create hidden canvas and minimap components for every
  project entity. Selection avoids unnecessary scene serialization, compact
  file cards retain other branches' change marks, and focused inline drafts
  save normally when their node leaves the viewport.
- Search keeps its intended destination and smooth camera flight through live
  updates. Long dashed relationships no longer draw millions of invisible dash
  segments outside the viewport. Full geometry debugging no longer runs during
  ordinary canvas interaction.
- Mapping with Antigravity's CLI adds Ambio to Antigravity first, and says
  exactly what it writes; Ambio no longer starts Antigravity's or Cursor's CLI
  without Ambio's tools, where the agent could only work around them.
- Setup's language list includes Kotlin, Swift, PHP, Scala, Groovy, Lua,
  Shell/Bash and Elixir, plus the supported stylesheet formats.
- The setup page lets you choose a project name independently of its folder.
  Opening the same folder again keeps the name you chose.
- On Windows, investigation runs whose command quotes a path (such as
  `"C:\Program Files\...\javac"`) run instead of failing as an unknown command,
  and a run against a server no longer hangs when it ends.
- Large canvases respect the viewport buffer while the first visibility query
  loads, avoiding a burst of off-screen root cards at startup.
- Dense canvases use buffered visibility and compact cards while moving, then
  progressively reveal detail. Search and reply navigation prewarm the target;
  large symbol lists and concurrent symbol requests now have bounded work.
- Sheets retain node measurements while zooming, avoiding repeated off-screen
  card mounting. Camera and selection changes reuse layouts and unaffected
  nodes; large sheets also cull planned nodes. Search and reply file pills wait
  for a measured target and stop competing wheel zoom before flying to it.
- Switching branches no longer shows up in Review Changes as code you wrote.
  The map follows the branch you check out; a pull, merge or reset shows as
  Git's doing, and each branch remembers what you have already reviewed on it.
- Opening a folder inside a repository (a package in a monorepo) maps that
  folder, not the whole repository. A project already mapped whole moves
  onto its folder, keeping that folder's systems, layout and history.
- Running `git init` in a project that is already open is noticed straight
  away, without restarting Ambio.
- File cards show their functions once the file is indexed, instead of "No
  symbols" for the rest of the session when they were looked at too early.
- Systems an agent names on a sheet stay where they are on the Floor, instead
  of jumping to the middle of the map over their neighbours.
- Opening a sheet clears its "an agent proposed…" notification, however you
  open it.
- Codex can read your code in Ask and Propose on Windows; its read-only
  sandbox could not start a shell there.
- Looking up Copilot's and Antigravity's models no longer opens terminal
  windows.
- A sheet's dependencies run between the sides of the boxes that face each
  other, instead of through the boxes in between.
- The first Build in an Ambio chat conversation now creates its work order
  instead of failing with a claim-conflict error. Follow-up Builds keep their
  history and review results in the same conversation.
- ChatGPT plan conversations now accept completed responses when Electron omits
  the stream's content-type header, instead of reporting a connection failure.
- A quieter project page: removed the idle indexing label and technical footer,
  reclaimed canvas and chat space, and moved recording tools into Tools.
  The Floor is labeled only in the left rail, freeing more toolbar space.
  Progress and connection problems appear when useful; unfinished drafts and
  Review Changes remain accessible. The legacy Setup Guide opens from Help.
- Cleaner agent conversations: rename and delete chats, distinguish new replies
  from running work and review decisions, and open the right chat from a notification.
  Conversation cleanup preserves other unread replies; menus and confirmation
  text stay readable in narrow panels.
- Sheets show relationships on selection, with an optional full view, readable
  change descriptions, small change markers and compact automatic system sizing.
  Agent replies use names and artifact links instead of internal identifiers.
- Smoother canvas zooming on the Floor and architecture proposal review: camera
  changes no longer invalidate every node's styles or rebuild the review scene.
  Idle overlays and background agent/runtime activity do less rendering work.
- Startup no longer sends an obsolete project-open command to the daemon;
  development builds no longer print daemon usage text after a successful build.
- Settings keeps the same size across sections and scrolls content inside the
  panel, with a compact layout for smaller windows.
- Investigations on Ubuntu report Python crashes again (the system's crash
  reporter used to hide them).
- Tracing Ruby counts calls in files inside subfolders, and in projects
  reached through a symlink (every project under /var on macOS).
- Deleting a project right after an agent opened it no longer fails with
  "workspace data still exists".
- A file moved on disk no longer drops off the map when the move's delete
  and create are handled at the same moment.
- Tracing C++ with gdb is reliable on a busy machine: Ambio no longer races
  its own launch request, and waits longer for a debugger's first answer.
- Tracing Go code works again for projects outside Ambio's own folder, and
  a program that does not build says why.
- A damaged map is caught when the project opens: Ambio offers to restore
  the newest backup instead of opening it, and never backs up a damaged
  map over the good backups.
- Copying the connection check during agent setup could silently do
  nothing when the window was not focused.
- Connections between two live nodes on a sheet were silently dropped, and
  a drawn dependency could never be confirmed by the code; both work now.
- A file moved or renamed on disk keeps its system, its place on the map and
  its history instead of arriving as a new, unsorted file.
- Every change an agent makes to your systems is now recorded and shown in
  Review Changes; before, agents could rename, regroup or delete systems
  without a trace.
- Returning a file to the unsorted bin could fail.
- Edits made while Ambio was closed could be missed when a file's timestamp
  was too close to the last index.
- A second copy of Ambio, or another program on Ambio's ports, no longer
  breaks the connection to the map.

### Changed
- Opening a system as you zoom in is smoother: its name fades away first, and only then do the systems and files inside fade in, instead of popping in over the name.
- Reviewing a mapped project is much lighter on large maps: systems start closed with their name in the middle, just like the canvas, and open as you zoom in. Clicking a system in the review list opens it and brings it into view.
- The "parallel branches" panel no longer pops up over the map when a
  worktree appears; that information lives in the branch chip and on the
  systems themselves.
- While the agent panel is open, fitting the map, search and anything else
  that moves the view centres on the part of the map you can see.
- Only a Build reply waits for your review; a question or a proposal that has
  been answered is shown as Answered.
- Agent replies read as formatted text: headings, emphasis, lists, tables and
  code.
- A turn shows one status line while the agent works, and Stop takes Send's
  place in the message box.
- The agent and its model are one control in the message box, in the same
  style as Ask / Propose / Build.
- On a sheet, the stencils sit at the top, clear of the Infrastructure tab,
  and move aside when its sidebar opens. The "Sheet layer active" badge is
  gone; the PROPOSAL band already says it.
- Mapping leaves out a proposed system that ends up with no indexed files.
- Removed the redundant Architecture Workbench and view labels from title bars
  to give the app menus more space.
- Ambio has a new Open Arch logo and wordmark across the launcher, title bars,
  About dialog and desktop icons. The tray icon opens the app when clicked.
- Axiom is now Ambio. Your maps, settings and agent connections move over
  automatically the first time you open it.
- Smaller install: the old built-in service and the native modules only it
  used are gone, so installing Ambio from source no longer compiles native
  Node code.
- Ambio runs its agent connection on its own bundled runtime; Node.js no
  longer needs to be installed.
- Unlimited projects, with a short recent list and "Show all".
- Files over 1 MB and minified files are no longer indexed.
- Map shortcuts: Fit `⌘0`, Zoom `⌘=` / `⌘-`, Tidy Layout `⇧⌘L`,
  Infrastructure `⇧⌘E` (Ctrl on Windows and Linux). Interface zoom moved to
  `⌥⌘=` / `⌥⌘-` / `⌥⌘0`, and Agent Log to `⇧⌘A`.

### Added
- Investigations run code in more languages: Ruby, Go, Java, Kotlin, Scala,
  Groovy, C#, PHP and Rust record what watched functions did, and C/C++ runs
  under gdb or lldb. A run can start your server first and send the request
  that shows the bug. The investigations menu says what runs can see for each
  language in your project.
- Kotlin, Swift, PHP, Scala, Groovy, Lua, shell scripts and Elixir appear on the
  map with the links between their files.
- A project folder holding several repositories shows each one's branch in
  the toolbar menu, and switching branches inside one of them no longer shows
  up as code changes. On the map, each repository is a frame of its own
  labelled with its branch, and the systems Ambio finds stay inside one
  repository.
- Agents Ambio starts can work in a worktree of their own (choose "Own
  worktree" when sending), so several can work at once. When one is done,
  apply its work to your branch as uncommitted changes to review and commit,
  or discard it, from the branch menu or its work order.
- Switch the map's branch from the branch menu. Ambio refuses while you have
  uncommitted changes, and never commits or pushes for you.
- Review a branch: see what a branch changes in your architecture before it
  merges ("Payments now depends on Email", "Orders gained retry.ts"), from
  the branch menu. Agents can read the same review, and see what every other
  branch is changing, through Ambio's MCP tools.
- Agents working in other worktrees show up on the map as they work: files
  they change or delete are marked, and new files appear under the system
  they belong to. Choose which branches to draw (off, agents only, all) in
  the branch menu.
- "Show on the Floor" puts another worktree's branch on the map without
  losing your layout, systems or history.
- The toolbar shows the branch the map is on, with uncommitted changes and
  how far it is ahead or behind. Click it (or press ⇧⌘B) to see every
  worktree of the project, which agent is working in each, and open its
  folder or editor.
- A system that another branch is also changing is marked on the map, and
  its Properties say which branch and what it changes there.
- Agents can propose where things belong: a new system inside its parent,
  holding the files it takes over; an existing file or system moved to another
  boundary; a system renamed. Each waits under To review in the sheet rail with
  confirm and reject, and is marked on the map until you decide: a proposed
  move or rename is tagged, a rename shows the new name over the one it
  replaces, and a proposed dependency is drawn in amber.
- Click a file named in an agent's reply to go to it on the map. Paths in code,
  shortened names like `Chat.tsx` and names written in plain text all work when
  Ambio has indexed the file.
- Click a proposal under To review to go to it on the sheet.
- Drag the agent panel's left edge to make it wider or narrower.
- See what the agent is thinking: Claude Code, Codex, Cursor and the agents
  that run as a session (Copilot, Devin) show their reasoning in a turn's
  activity while they work, and Ambio chat shows it collapsed above the reply,
  wherever the model shares it. Antigravity's CLI does not report its
  reasoning yet.
- Connect an eligible ChatGPT plan under Ambio chat in Settings → Agents.
  Your subscription powers the built-in agent through direct API requests,
  with encrypted sign-in, account/model selection and usage controls. No
  separate CLI or API key is required. Packaged cross-platform validation remains pending.
- The agent panel is now a conversation. Ask a question, ask for a plan, then
  tell the agent to build it, and each turn stays in the same conversation; the
  agent picking up a turn is given what was said before it. Start a new
  conversation with the + button and switch between them from the title.
- Agents Ambio starts (Claude Code, Codex) continue their own session from one
  turn to the next, and the panel shows what the agent is doing while it works.
- A question or a request for a plan can no longer change your files in an
  agent Ambio starts: only a Build turn can.
- Tell a session you already have open to "watch Ambio" and your next messages
  go to that chat. For agents Ambio cannot start (Claude Desktop, Copilot in VS
  Code, Cursor, Windsurf, Antigravity, JetBrains, Zed) you paste one handoff
  and the chat stays attached for the rest of the conversation. VS Code and
  Cursor open with the handoff already in their chat.
- When an agent Ambio started wants to run something its turn did not allow,
  it asks you in the conversation and waits for your answer.
- The conversation title shows how many other conversations are waiting for
  your review, and its menu can list conversations by where they stand.
- Codex and Antigravity's CLI can be started from Ambio as well as Claude
  Code. Copilot CLI runs as a session so it keeps its place between turns.
  Experimental: Cursor's and Windsurf's (Devin) terminal agents.
- The first time you choose an agent, Ambio shows how it works from the panel
  and what it can do, and waits for you to confirm. The info button beside
  Deliver to shows the same guide any time, and choosing an agent there
  changes where your message goes.
- Installing Ambio into Antigravity also allows Ambio's tools in Antigravity's
  CLI, which otherwise refuses them when started from Ambio.
- Agents Ambio runs now have full access, so a turn no longer stops on a step
  nobody was there to approve: Build runs unrestricted, and Ask and Propose can
  run commands but not edit files where the agent allows that. Each agent's
  guide says what it may do. Choosing permission levels yourself is planned.
- Choose the model an agent runs with, beside Ask / Propose / Build and next
  to setup's Map button. Claude Code, Codex, Copilot CLI and Antigravity CLI
  offer the models they publish; Ambio chat offers every model its service
  lists, and can switch between them within a conversation.
- Setup can map your project for you: choose Ambio chat or an agent on this
  computer, press Map, and watch it work. Nothing to install or restart. Adding
  Ambio to your own sessions of that agent is on by default and can be turned
  off. Agents in other apps are set up as before.
- The agent panel says whether the chosen agent is ready in that agent's own
  terms, and Settings → Agents lists Ambio chat, the agents Ambio runs and the
  agents in other apps separately.
- Ambio chat: Ambio's own agent, picked like any other in the agent panel.
  Set up a model service with your API key, then ask, propose or build in the
  same conversation; replies stream in, and builds come back for review. Includes streamed
  responses, questions, Stop, restart recovery and secure local key storage.
  Set each service's context window to match your model.
- Agents receive guidance to draw structural changes on a sheet before editing
  code, reuse approved plans, and compare after building. Project reminders
  support every installed coding host; Claude Desktop receives MCP/chat guidance.
- Agents can draw typed dependencies between planned and existing sheet nodes.
- Work-order destinations for every supported agent: start a new Claude Code,
  Codex or Copilot CLI run from Send, or copy the handoff and open your editor.
  Managed runs show launch failures, local output and a Stop control.
- Help → Send Feedback… (also on the launcher).
- Review Changes counts agent changes nobody explained; click to see them.
- Ask, Propose or Build when you send to an agent: a question changes
  nothing, a proposal is drawn on a sheet for you to confirm first.
- Split System… on a system's right-click menu draws the split on a sheet
  for an agent to build.
- Paste a Mermaid flowchart into New Sheet from Markdown… to draft it as a
  sheet.
- Map → Copy Map as Mermaid: paste the architecture into a README, PR or
  issue and GitHub draws it.
- Starter sheets: add an endpoint, extract a service, add a queue consumer,
  split a system (Map → New Sheet from Markdown…).
- Undo and redo moving and resizing on the map (⌘Z / ⌘⇧Z).
- The Agent inbox shows work orders by stage: waiting, working, to review,
  accepted and cancelled.
- View → Panels: show or hide the sheet rail, detail panel and status bar;
  Ambio remembers your choice.
- Review Changes shows infrastructure changes: "Orders now writes to Redis",
  "Billing no longer reads from Postgres".
- Review Changes filters: by who made a change, the work it belongs to, its
  kind and system; mark changes seen (S) and hide them.
- Agent slash commands `/ambio:propose`, `/ambio:implement` and `/ambio:review`
  in hosts that show MCP prompts.
- Sheets as Markdown: copy a sheet as a Markdown spec for a PR or AGENTS.md,
  and turn a pasted spec into a draft sheet (Map menu).
- A system notification when an agent picks up or replies to a work order
  while Ambio is in the background (Settings → General to turn it off).
- Agents starting work also hear which proposed systems and infrastructure you
  rejected or confirmed, and why.
- New Sheet from Selection: right-click a system, file or infrastructure node
  to start a sheet with it (or with everything selected).
- ⌘K finds systems, infrastructure and functions or classes, not only files;
  picking a symbol shows its file on the map and opens the code at it. The
  Model Explorer's search reaches symbols in every file.
- View → Zoom to Selection (⌘⇧0) frames what you have selected; Tidy Layout
  is in the right-click menu on empty canvas.
- Command palette, keyboard shortcuts and a shortcut reference; full menus
  (File, Edit, View, Go, Map, Agent, Help) and right-click menus on the map.
- Settings: reopen last project, update checks, interface zoom, reduce
  motion, the editor used by Open in Editor, and more.
- Project Settings: rename a project, change which folders Ambio reads, and
  re-index in place. Changing folders never shows up as code changes in your
  review.
- Open projects with `ambio .` from a terminal, by dropping a folder on the
  window or dock, from the dock menu or Windows jump list, and from
  `ambio://` links.
- Agents keep working while Ambio is closed: Ambio's background service
  starts on demand and stops when idle, and keeps the map current with what
  the agent changes.
- Remove Ambio from any agent, or from all of them, in one step.
- C projects (`.c`, `.h`) are read, with `#include` relationships.
- Rust, Java, Ruby and C++ projects get import relationships, so their
  systems group by what the code uses, not just by names.
- Moved or renamed project folders are detected; point Ambio at the new
  location and the map comes with it.
- Report a bug, Copy diagnostics and local log files; automatic updates.
- A warning before indexing a very large folder, and a Stop button while
  indexing.
- Clear all Ambio data from Settings.
- Recently Deleted: a deleted project map can be restored for 30 days.
- Automatic daily backups of every map, with Restore in Project Settings.
- Export a project's map to a file and import it on another computer
  (File → Export Map, Import Map).
- Infrastructure (databases, queues, caches, external APIs, hosting) is
  detected from code and config and shown in a sidebar; hosting appears as
  frames around the systems it runs.
- Send a sheet to an agent as a work order, and review what it built
  against the plan.
- On the map, where you put something is what it belongs to: drag a file
  into a system to move it there, drag a system into another to nest it, or
  onto open canvas to take it out. Rename a system by double-clicking its
  name; right-click to group files into a new system or ungroup one. Delete
  on a system ungroups it and never touches code. Each change offers Undo.
- Changes that need code start a work order from the map: right-click open
  canvas for New System Here…, which draws a planned system on a new sheet
  ready to send, or right-click a file or system to draw its removal on a
  new sheet and send it to an agent.
- Draw a connection between two live systems or files on the map to propose
  a new dependency; it opens on a sheet ready to send, and counts as done
  once the code actually depends that way.
- Copy a review as Markdown, for a pull request description or a standup.
- An agent starting work is told what you changed on the map since it last
  worked here, and which of its proposals you rejected and why, so it builds
  on your decisions instead of undoing them.
- When an agent draws a sheet or proposes something on one, Ambio tells you
  and marks the sheet NEW; its proposals are outlined on the map and listed
  in the sheet rail to confirm or reject with one click.
- Edit → Undo and Redo (⌘Z / ⌘⇧Z) undo and redo map changes made on the
  map - moves into systems, renames, grouping - and still undo typing in
  text fields.
- Model Explorer (View menu, ⌘⇧O): the map as a searchable outline of
  systems, files and symbols, synced with the canvas selection and fully
  usable from the keyboard.
- Sheets can propose removing code: press Delete on a live file or system on
  a sheet. It disappears from that sheet only, stays listed with Restore, and
  a sent work order counts it as done once the code is really gone. Agents
  can propose removals too.
- When you move a file on the map and the code disagrees - it lives in
  another system's folder, or still mostly talks to its old system - Ambio
  says so and offers to send an agent the work that makes the code match.
  Agents that move files are told the same.
- Review Changes shows changes to the map itself - files moved between
  systems, systems renamed, nested, merged, ungrouped or newly grouped, by
  you or by an agent - and each one can be undone. Agents can ask what
  changed, so they build on your decisions instead of reversing them.
- Review Changes keeps offering to make the code match while it still
  disagrees, and a sent order shows whether Ambio found the code now matches,
  checked against the code rather than taken from the agent's reply.

### Security
- The app window runs sandboxed under a strict content security policy, and
  source files are never opened with the system's default handler, which can
  run scripts.
- Fonts ship with the app; Ambio makes no network request to draw itself.
