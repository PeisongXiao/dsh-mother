// A room is a real DSH cwd, not a mount of the private nursery. Only the
// host knows the receipt next to it. No tool accepts a cwd or registry id.
import { randomUUID } from 'node:crypto'
import fs, { constants as F } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { check, digest, Notice } from './policy.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const MAX_FILE = 32 * 1024, MAX_TOTAL = 512 * 1024, MAX_FILES = 64, MAX_DIRS = 32
const MAX_OWNER = 64 * 1024, READ = F.O_RDONLY | F.O_NOFOLLOW | F.O_NONBLOCK
const unsafe = '小鱼工作区身份、权限或文件类型异常，已拒绝操作'
const unavailable = '小鱼工作区不可用，请检查目录、权限和磁盘空间'
const valid = id => typeof id === 'string' && UUID.test(id)
const stat = path => fs.lstatSync(path, { bigint: true, throwIfNoEntry: false })
const key = s => `${s.dev}:${s.ino}:${s.birthtimeNs}`
const version = s => `${key(s)}:${s.ctimeNs}:${s.mtimeNs}:${s.size}`
const uid = BigInt(process.getuid?.() ?? -1)
const directory = s => s?.isDirectory() && s.uid === uid && !(s.mode & 0o7022n)
const regular = s => s?.isFile() && s.uid === uid && s.nlink === 1n && !(s.mode & 0o7022n)
const privateMode = (s, mode) => (s.mode & 0o7777n) === mode
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

function guard(fn) {
  try { return fn() } catch (error) {
    if (error instanceof Notice) throw error
    throw new Notice(unavailable)
  }
}

function parts(path, folder = false) {
  if (folder && path === '') return []
  check(typeof path === 'string' && Buffer.byteLength(path) <= 240, '需要工作区内的相对路径')
  const names = path.split('/')
  check(names.length <= (folder ? 5 : 6) && names.every(name => Buffer.byteLength(name) <= 96 &&
    /^[\p{L}\p{N}_][\p{L}\p{M}\p{N}_. +()@-]*$/u.test(name) && !/[ .]$/.test(name)),
  '只允许普通文件名和最多五层子目录，禁止隐藏项和路径跳转')
  return names
}

// Pin each parent separately. Opening the final component with NOFOLLOW
// alone would not protect against a link in the middle of a project path.
function pin(path, expected, fn, strict = true) {
  const fd = fs.openSync(path, READ | F.O_DIRECTORY)
  try {
    const s = fs.fstatSync(fd, { bigint: true }), at = `/proc/self/fd/${fd}`
    check(directory(s) && (!strict || privateMode(s, 0o700n)) && fs.realpathSync.native(at) === expected, unsafe)
    return fn({ fd, at, expected, key: key(s), dev: s.dev })
  } finally { fs.closeSync(fd) }
}

// Check before opening, including the link count (even opening a hard link
// to a live SQLite file and closing it can release POSIX locks). Recheck the
// open fd and bound actual reads, not just the preflight stat.
function load(path, s, limit) {
  check(regular(s), unsafe)
  check(s.size <= limit, '文件过大，不能读取')
  const fd = fs.openSync(path, READ)
  try {
    const same = () => version(fs.fstatSync(fd, { bigint: true })) === version(s)
    check(same(), unsafe)
    const bytes = Buffer.alloc(Number(s.size))
    let offset = 0
    while (offset < bytes.length) {
      const n = fs.readSync(fd, bytes, offset, bytes.length - offset)
      check(n > 0, unsafe)
      offset += n
    }
    check(same(), unsafe)
    return bytes
  } finally { fs.closeSync(fd) }
}

// Publish new files without clobbering a concurrent creator. A replacement
// is permitted only after the caller verified the previous owner and bytes.
function publish(dir, path, content, previous) {
  const temp = `${dir.at}/.${randomUUID()}.tmp`
  const fd = fs.openSync(temp, 'wx', 0o600)
  const inode = key(fs.fstatSync(fd, { bigint: true }))
  try {
    fs.writeFileSync(fd, content)
    fs.fsyncSync(fd)
    check(fs.realpathSync.native(dir.at) === dir.expected && key(stat(temp)) === inode, unsafe)
    if (previous) {
      check(version(stat(path)) === version(previous), unsafe)
      fs.renameSync(temp, path)
    } else {
      fs.linkSync(temp, path)
      fs.unlinkSync(temp)
    }
    fs.fsyncSync(dir.fd)
    const s = stat(path)
    check(regular(s) && key(s) === inode, unsafe)
    return s
  } finally {
    fs.closeSync(fd)
    const s = stat(temp)
    if (s && key(s) === inode) fs.unlinkSync(temp)
  }
}

