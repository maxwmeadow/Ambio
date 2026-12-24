/** The version of an agent CLI on this computer, and whether a newer one exists. */
export interface AgentVersion {
  hostId: string
  /** What the CLI says it is; unset until it has answered. */
  installed?: string
  /** The newest release on the CLI's own channel; unset when nothing publishes one, or offline. */
  latest?: string
  behind: boolean
  checking?: boolean
  updating?: boolean
  /** Who can install an update: Ambio, or the package manager that owns the install. */
  updater: 'ambio' | 'manual'
  /** What to run by hand when a package manager owns the install. */
  command?: string
  /** The CLI was found but stopped with an error instead of saying its version. */
  startError?: string
  updateError?: string
}

const parts = (version: string) => /(\d+)\.(\d+)(?:\.(\d+))?(-[\w.]+)?/.exec(version)

/** Above zero when `a` is newer. A pre-release is older than its release; anything unreadable is equal. */
export function compareVersions(a: string, b: string): number {
  const left = parts(a), right = parts(b)
  if (!left || !right) return 0
  for (const index of [1, 2, 3]) {
    const difference = Number(left[index] ?? 0) - Number(right[index] ?? 0)
    if (difference) return difference
  }
  return left[4] === right[4] ? 0 : !left[4] ? 1 : !right[4] ? -1 : left[4].localeCompare(right[4], undefined, { numeric: true })
}

/** A model as people name it: `claude-opus-5-5-20260301` is Opus 5.5. Any other ID is its own name. */
export function modelName(id: string): string {
  const match = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?(?:\[\w+\])?$/.exec(id)
  return match ? `${match[1][0].toUpperCase()}${match[1].slice(1)} ${match[2]}${match[3] ? `.${match[3]}` : ''}` : id
}

/** A version in a few words: "2.1.339, 2.1.358 is available". */
export function versionText(version: AgentVersion | undefined): string {
  if (!version || version.checking && !version.installed) return 'Checking…'
  if (version.updating) return `Updating${version.latest ? ` to ${version.latest}` : ''}…`
  if (!version.installed) return 'Could not read'
  if (version.behind) return `${version.installed}, ${version.latest} is available`
  return version.latest ? `${version.installed}, up to date` : version.installed
}
