import fs from 'node:fs'
import path from 'node:path'

/** Whether two paths hold the same file: one path, or one a copy of the other. */
export function sameFile(a: string, b: string): boolean {
  if (path.resolve(a) === path.resolve(b)) return true
  try {
    const [one, other] = [fs.statSync(a), fs.statSync(b)]
    return one.isFile() && other.isFile() && one.size === other.size && fs.readFileSync(a).equals(fs.readFileSync(b))
  } catch { return false }
}
