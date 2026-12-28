import assert from 'node:assert/strict'
import test from 'node:test'
import { shellWork } from './shellWork.ts'
import { serverName, stepWork } from './agentWork.ts'

const root = 'C:/game'
const of = (command, at = root) => {
  const { files, does } = shellWork(command, at)
  return { write: files.filter(file => file.operation === 'write').map(file => file.path), read: files.filter(file => file.operation === 'read').map(file => file.path), look: files.filter(file => file.operation === 'look').map(file => file.path), does }
}

test('files a command reads, searches and changes', () => {
  assert.deepEqual(of('cat src/a.ts src/b.ts').read, ['src/a.ts', 'src/b.ts'])
  assert.deepEqual(of('cd src && head -40 a.ts').read, ['C:/game/src/a.ts'])
  // A word that is no file is dropped where the project's files are known.
  assert.ok(of('sed -n 1,20p src/a.ts').read.includes('src/a.ts'))
  assert.ok(of("sed -i 's/a/b/' src/a.ts").write.includes('src/a.ts'))
  assert.deepEqual(of('echo hi > src/new.ts').write, ['src/new.ts'])
  assert.deepEqual(of('git mv src/a.ts src/b.ts').write, ['src/a.ts', 'src/b.ts'])
  const search = of('grep -rn "needle.cs" src/')
  assert.deepEqual([search.look.includes('src/'), search.read, search.write], [true, [], []])
  assert.ok(search.does.includes('search'))
})

test('a script written into a command names the files it writes', () => {
  const work = shellWork(`python - <<'EOF'\nimport re\np = "src/world/rivers.cs"\ns = open(p).read()\nopen(p, "w").write(s)\nEOF`, root)
  assert.deepEqual(work.files.filter(file => file.operation === 'write').map(file => [file.path, file.loose]), [['src/world/rivers.cs', true]])
})

test('commands that are not about a file say what they are', () => {
  assert.deepEqual(of('npm run test').does, ['run', 'tests'])
  assert.deepEqual(of('git add -A && git commit -m "Fix src/a.ts"'), { write: [], read: [], look: [], does: ['git', 'commit'] })
  assert.deepEqual(of('git status').does, ['git'])
  assert.deepEqual(of('sleep 30').does, ['wait'])
  assert.deepEqual(of('dotnet build').does, ['run'])
})

test('paths outside Windows keep their own spelling', () => {
  assert.deepEqual(of('cat ./src/a.ts ../other/b.ts', '/home/me/game').read, ['src/a.ts', '../other/b.ts'])
})

test('a very long or broken command is still answered', () => {
  assert.doesNotThrow(() => shellWork(`cat "${'x'.repeat(200000)}`, root))
  assert.doesNotThrow(() => shellWork('for f in $(', root))
})

test('every tool says what it is doing, whichever agent ran it', () => {
  const does = text => stepWork({ text }, root)
  assert.deepEqual(does('Ambio · get_architecture · find'), { files: [], does: ['map'] })
  assert.deepEqual(does('Ambio · edit_systems · assign'), { files: [], does: ['map-write'] })
  assert.deepEqual(does('mcp__unity-mcp__read_console'), { files: [], does: ['app'], label: 'Unity' })
  assert.deepEqual(does('Ambio · team · delegate'), { files: [], does: ['team'] })
  assert.deepEqual(does('Ambio · sessions · send'), { files: [], does: ['message'] })
  assert.deepEqual(does('TaskStop'), { files: [], does: ['stop'] })
  assert.equal(does('ToolSearch · select:x'), undefined)
  assert.equal(serverName('game_engine-mcp'), 'Game Engine')
  assert.deepEqual(stepWork({ text: 'Edit · a.ts', targets: [{ path: 'C:/game/a.ts', operation: 'edit' }] }, root), { files: [{ path: 'C:/game/a.ts', operation: 'write' }], does: [] })
  assert.deepEqual(stepWork({ text: 'Read · a.png', targets: [{ path: 'C:/game/a.png', operation: 'read' }] }, root).does, ['picture'])
  // Codex says which files a command read; one the command itself does not name is still the place.
  assert.deepEqual(stepWork({ text: 'Shell · x', command: './look', targets: [{ path: 'C:/game/a.ts', operation: 'read' }] }, root).files, [{ path: 'C:/game/a.ts', operation: 'read' }])
})
