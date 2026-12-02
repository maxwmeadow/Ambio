import type { InfraRecordField } from '../../shared/infraRecord'

/** The control for one profile value, edited as text (see infraFieldValue). */
export function InfraFieldInput({ field, value, required, onChange }: {
  field: InfraRecordField
  value: string
  required?: boolean
  onChange: (value: string) => void
}) {
  switch (field.type) {
    case 'boolean':
      return (
        <select className="ambio-inspector-input" required={required} value={value} onChange={event => onChange(event.target.value)}>
          <option value="">Not recorded</option><option>Yes</option><option>No</option>
        </select>
      )
    case 'integer':
      return <input className="ambio-inspector-input" type="number" required={required} min={1} step={1} value={value} onChange={event => onChange(event.target.value)} />
    case 'list':
    case 'env':
      return (
        <textarea className="ambio-inspector-input" required={required} rows={3} value={value} onChange={event => onChange(event.target.value)}
          placeholder={field.type === 'env' ? 'One variable name per line' : 'One per line'} />
      )
    default:
      return <textarea className="ambio-inspector-input" required={required} rows={1} value={value} onChange={event => onChange(event.target.value)} />
  }
}
