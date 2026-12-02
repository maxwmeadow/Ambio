import { spawn } from 'node:child_process'
import { join } from 'node:path'

/** Kill the tree of a CLI started as a process group outside Windows. */
export async function terminateAgentProcess(pid: number, force: boolean): Promise<void> {
  if (process.platform === 'win32') await new Promise<void>((resolve, reject) => {
    const killer = spawn(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'), ['/PID', String(pid), '/T', '/F'], { shell: false, windowsHide: true, stdio: 'ignore' })
    killer.once('close', () => resolve())
    killer.once('error', reject)
  })
  else {
    try { process.kill(-pid, force ? 'SIGKILL' : 'SIGTERM') }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error }
  }
}
