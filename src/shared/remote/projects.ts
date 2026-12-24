/** Adding a project from another device: the computer's folders, one level at a time, and what it made of the choice. */

export interface FolderItem {
  name: string
  path: string
  /** Already a project in Ambio. */
  project?: boolean
}

export interface FolderPage {
  /** Empty for the list of drives. */
  path: string
  name: string
  /** The folder above; empty for the list of drives, absent at the top. */
  parent?: string
  folders: FolderItem[]
  /** Only the first folders are listed. */
  more?: boolean
  /** A drive, the home folder or a folder of projects: a place to look in, not a project. */
  tooBroad?: boolean
}

export interface AddedProject { id: string; name: string }
