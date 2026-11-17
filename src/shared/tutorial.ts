// The Getting Started tour. It runs in the tutorial project, Harbor: a small
// coffee-ordering service whose map is already made (scripts/build-tutorial-project.mjs),
// so every part of Ambio has something real to show and nothing touches the
// person's own code. Each stop spotlights one part and lets the person try it;
// everything else is held until they move on. Nothing waits for them to act.
// (Max, 2026-11-16.)
import type { CommandId } from './appMenu'

/** The tutorial project's id: Harbor, installed from resources/tutorial (electron/tutorialProject.ts). */
export const TUTORIAL_PROJECT_ID = 'ambio-tutorial-harbor'

/** Harbor's sheets, by what they show. The generator makes them with these names. */
export const TUTORIAL_SHEETS = {
  /** Sent to the agent and built: its planned parts are real. */
  built: 'Loyalty points',
  /** Drawn by the person, not sent yet. */
  drawn: 'Gift cards',
  /** Proposed by the agent, waiting under To review. */
  proposed: 'Refunds',
} as const

/**
 * What the tour opens for a stop, and closes when the person moves on
 * (renderer/components/tourDemos.ts).
 */
export type TourDemo =
  | 'gift-cards-sheet'
  | 'refunds-sheet'
  | 'loyalty-build'
  | 'agent-conversation'
  | 'review-changes'
  | 'infrastructure'
  | 'code-editor'
  | 'investigations'

/**
 * Something the person may open from the spotlit area and use. A window
 * (the code editor, search, a dialog, an investigation replay) steps the tour
 * aside until it is closed; a menu or side panel is lit and live beside the
 * spotlight (renderer/components/TourCard.tsx OVERLAYS).
 */
export type TourOverlay = 'code-editor' | 'search' | 'dialog' | 'menu' | 'detail-panel' | 'replay' | 'checkouts'

export interface TourStop {
  id: string
  title: string
  /**
   * Short paragraphs. `{command.id}` is replaced with that command's shortcut
   * on the person's platform, so the text never names the wrong keys.
   */
  body: string[]
  /**
   * `data-tutorial-target` values to spotlight, first one on screen wins. The
   * spotlit area is live: the person can use it. Everything else is held.
   * With none on screen (or none given) the whole app dims.
   */
  targets?: string[]
  /** What the person may open from the spotlit area (see TourOverlay). */
  opens?: TourOverlay[]
  /** Shortcuts that work on this stop; every other one is held while the tour is open. */
  shortcuts?: CommandId[]
  /**
   * A command that shows the first target when it is hidden. It must toggle,
   * because leaving the stop runs it again to put things back as they were.
   */
  reveal?: CommandId
  demo?: TourDemo
}

/** Moving around the map, wherever the map is live. */
const MAP_KEYS: CommandId[] = ['view.fitView', 'view.zoomMapIn', 'view.zoomMapOut', 'view.zoomSelection']

