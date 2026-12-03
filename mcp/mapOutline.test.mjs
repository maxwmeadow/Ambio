import assert from 'node:assert/strict'
import test from 'node:test'
import { MapIndex, OUTLINE_BUDGET, crossDependencies, systemDetail } from './mapOutline.ts'

function small() {
  const systems = [
    { id: 'api', name: 'Platform API', parentId: null, description: 'HTTP surface and auth' },
    { id: 'billing', name: 'Billing', parentId: 'api', description: 'Invoices and payments' },
    { id: 'auth', name: 'Auth', parentId: 'api' },
    { id: 'web', name: 'Web App', parentId: null, description: 'Customer dashboard' },
    { id: 'web-billing', name: 'Billing', parentId: 'web' },
  ]
  const files = [
    { id: 'f1', path: 'api/billing/invoice.ts', systemId: 'billing' },
    { id: 'f2', path: 'api/auth/session.ts', systemId: 'auth' },
    { id: 'f3', path: 'web/billing/page.tsx', systemId: 'web-billing' },
    { id: 'f4', path: 'scripts/seed.ts', systemId: null },
  ]
  return new MapIndex({ systems, files, unsortedCount: 1, hosts: [{ id: 'rail', name: 'Railway', subtitle: 'api' }], hostOf: new Map([['api', 'rail']]) })
}

test('a small map comes back whole, files included, under its hosts', () => {
  const outline = small().outline()
  assert.match(outline, /^Map: 5 systems, 4 files\./)
  assert.match(outline, /Host Railway: api\n  Platform API \(2 files\): HTTP surface and auth\n    Auth \(1 file\)\n      api\/auth\/session\.ts/)
  assert.match(outline, /Web App \(1 file\): Customer dashboard/)
  assert.match(outline, /Unsorted: 1 file\. Use scope "unclassified"/)
  assert.doesNotMatch(outline, /more inside/)
})

test('systems are addressed by path, a unique ending, or ID; ambiguity is named', () => {
  const index = small()
  assert.equal(index.resolve('Platform API > Billing').id, 'billing')
  assert.equal(index.resolve('platform api>billing').id, 'billing')
  assert.equal(index.resolve('Auth').id, 'auth')
  assert.equal(index.resolve('web-billing').id, 'web-billing')
  assert.throws(() => index.resolve('Billing'), /matches 2 systems: Platform API > Billing; Web App > Billing/)
  assert.throws(() => index.resolve('Payments'), /No system "Payments"/)
})

test('find answers by word and by file', () => {
  const index = small()
  const found = index.find('billing')
  assert.match(found, /Systems:\n  Platform API > Billing \(1 file\): Invoices and payments\n  Web App > Billing/)
  assert.match(found, /api\/billing\/invoice\.ts in Platform API > Billing/)
  const owners = index.owners(['api\\auth\\session.ts', '/home/me/project/web/billing/page.tsx', 'scripts/seed.ts', 'new.ts'])
  assert.equal(owners, [
    'api/auth/session.ts: Platform API > Auth',
    'web/billing/page.tsx: Web App > Billing',
    'scripts/seed.ts: no system yet',
    'new.ts: not indexed (new, ignored, or not source)',
  ].join('\n'))
})

