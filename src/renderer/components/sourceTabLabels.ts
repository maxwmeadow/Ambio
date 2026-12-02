export interface FileTabLabelInput {
  id: string
  path?: string
  request: {
    fileId: string
    name: string
  }
}

export function fileBaseName(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/')
  return normalized.split('/').pop() || filePath
}

/** A tab's label: the file name, with its folder when another open file has the same name. */
export function buildFileTabLabels(
  tabs: readonly FileTabLabelInput[],
  paths: ReadonlyMap<string, string>,
): Map<string, { name: string; path: string }> {
  const pathOf = (tab: FileTabLabelInput) => tab.path ?? paths.get(tab.request.fileId) ?? tab.request.name
  const counts = new Map<string, number>()
  for (const tab of tabs) {
    const name = fileBaseName(pathOf(tab))
    counts.set(name, (counts.get(name) ?? 0) + 1)
  }
  return new Map(tabs.map(tab => {
    const path = pathOf(tab)
    const normalized = path.replace(/\\/g, '/')
    const name = fileBaseName(normalized)
    const folder = normalized.split('/').slice(-2, -1)[0]
    return [tab.id, { path, name: (counts.get(name) ?? 0) > 1 && folder ? `${name}, ${folder}` : name }]
  }))
}
