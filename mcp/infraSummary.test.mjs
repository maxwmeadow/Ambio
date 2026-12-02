import assert from 'node:assert/strict'
import test from 'node:test'
import { infraGaps, infraOutline, infraSummary } from './infraSummary.ts'

const names = { f1: 'src/infra/db/postgres.ts', f2: 'src/repos/bookings.ts', f3: 'src/repos/marinas.ts', sys: 'Bookings' }
const input = {
  nodes: [
    { id: 'pg', name: 'PostgreSQL', category: 'database', subtype: 'sql', service: 'postgresql/postgres', status: 'confirmed',
      implementations: [{ environment: 'local', kind: 'in-process', ref: 'src/infra/db/sqlite.ts' }, { environment: 'local', kind: 'local-service', ref: 'compose:postgres' }] },
    { id: 'st', name: 'Stripe', category: 'api', service: 'stripe/api', status: 'proposed' },
    { id: 'ph', name: 'PostHog', category: 'observability', status: 'dismissed' },
  ],
  edges: [
    { src: 'f1', dst: 'pg', srcType: 'file', dependencyType: 'IMPLEMENTS' },
    { src: 'f2', dst: 'pg', srcType: 'file', dependencyType: 'WRITES', targetItem: 'bookings' },
    { src: 'f3', dst: 'pg', srcType: 'file', dependencyType: 'USES' },
  ],
  contents: [
    { infraId: 'pg', kind: 'table', name: 'bookings' },
    { infraId: 'pg', kind: 'topic', name: 'booking.reminder', detail: { publishers: ['src/jobs/sendReminders.ts'], consumers: [], warning: 'published, but nothing consumes it' } },
  ],
  requirements: [{ name: 'DATABASE_URL', infraId: 'pg', present: false }, { name: 'SESSION_SECRET', infraId: null, present: false }],
  unresolved: [{ Package: 'boto3', Candidates: ['aws/s3', 'aws/sqs'], Evidence: 'jobs.py:1' }],
  edgeKinds: { database: ['READS', 'WRITES', 'MIGRATES', 'IMPLEMENTS', 'USES'] },
  nameOf: id => names[id] ?? id,
}

test('the agent reads infra as paths, roles and next steps, not ids and joins', () => {
  const text = infraSummary(input)
  assert.match(text, /Infrastructure: 2 nodes, 1 proposed by detection\./, 'a dismissed node is not listed')
  assert.match(text, /PostgreSQL - database, sql \(postgresql\/postgres\) - id pg/)
  assert.match(text, /Locally: src\/infra\/db\/sqlite\.ts - in-process stand-in; postgres \(docker compose\) - local service/)
  assert.match(text, /Needs: DATABASE_URL \(not set locally\)/)
  assert.match(text, /Implemented by: src\/infra\/db\/postgres\.ts/)
  assert.match(text, /Writes bookings: src\/repos\/bookings\.ts/)
  assert.match(text, /Uses \(from imports\): src\/repos\/marinas\.ts/)
  assert.match(text, /Tables: bookings/)
  assert.match(text, /Record as: READS, WRITES, MIGRATES\n/)
  assert.match(text, /! topic booking\.reminder: published, but nothing consumes it \(src\/jobs\/sendReminders\.ts\)/)
  assert.match(text, /Stripe - api \(stripe\/api\) - PROPOSED/)
  assert.match(text, /Env vars no infra claims: SESSION_SECRET/)
  assert.match(text, /boto3 in jobs\.py:1 - one of aws\/s3, aws\/sqs/)
  assert.match(text, /Next: confirm or dismiss proposals.*op:"decide".*op:"connect"/)
  assert.ok(text.indexOf('PostgreSQL') < text.indexOf('Stripe'), 'confirmed infra first')
})

test('a client for an unknown service is said as seen', () => {
  const text = infraSummary({ ...input, unresolved: [{ Package: 'boto3', Candidates: null, Evidence: 'geo.py:1',
    Detail: 'creates a location client, which is not a service Ambio knows yet' }] })
  assert.match(text, /boto3 in geo\.py:1 - creates a location client/)
})

