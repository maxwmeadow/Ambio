import type { InfraRecordField } from '../../shared/infraRecord'
import { Select } from './ui/Select'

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
        <Select label={field.label} className="ambio-inspector-input" value={value} onChange={onChange}
          placeholder="Choose Yes or No"
          options={[...(required ? [] : [{ value: '', label: 'Not recorded' }]), { value: 'Yes', label: 'Yes' }, { value: 'No', label: 'No' }]} />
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
