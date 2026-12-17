import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { latestArchive } from '../lib/archive.js'
import { createFamily } from '../lib/family.js'
import { openJournal } from '../lib/journal.js'
import { prepareUpgrade, verifyBackup } from '../lib/migrate.js'
import { createNest } from '../lib/nest.js'
import { digest, Notice } from '../lib/policy.js'

const now = () => Date.UTC(2026, 0, 2, 3, 4, 5, 678)
const stat = path => fs.lstatSync(path, { bigint: true })
const identity = path => `${stat(path).dev}:${stat(path).ino}`
const mkdir = path => fs.mkdirSync(path, { mode: 0o700 })
const put = (path, text) => fs.writeFileSync(path, text, { mode: 0o600, flag: 'wx' })
const read = path => fs.readFileSync(path)
const entries = path => fs.readdirSync(path).sort()
const privateError = e => e instanceof Notice && !/\/|secret|fixture|[0-9a-f]{24}/i.test(e.message)

function fixture(t) {
  const tmp = fs.mkdtempDisposableSync('/tmp/dsh-mother-migrate-'), parent = tmp.path
  const original = identity(parent)
  function verify() {
    assert.match(parent, /^\/tmp\/dsh-mother-migrate-[a-zA-Z0-9]{6}$/)
    assert.equal(fs.realpathSync(parent), parent)
    assert.equal(identity(parent), original)
    const s = stat(parent)
    assert.ok(s.isDirectory() && s.uid === BigInt(process.getuid()) && (s.mode & 0o7777n) === 0o700n)
  }
  verify()
  t.after(() => { verify(); tmp.remove() })
  const root = join(parent, 'fixture #1?'), base = join(parent, 'dsh-mother-backups')
  const file = join(root, 'family.sqlite'), id = randomUUID(), nursery = join(root, 'nursery')
  const marker = join(nursery, `.${id}.owner`), room = join(nursery, id), timeline = join(room, 'timeline.json')
  const state = {
    version: 1, homeId: '0123456789abcdef0123456789abcdef', enabled: true, workspace: digest('workspace-secret'),
    ids: [id], deleting: [], cycle: { births: 1, at: now() }, settings: { mode: 'normal', tokens: 321 },
    route: { provider: 'fixture', model: 'offline' }, kept: ['unrecognised-secret'],
  }
  const value = { id, name: 'fixture', history: { user: ['message-secret'] }, budget: { used: 123 } }
  const checkpoint = { version: 1, workspace: state.workspace, box: { log: ['debug-secret'] }, savedAt: now() }
  function seed(slot = true) {
    const journal = openJournal(root)
    try {
      assert.equal(journal.commit(state, () => {}, 'prompt:event-secret'), true)
      if (slot) journal.saveCheckpoint(checkpoint)
    } finally { journal.close() }
  }
  function move(from, to) {
    verify()
    for (const path of [from, to]) {
      assert.ok(path.startsWith(parent + '/'))
      assert.equal(fs.realpathSync(dirname(path)), dirname(path))
    }
    assert.equal(fs.realpathSync(from), from)
    assert.equal(fs.lstatSync(to, { throwIfNoEntry: false }), undefined)
    fs.renameSync(from, to)
  }
  return { parent, root, base, id, nursery, room, marker, timeline, file, state, value, checkpoint, seed, move }
}

