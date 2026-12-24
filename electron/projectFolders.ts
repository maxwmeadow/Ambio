/**
 * The folders another device may pick a project from. It lists names only,
 * one level at a time, and leaves out hidden and system folders.
 */
import fs from 'node:fs'
import path from 'node:path'
import type { FolderPage } from '../src/shared/remote/projects.ts'
import { findProjectByRoot, sameProjectRoot } from './projectRegistry.ts'
import type { ProjectConfig } from '../src/shared/types'

export const FOLDERS_MAX = 500
const SKIPPED = /^([.$]|(node_modules|System Volume Information|Recovery|PerfLogs)$)/i

const isTop = (folder: string) => path.dirname(folder) === folder

/** A whole drive or the home folder would index everything under it. */
export const tooBroad = (folder: string, home: string) => isTop(path.resolve(folder)) || sameProjectRoot(folder, home)

/** Where to start: the folder that holds the most projects, the latest one's on a tie, else home. */
export function startFolder(projects: readonly ProjectConfig[], home: string): string {
  const held = new Map<string, number>()
  for (const project of [...projects].sort((a, b) => (b.openedAt ?? 0) - (a.openedAt ?? 0))) {
    if (!project.rootPath) continue
    const parent = path.dirname(path.resolve(project.rootPath))
    held.set(parent, (held.get(parent) ?? 0) + 1)
  }
  const [best] = [...held].sort((a, b) => b[1] - a[1]).filter(([folder]) => fs.existsSync(folder))
  return best?.[0] ?? home
}

/** The drives that answer; one that is slow, such as a disconnected network drive, is left out. */
async function drives(): Promise<string[]> {
  const letters = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map(letter => `${letter}:\\`)
  const found = await Promise.all(letters.map(drive => Promise.race([
    fs.promises.stat(drive).then(() => true, () => false),
    new Promise<boolean>(resolve => { setTimeout(() => resolve(false), 1000).unref() }),
  ])))
  return letters.filter((_, index) => found[index])
}

export async function listFolders(asked: string | undefined, projects: readonly ProjectConfig[], home: string): Promise<FolderPage> {
  const windows = process.platform === 'win32'
  if (asked === '' && windows) {
    return { path: '', name: 'Drives', folders: (await drives()).map(drive => ({ name: drive, path: drive })), tooBroad: true }
  }
  const folder = path.resolve(checkedPath(asked ?? startFolder(projects, home)))
  let entries: fs.Dirent[]
  try { entries = await fs.promises.readdir(folder, { withFileTypes: true }) }
  catch { throw new Error('That folder cannot be opened on the computer.') }
  const folders = entries.filter(entry => entry.isDirectory() && !SKIPPED.test(entry.name))
    .map(entry => entry.name).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true }))
  const top = isTop(folder)
  const listed = folders.map(name => {
    const full = path.join(folder, name)
    return { name, path: full, ...(findProjectByRoot(projects, full) ? { project: true } : {}) }
  })
  return {
    path: folder, name: path.basename(folder) || folder,
    ...(top ? windows ? { parent: '' } : {} : { parent: path.dirname(folder) }),
    folders: listed.slice(0, FOLDERS_MAX),
    ...(folders.length > FOLDERS_MAX ? { more: true } : {}),
    // A folder that holds several projects is where projects are kept, and where browsing starts: not offered by a slip of the thumb.
    ...(tooBroad(folder, home) || listed.filter(item => item.project).length > 1 ? { tooBroad: true } : {}),
  }
}

function checkedPath(folder: string): string {
  if (!path.isAbsolute(folder) || folder.includes('\0')) throw new Error('Choose a folder on the computer.')
  return folder
}

/** The folder to open as a project, or why it cannot be one. */
export function projectFolder(asked: string, home: string): string {
  const folder = path.resolve(checkedPath(asked))
  if (tooBroad(folder, home)) throw new Error('Choose a folder inside this one. All of it is too much for one project.')
  let directory = false
  try { directory = fs.statSync(folder).isDirectory() } catch { /* gone */ }
  if (!directory) throw new Error('That folder is no longer on the computer.')
  return folder
}

/** Where a new project goes: a folder that is there already. */
export function parentFolder(asked: string): string {
  const folder = path.resolve(checkedPath(asked))
  let directory = false
  try { directory = fs.statSync(folder).isDirectory() } catch { /* gone */ }
  if (!directory) throw new Error('That folder is no longer on the computer.')
  return folder
}
