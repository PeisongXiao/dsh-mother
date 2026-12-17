import { isUtf8 } from 'node:buffer'
import childProcess from 'node:child_process'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { check, digest, Notice } from './policy.js'

const DB = 'family.sqlite', BACKUPS = 'dsh-mother-backups'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const NAME = /^rc4-\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z-[a-f0-9]{32}$/
const F = fs.constants, READ = F.O_NOFOLLOW | F.O_RDONLY | F.O_NONBLOCK
const stat = path => fs.lstatSync(path, { bigint: true, throwIfNoEntry: false })
const owned = s => s?.uid === BigInt(process.getuid())
const key = s => `${s.dev}:${s.ino}`
const same = (a, b) => b && key(a) === key(b) && a.ctimeNs === b.ctimeNs && a.size === b.size
const at = (dir, name = '') => join(`/proc/self/fd/${dir.fd}`, name)
const names = dir => fs.readdirSync(at(dir)).sort()
const exact = (a, b) => a.length === b.length && a.every((v, i) => v === b[i])
const hex = () => randomBytes(16).toString('hex')

function canonical(path) {
  check(typeof path === 'string' && isAbsolute(path) && path !== '/' && !path.includes('\0') && resolve(path) === path)
}

// Pin each directory before accessing *any* child. A profile may be readable,
// but not writable by others. Everything created below it is private and on
// the same filesystem, so rollback is a rename, never another copy.
function directory(parent, name, fn, create = false, profile = false) {
  const path = parent ? at(parent, name) : name
  const real = parent ? join(parent.real, name) : name
  if (create) fs.mkdirSync(path, { mode: 0o700 }) // exclusive; no recursive mkdir
  const fd = fs.openSync(path, READ | F.O_DIRECTORY)
  try {
    const s = fs.fstatSync(fd, { bigint: true }), dir = { fd, real, ...s }
    check(owned(s) && (profile ? !(s.mode & 0o022n) : (s.mode & 0o7777n) === 0o700n))
    check((!parent || parent.dev === s.dev) && fs.realpathSync.native(at(dir)) === real)
    return fn(dir)
  } finally { fs.closeSync(fd) }
}

function regular(s, dir, database = false) {
  check(s?.isFile() && owned(s) && s.dev === dir.dev && s.nlink === 1n)
  // SQLite can create an owner-writable 0644 file inside the 0700 RC4 home.
  check((s.mode & (database ? 0o7733n : 0o7777n)) === 0o600n)
  return s
}

function read(dir, name, limit) {
  const path = at(dir, name), before = regular(stat(path), dir)
  check(before.size > 0n && before.size <= BigInt(limit))
  const fd = fs.openSync(path, READ)
  try {
    check(same(before, fs.fstatSync(fd, { bigint: true })))
    const bytes = fs.readFileSync(fd)
    check(BigInt(bytes.length) === before.size && same(before, stat(path)))
    return bytes
  } finally { fs.closeSync(fd) }
}

function write(dir, name, bytes) {
  const fd = fs.openSync(at(dir, name), F.O_CREAT | F.O_EXCL | F.O_WRONLY | F.O_NOFOLLOW, 0o600)
  try {
    fs.writeFileSync(fd, bytes)
    fs.fsyncSync(fd)
    check(same(regular(fs.fstatSync(fd, { bigint: true }), dir), stat(at(dir, name))))
  } finally { fs.closeSync(fd) }
}

