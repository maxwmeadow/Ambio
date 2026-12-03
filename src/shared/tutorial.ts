// The Getting Started tour. It runs in the tutorial project, Harbor: a small
// coffee-ordering service whose map is already made (scripts/build-tutorial-project.mjs),
// so every part of Ambio has something real to show and nothing touches the
// person's own code. Each stop spotlights one part and lets the person try it;
// everything else is held until they move on.
// (Max, 2026-11-16.)
import type { CommandId } from './appMenu'

/** The tutorial project's id: Harbor, installed from resources/tutorial (electron/tutorialProject.ts). */
export const TUTORIAL_PROJECT_ID = 'ambio-tutorial-harbor'

export const TUTORIAL_MOVE = { file: 'src/billing/receipts.ts', system: 'Notifications' } as const
export const TUTORIAL_PRICING_FILE = 'src/orders/pricing.ts'
export const TUTORIAL_SEARCH = { query: 'placeOrder', file: 'src/orders/orderService.ts' } as const
export const TUTORIAL_CHECKOUT_FILES = [
  'src/api/routes.ts', TUTORIAL_SEARCH.file, TUTORIAL_PRICING_FILE, 'src/storage/ordersRepo.ts',
] as const
export const TUTORIAL_QUESTION = 'Trace Harbor’s checkout and clarify the comment where the total is calculated.'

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
  | 'move-file'
  | 'gift-cards-sheet'
  | 'refunds-sheet'
  | 'loyalty-build'
  | 'agent-conversation'
  | 'review-changes'
  | 'infrastructure'
  | 'code-editor'
  | 'investigations'

export type TourPractice = 'move-file' | 'agent' | 'approve'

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
  /** More areas lit and live beside the spotlight, such as the To review list. */
  also?: string[]
  /** Frame the map around what is on it, leaving room for the card. */
  fit?: boolean
  /** A short exercise with a single completion condition. */
  practice?: TourPractice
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
const MAP_KEYS: CommandId[] = ['view.fitView', 'view.zoomMapIn', 'view.zoomMapOut']

export const TOUR_STOPS: readonly TourStop[] = [
  {
    id: 'floor',
    title: 'The Floor',
    body: [
      'This is the Floor: a live map of Harbor\'s code. Each box is a system, a part of the project, and the files that belong to it are inside.',
      'Drag the background to pan or use WASD over the map. When the map has focus, the arrow keys also pan. Scroll to zoom or use Fit view beneath the depth slider to reset the view.',
    ],
    targets: ['canvas'],
    fit: true,
    shortcuts: MAP_KEYS,
  },
  {
    id: 'zoom',
    title: 'From map to source',
    body: [
      'Scroll up over Commerce until the files inside Orders are visible. You can also set the depth slider beside the minimap to level 2.',
      'Double-click pricing.ts when it lights up to open it in Code.',
    ],
    targets: ['canvas'],
    shortcuts: [...MAP_KEYS, 'view.map'],
  },
  {
    id: 'find',
    title: 'Finding things',
    body: [
      'Click Search the project ({view.search}). Then type placeOrder to find the function that handles a checkout.',
    ],
    targets: ['search'],
    shortcuts: ['view.search', 'view.map'],
  },
  {
    id: 'meaning',
    title: 'Changing the map',
    body: [
      'Move receipts.ts from Billing into Notifications to show that Notifications owns receipts. Drag the highlighted file onto the highlighted system.',
      'The file stays in the same folder on disk. The move updates which system owns it on the map your agents see.',
    ],
    targets: ['practice-file', 'practice-destination'],
    also: ['practice-destination'],
    demo: 'move-file',
    practice: 'move-file',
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
    fit: true,
    demo: 'gift-cards-sheet',
    shortcuts: [...MAP_KEYS, 'edit.undo', 'edit.redo'],
  },
  {
    id: 'agent',
    title: 'Working with your agent',
    body: [
      'Send the prepared message. Follow the Tutorial cursor on the Floor as it reads checkout code and simulates an edit to pricing.ts.',
      'In your own project, use Message agent to ask questions, request changes, or start a message with /plan to ask for a plan first.',
    ],
    targets: ['practice-agent'],
    also: ['canvas'],
    demo: 'agent-conversation',
    practice: 'agent',
  },
  {
    id: 'proposals',
    title: 'Reviewing what an agent proposes',
    body: [
      'The agent has proposed Refunds, a new system inside Commerce. Whatever an agent proposes (systems, moves, renames, connections) waits here under To review.',
      'Approve Refunds to make it eligible to build. In your own project, use Request changes to tell the agent what to revise.'
    ],
    targets: ['canvas'],
    also: ['proposal-review'],
    fit: true,
    demo: 'refunds-sheet',
    practice: 'approve',
  },
  {
    id: 'compare',
    title: 'Checking what was built',
    body: [
      'The Loyalty system is now on the live Floor. In the saved conversation, expand Work, then open Turn details to see the plan the agent received and how the result compares.',
      'The comparison lists differences by system and connection, so you can review how the code matches your plan.',
    ],
    targets: ['agent-conversation', 'agent-panel', 'canvas'],
    also: ['canvas'],
    demo: 'loyalty-build',
  },
  {
    id: 'changes',
    title: 'Review Changes',
    body: [
      'Review Changes records agent conversations that changed the project, Git commits, and uncommitted work.',
      'Open Map to frame a change on the Floor. With Git installed, select Add loyalty points to see its file diffs in Code.',
    ],
    targets: ['review-changes-panel', 'review-changes'],
    demo: 'review-changes',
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
  },
  {
    id: 'branches',
    title: 'Branches and worktrees',
    body: [
      'In a Git project, the branch control at the top left shows which checkout you are looking at. Open it ({view.checkouts}) to switch, or to see other branches and worktrees.',
      'A worktree gives another branch its own folder. If Git is installed, open the branch control to see Harbor’s branches and Source Control.',
    ],
    targets: ['branch-chip'],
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
  },
  {
    id: 'tools',
    title: 'Code and terminal',
    body: [
      'Code opens the project’s editor and file explorer. Switch back with Map on the toolbar and your tabs stay open.',
      'Terminal ({view.terminal}) opens a shell beside the workspace. Documents ({view.documents}) opens the project’s Markdown files.',
    ],
    targets: ['code-editor', 'code'],
    also: ['terminal', 'terminal-panel'],
    shortcuts: ['view.terminal', 'view.documents'],
    demo: 'code-editor',
  },
  {
    id: 'notes',
    title: 'Notes and bins',
    body: [
      'The note at the top of the map was left by the agent. Notes take Markdown; double-click one to edit it, or use Note on the toolbar to add your own.',
      'Open Unsorted to see indexed files with no system yet, like Harbor’s seedMenu.ts. On your own project, Map Project can help you group files into systems.',
    ],
    targets: ['canvas'],
    also: ['add-note'],
    fit: true,
    shortcuts: [...MAP_KEYS, 'edit.undo', 'edit.redo'],
  },
  {
    id: 'help',
    title: 'Where to find help',
    body: [
      'Keyboard shortcuts ({help.shortcuts}), the documentation and this tour are all in the Help menu. Start Tutorial Over there resets Harbor.',
      'When you are done, Ambio takes you to the start screen to open your own project.',
    ],
    targets: ['help-menu', 'menubar'],
    shortcuts: ['help.shortcuts', 'help.docs'],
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