function receipt(marker, s, id, parent, base) {
  check(regular(s) && privateMode(s, 0o600n), unsafe)
  const data = JSON.parse(utf8.decode(load(marker, s, MAX_OWNER)))
  check(data?.schema === 1 && data.id === id && data.parent === parent.key && data.base === base.key &&
    typeof data.room === 'string' && Array.isArray(data.files) && data.files.length <= MAX_FILES &&
    Array.isArray(data.dirs) && data.dirs.length <= MAX_DIRS, unsafe)
  for (const item of data.files) {
    parts(item.path)
    check(typeof item.version === 'string' && typeof item.hash === 'string' && Number.isSafeInteger(item.bytes) &&
      item.bytes >= 0 && item.bytes <= MAX_FILE, unsafe)
  }
  for (const item of data.dirs) check(parts(item.path, true).length && typeof item.key === 'string', unsafe)
  return data
}

function access(root, id, op, fn) {
  check(valid(id), '小鱼身份无效')
  const absent = { preserved: false }
  return guard(() => pin(root, root, parent => {
    const folder = `${parent.at}/workspaces`
    if (!stat(folder)) {
      if (op === 'destroy') return absent
      check(op === 'ensure', unavailable)
      fs.mkdirSync(folder, { mode: 0o700 })
      fs.fsyncSync(parent.fd)
    }
    return pin(folder, join(root, 'workspaces'), base => {
      const path = `${base.at}/${id}`, marker = `${base.at}/.${id}.owner`
      let stamp = stat(marker)
      const owner = stamp && receipt(marker, stamp, id, parent, base)
      const existing = stat(path)
      if (!existing) {
        if (op === 'destroy') {
          if (stamp && version(stat(marker)) === version(stamp)) { fs.unlinkSync(marker); fs.fsyncSync(base.fd) }
          return absent
        }
        check(!owner && op === 'ensure', unavailable)
        fs.mkdirSync(path, { mode: 0o700 })
      } else check(owner && directory(existing) && (op === 'destroy' || !owner.retired), unsafe)
      return pin(path, join(base.expected, id), dir => {
        const data = owner || { schema: 1, id, parent: parent.key, base: base.key, room: dir.key, files: [], dirs: [] }
        check(data.room === dir.key && dir.dev === base.dev && base.dev === parent.dev, unsafe)
        function save() {
          const json = JSON.stringify(data)
          check(Buffer.byteLength(json) <= MAX_OWNER, unsafe)
          stamp = publish(base, marker, json, stamp)
        }
        if (!owner) save()
        if (op !== 'destroy') return fn({ dir, data, save })
        if (data.retired) return { preserved: true }
        removeOwned({ dir, data })
        check(key(stat(path)) === dir.key && version(stat(marker)) === version(stamp), unsafe)
        try { fs.rmdirSync(path) } catch (error) {
          if (error.code !== 'ENOTEMPTY') throw error
          // Leave user files in place, without retaining a live capability.
          data.retired = true; data.files = []; data.dirs = []; save()
          return { preserved: true }
        }
        fs.unlinkSync(marker)
        fs.fsyncSync(base.fd)
        return absent
      })
    })
  }))
}

