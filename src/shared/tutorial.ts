// The Getting Started tour: an explanation of each major part of Ambio that
// the person pages through freely. Nothing here waits for them to do
// anything; a stop points at the real control and says what it is for.
// (Max, 2026-11-16: explain everything, force nothing.)
import type { CommandId } from './appMenu'

/** A small picture drawn inside the card for parts a fresh project cannot show yet. */
export type TourIllustration = 'review' | 'compare'

/**
 * Something the tour opens or makes for a stop, and closes or removes when the
 * person moves on, so the stop shows the real thing (renderer/components/tourDemos.ts).
 */
export type TourDemo =
  | 'example-sheet'
  | 'proposal-sheet'
  | 'agent-panel'
  | 'infrastructure'
  | 'code-editor'
  | 'investigations'

export interface TourStop {
  id: string
  title: string
  /**
   * Short paragraphs. `{command.id}` is replaced with that command's shortcut
   * on the person's platform, so the text never names the wrong keys.
   */
  body: string[]
  /**
   * `data-tutorial-target` values to point at, first one on screen wins. With
   * none on screen (or none given) the card sits over the canvas unanchored.
   */
  targets?: string[]
  /**
   * A command that shows the first target when it is hidden. It must toggle,
   * because leaving the stop runs it again to put things back as they were.
   */
  reveal?: CommandId
  illustration?: TourIllustration
  demo?: TourDemo
}

export const TOUR_STOPS: readonly TourStop[] = [
  {
    id: 'floor',
    title: 'The Floor',
    body: [
      'This is the Floor: a live map of your code. Boxes are systems, the parts your project is made of, and inside them are the files that belong to each one.',
      'It updates as the code changes. When you or an agent adds or edits a file, you see it arrive here.',
    ],
    targets: ['canvas'],
  },
  {
    id: 'zoom',
    title: 'From map to source',
    body: [
      'Zoom into a system to open it and see its files; zoom further to see the functions and classes inside each file. Double-click a file to read its code.',
      'The depth control beside the minimap sets how many levels of nesting are shown at once.',
    ],
    targets: ['canvas'],
  },
  {
    id: 'find',
    title: 'Finding things',
    body: [
      'Search ({view.search}) finds files and symbols and takes you to them on the map.',
      'The command palette ({view.commandPalette}) reaches every command in Ambio by name.',
    ],
    targets: ['search'],
  },
  {
    id: 'meaning',
    title: 'Changing the map',
    body: [
      'Systems are how Ambio reads your code, so you can change them freely: rename a system in place, drag a file into another system, or drop one system inside another to nest it.',
      'None of this touches your code. Each change can be undone, and it shows up in Review Changes so your agents see it too.',
    ],
    targets: ['canvas'],
  },
  {
    id: 'sheets',
    title: 'Sheets',
    body: [
      'A sheet is a plan drawn over the Floor: what should be added, moved or removed. It changes nothing until it is built.',
      'Sheets live in this rail. Click one to show it over the Floor, or start a new one with {map.newSheet}.',
    ],
    targets: ['sheet-rail'],
    reveal: 'view.panelSheetRail',
  },
  {
    id: 'draw',
    title: 'Drawing a plan',
    body: [
      'This example sheet holds one planned system, Billing. On a sheet, drag systems, files and services from the stencils at the top left onto the canvas, and connect them to say what should use what.',
      'Anything drawn is planned until code exists for it. The tour removes this example when you move on.',
    ],
    // The whole sheet, so the stencils and the drawing are both in the light.
    targets: ['canvas'],
    demo: 'example-sheet',
  },
  {
    id: 'agent',
    title: 'Working with your agent',
    body: [
      'This is Message agent: a conversation with a coding agent about this project. Ask gets an answer and changes nothing; Propose has the agent draw its plan on a sheet first; Build has it do the work.',
      'You can hand it a sheet you drew, and choose the agent and model at the bottom of the message box.',
    ],
    targets: ['agent-panel', 'message-agent'],
    demo: 'agent-panel',
  },
  {
    id: 'proposals',
    title: 'Reviewing what an agent proposes',
    body: [
      'On this example sheet an agent has proposed a new system, Payments. Whatever an agent proposes (systems, moves, renames, connections) waits here under To review.',
      'Approve what you agree with and reject the rest. Nothing an agent proposes is built until you have said yes. The tour removes this example when you move on.',
    ],
    targets: ['proposal-review', 'canvas'],
    demo: 'proposal-sheet',
  },
  {
    id: 'compare',
    title: 'Checking what was built',
    body: [
      'When an agent builds a sheet, Ambio compares the code that arrived with what was drawn, element by element.',
      'Planned elements turn real as matching code appears, and anything that differs from the plan is listed, so you review the shape of the change instead of a long diff.',
    ],
    targets: ['canvas'],
    illustration: 'compare',
  },
  {
    id: 'changes',
    title: 'Review Changes',
    body: [
      'Review Changes lists what changed in the architecture since you last looked, as plain statements such as a system starting to use another.',
      'Each change says who made it, you or a named agent. Accept it, or undo the map changes you do not want.',
    ],
    targets: ['review-changes'],
  },
  {
    id: 'infrastructure',
    title: 'Infrastructure',
    body: [
      'This sidebar lists the databases, queues and outside services your code uses, found from the code and its configuration.',
      'Confirm what was found or add what was missed. The tab on the canvas edge, or {view.infrastructure}, opens and closes it.',
    ],
    targets: ['infra-sidebar', 'infrastructure'],
    demo: 'infrastructure',
  },
  {
    id: 'branches',
    title: 'Branches and worktrees',
    body: [
      'The branch control shows which checkout you are looking at. Open it ({view.checkouts}) to switch, or to see other branches and worktrees of this project.',
      'Systems that another checkout is also changing are marked on the Floor, so you notice before two pieces of work collide.',
    ],
    targets: ['branch-chip'],
  },
  {
    id: 'investigations',
    title: 'Investigations',
    body: [
      'An investigation records your program while it runs, so you or an agent can debug from what actually happened instead of guessing.',
      'Saved investigations are listed here, and each can be replayed on the map step by step. Investigations on the toolbar opens this list.',
    ],
    targets: ['investigations-menu', 'investigations'],
    demo: 'investigations',
  },
  {
    id: 'tools',
    title: 'Code and terminal',
    body: [
      'This is the code editor, with a file explorer and Git status for the whole project. Code on the toolbar opens it.',
      'Terminal ({view.terminal}) opens a shell beside the map, and Documents ({view.documents}) reads the project\'s Markdown files.',
    ],
    targets: ['code-editor', 'code'],
    demo: 'code-editor',
  },
  {
    id: 'notes',
    title: 'Notes and bins',
    body: [
      'Note on the toolbar places a sticky note on the Floor or a sheet; notes take Markdown.',
      'In the corner, the Unsorted bin holds files that do not belong to any system yet. Drag one onto a system to place it.',
    ],
    targets: ['bins'],
  },
  {
    id: 'help',
    title: 'Where to find help',
    body: [
      'Keyboard shortcuts ({help.shortcuts}), the documentation and this tour are all in the Help menu.',
      'That is the tour. Close it whenever you like and come back to any part from Help, Getting Started.',
    ],
    targets: ['menubar'],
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
