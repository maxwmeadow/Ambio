// The Getting Started tutorial project: Harbor, a small coffee-ordering
// service with a map that is already made (systems, sheets, an agent
// conversation, Review Changes history, a saved investigation). It ships with
// Ambio and is installed the first time it is opened, so the tour never
// touches the person's own code or map.
//
// The map is built by scripts/build-tutorial-project.mjs. Installing it is an
// ordinary map import: the source is copied somewhere writable, the map is
// imported under its own id and pointed at that copy.
import fs from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { commitTutorialLoyalty, initTutorialGit } from './tutorialGit'
import type { ProjectConfig } from '../src/shared/types'
import { TUTORIAL_PROJECT_ID } from '../src/shared/tutorial'
import { importedProjectConfig } from './projectRegistry'

export { TUTORIAL_PROJECT_ID }

export interface TutorialInstall {
  /** Where the shipped Harbor source and map are (resources/tutorial). */
  resources: string
  /** Where the editable copy of the source lives. */
  destination: string
  /** archd, as main.ts reaches it. */
  archd: (path: string, init?: RequestInit) => Promise<{ status: number; body: any }>
  /** Forget a project's map entirely (projectRegistry.removeProjectData). */
  removeMap: () => Promise<void>
  /** The registry entry already there, if any. */
  existing?: ProjectConfig
  /** Record the project in the registry and return it as the app should open it. */
  register: (config: ProjectConfig) => ProjectConfig
}

/**
 * Open the tutorial project, installing it when it is not there yet. With
 * fresh, start over from the shipped copy: the person's changes to Harbor and
 * its map are thrown away, which is what Start Tutorial Over offers.
 */
export async function openTutorialProject(install: TutorialInstall, fresh = false): Promise<{ project: ProjectConfig; installed: boolean }> {
  const source = join(install.resources, 'harbor')
  const map = join(install.resources, 'harbor.ambiomap')
  if (!fs.existsSync(source) || !fs.existsSync(map)) throw new Error('The tutorial project is missing from this copy of Ambio.')

  const destination = resolve(install.destination)
  if (destination !== join(dirname(dirname(destination)), 'Tutorial', 'Harbor')) {
    throw new Error('The tutorial destination is outside its expected folder.')
  }
  const existing = install.existing
  const installed = existing && resolve(existing.rootPath) === destination && fs.existsSync(destination)
  if (installed && !fresh) return { project: install.register({ ...existing, hiddenFromRecents: true, openedAt: Date.now() }), installed: false }

  // A map left by an earlier install is replaced outright.
  if (existing || fresh) await install.removeMap()
  fs.rmSync(destination, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 })
  fs.mkdirSync(install.destination, { recursive: true })
  fs.cpSync(source, install.destination, { recursive: true })
  await seedTutorialGit(install.resources, destination)

  let imported = await install.archd('/api/workspace-import', { method: 'POST', body: JSON.stringify({ path: map, replace: false }) })
  if (imported.status === 409 && imported.body?.error === 'exists') {
    imported = await install.archd('/api/workspace-import', { method: 'POST', body: JSON.stringify({ path: map, replace: true }) })
  }
  if (imported.status !== 200) throw new Error(`Ambio could not set up the tutorial project: ${imported.body?.error ?? imported.status}`)
  const manifest = imported.body.manifest as Record<string, string>
  if (manifest.workspaceId !== TUTORIAL_PROJECT_ID) throw new Error('The tutorial map belongs to another project.')

  if (manifest.rootPath) {
    const moved = await install.archd('/api/workspace-relocate', {
      method: 'POST', body: JSON.stringify({ workspaceId: TUTORIAL_PROJECT_ID, fromPath: manifest.rootPath, toPath: install.destination }),
    })
    if (moved.status !== 200) throw new Error(`Ambio could not point the tutorial map at its code: ${moved.body?.error ?? moved.status}`)
  }
  const config = importedProjectConfig({ ...manifest, name: 'Harbor' }, install.destination)
  const project = install.register({
    ...config,
    hiddenFromRecents: true,
    // Finished setup, as if the person had mapped and reviewed it.
    sourceBoundariesReviewedAt: config.sourceBoundariesReviewedAt ?? Date.now(),
    setupStartedAt: config.setupStartedAt ?? Date.now(),
    agentSetupCompletedAt: config.agentSetupCompletedAt ?? Date.now(),
    reviewCompletedAt: config.reviewCompletedAt ?? Date.now(),
  })
  return { project, installed: true }
}

/** Give Source Control and Review Changes real branches and a small code diff.
 * Git is optional. The sample source and map still work when it is unavailable. */
async function seedTutorialGit(resources: string, destination: string) {
  const changed = 'src/orders/orderService.ts'
  const restore = () => {
    fs.copyFileSync(join(resources, 'harbor', changed), join(destination, changed))
    fs.cpSync(join(resources, 'harbor', 'src', 'loyalty'), join(destination, 'src', 'loyalty'), { recursive: true })
  }
  try {
    fs.copyFileSync(join(resources, 'before', changed), join(destination, changed))
    // This directory is only removed from the freshly copied sample.
    fs.rmSync(join(destination, 'src', 'loyalty'), { recursive: true, force: true })
    await initTutorialGit(destination)
    restore()
    await commitTutorialLoyalty(destination)
  } catch {
    restore()
    fs.rmSync(join(destination, '.git'), { recursive: true, force: true })
  }
}
