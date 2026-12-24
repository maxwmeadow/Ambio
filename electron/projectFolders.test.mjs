import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { listFolders, parentFolder, projectFolder, startFolder } from './projectFolders.ts'

const setup = t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-folders-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  for (const name of ['code/app-10', 'code/app-2', 'code/.git', 'code/node_modules', 'other/one']) fs.mkdirSync(path.join(home, name), { recursive: true })
  fs.writeFileSync(path.join(home, 'code/notes.txt'), 'x')
  const project = (rootPath, openedAt) => ({ id: rootPath, name: path.basename(rootPath), rootPath: path.join(home, rootPath), openedAt })
  return { home, projects: [project('other/one', 9), project('code/app-2', 5), project('code/gone', 1)] }
}

test('folders start where most projects are, and show names only, one level at a time', async t => {
  const { home, projects } = setup(t)
  assert.equal(startFolder(projects, home), path.join(home, 'code'))
  assert.equal(startFolder([], home), home)
  const page = await listFolders(undefined, projects, home)
  assert.deepEqual(page, {
    path: path.join(home, 'code'), name: 'code', parent: home,
    folders: [{ name: 'app-2', path: path.join(home, 'code/app-2'), project: true }, { name: 'app-10', path: path.join(home, 'code/app-10') }],
  })
  assert.equal((await listFolders(home, projects, home)).tooBroad, true)
  // Where several projects are kept is not a project itself.
  const both = [...projects, { ...projects[0], id: 'x', rootPath: path.join(home, 'code/app-10') }]
  assert.equal((await listFolders(path.join(home, 'code'), both, home)).tooBroad, true)
  const top = await listFolders(path.parse(home).root, projects, home)
  assert.equal(top.tooBroad, true)
  assert.equal(top.parent, process.platform === 'win32' ? '' : undefined)
  await assert.rejects(listFolders('code', projects, home), /Choose a folder/)
  await assert.rejects(listFolders(path.join(home, 'gone'), projects, home), /cannot be opened/)
})

test('a drive, the home folder, a file and a missing folder are not projects', t => {
  const { home } = setup(t)
  assert.equal(projectFolder(path.join(home, 'code/app-2'), home), path.join(home, 'code/app-2'))
  assert.throws(() => projectFolder(home, home), /inside this one/)
  assert.throws(() => projectFolder(path.parse(home).root, home), /inside this one/)
  assert.throws(() => projectFolder(path.join(home, 'code/notes.txt'), home), /no longer/)
  assert.throws(() => projectFolder('code', home), /Choose a folder/)
  assert.equal(parentFolder(home), home)
  assert.throws(() => parentFolder(path.join(home, 'gone')), /no longer/)
})