function database(dir, offline, fn) {
  const path = at(dir, DB), before = regular(stat(path), dir, !offline)
  // A reset renames the home with the coordinator still open; it can leave a
  // cold DELETE journal. Use SQLite's *locking*, read-only mode only to
  // recognise such an already-RC5 archive. Never migrate or recover one here.
  const journal = stat(path + '-journal')
  if (journal) check(!offline && regular(journal, dir, true))
  for (const suffix of ['-wal', '-shm']) check(!stat(path + suffix))
  const file = join(dir.real, DB)
  const uri = pathToFileURL(file).href + (offline ? '?mode=ro&immutable=1' : journal ? '?mode=ro' : '?mode=rw')
  const db = new DatabaseSync(uri, { readOnly: offline || !!journal }) // never create a missing file
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA synchronous=EXTRA;')
    db.exec(offline || journal ? 'BEGIN' : 'BEGIN EXCLUSIVE')
    check(db.location() === file && db.prepare('PRAGMA journal_mode').get().journal_mode === 'delete')
    const stable = () => check(fs.realpathSync.native(at(dir)) === dir.real && same(before, stat(path)))
    stable()
    const row = db.prepare('SELECT data, CAST(data AS BLOB) bytes FROM home WHERE id=1').get()
    if (row) check(typeof row.data === 'string' && Buffer.from(row.data).equals(row.bytes))
    if (journal) check(JSON.parse(row.data)?.rc5?.version === 1)
    return fn(db, row?.data, before.size, stable)
  } finally {
    // Also rolls back any transaction which did not reach the commit point.
    db.close()
  }
}

function image(db, size, home) {
  const tables = db.prepare('SELECT type, name FROM sqlite_schema ORDER BY name').all()
  check(tables.every(row => row.type === 'table'))
  const slot = tables[0]?.name === 'debug_slot'
  check(exact(tables.map(row => row.name), slot ? ['debug_slot', 'events', 'home'] : ['events', 'home']))
  // RC4 has no virtual tables or cascading updates. Updating home must not
  // change an event or a checkpoint through a foreign key or trigger.
  for (const { name } of tables) {
    check(db.prepare('SELECT type FROM pragma_table_list WHERE schema=? AND name=?').get('main', name)?.type === 'table')
    check(!db.prepare('SELECT 1 FROM pragma_foreign_key_list(?)').get(name))
  }
  check(db.prepare('PRAGMA integrity_check').get().integrity_check === 'ok')
  check(db.prepare('SELECT count(*) n FROM home').get().n === 1)
  check(!db.prepare("SELECT 1 FROM events WHERE typeof(fingerprint) != 'blob' OR length(fingerprint) != 32 LIMIT 1").get())
  if (slot) {
    const rows = db.prepare('SELECT id, data, CAST(data AS BLOB) bytes FROM debug_slot LIMIT 2').all()
    if (rows.length) {
      check(typeof rows[0].data === 'string' && Buffer.from(rows[0].data).equals(rows[0].bytes))
      const saved = JSON.parse(rows[0].data)
      check(rows.length === 1 && rows[0].id === 1 && saved?.version === 1 && saved.workspace === home.workspace)
    }
  }
  // Do NOT open/close a second fd to the live database: on Unix that can
  // release the process's SQLite locks. Serialize the locked pager itself.
  const bytes = db.serialize()
  check(BigInt(bytes.length) === size && bytes[18] === 1 && bytes[19] === 1)
  return bytes
}

function rc4(raw) {
  const home = JSON.parse(raw)
  check(home?.version === 1 && home.cycle && home.workspace && Array.isArray(home.ids) && !Object.hasOwn(home, 'rc5'))
  check(home.ids.every(id => typeof id === 'string' && UUID.test(id)) && new Set(home.ids).size === home.ids.length)
  check((home.deleting ?? []).every(id => home.ids.includes(id)))
  if (Object.hasOwn(home, 'homeId')) check(typeof home.homeId === 'string' && home.homeId.length)
  return home
}

const owner = (dir, id) => `dsh-mother:v1:${id}:${key(dir)}`

