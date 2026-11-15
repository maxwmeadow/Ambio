export type InfraRecordValue = string | string[] | number | boolean
export type InfraRecordState = 'planned' | 'confirmed' | 'removed'

export interface InfraRecordField {
  key: string
  label: string
  type: 'text' | 'list' | 'env' | 'integer' | 'boolean'
  group: string
}

export interface InfraRecordEntry {
  infraId: string
  environment: string
  field: string
  revision: number
  value: InfraRecordValue | null
  state: InfraRecordState
  source: 'user' | 'agent'
  author: string
  evidence?: string
  updatedAt: number
}

export interface InfraRecord {
  fields: InfraRecordField[]
  entries: InfraRecordEntry[]
}

export function infraRecordValueText(value: InfraRecordValue | null): string {
  if (Array.isArray(value)) return value.join('\n')
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  return value == null ? '' : String(value)
}
