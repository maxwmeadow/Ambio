import { useUpdateStatus } from '../../useUpdateStatus'

/** Beside the window controls while an update waits. It never interrupts work. */
export function UpdatePill() {
  const update = useUpdateStatus()
  if (update.state === 'idle') return null
  const ready = update.state === 'ready'
  return (
    <button
      type="button"
      className="ambio-update-pill"
      title={ready
        ? `Ambio ${update.version} is ready. Your projects reopen where you left them. It also installs the next time you quit.`
        : `Ambio ${update.version} is available. Download it from the release page and replace this copy.`}
      onClick={() => void window.ambio.installUpdate()}
    >
      {ready ? 'Restart to update' : 'Download update'}
    </button>
  )
}