test('RC4 snapshot, migration, RC5 restart with workspaces, and same-device offline rollback', async t => {
  const { parent, root, base, id, nursery, room, marker, timeline, file, state, value, checkpoint, seed, move } = fixture(t)
  seed()
  await createNest(nursery).open(id, value)
  const bytes = read(file), data = read(timeline), owner = read(marker), original = identity(room)
  const rc5 = prepareUpgrade(root, now), { backup } = rc5
  assert.deepEqual(rc5, { version: 1, migratedAt: now(), backup })
  assert.equal(dirname(backup), base)
  assert.match(basename(backup), /^rc4-2026-01-02T03:04:05\.678Z-[a-f0-9]{32}$/)
  assert.equal(latestArchive(root), null)
  assert.equal(verifyBackup(backup), true)
  assert.throws(() => prepareUpgrade(backup, now), privateError)
  assert.equal(verifyBackup(backup), true)
  const manifest = `${backup}.manifest.json`, tree = join(backup, 'nursery'), child = join(tree, id)
  const saved = join(backup, 'family.sqlite'), copy = join(child, 'timeline.json'), receipt = join(tree, `.${id}.owner`)
  for (const path of [base, backup, tree, child]) assert.equal(stat(path).mode & 0o7777n, 0o700n)
  for (const path of [manifest, saved, copy, receipt]) {
    assert.equal(stat(path).mode & 0o7777n, 0o600n)
    assert.equal(stat(path).nlink, 1n)
  }
  assert.deepEqual(entries(backup), ['family.sqlite', 'nursery'])
  assert.ok(bytes.equals(read(saved)))
  assert.ok(data.equals(read(copy)) && data.equals(read(timeline)) && owner.equals(read(marker)))
  assert.equal(identity(room), original)
  assert.notEqual(identity(child), original)
  assert.equal(read(receipt).toString(), `dsh-mother:v1:${id}:${identity(child)}`)
  assert.deepEqual(JSON.parse(read(manifest)), {
    version: 1, sqlite: digest(bytes), nursery: {
      files: digest(JSON.stringify([[id, digest(data)]])), receipts: digest(JSON.stringify([digest(read(receipt))])),
    },
  })
  const checkJournal = expected => {
    const journal = openJournal(root)
    try {
      assert.deepEqual(journal.state, expected)
      assert.deepEqual(journal.checkpoint(), checkpoint)
      assert.equal(journal.commit({}, () => assert.fail('event replay'), 'prompt:event-secret'), false)
    } finally { journal.close() }
  }
  checkJournal({ ...state, rc5 })
  mkdir(join(root, 'workspaces'))
  const committed = read(file), backups = entries(base)
  assert.deepEqual(prepareUpgrade(root, () => assert.fail('second migration')), rc5)
  assert.ok(committed.equals(read(file)))
  assert.deepEqual(entries(base), backups)
  assert.equal(verifyBackup(backup), true)
  move(root, join(parent, 'rc5-preserved'))
  move(backup, root)
  assert.ok(bytes.equals(read(file)))
  checkJournal(state)
  assert.deepEqual(await createNest(nursery).load(id), value)
})

test('no home is a no-op; older homes without an identity receive one stable random identity', t => {
  const { root, base, file, seed, state } = fixture(t)
  assert.equal(prepareUpgrade(root), undefined)
  assert.equal(fs.existsSync(root), false)
  mkdir(root)
  assert.equal(prepareUpgrade(root), undefined)
  assert.deepEqual(entries(root), [])
  openJournal(root).close()
  const empty = read(file)
  assert.equal(prepareUpgrade(root), undefined)
  assert.ok(empty.equals(read(file)) && !fs.existsSync(base))
  state.ids = []
  delete state.homeId
  seed(false)
  const db = new DatabaseSync(file)
  const raw = JSON.stringify(state).slice(0, -1) + ', "future":9007199254740993 }\n'
  try { db.prepare('UPDATE home SET data=?').run(raw) } finally { db.close() }
  const rc5 = prepareUpgrade(root, now)
  assert.equal(verifyBackup(rc5.backup), true)
  const after = new DatabaseSync(file, { readOnly: true })
  try {
    const next = after.prepare('SELECT data FROM home').get().data
    assert.ok(next.startsWith(raw.slice(0, -2)))
    assert.match(JSON.parse(next).homeId, /^[0-9a-f]{32}$/)
    assert.equal(after.prepare("SELECT 1 FROM sqlite_schema WHERE name='debug_slot'").get(), undefined)
  } finally { after.close() }
  const first = read(file)
  assert.deepEqual(prepareUpgrade(root), rc5)
  assert.ok(first.equals(read(file)))
})

test('interrupted initial setup may retain only empty private directories, with or without an empty journal', t => {
  const { root, nursery, base, file } = fixture(t)
  mkdir(root); mkdir(nursery); mkdir(join(root, 'workspaces'))
  assert.equal(prepareUpgrade(root), undefined)
  assert.equal(fs.existsSync(file), false)
  openJournal(root).close()
  const before = read(file)
  assert.equal(prepareUpgrade(root), undefined)
  assert.ok(before.equals(read(file)) && !fs.existsSync(base))
})

for (const missing of ['database', 'home row']) {
  for (const [name, setup] of [
    ['existing child', f => {
      mkdir(f.nursery); mkdir(f.room)
      put(f.marker, `dsh-mother:v1:${f.id}:${identity(f.room)}`)
      put(f.timeline, JSON.stringify({ nest: 1, id: f.id, value: f.value }))
    }],
    ['workspace receipt', f => { mkdir(join(f.root, 'workspaces')); put(join(f.root, 'workspaces', `.${f.id}.owner`), 'secret') }],
    ['linked directory', f => fs.symlinkSync(f.parent, f.nursery)],
    ['unknown hidden file', f => put(join(f.root, '.secret'), 'fixture')],
    ['orphan journal', f => put(`${f.file}-journal`, '')],
  ]) test(`missing ${missing} with ${name} blocks coordinator creation before reconciliation`, t => {
    const f = fixture(t)
    mkdir(f.root)
    if (missing === 'home row') openJournal(f.root).close()
    setup(f)
    const before = entries(f.root), bytes = fs.existsSync(f.file) && read(f.file)
    assert.throws(() => createFamily({ root: f.root, now, rooms: {} }), privateError)
    assert.deepEqual(entries(f.root), before)
    assert.ok(!fs.existsSync(f.base) && (!bytes || bytes.equals(read(f.file))))
  })
}

