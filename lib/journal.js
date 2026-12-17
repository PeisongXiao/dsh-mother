import { DatabaseSync } from 'node:sqlite'
import { existsSync, lstatSync, mkdirSync, realpathSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { check, digest, Notice } from './policy.js'

// Only the coordinator opens this database. No conversations, model credentials
// or fish histories are written here. A second Host must not run another timer.
export function openJournal(root) {
  check(isAbsolute(root) && resolve(root) === root, '家庭数据位置无效')
  if (!existsSync(root)) mkdirSync(root, { mode: 0o700 })
  const dir = lstatSync(root)
  const safe = '家庭数据目录不安全，已停止。请检查目录属主、链接和访问权限。'
  check(dir.isDirectory() && dir.uid === process.getuid() && (dir.mode & 0o077) === 0 && realpathSync(root) === root, safe)
  const file = join(root, 'family.sqlite')
  for (const suffix of ['', '-journal', '-shm', '-wal']) {
    const stat = lstatSync(file + suffix, { throwIfNoEntry: false })
    if (stat) check(stat.isFile() && stat.nlink === 1 && stat.uid === dir.uid, safe)
  }
  const identity = { dir: lstatSync(root, { bigint: true }) }
  const db = new DatabaseSync(file)
  try {
    identity.file = lstatSync(file, { bigint: true })
    db.exec(`PRAGMA locking_mode=EXCLUSIVE; PRAGMA journal_mode=DELETE;
      PRAGMA synchronous=FULL; PRAGMA secure_delete=ON;
      BEGIN EXCLUSIVE;
      CREATE TABLE IF NOT EXISTS home (id INTEGER PRIMARY KEY CHECK (id = 1), data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS events (fingerprint BLOB PRIMARY KEY) WITHOUT ROWID;
      COMMIT;`)
    const state = JSON.parse(db.prepare('SELECT data FROM home WHERE id=1').get()?.data ?? 'null')
    if (state) check(state.version === 1 && state.cycle && Array.isArray(state.ids) && state.workspace, '不支持的存档，未覆盖')
    const save = db.prepare('INSERT OR REPLACE INTO home VALUES (1, ?)')
    const remember = db.prepare('INSERT OR IGNORE INTO events VALUES (?)')
    return {
      state, identity,
      // A single, private checkpoint, not a member of home or the event log.
      // An ordinary upgrade/view does not create or populate this table.
      checkpoint() {
        if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='debug_slot'").get()) return null
        return JSON.parse(db.prepare('SELECT data FROM debug_slot WHERE id=1').get()?.data ?? 'null')
      },
      saveCheckpoint(value) {
        db.exec('CREATE TABLE IF NOT EXISTS debug_slot (id INTEGER PRIMARY KEY CHECK (id = 1), data TEXT NOT NULL)')
        db.prepare('INSERT OR REPLACE INTO debug_slot VALUES (1, ?)').run(JSON.stringify(value))
      },
      commit(next, mutation, key) {
        db.exec('BEGIN IMMEDIATE')
        try {
          if (key && !remember.run(Buffer.from(digest(key), 'hex')).changes) { db.exec('ROLLBACK'); return false }
          mutation(next)
          save.run(JSON.stringify(next))
          db.exec('COMMIT')
          return true
        } catch (e) {
          if (db.isTransaction) db.exec('ROLLBACK')
          throw e
        }
      },
      close() { db.close() },
    }
  } catch (e) {
    db.close()
    if (e instanceof Notice) throw e
    throw new Notice('家庭存档被占用或无法读取，未覆盖')
  }
}
