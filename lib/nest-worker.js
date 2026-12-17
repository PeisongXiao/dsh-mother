// Fixed, single-request program mounted as /worker.mjs. Input is data only.
import fs from 'node:fs'
import { createServer } from 'node:net'
import { hostname, networkInterfaces } from 'node:os'

const [op, id] = process.argv.slice(2)
const LIMIT = 2 * 1024 * 1024
const STATE = 'timeline.json'
const NEXT = 'timeline.next'
const F = fs.constants

function check(condition) {
  if (!condition) throw new Error('refused')
}

function denied(action) {
  try { action() } catch (error) { return error.code === 'ERR_ACCESS_DENIED' }
  return false
}

function isolation() {
  const env = Object.keys(process.env)
  check(process.cwd() === '/work/data' && process.pid === 2 && hostname() === 'nest')
  check(env.every(key => key === 'PWD') && process.env.PWD === '/work/data')
  check(!process.permission.has('child') && !process.permission.has('net') && !process.permission.has('worker'))
  if (op !== 'probe') return
  const interfaces = Object.keys(networkInterfaces())
  check(interfaces.every(name => name === 'lo') && denied(() => createServer().listen(0)))
  check(denied(() => fs.readdirSync('/')) && denied(() => fs.readFileSync('/proc/1/environ')))
  check(!process.permission.has('fs.write', '/worker.mjs') && !process.permission.has('fs.read', '/bin/sh'))
  fs.writeFileSync('check', 'ok', { flag: 'wx', mode: 0o600 })
  check(fs.readFileSync('check', 'utf8') === 'ok')
  fs.unlinkSync('check')
  return { backend: 'bubblewrap', interfaces, env, network: 'denied', hostFiles: 'denied', childProcess: 'denied' }
}

function read(name) {
  const fd = fs.openSync(name, F.O_RDONLY | F.O_NONBLOCK | F.O_NOFOLLOW)
  try {
    const stat = fs.fstatSync(fd)
    check(stat.isFile() && stat.nlink === 1 && stat.uid === process.getuid() &&
      (stat.mode & 0o7777) === 0o600 && stat.size <= LIMIT + 96)
    const record = JSON.parse(fs.readFileSync(fd, 'utf8'))
    check(record.nest === 1 && record.id === id && Object.hasOwn(record, 'value') && Object.keys(record).length === 3)
    return record.value
  } finally { fs.closeSync(fd) }
}

function commit(value) {
  // Node permissions forbid fsync(fd); use synchronous writes. The host
  // syncs only the already-pinned directory after this process has exited.
  const fd = fs.openSync(NEXT, F.O_WRONLY | F.O_CREAT | F.O_EXCL | F.O_SYNC, 0o600)
  try {
    try {
      fs.writeFileSync(fd, JSON.stringify({ nest: 1, id, value }))
    } finally { fs.closeSync(fd) }
    fs.renameSync(NEXT, STATE)
  } catch (error) {
    fs.unlinkSync(NEXT)
    throw error
  }
}

function execute() {
  const report = isolation()
  if (op === 'probe') return report
  check(['open', 'reopen', 'load', 'save', 'destroy'].includes(op))
  const files = fs.readdirSync('.')
  check(files.every(name => name === STATE || name === NEXT))
  if (op === 'open') check(files.length === 0)
  if (op === 'load' || op === 'save') check(files.includes(STATE))
  const current = files.includes(STATE) ? read(STATE) : undefined
  if (op === 'load' || (op === 'reopen' && files.includes(STATE))) return current
  // Recover an interrupted rename only if the temporary file is also ours.
  if (files.includes(NEXT)) {
    const pending = read(NEXT)
    if (op === 'reopen') {
      fs.renameSync(NEXT, STATE)
      return pending
    }
    fs.unlinkSync(NEXT)
  }
  if (op === 'destroy') {
    if (files.includes(STATE)) fs.unlinkSync(STATE)
    return
  }
  const body = fs.readFileSync(0)
  check(body.length <= LIMIT)
  const value = JSON.parse(body.toString('utf8'))
  commit(value)
  if (op !== 'save') return value
}

try { process.stdout.write(JSON.stringify({ ok: true, value: execute() })) } catch {
  // No reflected file paths, data, stack traces or worker diagnostics.
  process.stdout.write('{"ok":false}')
}