test('a completed nursery save pending birth registration survives as the original child', async t => {
  const { state, root, id, value, nursery, seed } = fixture(t)
  state.ids = []
  state.cycle.pregnancy = { child: { id } }
  seed()
  await createNest(nursery).open(id, value)
  const { backup } = prepareUpgrade(root, now)
  assert.deepEqual(await createNest(join(backup, 'nursery')).load(id), value)
  assert.deepEqual(await createNest(nursery).open(id, { id, replacement: true }), value)
})

for (const [name, sql] of [
  ['orphaned events and checkpoint', 'DELETE FROM home'],
  ['malformed event hash', "INSERT INTO events VALUES ('invalid')"],
  ['checkpoint for another workspace', `UPDATE debug_slot SET data=json_set(data, '$.workspace', 'other')`],
  ['invalid checkpoint encoding', `UPDATE debug_slot SET data=CAST(replace(data, 'secret', x'ff') AS TEXT)`],
  ['unrecognised migration', `UPDATE home SET data=json_set(data, '$.rc5.version', 2)`],
  ['foreign key', 'ALTER TABLE events ADD COLUMN hidden TEXT REFERENCES home(data) ON UPDATE CASCADE'],
  ['trigger', 'CREATE TRIGGER extra AFTER UPDATE ON home BEGIN DELETE FROM events; END'],
]) test(`reject ${name} before writing the original or publishing a backup`, t => {
  const { root, base, file, seed, state } = fixture(t)
  state.ids = []
  seed()
  const db = new DatabaseSync(file)
  try { db.exec(sql) } finally { db.close() }
  const bytes = read(file)
  assert.throws(() => prepareUpgrade(root, now), privateError)
  assert.ok(bytes.equals(read(file)) && !fs.existsSync(base))
})

test('lock conflicts do not release another coordinator; the lock holds through final backup sync', t => {
  const { state, root, file, base, seed } = fixture(t)
  state.ids = []
  seed()
  const original = read(file)
  function contender() {
    const result = childProcess.spawnSync('/usr/bin/node', ['-e', `
      const db = new (require('node:sqlite').DatabaseSync)(process.argv[1]);
      try { db.exec('BEGIN EXCLUSIVE') } catch (e) { if (e.errcode === 5) process.exitCode = 5 }
      finally { db.close() }
    `, file], { cwd: '/', env: {}, stdio: 'ignore', timeout: 5000 })
    assert.equal(result.status, 5)
  }
  const holder = new DatabaseSync(file)
  try {
    holder.exec('BEGIN EXCLUSIVE')
    assert.throws(() => prepareUpgrade(root, now), /存档被占用/)
    contender()
  } finally { holder.close() }
  assert.ok(!fs.existsSync(base) && original.equals(read(file)))
  const sync = fs.fsyncSync
  let checked = false
  t.mock.method(fs, 'fsyncSync', fd => {
    sync(fd)
    if (fs.realpathSync.native(`/proc/self/fd/${fd}`) === base) { contender(); checked = true }
  })
  assert.equal(verifyBackup(prepareUpgrade(root, now).backup), true)
  assert.equal(checked, true)
})