test('a giant map stays within budget and folds what does not fit', () => {
  const systems = [], files = []
  for (let a = 0; a < 12; a++) {
    systems.push({ id: `a${a}`, name: `Area ${a}`, parentId: null, description: `What area ${a} is responsible for, in a sentence.` })
    for (let b = 0; b < 8; b++) {
      systems.push({ id: `a${a}b${b}`, name: `Part ${a}.${b}`, parentId: `a${a}` })
      for (let c = 0; c < 5; c++) {
        systems.push({ id: `a${a}b${b}c${c}`, name: `Piece ${a}.${b}.${c}`, parentId: `a${a}b${b}` })
        for (let f = 0; f < 10; f++) files.push({ id: `f${a}.${b}.${c}.${f}`, path: `src/a${a}/b${b}/c${c}/file${f}.ts`, systemId: `a${a}b${b}c${c}` })
      }
    }
  }
  const index = new MapIndex({ systems, files })
  const outline = index.outline()
  assert.ok(outline.length <= OUTLINE_BUDGET, `outline is ${outline.length} chars`)
  assert.match(outline, /^Map: 588 systems, 4,800 files\./)
  assert.match(outline, /Area 0 \(400 files\): What area 0/)
  assert.match(outline, /Part 0\.0 \(50 files, 5 systems more inside\)/)
  assert.match(outline, /Open a folded system with path/)
  // Opening one area shows its parts and pieces; a piece shows its files.
  const area = index.outline('Area 3')
  assert.ok(area.length <= OUTLINE_BUDGET)
  assert.match(area, /^Area 3 \(400 files, 48 systems\)/)
  assert.match(area, /\n  Part 3\.0 \(50 files\)\n    Piece 3\.0\.0 \(10 files\)/)
  assert.match(index.outline('Area 3 > Part 3.1 > Piece 3.1.2'), /^Area 3 > Part 3\.1 > Piece 3\.1\.2 \(10 files\)\n  src\/a3\/b1\/c2\/file0\.ts/)
})

test('a system in detail says what it holds and what it touches', () => {
  const index = small()
  const text = systemDetail(index, index.resolve('Platform API'), {
    uses: [{ systemId: 'web-billing', weight: 2 }],
    usedBy: [{ systemId: null, weight: 1 }],
    infra: [{ name: 'Postgres', kind: 'READS' }],
  }, index.hosts.get('rail'))
  assert.equal(text, [
    'Platform API (2 files)',
    'HTTP surface and auth',
    'Deploys to: Railway: api',
    'Systems: Auth (1 file), Billing (1 file)',
    'Uses: Web App > Billing (2)',
    'Used by: files in no system (1)',
    'Infrastructure: Postgres (reads)',
  ].join('\n'))
})

test('systemDetail includes custom color when set', () => {
  const index = new MapIndex({
    systems: [{ id: 'api', name: 'Platform API', parentId: null, color: '#3b6ea5' }],
    files: [{ id: 'f1', path: 'api/index.ts', systemId: 'api' }],
  })
  const text = systemDetail(index, index.resolve('Platform API'), { uses: [], usedBy: [], infra: [] })
  assert.match(text, /\nColor: #3b6ea5\n/)
})

test('cross_dependencies gives totals between top-level systems, and one system\'s links with file evidence', () => {
  const index = small()
  const pairs = [
    { src: 'billing', dst: 'auth', weight: 5, links: 2 },
    { src: 'web-billing', dst: 'billing', weight: 7, links: 3 },
    { src: 'web-billing', dst: 'auth', weight: 1, links: 1 },
    { src: null, dst: 'web-billing', weight: 2, links: 1 },
  ]
  assert.equal(crossDependencies(index, pairs), [
    'Between top-level systems, heaviest first:',
    '  Web App uses Platform API (weight 8, 4 file links)',
    '  files in no system uses Web App (weight 2, 1 file link)',
    'A system\'s own links, down to files: path "<its path>".',
  ].join('\n'))
  assert.equal(crossDependencies(index, pairs, index.resolve('Platform API > Billing'), [{ src: 'web/billing/page.tsx', dst: 'api/billing/invoice.ts', kind: 'IMPORTS', weight: 4 }]), [
    'Platform API > Billing across its boundary:',
    'Uses:',
    '  Platform API > Auth (weight 5, 2 file links)',
    'Used by:',
    '  Web App > Billing (weight 7, 3 file links)',
    'Heaviest file links:',
    '  web/billing/page.tsx -> api/billing/invoice.ts (imports, 4)',
  ].join('\n'))
})
