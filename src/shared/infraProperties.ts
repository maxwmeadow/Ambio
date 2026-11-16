interface InfraItem {
  kind: string
  detail?: Record<string, unknown>
}

const INFRA_CONTENT_TITLE: Record<string, string> = {
  hosts: 'Source folders',
  schedule: 'Schedules',
  key_pattern: 'Cache keys',
  topic: 'Topics',
  table: 'Tables',
  collection: 'Collections',
  flag: 'Flag keys',
  model: 'Models',
  route: 'Routes',
  bucket: 'Buckets',
  function: 'Functions',
  user_pool: 'User pools',
  database: 'Databases',
  secret: 'Secret names',
}

export function infraContentTitle(kind: string): string {
  return INFRA_CONTENT_TITLE[kind] ?? `${kind.replaceAll('_', ' ')}s`
}

/**
 * What detection is known to record about an item, labelled for reading.
 * `skip` names attributes the resource's profile already shows.
 */
export function infraItemDetails(
  service: string | undefined, { kind, detail }: InfraItem, skip?: ReadonlySet<string>,
): Array<{ label: string; values: string[] }> {
  if (!detail) return []
  const rows: Array<{ label: string; values: string[] }> = []
  const text = (key: string, label: string) => {
    const value = skip?.has(key) ? undefined : detail[key]
    if (typeof value === 'string' && value) rows.push({ label, values: [value] })
  }
  const list = (key: string, label: string) => {
    const value = skip?.has(key) ? undefined : detail[key]
    if (!Array.isArray(value)) return
    const values = value.filter((entry): entry is string => typeof entry === 'string' && !!entry)
    if (values.length > 0) rows.push({ label, values })
  }
  const toggle = (key: string, label: string) => {
    const value = skip?.has(key) ? undefined : detail[key]
    if (typeof value === 'boolean') rows.push({ label, values: [value ? 'Enabled' : 'Disabled'] })
  }

  if (detail.resourceSource === 'construct') rows.push({ label: 'Name in code', values: ['CDK construct ID'] })
  if (detail.resourceSource === 'reference') rows.push({ label: 'Resource', values: ['Existing resource referenced by name'] })

  switch (kind) {
    case 'table':
      if (service === 'aws/dynamodb') {
        text('partitionKey', 'Partition key')
        text('sortKey', 'Sort key')
        list('observedKeyFields', 'Key fields used in code')
      } else {
        text('model', 'Prisma model')
        text('mappedTable', 'Mapped table')
        list('columns', 'Declared columns')
        list('fields', 'Model fields')
      }
      break
    case 'bucket':
      if (service === 'aws/s3') {
        toggle('versioning', 'Versioning')
        text('encryption', 'Encryption')
        toggle('blockPublicAccess', 'Block public access')
        toggle('requireTLS', 'Require TLS')
      }
      break
    case 'user_pool':
      list('signIn', 'Sign-in aliases')
      toggle('selfSignUp', 'Self sign-up')
      break
    case 'function':
      text('handler', 'Handler')
      text('runtime', 'Runtime')
      break
    case 'model':
      text('overrideEnv', 'Default can be overridden by')
      break
    case 'schedule':
      if (detail.cron) text('cron', 'Expression')
      break
  }
  return rows
}
