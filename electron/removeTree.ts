import fs from 'node:fs'

/**
 * Deletes a folder and everything in it, or nothing when it is not there.
 *
 * Always the asynchronous rm. On Windows, Electron's synchronous rmSync
 * refuses read-only files with EPERM, and Git marks every object it writes
 * read-only, so rmSync cannot delete a folder that holds a repository. The
 * retries cover a file another program (an indexer, antivirus) is just
 * letting go of.
 */
export async function removeTree(folder: string): Promise<void> {
  await fs.promises.rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 })
}
