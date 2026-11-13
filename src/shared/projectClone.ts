export interface CloneProgress {
  phase: 'preparing' | 'receiving' | 'resolving' | 'checkout'
  percent?: number
}

export function parseCloneRemote(input: string): { url: string; folderName: string } | null {
  const url = input.trim()
  if (/[\x00-\x1f\x7f\\]/.test(url)) return null

  let remotePath: string
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) {
    const parsed = URL.canParse(url) ? new URL(url) : null
    if (!parsed || !['https:', 'http:', 'ssh:', 'git:'].includes(parsed.protocol) ||
      !parsed.hostname || parsed.hostname.startsWith('-') || parsed.password) return null
    remotePath = parsed.pathname
  } else {
    // Git also accepts SSH remotes such as git@host:team/repo.git.
    const scp = /^(?:[\w.-]+@)?(?:[\w][\w.-]*|\[[\da-f:]+\]):([^:].*)$/i.exec(url)
    if (!scp || /^[a-z]:\//i.test(url)) return null
    remotePath = scp[1]
  }

  let name = remotePath.replace(/\/+$/, '').split('/').pop() ?? ''
  try { name = decodeURIComponent(name) } catch { /* Git can use literal percent signs. */ }
  const folderName = name.replace(/\.git$/i, '').replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, '-').replace(/^[. ]+|[. ]+$/g, '')
  const reserved = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(folderName)
  return { url, folderName: !folderName || reserved ? 'repository' : folderName }
}
