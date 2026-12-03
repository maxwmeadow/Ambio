import type { ProjectConfig } from './types'

export function sourceBoundariesAreComplete(
  project: Pick<ProjectConfig, 'sourceBoundariesReviewedAt'>,
): boolean {
  return typeof project.sourceBoundariesReviewedAt === 'number' &&
    Number.isFinite(project.sourceBoundariesReviewedAt) &&
    project.sourceBoundariesReviewedAt > 0
}

export function projectHasEnteredWorkbench(
  project: Pick<ProjectConfig, 'workbenchOpenedAt' | 'reviewCompletedAt'>,
): boolean {
  return (project.workbenchOpenedAt ?? 0) > 0 || (project.reviewCompletedAt ?? 0) > 0
}

export function projectAwaitsMapping(
  project: Pick<ProjectConfig, 'openedForCode' | 'reviewCompletedAt'> | null | undefined,
  hasAuthoredArchitecture: boolean,
): boolean {
  return !!project?.openedForCode && !project.reviewCompletedAt && !hasAuthoredArchitecture
}

/**
 * Setup was started and never finished: the app was closed, or the user left
 * the steps, before an agent was connected (a new project) or the map was
 * reviewed or skipped (a codebase). Reopening picks setup up again instead of
 * dropping the user onto an unorganised canvas.
 */
export function projectSetupInProgress(
  project: Pick<ProjectConfig, 'setupStartedAt' | 'agentSetupCompletedAt' | 'reviewCompletedAt'>,
): boolean {
  return (project.setupStartedAt ?? 0) > 0 &&
    (project.agentSetupCompletedAt ?? 0) <= 0 &&
    (project.reviewCompletedAt ?? 0) <= 0
}

/** Only a still-empty folder created through New Project uses the blank flow. */
export function projectUsesBlankSetup(
  project: Pick<ProjectConfig, 'creationSource' | 'rootIsEmpty'>,
): boolean {
  return project.creationSource === 'new-project' && project.rootIsEmpty === true
}

export function completeSourceBoundaries(
  project: ProjectConfig,
  ignoredPaths: string[],
  reviewedAt = Date.now(),
): ProjectConfig {
  return {
    ...project,
    ignoredPaths: [...ignoredPaths],
    sourceBoundariesReviewedAt: reviewedAt,
  }
}

// A fresh open-dialog result must never erase a completed decision from the
// recent-project record. In particular, [] means "include everything" after
// review, not "review is missing".
export function mergePersistedProjectConfig(
  persisted: ProjectConfig | undefined,
  incoming: ProjectConfig,
): ProjectConfig {
  if (!persisted || sourceBoundariesAreComplete(incoming)) {
    return { ...persisted, ...incoming }
  }
  if (!sourceBoundariesAreComplete(persisted)) {
    return { ...persisted, ...incoming }
  }
  return {
    ...persisted,
    ...incoming,
    ignoredPaths: [...persisted.ignoredPaths],
    sourceBoundariesReviewedAt: persisted.sourceBoundariesReviewedAt,
  }
}

export interface WorkspaceSourceBoundaryStatus {
  indexed: boolean
  ignoredPaths?: string[]
  sourceBoundariesReviewedAt?: number | null
}

// Returns null only when the one-time setup screen is genuinely required.
export function resolveProjectSourceBoundaries(
  project: ProjectConfig,
  status: WorkspaceSourceBoundaryStatus | null,
  now = Date.now(),
): ProjectConfig | null {
  if (sourceBoundariesAreComplete(project)) {
    return project
  }
  // A project quick-opened via a loose/editor file is indexed in the background,
  // so background indexing alone must not skip initial boundary setup.
  if (project.openedForCode && (status?.sourceBoundariesReviewedAt ?? 0) <= 0) {
    return null
  }
  if (!status || (!status.indexed && (status.sourceBoundariesReviewedAt ?? 0) <= 0)) {
    return null
  }
  const backendHasExplicitDecision = (status.sourceBoundariesReviewedAt ?? 0) > 0
  return completeSourceBoundaries(
    project,
    backendHasExplicitDecision
      ? (status.ignoredPaths ?? project.ignoredPaths)
      : project.ignoredPaths,
    status.sourceBoundariesReviewedAt ?? now,
  )
}