for (const [name, change] of [
  ['forged receipt', f => fs.writeFileSync(f.marker, `dsh-mother:v1:${f.id}:1:2`)],
  ['missing committed child', f => f.move(f.room, join(f.parent, 'elsewhere'))],
  ['unknown hidden file', f => put(join(f.room, '.secret'), 'fixture')],
  ['interrupted save', f => put(join(f.room, 'timeline.next'), read(f.timeline))],
  ['unregistered room', f => mkdir(join(f.nursery, randomUUID()))],
  ['unregistered root file', f => put(join(f.root, 'extra-secret'), 'fixture')],
  ['hardlinked timeline', f => fs.linkSync(f.timeline, join(f.parent, 'twin'))],
  ['hardlinked receipt', f => fs.linkSync(f.marker, join(f.parent, 'twin'))],
  ['hardlinked database', f => fs.linkSync(f.file, join(f.parent, 'twin'))],
  ['symlink to another file', f => { f.move(f.timeline, join(f.parent, 'other')); fs.symlinkSync(join(f.parent, 'other'), f.timeline) }],
  ['symlink to another room', f => { f.move(f.room, join(f.parent, 'other')); fs.symlinkSync(join(f.parent, 'other'), f.room) }],
  ['symlink to another database', f => { f.move(f.file, join(f.parent, 'other')); fs.symlinkSync(join(f.parent, 'other'), f.file) }],
  ['symlink at backup root', f => fs.symlinkSync(f.nursery, f.base)],
  ['nonprivate backup root', f => { mkdir(f.base); fs.chmodSync(f.base, 0o755) }],
  ['nonprivate receipt', f => fs.chmodSync(f.marker, 0o644)],
  ['stale RC4 journal', f => put(`${f.file}-journal`, '')],
  ['WAL sidecar', f => put(`${f.file}-wal`, '')],
  ['WAL header', f => { const db = new DatabaseSync(f.file); try { db.exec('PRAGMA journal_mode=WAL') } finally { db.close() } }],
  ['invalid JSON', f => fs.writeFileSync(f.timeline, 'not-json-secret')],
  ['invalid timeline encoding', f => {
    const data = read(f.timeline)
    data[data.indexOf('message-secret')] = 0xff
    fs.writeFileSync(f.timeline, data)
  }],
  ['another child in the envelope', f => fs.writeFileSync(f.timeline, JSON.stringify({ nest: 1, id: randomUUID(), value: f.value }))],
  ['another child in the payload', f => fs.writeFileSync(f.timeline, JSON.stringify({ nest: 1, id: f.id, value: { id: randomUUID() } }))],
]) test(`reject ${name} without changing source data or reflecting secrets`, t => {
  const f = fixture(t)
  f.seed()
  mkdir(f.nursery); mkdir(f.room)
  put(f.marker, `dsh-mother:v1:${f.id}:${identity(f.room)}`)
  put(f.timeline, JSON.stringify({ nest: 1, id: f.id, value: f.value }))
  change(f)
  const bytes = read(f.file), previous = entries(f.nursery)
  assert.throws(() => prepareUpgrade(f.root, now), privateError)
  assert.ok(bytes.equals(read(f.file)))
  assert.deepEqual(entries(f.nursery), previous)
})

test('isolation failure, sync failure or a changed snapshot cannot commit; retry never overwrites old backups', async t => {
  const { root, nursery, id, value, file, seed, base, timeline } = fixture(t)
  seed()
  await createNest(nursery).open(id, value)
  const original = read(file), before = read(timeline)
  const failure = t.mock.method(fs, 'fsyncSync', () => { throw new Error('secret fixture path') })
  assert.throws(() => prepareUpgrade(root, now), privateError)
  failure.mock.restore()
  assert.ok(original.equals(read(file)))
  const blocked = t.mock.method(childProcess, 'spawnSync', () => ({ status: 1 }))
  assert.throws(() => prepareUpgrade(root, now), privateError)
  blocked.mock.restore()
  assert.ok(original.equals(read(file)) && before.equals(read(timeline)))
  const sync = fs.fsyncSync
  const change = t.mock.method(fs, 'fsyncSync', fd => {
    sync(fd)
    if (fs.realpathSync.native(`/proc/self/fd/${fd}`) === base) fs.appendFileSync(timeline, ' ')
  })
  assert.throws(() => prepareUpgrade(root, now), privateError)
  change.mock.restore()
  assert.ok(original.equals(read(file)))
  const held = entries(base).map(name => join(base, name)), old = held.map(identity)
  const { backup } = prepareUpgrade(root, now)
  assert.equal(verifyBackup(backup), true)
  assert.ok(!held.includes(backup))
  assert.deepEqual(held.map(identity), old)
})

test('offline verifier rejects changed data, changed receipts, altered manifest and missing files', async t => {
  const { root, nursery, id, value, seed, move, parent } = fixture(t)
  seed()
  await createNest(nursery).open(id, value)
  const { backup } = prepareUpgrade(root, now), manifest = `${backup}.manifest.json`
  const room = join(backup, 'nursery', id), timeline = join(room, 'timeline.json')
  const owner = join(backup, 'nursery', `.${id}.owner`)
  const saved = join(backup, 'family.sqlite')
  for (const file of [manifest, owner, timeline, saved]) {
    const previous = read(file)
    fs.appendFileSync(file, ' ')
    assert.throws(() => verifyBackup(backup), privateError)
    fs.writeFileSync(file, previous)
  }
  assert.equal(verifyBackup(backup), true)
  move(manifest, join(parent, 'elsewhere'))
  assert.throws(() => verifyBackup(backup), privateError)
})
