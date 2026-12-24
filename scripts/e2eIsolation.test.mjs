import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'

const folder = new URL('../tests/e2e/', import.meta.url)

test('every app test gives Ambio a home of its own, never the person’s', () => {
  const shared = fs.readdirSync(folder).filter(name => /\.(ts|mjs)$/.test(name)).filter(name => {
    const source = fs.readFileSync(new URL(name, folder), 'utf8')
    const launches = source.match(/electron\.launch\(/g)?.length ?? 0
    // Set by hand, by the helper for each launch, or by the script it launches.
    return launches && !/USERPROFILE/.test(source) && !/setPath\('userData'/.test(source)
      && (source.match(/\.\.\.isolatedHomeEnv\(\)/g)?.length ?? 0) < launches
  })
  assert.deepEqual(shared, [], 'spread isolatedHomeEnv() into the env of each electron.launch')
})

test('an app test that is not in test mode cannot find or update the person’s agents', () => {
  const exposed = fs.readdirSync(folder).filter(name => /\.(ts|mjs)$/.test(name)).filter(name => {
    const source = fs.readFileSync(new URL(name, folder), 'utf8')
    return /electron\.launch\(/.test(source) && !/AMBIO_E2E: ?'1'/.test(source) && !/setPath\('userData'/.test(source)
      && !/\.\.\.withoutRealAgents\(/.test(source)
  })
  assert.deepEqual(exposed, [], 'spread withoutRealAgents(home) into its env')
})
