import '../../styles/progressReport.css'

interface ProgressReportProps {
  /** What is happening, in a few words. */
  title: string
  /** How far it is: a count, or the folder being read. */
  detail?: string
  /** Omit both while the total is unknown: the bar then moves without filling. */
  value?: number
  max?: number
}

/** A titled bar for work the person waits on. */
export function ProgressReport({ title, detail, value, max }: ProgressReportProps) {
  return (
    <div className="ambio-progress-report" role="status" aria-live="off">
      <div className="ambio-progress-report__text">
        <strong>{title}</strong>
        {detail && <span title={detail}>{detail}</span>}
      </div>
      <ProgressBar label={title} value={value} max={max} />
    </div>
  )
}

export function ProgressBar({ label, value, max }: { label: string; value?: number; max?: number }) {
  const known = value !== undefined && max !== undefined && max > 0
  return (
    <div
      className="ambio-progress-bar"
      role="progressbar"
      aria-label={label}
      aria-valuemin={known ? 0 : undefined}
      aria-valuemax={known ? max : undefined}
      aria-valuenow={known ? Math.min(value, max) : undefined}
      data-unknown={!known || undefined}
    >
      <span style={known ? { transform: `scaleX(${Math.min(value / max, 1)})` } : undefined} />
    </div>
  )
}
