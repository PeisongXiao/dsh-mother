import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { constants as F } from 'node:fs'
import { lstat, mkdir, open, readdir, realpath, rmdir, unlink } from 'node:fs/promises'
import { basename, dirname, isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const LIMIT = 2 * 1024 * 1024
const NODE = '/usr/bin/node'
const WORKER = fileURLToPath(new URL('./nest-worker.js', import.meta.url))
const ISOLATION = 'Bubblewrap isolation unavailable; refusing unisolated access'

// Ask glibc directly (not ldd, a shell script). No PATH search, inherited
// loader options, /usr tree, DSH profile, home, procfs or host /dev mounts.
async function runtime() {
  const loader = { x64: '/lib64/ld-linux-x86-64.so.2', arm64: '/lib/ld-linux-aarch64.so.1' }[process.arch]
  if (process.platform !== 'linux' || !loader) throw new Error(ISOLATION)
  const { stdout } = await promisify(execFile)(loader, ['--list', NODE], {
    env: {}, cwd: '/', timeout: 5000, maxBuffer: 65536,
  }).catch(() => { throw new Error(ISOLATION) })
  const args = [
    '--unshare-all', '--unshare-user', '--disable-userns', '--die-with-parent', '--new-session',
    '--cap-drop', 'ALL', '--clearenv', '--hostname', 'nest', '--chdir', '/work/data',
    '--ro-bind', loader, loader, '--ro-bind', NODE, NODE, '--ro-bind', WORKER, '/worker.mjs',
  ]
  for (const [, path] of stdout.matchAll(/ => (\S+) \(0x[0-9a-f]+\)/g)) {
    if (!/^\/(?:usr\/)?lib(?:64)?\/[\w.+/-]+\.so[\w.-]*$/.test(path) || resolve(path) !== path) {
      throw new Error(ISOLATION)
    }
    args.push('--ro-bind', path, path)
  }
  return args
}

async function run(args, op, dir, id, body) {
  const child = spawn('/usr/bin/bwrap', [
    ...args, op === 'load' ? '--ro-bind-fd' : '--bind-fd', '3', '/work/data',
    '--remount-ro', '/', '--', NODE, '--permission', '--no-addons',
    '--allow-fs-read=/worker.mjs', '--allow-fs-read=/work', '--allow-fs-write=/work/data',
    '--disallow-code-generation-from-strings', '--max-old-space-size=96', '/worker.mjs', op, id,
  ], {
    cwd: '/', env: {}, shell: false, timeout: 10000, killSignal: 'SIGKILL',
    stdio: ['pipe', 'pipe', 'ignore', dir.fd],
  })
  const output = []
  let size = 0
  await new Promise((ok, fail) => {
    // Do not release a per-fish lock on an early EPIPE while the worker lives.
    let failed = false
    const markFailed = () => { failed = true }
    child.once('error', markFailed)
    child.once('close', code => code === 0 && size <= LIMIT + 256 && !failed ? ok() : fail(new Error(ISOLATION)))
    child.stdout.on('data', chunk => {
      size += chunk.length
      if (size > LIMIT + 256) child.kill('SIGKILL')
      else output.push(chunk)
    })
    child.stdout.once('error', markFailed)
    child.stdin.once('error', markFailed)
    child.stdin.end(body)
  })
  let result
  try { result = JSON.parse(Buffer.concat(output).toString('utf8')) } catch { throw new Error(ISOLATION) }
  if (result.ok !== true) throw new Error('Nest workspace invalid or inaccessible; operation refused')
  return result.value
}

function encode(value) {
  const body = JSON.stringify(value)
  if (body === undefined || Buffer.byteLength(body) > LIMIT) throw new Error('Expected a JSON value up to 2 MiB')
  return body
}

function requireSafe(condition) {
  if (!condition) throw new Error('Unsafe or unowned nest workspace')
}

const anchor = dir => `/proc/self/fd/${dir.fd}`
const identity = stat => `${stat.dev}:${stat.ino}`

async function optional(path, flags) {
  try { return await open(path, flags | F.O_NOFOLLOW | F.O_NONBLOCK) } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}

async function directory(path, expected, allowMissing = false) {
  const dir = await optional(path, F.O_RDONLY | F.O_DIRECTORY)
  if (!dir && allowMissing) return
  requireSafe(dir)
  try {
    const stat = await dir.stat()
    requireSafe(stat.uid === process.getuid() && (stat.mode & 0o7777) === 0o700 && await realpath(anchor(dir)) === expected)
    return dir
  } catch (error) {
    await dir.close()
    throw error
  }
}

// A host-only receipt ties a UUID to the directory inode, outside the
// worker's mount. It survives a crash between emptying and removing a nest.
async function receipt(path, id) {
  const file = await optional(path, F.O_RDONLY)
  if (!file) return
  try {
    const stat = await file.stat()
    requireSafe(stat.isFile() && stat.nlink === 1 && stat.uid === process.getuid() &&
      (stat.mode & 0o7777) === 0o600 && stat.size < 128)
    const text = await file.readFile('utf8')
    const prefix = `dsh-mother:v1:${id}:`
    requireSafe(text.startsWith(prefix) && /^\d+:\d+$/.test(text.slice(prefix.length)))
    return text
  } finally { await file.close() }
}

async function access(root, base, args, op, id, value) {
  const path = `${anchor(base)}/${id}`
  const marker = `${anchor(base)}/.${id}.owner`
  const owner = await receipt(marker, id)
  let dir = await directory(path, `${root}/${id}`, true)
  const fresh = !dir
  let body = ''
  if (fresh) {
    if (op === 'destroy') {
      if (owner) await unlink(marker) // previous rmdir committed
      return
    }
    requireSafe((op === 'open' || op === 'probe') && !owner)
    if (op === 'open') body = encode(value)
    await mkdir(path, { mode: 0o700 })
    dir = await directory(path, `${root}/${id}`)
  } else if (op === 'open') op = 'reopen'
  try {
    requireSafe(op !== 'probe' || fresh)
    const inode = identity(await dir.stat({ bigint: true }))
    const expected = `dsh-mother:v1:${id}:${inode}`
    if (op === 'open' || op === 'probe') {
      const file = await open(marker, 'wx', 0o600)
      try { await file.writeFile(expected); await file.sync() } finally { await file.close() }
      await base.sync()
    } else requireSafe(owner === expected)
    if (op === 'reopen') {
      // A killed host may have left a verified receipt but no first commit.
      // Only inspect names here. The worker alone reads or recovers data.
      const files = await readdir(anchor(dir))
      if (files.includes('timeline.json')) op = 'load'
      else if (!files.length) body = encode(value)
    }
    if (op === 'save') body = encode(value)
    async function removeEmpty() {
      // Never recurse, and never remove a replacement at the original name.
      requireSafe(await receipt(marker, id) === expected && identity(await lstat(path, { bigint: true })) === inode)
      await rmdir(path)
      await unlink(marker)
      await base.sync()
    }
    let result
    try { result = await run(args, op, dir, id, body) } catch (error) {
      // A failed launch mustn't leave an empty nest blocking a birth retry.
      // If the commit actually succeeded, preserve it for the next open().
      if (op === 'open' || op === 'probe') {
        try { await removeEmpty() } catch (e) { if (e.code !== 'ENOTEMPTY') throw e }
      }
      throw error
    }
    if (op !== 'load') await dir.sync()
    if (op === 'destroy' || op === 'probe') await removeEmpty()
    return result
  } finally { await dir.close() }
}

// The caller serializes each UUID. Only the private parent is supplied by
// the host. No agent-provided path, command, executable or script is accepted.
export function createNest(root) {
  requireSafe(typeof root === 'string' && isAbsolute(root) && root !== '/' && resolve(root) === root && !root.includes('\0'))
  let mounts
  const prepare = async () => (mounts ??= await runtime())
  async function operate(op, id, value) {
    if (typeof id !== 'string' || !UUID.test(id)) throw new Error('Invalid nest UUID')
    const args = await prepare()
    const parent = await directory(dirname(root), dirname(root))
    try {
      const path = `${anchor(parent)}/${basename(root)}`
      try { await mkdir(path, { mode: 0o700 }) } catch (error) { if (error.code !== 'EEXIST') throw error }
      const base = await directory(path, root)
      try { return await access(root, base, args, op, id, value) } finally { await base.close() }
    } finally { await parent.close() }
  }
  return {
    probe: () => operate('probe', randomUUID()),
    open: (id, value) => operate('open', id, value),
    load: id => operate('load', id),
    save: (id, value) => operate('save', id, value),
    destroy: id => operate('destroy', id),
  }
}
