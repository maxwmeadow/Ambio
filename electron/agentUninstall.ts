import fs from 'fs'
import { dirname, join } from 'path'
import { removeAgentRule, removeMuseContext } from './agentRules.ts'
import {
  inboxSkillPath,
  buildSkillPath,
  inspectHostConfiguration,
  removeEntries,
  type HostDescriptor,
  type InstallResult,
} from './agentInstallers.ts'
import { TOOLS_SERVER_NAME } from '../src/shared/toolServers.ts'

// Undo what the installers wrote: the `ambio` MCP entry in each place a host
// reads, and the ambio-map / ambio-inbox / ambio-build workflow files. Nothing else in a
// host's configuration is touched, and a file Ambio cannot parse is left
// alone and reported rather than rewritten.

/** The server name agents knew before the rename (DECISIONS §3). */
export const LEGACY_SERVER_NAME = 'axiom'

function removeWorkflowFile(path: string, name = 'ambio'): boolean {
  // Only files in our own skill folders, and only if they still look like
  // ours - a user who rewrote the file keeps it.
  if (!new RegExp(`${name}-(map|inbox|build)`).test(path) || !fs.existsSync(path)) return false
  try {
    if (!new RegExp(name, 'i').test(fs.readFileSync(path, 'utf8'))) return false
    fs.rmSync(path)
    const folder = dirname(path)
    if (new RegExp(`${name}-(map|inbox|build)$`).test(folder) && fs.readdirSync(folder).length === 0) fs.rmdirSync(folder)
    return true
  } catch {
    return false
  }
}

/**
 * Remove Ambio from one agent. `others` are the remaining hosts: a workflow
 * folder shared with a host that is still configured (Copilot's VS Code and
 * CLI surfaces share one) is kept.
 */
export function uninstallHost(host: HostDescriptor, projectRoot: string | undefined, others: HostDescriptor[] = []): InstallResult {
  const removed: string[] = []
  const unreadable: string[] = []
  const reasons: string[] = []

  // A file another remaining agent also reads (VS Code Copilot reads the
  // Copilot CLI's config) is left for that agent.
  const sharedPaths = new Set(others
    .filter(other => other.id !== host.id)
    .flatMap(other => other.serverLocations(projectRoot).map(location => location.path)))

  for (const location of [...host.serverLocations(projectRoot), ...(host.retiredLocations?.() ?? [])]) {
    if (sharedPaths.has(location.path)) continue
    // Ambio tools goes with Ambio: it is installed beside it and only works through the app.
    try { if (removeEntries(location, ['ambio', TOOLS_SERVER_NAME])) removed.push(location.path) } catch (error) {
      unreadable.push(location.path)
      reasons.push(error instanceof Error ? error.message : String(error))
    }
  }

  const workflows = [host.commandPath?.(projectRoot), ...(host.additionalCommandPaths?.() ?? []), ...(host.retiredSkillPaths?.() ?? [])].filter((path): path is string => !!path)
  for (const workflow of workflows) {
    const stillShared = others.some(other =>
      other.id !== host.id &&
      [other.commandPath?.(projectRoot), ...(other.additionalCommandPaths?.() ?? [])].includes(workflow) &&
      inspectHostConfiguration(other, projectRoot).configured)
    if (!stillShared) {
      for (const file of [workflow, inboxSkillPath(workflow), buildSkillPath(workflow)]) {
        if (removeWorkflowFile(file)) removed.push(file)
      }
    }
  }

  if (host.id === 'muse') {
    try { removeMuseContext(projectRoot) } catch { unreadable.push(join(projectRoot ?? '', 'AGENTS.md')) }
  }
  for (const rule of host.ruleCleanupFiles?.(projectRoot) ?? host.ruleFiles?.(projectRoot) ?? []) {
    const shared = others.some(other => other.id !== host.id &&
      (other.ruleFiles?.(projectRoot) ?? []).some(candidate => candidate.path === rule.path) &&
      inspectHostConfiguration(other, projectRoot).configured)
    if (!shared) {
      try { if (removeAgentRule(rule)) removed.push(rule.path) } catch { unreadable.push(rule.path) }
    }
  }

  removed.push(...removeLegacyServer(host, projectRoot))
  try { removed.push(...(host.uninstallExtras?.() ?? [])) } catch { /* the server entry is gone either way */ }

  if (unreadable.length > 0) {
    return {
      ok: false,
      detail: `Removed Ambio where it could, but could not change ${[...new Set(unreadable)].join(', ')}. Remove the "ambio" entry there by hand.${reasons.length ? ` ${[...new Set(reasons)].join(' ')}` : ''}`,
      paths: [...removed, ...unreadable],
    }
  }
  return {
    ok: true,
    detail: removed.length > 0 ? `Removed Ambio from ${host.modalityLabel || host.label}.` : `Ambio was not installed in ${host.modalityLabel || host.label}.`,
    paths: removed,
  }
}

/**
 * Remove Ambio from one agent in every project given, not only the open one:
 * its rule and any project entry would otherwise go on naming tools the agent
 * no longer has.
 */
export function uninstallHostEverywhere(host: HostDescriptor, projectRoots: string[], others: HostDescriptor[] = []): InstallResult {
  const roots = [...new Set(projectRoots)].filter(root => fs.existsSync(root))
  const results = (roots.length ? roots : [undefined]).map(root => uninstallHost(host, root, others))
  const failed = results.find(result => !result.ok)
  const paths = [...new Set(results.flatMap(result => result.paths))]
  return failed ? { ...failed, paths } : { ...(results.find(result => result.paths.length > 0) ?? results[0]), paths }
}

/** Remove Ambio from every agent it knows about. */
export function uninstallAll(hosts: HostDescriptor[], projectRoots: string[] = []): InstallResult {
  const results = hosts.map((host, index) => ({ host, result: uninstallHostEverywhere(host, projectRoots, hosts.slice(index + 1)) }))
  const failed = results.filter(entry => !entry.result.ok)
  const touched = results.filter(entry => entry.result.paths.length > 0 && entry.result.ok)
  return {
    ok: failed.length === 0,
    detail: failed.length > 0
      ? failed.map(entry => entry.result.detail).join(' ')
      : touched.length > 0
        ? `Removed Ambio from ${touched.map(entry => entry.host.modalityLabel || entry.host.label).join(', ')}.`
        : 'Ambio was not installed in any agent.',
    paths: results.flatMap(entry => entry.result.paths),
  }
}

/**
 * Remove what installers wrote under the name from before the rename (the
 * `axiom` MCP entry and axiom-map / axiom-inbox skills), so an agent that is
 * set up again does not end up with two servers. Runs on install and
 * uninstall; returns the files it changed.
 */
export function removeLegacyServer(host: HostDescriptor, projectRoot: string | undefined): string[] {
  const changed: string[] = []
  for (const location of [...host.serverLocations(projectRoot), ...(host.retiredLocations?.() ?? [])]) {
    try { if (removeEntries(location, [LEGACY_SERVER_NAME])) changed.push(location.path) } catch { /* unreadable: leave it */ }
  }
  const workflow = host.commandPath?.(projectRoot)
  if (workflow) {
    const legacy = (file: string) => file.replace(/ambio-(map|inbox)/g, `${LEGACY_SERVER_NAME}-$1`)
    for (const file of [legacy(workflow), legacy(inboxSkillPath(workflow))]) {
      if (removeWorkflowFile(file, LEGACY_SERVER_NAME)) changed.push(file)
    }
  }
  return changed
}
