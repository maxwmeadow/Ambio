import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { infraCatalog, matchServices, nearestServices } from './infraCatalog.ts'

const servicesDir = path.resolve(import.meta.dirname, '../archd-go/internal/registry/services')
const services = fs.readdirSync(servicesDir).flatMap(file => JSON.parse(fs.readFileSync(path.join(servicesDir, file), 'utf8')))
const categories = [...new Set(services.map(s => s.category))].sort().map(id => ({ id, edgeKinds: ['READS', 'USES'] }))

test('without a query the catalog lists roles, not services', () => {
  const text = infraCatalog({ categories, services })
  assert.match(text, /^database {2}\d+ services; generic: generic\/database/m)
  assert.match(text, /kinds: READS USES/)
  assert.doesNotMatch(text, /aws\/rds/)
  // The whole registry is ~150 KB; the role list must stay a few hundred tokens.
  assert.ok(text.length < 4000, `role list is ${text.length} chars`)
})

test('a product query returns its ids, products before the generic fallback', () => {
  const text = infraCatalog({ categories, services, query: 'postgres' })
  const lines = text.split('\n').slice(1)
  assert.ok(lines.length > 0 && lines.length <= 15)
  assert.ok(lines.every(line => !line.includes('"detect"')))
  const ids = matchServices(services, 'stripe').map(s => s.id)
  assert.equal(ids[0], 'stripe/api')
})

test('a role query lists that role and caps it at the limit', () => {
  const text = infraCatalog({ categories, services, query: 'database', limit: 3 })
  assert.match(text, /^3 of \d+ services matching "database"/)
  assert.equal(text.split('\n').filter(line => /^\S+\/\S+ {2}/.test(line)).length, 3)
})

test('a match names the generic id that stands in when no product fits', () => {
  assert.match(infraCatalog({ categories, services, query: 'postgres' }), /\nWhen none of these is it: generic\/database$/)
})

test('a package name finds its service', () => {
  assert.ok(matchServices(services, '@aws-sdk/client-rds').some(s => s.id === 'aws/rds'))
})

test('an unknown id is answered with close ones', () => {
  assert.ok(nearestServices(services, 'aws/rdss').includes('aws/rds'))
  assert.ok(nearestServices(services, 'stripe/payments').includes('stripe/api'))
  assert.match(infraCatalog({ categories, services, query: 'zzqqxx' }), /^No service matches "zzqqxx"\. Closest: /)
})
