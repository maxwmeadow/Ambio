// Release notes as What's New lays them out. The CHANGELOG groups a release
// under `### ` headings, each entry written as `- **Short title.** One line.`

export interface NoteEntry { title: string; detail: string }
export interface NoteGroup { heading: string; entries: NoteEntry[] }

/** The groups in a release's notes, or null when no entry has a title (older releases). */
export function noteGroups(notes: string): NoteGroup[] | null {
  const groups: NoteGroup[] = []
  let entry: string[] | null = null
  const group = () => groups.at(-1) ?? (groups.push({ heading: '', entries: [] }), groups[0])
  const finish = () => {
    if (!entry) return
    const text = entry.join(' ').trim()
    const titled = /^\*\*([^*]+?)\.\*\*\s*(.*)$/.exec(text)
    group().entries.push(titled ? { title: titled[1], detail: titled[2] } : { title: '', detail: text })
    entry = null
  }
  for (const line of notes.split(/\r?\n/)) {
    if (line.startsWith('### ')) {
      finish()
      groups.push({ heading: line.slice(4).trim(), entries: [] })
    } else if (/^[-*] /.test(line)) {
      finish()
      entry = [line.slice(2).trim()]
    } else if (!line.trim()) finish()
    else if (entry) entry.push(line.trim())
    else return null // Prose of its own: only Markdown shows it faithfully.
  }
  finish()
  const filled = groups.filter(candidate => candidate.entries.length > 0)
  return filled.some(candidate => candidate.entries.some(item => item.title)) ? filled : null
}