export const TOUR_STOPS: readonly TourStop[] = [
  {
    id: 'floor',
    title: 'The Floor',
    body: [
      'This is the Floor: a live map of Harbor\'s code. Each box is a system, a part of the project, and the files that belong to it are inside.',
      'Try it: drag to move around, scroll to zoom, and use the slider beside the minimap to show more or fewer levels.',
    ],
    targets: ['canvas'],
    opens: ['menu', 'detail-panel'],
    shortcuts: MAP_KEYS,
  },
  {
    id: 'zoom',
    title: 'From map to source',
    body: [
      'Zoom into Commerce to open it and see Orders, Menu, Billing and Loyalty; zoom further to see the functions inside each file.',
      'Double-click a file, such as pricing.ts, to read its code. Close the editor to come back here.',
    ],
    targets: ['canvas'],
    opens: ['code-editor', 'menu', 'detail-panel'],
    shortcuts: MAP_KEYS,
  },
  {
    id: 'find',
    title: 'Finding things',
    body: [
      'Search ({view.search}) finds files, functions and sheets and takes you to them. Try searching for placeOrder.',
      'The command palette ({view.commandPalette}) reaches every command in Ambio by name.',
    ],
    targets: ['search'],
    // A result opens in the code editor; the tour waits until it is closed.
    opens: ['search', 'dialog', 'code-editor'],
    shortcuts: ['view.search', 'view.commandPalette'],
  },
  {
    id: 'meaning',
    title: 'Changing the map',
    body: [
      'Systems are how Ambio reads the code, so you can change them freely: rename a system by its title, drag a file into another system, or drop one system inside another.',
      'None of this touches the code. Each change can be undone ({edit.undo}) and shows up in Review Changes, so your agents see it too.',
    ],
    targets: ['canvas'],
    opens: ['menu', 'detail-panel', 'dialog'],
    shortcuts: [...MAP_KEYS, 'edit.undo', 'edit.redo'],
  },
  {
    id: 'sheets',
    title: 'Sheets',
    body: [
      'A sheet is a plan drawn over the Floor: what should be added, moved or removed. It changes nothing until it is built.',
      'Harbor has three. Click one to lay it over the Floor, or + to start your own ({map.newSheet}).',
    ],
    targets: ['sheet-rail'],
    reveal: 'view.panelSheetRail',
    opens: ['menu', 'dialog'],
    shortcuts: ['map.newSheet', 'go.floor'],
  },
  {
    id: 'draw',
    title: 'Drawing a plan',
    body: [
      'Gift cards is a plan drawn but not sent yet: a new system inside Commerce that Billing will use.',
      'Try it: drag a stencil from the top left onto the sheet, or connect two parts to say one uses the other. Anything drawn is planned until code exists for it.',
    ],
    targets: ['canvas'],
    demo: 'gift-cards-sheet',
    opens: ['menu', 'detail-panel', 'dialog'],
    shortcuts: [...MAP_KEYS, 'edit.undo', 'edit.redo'],
  },
  {
    id: 'agent',
    title: 'Working with your agent',
    body: [
      'Message agent is a conversation with a coding agent about this project. Here someone asked how checkout works, and the agent answered from the code.',
      'Ask gets an answer and changes nothing; Propose has the agent draw its plan on a sheet first; Build has it do the work.',
    ],
    targets: ['agent-conversation', 'message-agent'],
    demo: 'agent-conversation',
  },
  {
    id: 'proposals',
    title: 'Reviewing what an agent proposes',
    body: [
      'The agent has proposed Refunds, a new system inside Commerce. Whatever an agent proposes (systems, moves, renames, connections) waits here under To review.',
      'Approve what you agree with and reject the rest. Nothing an agent proposes is built until you have said yes.',
    ],
    targets: ['proposal-review', 'canvas'],
    demo: 'refunds-sheet',
    opens: ['menu'],
  },
  {
    id: 'compare',
    title: 'Checking what was built',
    body: [
      'Loyalty points was sent to the agent as a work order, and the agent built it. Here is that order: what was sent, what the agent did, and how the code compares with the sheet.',
      'When something is built differently from the plan, the difference is listed, so you review the shape of the change instead of a long diff.',
    ],
    targets: ['agent-conversation', 'canvas'],
    demo: 'loyalty-build',
    opens: ['menu', 'code-editor'],
  },
  {
    id: 'changes',
    title: 'Review Changes',
    body: [
      'Review Changes lists what changed in the architecture since you last looked. Here the agent built Loyalty and someone renamed Notify to Notifications.',
      'Each change says who made it. Select one to see it on the map; accept what is right, or undo a map change you do not want.',
    ],
    targets: ['review-changes-panel', 'review-changes'],
    demo: 'review-changes',
    opens: ['menu'],
  },
  {
    id: 'infrastructure',
    title: 'Infrastructure',
    body: [
      'This sidebar lists the databases, queues and outside services the code uses, found from the code and its configuration. Harbor uses Postgres, Redis, Stripe and SendGrid.',
      'Select one to see which systems use it, or add what was missed. The tab on the canvas edge, or {view.infrastructure}, opens and closes it.',
    ],
    targets: ['infra-sidebar', 'infrastructure'],
    demo: 'infrastructure',
    opens: ['dialog', 'detail-panel'],
  },
  {
    id: 'branches',
    title: 'Branches and worktrees',
    body: [
      'In a Git project, the branch control at the top left shows which checkout you are looking at. Open it ({view.checkouts}) to switch, or to see other branches and worktrees.',
      'Systems another checkout is also changing are marked on the Floor, so you notice before two pieces of work collide. Harbor is not a Git project, so there is nothing to show here.',
    ],
    targets: ['branch-chip'],
    opens: ['checkouts', 'menu'],
    shortcuts: ['view.checkouts'],
  },
  {
    id: 'investigations',
    title: 'Investigations',
    body: [
      'An investigation records a program while it runs, so you or an agent can debug from what actually happened instead of guessing.',
      'Here the agent looked into why a checkout total came out a cent off. Open it to replay it on the map, then close the replay to come back.',
    ],
    targets: ['investigations-menu', 'investigations'],
    demo: 'investigations',
    opens: ['replay'],
  },
  {
    id: 'tools',
    title: 'Code and terminal',
    body: [
      'This is the code editor, with a file explorer and Git status for the whole project. Code on the toolbar opens it, and you can edit right here.',
      'Terminal ({view.terminal}) opens a shell beside the map, and Documents ({view.documents}) reads the project\'s Markdown files.',
    ],
    targets: ['code-editor', 'code'],
    demo: 'code-editor',
    opens: ['menu'],
  },
  {
    id: 'notes',
    title: 'Notes and bins',
    body: [
      'The note at the top of the map was left by the agent. Notes take Markdown; double-click one to edit it, or use Note on the toolbar to add your own.',
      'In the corner, Unsorted holds files no system owns yet, like Harbor\'s seedMenu.ts. Drag one onto a system to place it.',
    ],
    targets: ['canvas'],
    opens: ['menu', 'detail-panel', 'dialog'],
    shortcuts: [...MAP_KEYS, 'edit.undo', 'edit.redo'],
  },
  {
    id: 'help',
    title: 'Where to find help',
    body: [
      'Keyboard shortcuts ({help.shortcuts}), the documentation and this tour are all in the Help menu. Start Tutorial Over there resets Harbor.',
      'When you are done, Ambio takes you to the start screen to open your own project.',
    ],
    targets: ['menubar'],
    opens: ['menu', 'dialog'],
    shortcuts: ['help.shortcuts'],
  },
]

/** Keep a stored or requested position inside the tour. */
export function clampStop(index: number): number {
  if (!Number.isFinite(index)) return 0
  return Math.min(Math.max(Math.trunc(index), 0), TOUR_STOPS.length - 1)
}

/** Shortcut placeholders a stop's text uses. */
export function shortcutPlaceholders(text: string): string[] {
  return [...text.matchAll(/\{([a-zA-Z]+\.[a-zA-Z]+)\}/g)].map(match => match[1])
}

/** Replace `{command.id}` with what `shortcut` returns for it. */
export function fillShortcuts(text: string, shortcut: (id: CommandId) => string | undefined): string {
  return text.replace(/\{([a-zA-Z]+\.[a-zA-Z]+)\}/g, (whole, id: string) => shortcut(id as CommandId) ?? whole)
}
