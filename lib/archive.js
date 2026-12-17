import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { check } from './policy.js'

const unsafe = '归档位置、访问权限或存档身份异常，未移动原数据。'
const stat = path => fs.lstatSync(path, { bigint: true, throwIfNoEntry: false })
const same = (a, b) => a.dev === b?.dev && a.ino === b.ino
const owned = s => s?.isDirectory() && s.uid === BigInt(process.getuid())
const privateDir = (s, dev) => owned(s) && s.dev === dev && (s.mode & 0o7777n) === 0o700n

function backups(root) {
  check(typeof root === 'string' && isAbsolute(root) && root !== '/' && !root.includes('\0') && resolve(root) === root, unsafe)
  const base = join(dirname(root), 'dsh-mother-backups')
  check(root !== base, unsafe)
  return base
}

function timestamp(name) {
  const match = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z)-[a-f0-9]{32}$/.exec(name)
  if (!match) return
  const ms = Date.parse(match[1])
  if (Number.isFinite(ms) && new Date(ms).toISOString() === match[1]) return match[1]
}

// Preview is side-effect free. The coordinator keeps this exact path in its ticket.
export function archivePath(root, at) {
  const name = `${new Date(at).toISOString()}-${randomBytes(16).toString('hex')}`
  check(timestamp(name), unsafe)
  return join(backups(root), name)
}

function profile(parent) {
  const s = stat(parent)
  if (owned(s) && !(s.mode & 0o022n) && fs.realpathSync.native(parent) === parent) return s
}

// Below a canonical profile, inspect one component at a time, never opening
// the database (closing a second fd can release SQLite's process locks).
function home(path, dev) {
  const dir = stat(path)
  if (!privateDir(dir, dev)) return
  const file = stat(join(path, 'family.sqlite'))
  if (file?.isFile() && file.uid === dir.uid && file.nlink === 1n && file.dev === dev) return { dir, file }
}

function syncDir(path) {
  try {
    const fd = fs.openSync(path, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW)
    try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
    return true
  } catch { return false }
}

export function archiveHome(root, path, identity) {
  const base = backups(root), parent = dirname(root)
  check(typeof path === 'string' && timestamp(basename(path)) && path === join(base, basename(path)), unsafe)
  const owner = profile(parent)
  check(owner, unsafe)
  const current = home(root, owner.dev)
  check(current && same(current.dir, identity?.dir) && same(current.file, identity?.file), unsafe)
  if (!stat(base)) fs.mkdirSync(base, { mode: 0o700 })
  // The caller serializes writers. lstat rejects even empty directories and
  // dangling symlinks; rename is the only commit point, with no copy fallback.
  check(privateDir(stat(base), owner.dev) && !stat(path), unsafe)
  fs.renameSync(root, path)
  const synced = syncDir(base)
  return syncDir(parent) && synced // false still means the rename committed
}

export function latestArchive(root) {
  const base = backups(root), owner = profile(dirname(root))
  if (!owner || !privateDir(stat(base), owner.dev)) return null
  let latest
  for (const name of fs.readdirSync(base)) {
    const at = timestamp(name)
    if (!at || latest && at < latest.at) continue
    const path = join(base, name), entry = home(path, owner.dev)
    if (entry && (!latest || at > latest.at || entry.dir.ctimeNs > latest.ctime)) {
      latest = { path, at, ctime: entry.dir.ctimeNs }
    }
  }
  return latest?.path ?? null
}