// The host copies opaque bytes. Only the fixed, read-only Bubblewrap worker
// decodes the timelines. Its ordinary loader rechecks the *copy's* receipts,
// envelope and UUID. The synchronous bridge returns only an exit status.
function validateNests(nursery, ids) {
  if (!ids.length) return
  const result = childProcess.spawnSync('/usr/bin/node', ['--input-type=module', '-e', `
    import { readFileSync } from 'node:fs'
    import { createNest } from ${JSON.stringify(new URL('./nest.js', import.meta.url).href)}
    const { root, ids } = JSON.parse(readFileSync(0, 'utf8'))
    const nest = createNest(root)
    for (const id of ids) if ((await nest.load(id))?.id !== id) process.exit(1)
  `], {
    cwd: '/', env: {}, stdio: ['pipe', 'ignore', 'ignore'], timeout: 15_000 + 10_000 * ids.length,
    input: JSON.stringify({ root: nursery.real, ids }),
  })
  check(!result.error && result.status === 0)
}

function walk(root, home, copy, validate = false) {
  const entries = names(root)
  if (exact(entries, [DB])) { check(!home.ids.length); return null }
  check(exact(entries, [DB, 'nursery']))
  return directory(root, 'nursery', source => {
    const ids = [...home.ids], all = names(source)
    // A completed first save can precede the home transaction for this birth.
    const birth = home.cycle.pregnancy?.child?.id
    if (birth && all.includes(birth)) {
      check(UUID.test(birth) && !ids.includes(birth))
      ids.push(birth)
    }
    ids.sort()
    check(exact(all, ids.flatMap(id => [id, `.${id}.owner`]).sort()))
    const files = [], receipts = [], copied = []
    if (validate) validateNests(source, ids)
    function visit(target) {
      for (const id of ids) directory(source, id, room => {
        const marker = `.${id}.owner`, receipt = read(source, marker, 127)
        check(receipt.equals(Buffer.from(owner(room, id))))
        check(exact(names(room), ['timeline.json'])) // no pending or unidentified files
        const data = read(room, 'timeline.json', 2 * 1024 * 1024 + 96)
        check(isUtf8(data)) // reject silent replacement characters before worker decoding
        files.push([id, digest(data)])
        receipts.push(digest(receipt))
        if (target) directory(target, id, next => {
          write(next, 'timeline.json', data)
          fs.fsyncSync(next.fd)
          write(target, marker, owner(next, id))
          copied.push(digest(owner(next, id)))
        }, true)
      })
      if (target) {
        fs.fsyncSync(target.fd)
        // Validate before publishing a manifest. The separate read-back below
        // then checks what is actually on disk after the worker and syncs.
        validateNests(target, ids)
      }
    }
    if (copy) directory(copy, 'nursery', visit, true)
    else visit()
    return { files: digest(JSON.stringify(files)), receipts: digest(JSON.stringify(receipts)),
      copied: copy ? digest(JSON.stringify(copied)) : undefined }
  })
}

function manifest(bytes, tree) {
  const nursery = tree && { files: tree.files, receipts: tree.copied ?? tree.receipts }
  return JSON.stringify({ version: 1, sqlite: digest(bytes), nursery }) + '\n'
}

function inspect(backup, validate) {
  canonical(backup)
  const name = basename(backup), base = dirname(backup)
  check(NAME.test(name) && basename(base) === BACKUPS)
  return directory(null, dirname(base), profile => directory(profile, BACKUPS, parent => {
    const file = `${name}.manifest.json`, expected = read(parent, file, 1024)
    return directory(parent, name, dir => database(dir, true, (db, raw, size, stable) => {
      const state = rc4(raw), bytes = image(db, size, state)
      const tree = walk(dir, state, null, validate)
      const actual = manifest(bytes, tree)
      check(expected.equals(Buffer.from(actual)) && expected.equals(read(parent, file, 1024)))
      stable()
      return actual
    }))
  }), false, true)
}

// Offline verification discloses neither paths, identities, hashes nor counts.
export function verifyBackup(backup) {
  try { inspect(backup, true); return true }
  catch { throw new Notice('RC4 备份无法核验，请保留现场并检查完整性、权限和隔离环境。') }
}

