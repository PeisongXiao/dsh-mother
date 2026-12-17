import assert from 'node:assert/strict'
import fs from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { archiveHome, archivePath, latestArchive } from '../lib/archive.js'

const at = Date.UTC(2026, 0, 2, 3, 4, 5, 678)
const stat = path => fs.lstatSync(path, { bigint: true })
const inode = path => [stat(path).dev, stat(path).ino]
const mkdir = path => fs.mkdirSync(path, { mode: 0o700 })
const identity = root => ({ dir: stat(root), file: stat(join(root, 'family.sqlite')) })

function fixture(t) {
  const tmp = fs.mkdtempDisposableSync('/tmp/dsh-mother-archive-'), parent = tmp.path
  const original = inode(parent)
  function verify() {
    assert.match(parent, /^\/tmp\/dsh-mother-archive-[a-zA-Z0-9]{6}$/)
    assert.equal(fs.realpathSync(parent), parent)
    assert.deepEqual(inode(parent), original)
    const s = stat(parent)
    assert.ok(s.isDirectory() && s.uid === BigInt(process.getuid()) && (s.mode & 0o7777n) === 0o700n)
  }
  verify()
  t.after(() => { verify(); tmp.remove() })
  const root = join(parent, 'family'), base = join(parent, 'dsh-mother-backups')
  const path = archivePath(root, at)
  assert.equal(dirname(path), base)
  assert.match(basename(path), /^2026-01-02T03:04:05\.678Z-[a-f0-9]{32}$/)
  return { parent, root, base, path, file: join(root, 'family.sqlite') }
}

function seed(root) {
  mkdir(root)
  fs.writeFileSync(join(root, 'family.sqlite'), 'fixture', { flag: 'wx' })
  return identity(root)
}

test('a side-effect-free preview and one rename retain locked SQLite, nursery and hidden receipt inodes', t => {
  const { parent, root, file, base, path } = fixture(t)
  assert.notEqual(archivePath(root, at), path)
  assert.equal(latestArchive(root), null)
  assert.deepEqual(fs.readdirSync(parent), [])
  mkdir(root)
  const db = new DatabaseSync(file)
  try {
    db.exec(`PRAGMA locking_mode=EXCLUSIVE; PRAGMA journal_mode=DELETE;
      BEGIN EXCLUSIVE; CREATE TABLE home (v TEXT); INSERT INTO home VALUES ('saved'); COMMIT;`)
    mkdir(join(root, 'nursery'))
    mkdir(join(root, 'nursery/fish'))
    const [dev, ino] = inode(join(root, 'nursery/fish'))
    fs.writeFileSync(join(root, 'nursery/.fish.owner'), `dsh-mother:v1:fish:${dev}:${ino}`, { mode: 0o600 })
    fs.writeFileSync(join(root, 'nursery/fish/timeline.json'), '{}', { mode: 0o600 })
    fs.symlinkSync('missing', join(root, 'nursery/fish/opaque'))
    const tree = dir => ['', 'family.sqlite', 'nursery', 'nursery/.fish.owner', 'nursery/fish',
      'nursery/fish/timeline.json', 'nursery/fish/opaque'].map(name => inode(join(dir, name)))
    const before = tree(root), rename = t.mock.method(fs, 'renameSync')
    assert.equal(archiveHome(root, path, identity(root)), true)
    assert.equal(rename.mock.callCount(), 1)
    assert.deepEqual(rename.mock.calls[0].arguments, [root, path])
    assert.equal(fs.existsSync(root), false)
    assert.equal(stat(base).mode & 0o7777n, 0o700n)
    assert.deepEqual(tree(path), before)
  } finally { db.close() }
  const saved = new DatabaseSync(join(path, 'family.sqlite'), { readOnly: true })
  try { assert.equal(saved.prepare('SELECT v FROM home').get().v, 'saved') } finally { saved.close() }
  assert.equal(latestArchive(root), path)
})

test('a second reset keeps the first; lookup skips links, incomplete and nonprivate entries', t => {
  const { root, base, path } = fixture(t)
  const first = seed(root)
  archiveHome(root, path, first)
  const next = archivePath(root, at + 1), second = seed(root)
  assert.throws(() => archiveHome(root, path, second))
  assert.equal(stat(root).ino, second.dir.ino)
  archiveHome(root, next, second)
  assert.equal(stat(path).ino, first.dir.ino)
  fs.symlinkSync(next, archivePath(root, at + 2))
  mkdir(archivePath(root, at + 3))
  const fake = archivePath(root, at + 4)
  mkdir(fake)
  fs.symlinkSync(join(next, 'family.sqlite'), join(fake, 'family.sqlite'))
  seed(join(base, 'unrelated'))
  assert.equal(latestArchive(root), next)
  fs.chmodSync(next, 0o755)
  assert.equal(latestArchive(root), path)
  fs.chmodSync(base, 0o755)
  assert.equal(latestArchive(root), null)
})

