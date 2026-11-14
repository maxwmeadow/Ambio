/**
 * How an infra node reads on one line. Several nodes of one service share its
 * name ("Docker"); the subtitle says which ("llm-manager"). Where there is
 * room for two lines, show the subtitle under the name instead.
 */
export function infraLabel(node: { name: string; subtitle?: string | null }): string {
  return node.subtitle ? `${node.name} (${node.subtitle})` : node.name
}