// Only traverse safe user-supplied project folders for reads. Modifications
// require every intermediate directory to match our own creation receipt.
function walk({ dir, data, save }, names, mode, fn) {
  function next(parent, index) {
    if (index === names.length) return fn(parent)
    const relative = names.slice(0, index + 1).join('/'), name = names[index]
    const path = `${parent.at}/${name}`, s = stat(path)
    let own = data.dirs.find(item => item.path === relative)
    if (!s && mode === 'write') {
      // Reserve the entire missing suffix before mkdir. Otherwise a rejected
      // deep path could leave an uncharged directory on every attempt.
      check(!own && data.dirs.length + names.length - index <= MAX_DIRS, '子目录已移动或达到数量上限')
      fs.mkdirSync(path, { mode: 0o700 })
      fs.fsyncSync(parent.fd)
      own = { path: relative, key: key(stat(path)) }
      data.dirs.push(own)
      save()
    } else if (!directory(s) || s.dev !== dir.dev || (mode !== 'read' &&
        (!privateMode(s, 0o700n) || own?.key !== key(s)))) {
      if (mode === 'destroy') return
      throw new Notice('子目录不存在、不安全或不属于小鱼')
    }
    return pin(path, `${parent.expected}/${name}`, child => {
      check(child.dev === dir.dev && (mode === 'read' || child.key === own?.key), unsafe)
      return next(child, index + 1)
    }, mode !== 'read')
  }
  return next(dir, 0)
}

const owned = (path, s, record) => record && regular(s) && privateMode(s, 0o600n) &&
  record.version === version(s) && digest(load(path, s, MAX_FILE)) === record.hash

// Iterate the bounded manifest, never recursively walk a user's directory.
// Missing, changed, linked or replaced files are not ours to delete.
function removeOwned(room) {
  const { files, dirs } = room.data
  for (const item of [...files, ...dirs.sort((a, b) => b.path.length - a.path.length)]) {
    const names = parts(item.path), name = names.pop()
    walk(room, names, 'destroy', parent => {
      const path = `${parent.at}/${name}`, s = stat(path)
      if (item.key) {
        if (!directory(s) || item.key !== key(s) || !privateMode(s, 0o700n)) return
        try { fs.rmdirSync(path) } catch (error) { if (error.code !== 'ENOTEMPTY') throw error }
      } else {
        if (!owned(path, s, item) || version(stat(path)) !== item.version) return
        fs.unlinkSync(path)
      }
      fs.fsyncSync(parent.fd)
    })
  }
}

function text(content) {
  check(typeof content === 'string' && content.length <= MAX_FILE && Buffer.byteLength(content) <= MAX_FILE &&
    content.isWellFormed() && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(content), '只支持 32 KiB 以内的 UTF-8 文本')
  return content
}