test('an empty map says how it fills', () => {
  assert.match(infraSummary({ ...input, nodes: [], unresolved: [] }), /Detection runs as files are saved/)
  assert.equal(infraSummary({ ...input, status: 'proposed', nodes: [input.nodes[0]], unresolved: [] }), 'No proposed infrastructure.')
})

test('contract gaps are offered to an agent that starts debugging', () => {
  assert.deepEqual(infraGaps(input), ['PostgreSQL topic "booking.reminder": published, but nothing consumes it (src/jobs/sendReminders.ts)'])
  const typo = infraGaps({ nodes: input.nodes, contents: [
    { infraId: 'pg', kind: 'topic', name: 'receipts', detail: { publishers: ['a.ts'], consumers: [], warning: 'published, but only "receipt" is consumed - a typo?', similar: 'receipt' } },
    { infraId: 'pg', kind: 'topic', name: 'receipt', detail: { publishers: [], consumers: ['b.py'], warning: 'consumed, but only "receipts" is published - a typo?', similar: 'receipts' } },
  ] })
  assert.equal(typo.length, 1, 'a typo is one gap, not two')
  assert.deepEqual(infraGaps({ ...input, nodes: [] }), [], 'gaps on unknown or dismissed nodes are not mentioned')
})

test('agent reads include service properties and their evidence', () => {
  const text = infraSummary({
    ...input,
    nodes: [{ id: 'ddb', name: 'Amazon DynamoDB', service: 'aws/dynamodb', category: 'database', status: 'confirmed' }],
    contents: [
      { infraId: 'ddb', kind: 'table', name: 'orders', detail: { partitionKey: 'tenant (string)' }, evidence: 'infra/stack.py:8' },
      { infraId: 'ddb', kind: 'table', name: 'sessions', detail: { resourceSource: 'reference' } },
    ],
  })
  assert.match(text, /orders .* Partition key: tenant \(string\) \(infra\/stack\.py:8\)/)
  assert.match(text, /sessions .* Resource: Existing resource referenced by name/)
})

test('a gateway is listed as routing, never as a place to put systems', () => {
  const text = infraSummary({
    ...input,
    nodes: [
      { id: 'gw', name: 'Amazon API Gateway', category: 'platform', subtype: 'gateway', service: 'aws/api-gateway', status: 'proposed' },
      { id: 'fn', name: 'AWS Lambda', category: 'platform', service: 'aws/lambda', status: 'proposed' },
    ],
    edges: [], contents: [], requirements: [], unresolved: [],
    edgeKinds: { platform: ['DEPLOYS_TO', 'RUNS_ON'] },
  })
  const gateway = text.split('\n\n').find(block => block.includes('API Gateway'))
  const lambda = text.split('\n\n').find(block => block.includes('AWS Lambda'))
  assert.match(gateway, /Not a host/)
  assert.doesNotMatch(gateway, /Record as/)
  assert.match(lambda, /Record as: DEPLOYS_TO, RUNS_ON/)
})

test('a host that deploys the project root says the whole repository, not a folder named app', () => {
  const text = infraSummary({ ...input,
    nodes: [{ id: 'rw', name: 'Railway', category: 'platform', service: 'railway/platform', status: 'proposed' }],
    edges: [], requirements: [], unresolved: [],
    contents: [
      { infraId: 'rw', kind: 'hosts', name: 'app', detail: { dir: '.', config: 'railway.json' } },
      { infraId: 'rw', kind: 'hosts', name: 'api', detail: { dir: 'api', config: 'api/railway.json' } },
    ] })
  assert.match(text, /Deploys the folders: the whole repository, api/)
})

test('the infra outline is one line per node by role; a node opens in full by itself', () => {
  const outline = infraOutline(input)
  assert.match(outline, /^Infrastructure: \d+ nodes?/)
  assert.match(outline, /Open one with path "<its name>"/)
  assert.doesNotMatch(outline, / - id /, 'no IDs: edit_infra takes the name')
  const first = input.nodes[0]
  const only = infraSummary({ ...input, only: first.id })
  assert.match(only, /^Infrastructure: 1 node/)
  for (const other of input.nodes.slice(1)) assert.doesNotMatch(only, new RegExp(`id ${other.id}`))
})
