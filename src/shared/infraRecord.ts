export type InfraRecordValue = string | string[] | number | boolean
export type InfraRecordState = 'planned' | 'confirmed' | 'removed'

/**
 * One typed value of an infrastructure profile: a setting of the resource or
 * an attribute of one of its items. `layer` says where it comes from: every
 * resource, every resource of the type, the provider, or the one service.
 */
export interface InfraRecordField {
  key: string
  label: string
  type: 'text' | 'list' | 'env' | 'integer' | 'boolean'
  group?: string
  layer?: 'resource' | 'type' | 'provider' | 'service'
}

/** One kind of item a resource holds: the tables of a SQL database. */
export interface InfraProfileSection {
  kind: string
  title: string
  /** Singular, for "Add table". */
  item: string
  fields: InfraRecordField[]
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
  sections: InfraProfileSection[]
  fields: InfraRecordField[]
  entries: InfraRecordEntry[]
}

/** The item detail key naming who wrote each attribute; the rest came from code. */
export const INFRA_AUTHORED_KEY = '_by'

export function infraRecordValueText(value: InfraRecordValue | null): string {
  if (Array.isArray(value)) return value.join('\n')
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  return value == null ? '' : String(value)
}

/** An item attribute as display values; empty when nothing is recorded. */
export function infraAttributeValues(value: unknown): string[] {
  if (value == null || value === '') return []
  if (Array.isArray(value)) {
    return value.filter(entry => entry != null && entry !== '')
      .map(entry => typeof entry === 'string' ? entry : JSON.stringify(entry))
  }
  if (typeof value === 'boolean') return [value ? 'Yes' : 'No']
  return [typeof value === 'object' ? JSON.stringify(value) : String(value)]
}

/** Who wrote one attribute of an item, or undefined when detection found it. */
export function infraAttributeAuthor(detail: Record<string, unknown> | undefined, key: string): string | undefined {
  const by = detail?.[INFRA_AUTHORED_KEY]
  const author = by && typeof by === 'object' ? (by as Record<string, unknown>)[key] : undefined
  return typeof author === 'string' ? author : undefined
}

/** The text a person edits for a value, and the value that text stands for (null clears). */
export function infraFieldDraft(value: unknown): string {
  return infraAttributeValues(value).join('\n')
}

export function infraFieldValue(field: InfraRecordField, text: string): InfraRecordValue | null {
  const trimmed = text.trim()
  if (!trimmed) return null
  switch (field.type) {
    case 'list':
    case 'env': return trimmed.split('\n').map(line => line.trim()).filter(Boolean)
    case 'integer': return Number(trimmed)
    case 'boolean': return trimmed === 'Yes'
    default: return trimmed
  }
}