function backup(root, home, bytes, name) {
  const path = join(dirname(root.real), BACKUPS, name)
  return directory(null, dirname(root.real), profile => {
    check(profile.dev === root.dev && basename(root.real) !== BACKUPS)
    return directory(profile, BACKUPS, parent => {
      const file = `${name}.manifest.json`
      check(!stat(at(parent, file)))
      const tree = directory(parent, name, copy => {
        write(copy, DB, bytes)
        const tree = walk(root, home, copy)
        fs.fsyncSync(copy.fd)
        return tree
      }, true)
      const expected = manifest(bytes, tree)
      write(parent, file, expected)
      fs.fsyncSync(parent.fd)
      fs.fsyncSync(profile.fd)
      check(inspect(path, false) === expected)
      const live = walk(root, home)
      check(live?.files === tree?.files && live?.receipts === tree?.receipts)
      return path
    }, !stat(at(profile, BACKUPS)))
  }, false, true)
}

// An interrupted first setup can leave empty private directories and the
// initial journal. Anything else may belong to a home whose index was lost:
// do not allow openJournal() to replace it or reconcile an empty child list.
function emptySetup(dir, db) {
  if (db) {
    const schema = db.prepare('SELECT type, name FROM sqlite_schema ORDER BY name').all()
    check(schema.every(row => row.type === 'table') && exact(schema.map(row => row.name), ['events', 'home']))
    check(!db.prepare('SELECT 1 FROM home UNION ALL SELECT 1 FROM events LIMIT 1').get())
  }
  const entries = names(dir)
  check(entries.includes(DB) === !!db)
  for (const name of entries) {
    if (name === DB) continue
    check(name === 'nursery' || name === 'workspaces')
    directory(dir, name, child => check(!names(child).length))
  }
}

// Call before openJournal(), never from an existing coordinator. No schema
// changes, no model calls, no rewrites of settings, cycle, events or debug_slot.
export function prepareUpgrade(root, now = Date.now) {
  try {
    canonical(root)
    if (!stat(root)) return
    return directory(null, root, dir => {
      if (!stat(at(dir, DB))) return emptySetup(dir)
      return database(dir, false, (db, raw, size, stable) => {
        if (raw === undefined) return emptySetup(dir, db)
        const state = JSON.parse(raw)
        if (Object.hasOwn(state, 'rc5')) {
          const m = state.rc5
          check(state.version === 1 && state.homeId && m?.version === 1 && (
            (m.migratedAt === null && m.backup === null) ||
            (Number.isSafeInteger(m.migratedAt) && isAbsolute(m.backup) && NAME.test(basename(m.backup)))))
          return m
        }
        // A rollback image is not a live home. Upgrading it in place would
        // destroy the very generation that the operator needs to recover.
        check(basename(dirname(root)) !== BACKUPS)
        const home = rc4(raw), migratedAt = now()
        check(Number.isSafeInteger(migratedAt))
        const name = `rc4-${new Date(migratedAt).toISOString()}-${hex()}`
        check(NAME.test(name))
        const path = backup(dir, home, image(db, size, home), name)
        const rc5 = { version: 1, migratedAt, backup: path }
        const additions = home.homeId ? { rc5 } : { homeId: hex(), rc5 }
        // Preserve the old JSON text, including number spellings and all
        // unknown fields. The only live write follows durable verification.
        const end = raw.lastIndexOf('}')
        const next = raw.slice(0, end) + ',' + JSON.stringify(additions).slice(1) + raw.slice(end + 1)
        stable()
        check(db.prepare('UPDATE home SET data=? WHERE id=1 AND data=?').run(next, raw).changes === 1)
        check(db.prepare('SELECT data FROM home WHERE id=1').get().data === next)
        db.exec('COMMIT')
        return rc5
      })
    })
  } catch {
    throw new Notice('家庭存档被占用或升级未确认。请先正常关闭旧版并检查备份、磁盘、权限和隔离环境，勿覆盖原档。')
  }
}