test('reject changed dir or database identity, hard links, nonprivate data and path injection', t => {
  const { parent, root, file, path, base } = fixture(t)
  const current = seed(root), other = seed(join(parent, 'other'))
  for (const bad of [null, { ...current, dir: other.dir }, { ...current, file: other.file },
    { ...current, file: { ...current.file, dev: current.file.dev + 1n } }]) {
    assert.throws(() => archiveHome(root, path, bad))
  }
  for (const bad of ['relative', '/', `${root}/..`, `${root}/`, `${root}\0`, base]) {
    assert.throws(() => archivePath(bad, at))
  }
  for (const bad of [null, path + '\n', `${base}/../${basename(path)}`, path.replace('01-02', '13-02'),
    `${base}//${basename(path)}`, join(parent, basename(path)), join(base, 'arbitrary')]) {
    assert.throws(() => archiveHome(root, bad, current))
  }
  fs.chmodSync(root, 0o755)
  assert.throws(() => archiveHome(root, path, current))
  fs.chmodSync(root, 0o700)
  fs.linkSync(file, join(parent, 'hardlink'))
  assert.throws(() => archiveHome(root, path, current))
  assert.equal(fs.existsSync(base), false)
  assert.equal(stat(root).ino, current.dir.ino)
  assert.equal(stat(file).ino, current.file.ino)
})

test('refuse symlink source, parent, database or backup directory without following them', t => {
  const { parent, root, path, base } = fixture(t)
  const current = seed(root), alias = join(parent, 'alias'), other = join(parent, 'other')
  fs.symlinkSync(root, alias)
  assert.throws(() => archiveHome(alias, path, current))
  fs.symlinkSync(parent, join(parent, 'link'))
  const redirected = join(parent, 'link/family')
  assert.throws(() => archiveHome(redirected, archivePath(redirected, at), current))
  mkdir(other)
  fs.symlinkSync(join(root, 'family.sqlite'), join(other, 'family.sqlite'))
  assert.throws(() => archiveHome(other, path, identity(other)))
  assert.equal(fs.existsSync(base), false)
  fs.symlinkSync(other, base)
  assert.throws(() => archiveHome(root, path, current))
  assert.equal(latestArchive(root), null)
  assert.deepEqual(fs.readdirSync(other), ['family.sqlite'])
  assert.equal(stat(root).ino, current.dir.ino)
})

test('refuse unsafe backup permissions, empty destination and dangling link; never fall back on EXDEV', t => {
  const { root, base, path } = fixture(t)
  const current = seed(root), link = archivePath(root, at)
  mkdir(base)
  fs.chmodSync(base, 0o750)
  assert.throws(() => archiveHome(root, path, current))
  fs.chmodSync(base, 0o700)
  mkdir(path)
  const empty = inode(path)
  fs.symlinkSync('missing', link)
  for (const dest of [path, link]) assert.throws(() => archiveHome(root, dest, current))
  assert.deepEqual(inode(path), empty)
  assert.ok(stat(link).isSymbolicLink())
  const target = archivePath(root, at)
  t.mock.method(fs, 'renameSync', () => { throw Object.assign(new Error('EXDEV'), { code: 'EXDEV' }) })
  assert.throws(() => archiveHome(root, target, current), { code: 'EXDEV' })
  assert.equal(fs.existsSync(target), false)
  assert.equal(stat(root).ino, current.dir.ino)
  assert.equal(identity(root).file.ino, current.file.ino)
})

test('a post-rename sync failure reports committed but unconfirmed and still attempts both directories', t => {
  const { root, path } = fixture(t), current = seed(root)
  const sync = t.mock.method(fs, 'fsyncSync', () => { throw new Error('EIO') })
  assert.equal(archiveHome(root, path, current), false)
  assert.equal(sync.mock.callCount(), 2)
  assert.equal(fs.existsSync(root), false)
  assert.equal(stat(path).ino, current.dir.ino)
  assert.equal(latestArchive(root), path)
})