export function createRooms({ ctx, root }) {
  check(isAbsolute(root) && root !== '/' && resolve(root) === root && !root.includes('\0'), unsafe)
  const base = join(root, 'workspaces')
  const inside = path => path === base || path.startsWith(`${base}/`)
  function identify(cwd) {
    if (typeof cwd !== 'string' || !isAbsolute(cwd)) return null
    const canonical = resolve(cwd)
    if (!inside(canonical)) {
      if (inside(cwd)) return 'blocked'
      try { if (inside(fs.realpathSync.native(cwd))) return 'blocked' } catch {}
      return null
    }
    const id = canonical.slice(base.length + 1).split('/')[0]
    if (!valid(id) || cwd.split('/').includes('..')) return 'blocked'
    try {
      return access(root, id, 'check', () =>
        fs.realpathSync.native(cwd) === canonical && directory(stat(canonical)) ? id : 'blocked')
    } catch { return 'blocked' }
  }

  const registry = () => ctx?.get ? ctx.get('workspaceRegistry') : ctx?.workspaceRegistry
  function describe({ id, name }) {
    check(valid(id) && typeof name === 'string' && name.trim(), '小鱼身份无效')
    return { title: `小鱼 · ${name}`, path: join(base, id), ready: false }
  }
  function info(fish) {
    const view = describe(fish)
    try {
      check(identify(view.path) === fish.id, unavailable)
      const entity = registry()?.list().find(w => w.path === view.path)
      check(entity?.id && entity.title === view.title, 'DSH 工作区尚未注册或名称尚未同步')
      return { ...view, ready: true, workspaceId: entity.id }
    } catch (error) { return { ...view, error: error instanceof Notice ? error.message : '无法查询 DSH 工作区' } }
  }

  // Serialize registry writes, including cleanup after an archive. Retirement
  // is path-only: never resolve a now-missing path or touch a Session log.
  let pending = Promise.resolve()
  function queue(fn) {
    const result = pending.then(fn)
    pending = result.catch(() => {})
    return result
  }
  async function ensure(fish) {
    const view = describe(fish), id = fish.id
    return queue(async () => {
      try {
        access(root, id, 'ensure', () => {})
        const api = registry()
        check(api, 'DSH 工作区服务未启用')
        const entity = await api.create(view.path, view.title)
        check(entity.path === view.path && identify(view.path) === id, unsafe)
        if (entity.title !== view.title) await entity.setTitle(view.title)
        return info(fish)
      } catch (error) {
        return { ...view, error: error instanceof Notice ? error.message : 'DSH 工作区注册失败，将稍后重试' }
      }
    })
  }
  function unregister(matches) {
    return queue(async () => {
      try {
        const api = registry()
        if (!api) return false
        const stale = ({ path }) => path.startsWith(`${base}/`) && valid(path.slice(base.length + 1)) && matches(path.slice(base.length + 1))
        for (const w of api.list().filter(stale)) {
          try { await api.delete(w.id) } catch { /* Reconcile all others, then check the live list. */ }
        }
        return !api.list().some(stale)
      } catch { return false }
    })
  }
  async function retire(id) {
    check(valid(id))
    return unregister(other => other === id)
  }
  async function prune(ids) {
    check(Array.isArray(ids) || ids instanceof Set)
    const keep = new Set(ids)
    check([...keep].every(valid))
    return unregister(id => !keep.has(id))
  }

  function read(id, path) {
    const names = parts(path), name = names.pop()
    return access(root, id, 'read', room => walk(room, names, 'read', parent => {
      const file = `${parent.at}/${name}`, s = stat(file)
      check(s?.dev === room.dir.dev, unsafe)
      const bytes = load(file, s, MAX_FILE)
      return { path, content: text(utf8.decode(bytes)), bytes: bytes.length }
    }))
  }
  function write(id, path, content) {
    const names = parts(path), name = names.pop(), bytes = Buffer.byteLength(text(content))
    // DSH automatically projects these project files into future prompts.
    check(!/^(?:agents|claude)(?:\.local)?\.md$/i.test(name), '不能写入工作区指令文件')
    return access(root, id, 'write', room => {
      const { files, dirs } = room.data, old = files.find(item => item.path === path)
      check(!dirs.some(d => d.path === path) && !files.some(f => path.startsWith(`${f.path}/`)), '文件或子目录已移动')
      check((old || files.length < MAX_FILES) && files.reduce((n, f) => n + f.bytes, 0) - (old?.bytes || 0) + bytes <= MAX_TOTAL,
        '工作区限 64 个自建文件，合计 512 KiB')
      return walk(room, names, 'write', parent => {
        const file = `${parent.at}/${name}`, s = stat(file)
        check(!s && !old || owned(file, s, old), '不能覆盖外来、已移动或已被修改的文件')
        const written = publish(parent, file, content, s)
        const record = { path, bytes, version: version(written), hash: digest(content) }
        if (old) Object.assign(old, record)
        else files.push(record)
        room.save()
        return { path, bytes }
      })
    })
  }
  function list(id, path = '') {
    const names = parts(path, true)
    return access(root, id, 'list', room => walk(room, names, 'read', parent => {
      const dir = fs.opendirSync(parent.at), entries = []
      try {
        for (let i = 0; ; i++) {
          const entry = dir.readSync()
          if (!entry) break
          check(i < 128, '目录过大，请进入子目录查看')
          const { name } = entry, sub = path ? `${path}/${name}` : name
          try { parts(sub, entry.isDirectory()) } catch { continue }
          const s = stat(`${parent.at}/${name}`)
          if (s?.dev !== room.dir.dev) continue
          if (directory(s)) entries.push({ name, type: 'directory' })
          if (regular(s) && s.size <= MAX_FILE) entries.push({ name, type: 'file', bytes: Number(s.size) })
        }
      } finally { dir.closeSync() }
      return { path, entries: entries.sort((a, b) => a.name.localeCompare(b.name)) }
    }))
  }
  return { identify, ensure, info, retire, prune, destroy: id => access(root, id, 'destroy'), read, write, list }
}
