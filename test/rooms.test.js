// DSH_MOTHER_HOST_TEST=1 node --test test/rooms.test.js also exercises the
// installed Registry + JSONL + JSON storage, with neither profile nor network.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { test } from 'node:test'
import { createRooms } from '../lib/rooms.js'
import { Notice } from '../lib/policy.js'

const privateDir = path => fs.mkdirSync(path, { mode: 0o700 })
const fish = () => ({ id: randomUUID(), name: '小满' })
const mode = path => fs.lstatSync(path).mode & 0o7777
const entry = '/subject/test/rooms.test.js'
const ns = name => fs.readlinkSync(`/proc/self/ns/${name}`)

function fixture(t) {
  const tmp = fs.mkdtempSync('/tmp/dsh-mother-rooms-'), before = fs.lstatSync(tmp)
  t.after(() => {
    assert.match(tmp, /^\/tmp\/dsh-mother-rooms-[a-zA-Z0-9]{6}$/)
    assert.equal(fs.realpathSync(tmp), tmp)
    const after = fs.lstatSync(tmp)
    assert.equal(after.dev, before.dev); assert.equal(after.ino, before.ino)
    fs.rmSync(tmp, { recursive: true })
  })
  const root = join(tmp, 'home'), base = join(root, 'workspaces')
  privateDir(root)
  const records = new Map()
  const ctx = { workspaceRegistry: {
    list: () => [...records.values()],
    async create(path, title) {
      const previous = this.list().find(w => w.path === path)
      if (previous) return previous
      assert.equal(fs.realpathSync(path), path)
      const w = { id: randomUUID(), path, title, async setTitle(title) { this.title = title } }
      records.set(w.id, w)
      return w
    },
    async delete(id) { return records.delete(id) },
  } }
  return { tmp, root, base, ctx, records, rooms: createRooms({ root, ctx }) }
}

if (import.meta.filename === entry) {
  assert.equal(process.cwd(), '/tmp/work')
  assert.equal(fs.statfsSync('/tmp').type, 0x01021994)
  for (const [index, name] of ['mnt', 'net'].entries()) {
    const outside = process.argv[index + 2]
    assert.ok(outside?.startsWith(`${name}:[`))
    assert.notEqual(ns(name), outside)
  }
  await integration()
  console.log('offline native workspace checks passed')
} else {
  test('DSH: real WorkspaceRegistry, multi-session persistence across restart, retirement and reset', {
    skip: process.env.DSH_MOTHER_HOST_TEST !== '1' && 'opt in with DSH_MOTHER_HOST_TEST=1',
  }, () => {
    const install = process.env.DSH_INSTALL_DIR
    assert.ok(install && isAbsolute(install), 'need DSH_INSTALL_DIR')
    const sdk = fs.realpathSync(resolve(install, '../..'))
    assert.ok(sdk.endsWith('/node_modules'))
    assert.equal(fs.realpathSync(install), join(sdk, '@deepseek-ai/dsh'))
    const mounts = ['package.json', 'lib/rooms.js', 'lib/policy.js', 'test/rooms.test.js'].flatMap(name => {
      const path = resolve(import.meta.dirname, '..', name)
      assert.equal(fs.realpathSync(path), path)
      return ['--ro-bind', path, `/subject/${name}`]
    })
    const child = spawnSync('/usr/bin/bwrap', [
      '--unshare-all', '--unshare-user', '--new-session', '--die-with-parent', '--clearenv', '--cap-drop', 'ALL',
      '--ro-bind', '/usr/lib', '/usr/lib', '--symlink', 'usr/lib', '/lib', '--symlink', 'usr/lib', '/lib64',
      '--ro-bind', '/usr/bin/node', '/usr/bin/node', '--ro-bind', sdk, '/node_modules', ...mounts,
      '--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp', '--dir', '/tmp/home', '--dir', '/tmp/work',
      '--setenv', 'HOME', '/tmp/home', '--setenv', 'TZ', 'UTC', '--chdir', '/tmp/work', '--remount-ro', '/',
      '--', '/usr/bin/node', entry, ns('mnt'), ns('net'),
    ], { cwd: '/tmp', env: {}, encoding: 'utf8', timeout: 30_000 })
    assert.ifError(child.error)
    assert.equal(child.status, 0, child.stderr + child.stdout)
    assert.match(child.stdout, /offline native workspace checks passed/)
  })

  test('one stable registration per UUID, no session creation; rename, prune only direct UUIDs, retry failures', async t => {
    const { root, base, rooms, records, ctx } = fixture(t)
    const a = fish(), b = fish()
    assert.equal(fs.existsSync(base), false)
    assert.equal(rooms.info(a).ready, false)
    const [one, again, two] = await Promise.all([rooms.ensure(a), rooms.ensure(a), rooms.ensure(b)])
    assert.deepEqual(one, { title: '小鱼 · 小满', path: join(base, a.id), ready: true, workspaceId: one.workspaceId })
    assert.deepEqual(again, one)
    assert.notEqual(one.workspaceId, two.workspaceId)
    assert.equal(records.size, 2)
    assert.equal(mode(base), 0o700); assert.equal(mode(one.path), 0o700)
    assert.equal(mode(join(base, `.${a.id}.owner`)), 0o600)
    assert.deepEqual(fs.readdirSync(one.path), [])
    const renamed = { ...a, name: '新名字' }
    assert.equal(rooms.info(renamed).ready, false)
    assert.deepEqual(await rooms.ensure(renamed), { ...one, title: '小鱼 · 新名字' })
    const registry = ctx.workspaceRegistry, del = registry.delete
    registry.delete = async () => { throw Error('offline failure') }
    assert.equal(await rooms.retire(a.id), false)
    assert.equal(records.size, 2)
    registry.delete = del
    const unrelated = [root, base, join(root, a.id), join(base, 'not-an-id'), join(base, a.id, b.id), `${base}-other/${a.id}`]
    for (const path of unrelated) records.set(path, { id: path, path })
    await assert.rejects(rooms.prune(['bad']), Notice)
    assert.equal(await rooms.prune(new Set([b.id])), true)
    assert.equal(records.has(one.workspaceId), false)
    assert.equal(records.has(two.workspaceId), true)
    assert.equal(rooms.identify(one.path), a.id) // registry removal never lifts policy
    assert.equal(await rooms.retire(a.id), true)
    assert.equal(await rooms.prune([]), true)
    assert.deepEqual([...records.keys()], unrelated)
  })

  test('service absent or transient: offline storage remains isolated, eventual ensure is safe', async t => {
    const { root, ctx } = fixture(t), a = fish()
    let api
    const rooms = createRooms({ root, ctx: { get(key) { assert.equal(key, 'workspaceRegistry'); return api } } })
    const view = await rooms.ensure(a)
    assert.equal(view.ready, false); assert.ok(view.error)
    assert.equal(rooms.identify(view.path), a.id)
    assert.equal(rooms.info(a).ready, false)
    assert.equal(await rooms.retire(a.id), false)
    assert.equal(await rooms.prune([]), false)
    rooms.write(a.id, 'draft.txt', '草稿')
    api = { async create() { throw Error('/super-secret/path') } }
    assert.doesNotMatch((await rooms.ensure(a)).error, /secret/)
    api = ctx.workspaceRegistry
    assert.equal((await rooms.ensure(a)).ready, true)
    assert.equal(rooms.read(a.id, 'draft.txt').content, '草稿')
    assert.deepEqual(rooms.destroy(a.id), { preserved: false })
    assert.deepEqual(rooms.destroy(a.id), { preserved: false })
    assert.equal(rooms.identify(view.path), 'blocked')
    assert.equal(await rooms.retire(a.id), true)
  })

  test('private rooms identify exact cwd and children but refuse old, swapped and linked paths', async t => {
    const { root, tmp, base, rooms, ctx } = fixture(t), a = fish(), b = fish()
    const one = await rooms.ensure(a), two = await rooms.ensure(b)
    const sub = join(one.path, 'user content'), alias = join(tmp, 'alias')
    privateDir(sub); fs.symlinkSync(sub, alias); fs.symlinkSync(two.path, join(one.path, 'alias'))
    assert.equal(rooms.identify(sub), a.id)
    for (const cwd of [base, join(base, 'invalid'), `${one.path}/../${b.id}`, join(one.path, 'invalid'), join(one.path, 'alias'), alias]) {
      assert.equal(rooms.identify(cwd), 'blocked', cwd)
    }
    for (const cwd of [root, tmp, `${base}2`, '', undefined]) assert.equal(rooms.identify(cwd), null)
    fs.renameSync(one.path, join(tmp, 'original'))
    fs.renameSync(two.path, one.path)
    assert.equal(rooms.identify(one.path), 'blocked')
    assert.equal((await rooms.ensure(a)).ready, false)
    assert.equal((await rooms.ensure(b)).ready, false)
    assert.throws(() => rooms.destroy(a.id), Notice)
    assert.throws(() => rooms.write(a.id, 'no', 'no'), Notice)
    const archived = join(tmp, 'archived')
    fs.renameSync(root, archived)
    assert.equal(await rooms.prune([]), true)
    assert.equal(ctx.workspaceRegistry.list().length, 0)
    assert.equal(rooms.identify(one.path), 'blocked')
    assert.ok(fs.existsSync(join(archived, 'workspaces', a.id)))
  })

  test('fail closed on unclaimed directories, forged receipts, wide modes and symlinked parents', async t => {
    const { rooms, base, root, tmp, records } = fixture(t), a = fish(), b = fish()
    privateDir(base); privateDir(join(base, a.id))
    assert.equal((await rooms.ensure(a)).ready, false)
    assert.throws(() => rooms.destroy(a.id), Notice)
    fs.chmodSync(base, 0o755)
    assert.equal((await rooms.ensure(b)).ready, false)
    fs.chmodSync(base, 0o700); fs.chmodSync(root, 0o755)
    assert.equal((await rooms.ensure(b)).ready, false)
    fs.chmodSync(root, 0o700)
    const outside = join(tmp, 'outside')
    fs.writeFileSync(outside, 'preserve', { mode: 0o600 })
    fs.symlinkSync(outside, join(base, `.${b.id}.owner`))
    assert.equal((await rooms.ensure(b)).ready, false)
    assert.throws(() => rooms.destroy(b.id), Notice)
    assert.equal(fs.readFileSync(outside, 'utf8'), 'preserve')
    const old = join(tmp, 'old')
    fs.renameSync(base, old); fs.symlinkSync(old, base)
    assert.equal((await rooms.ensure(fish())).ready, false)
    assert.equal(records.size, 0)
    assert.equal(fs.readdirSync(old).length, 2)
  })

  test('small projects: bounded UTF-8, per-fish reads and writes, durable ownership and exact listings', async t => {
    const { rooms, root, ctx } = fixture(t), a = fish(), b = fish()
    const { path } = await rooms.ensure(a); await rooms.ensure(b)
    const file = '项目/子目录/hello world.txt', content = '一条鱼\n🐟', bytes = Buffer.byteLength(content)
    assert.deepEqual(rooms.write(a.id, file, content), { path: file, bytes })
    assert.equal(mode(join(path, file)), 0o600)
    assert.equal(mode(dirname(join(path, file))), 0o700)
    assert.deepEqual(rooms.list(a.id), { path: '', entries: [{ name: '项目', type: 'directory' }] })
    assert.deepEqual(rooms.list(a.id, '项目/子目录'), { path: '项目/子目录', entries: [{ name: 'hello world.txt', type: 'file', bytes }] })
    assert.deepEqual(rooms.read(a.id, file), { path: file, bytes, content })
    assert.throws(() => rooms.read(b.id, file), Notice)
    rooms.write(b.id, file, '另一条鱼')
    const restarted = createRooms({ root, ctx })
    restarted.write(a.id, file, '改写')
    assert.equal(restarted.read(a.id, file).content, '改写')
    assert.equal(restarted.read(b.id, file).content, '另一条鱼')
    restarted.write(a.id, 'a/b/c/d/e/x', '')
    for (const invalid of ['', '.', '../out', '/etc/passwd', 'a/../b', 'a//b', 'a/', '.env', '.git/config',
      'a/.x', 'a\0b', 'x\\..\\y', 'C:/x', 'bad\n', 'a/b/c/d/e/f/g', undefined, {}, '长'.repeat(35)]) {
      assert.throws(() => rooms.read(a.id, invalid), Notice)
      assert.throws(() => rooms.write(a.id, invalid, ''), Notice)
    }
    for (const bad of [null, '\ud800', 'n\0', 'x'.repeat(32769), '鱼'.repeat(11000)]) {
      assert.throws(() => rooms.write(a.id, 'bad', bad), Notice)
    }
    for (const name of ['AGENTS.md', 'dir/CLAUDE.md', 'AGENTS.local.md', 'dir/claude.local.md']) {
      assert.throws(() => rooms.write(a.id, name, 'no'), Notice)
    }
    await assert.rejects(rooms.ensure({ id: '../out', name: 'bad' }), Notice)
    assert.throws(() => rooms.destroy('../out'), Notice)
    assert.deepEqual(restarted.destroy(a.id), { preserved: false })
    assert.equal(fs.existsSync(path), false)
    assert.equal(restarted.read(b.id, file).content, '另一条鱼')
  })

  test('links, special and binary files: no traversal, overwrite, blocking read or recursive removal', async t => {
    const { rooms, tmp } = fixture(t), a = fish(), { path } = await rooms.ensure(a)
    const outside = join(tmp, 'kept.txt')
    fs.writeFileSync(outside, 'private', { mode: 0o600 })
    fs.linkSync(outside, join(path, 'hard'))
    fs.symlinkSync(outside, join(path, 'link'))
    fs.symlinkSync(tmp, join(path, 'tree'))
    fs.writeFileSync(join(path, 'bad'), Buffer.from([0xc0, 0xaf]))
    fs.writeFileSync(join(path, 'binary'), Buffer.from('a\0b'))
    fs.writeFileSync(join(path, 'large'), Buffer.alloc(32769))
    const fifo = spawnSync('/usr/bin/mkfifo', [join(path, 'fifo')], { env: {} })
    assert.ifError(fifo.error); assert.equal(fifo.status, 0)
    for (const name of ['hard', 'link', 'tree/kept.txt', 'fifo', 'large', 'binary', 'bad']) {
      assert.throws(() => rooms.read(a.id, name), Notice)
      assert.throws(() => rooms.write(a.id, name, 'no'), Notice)
    }
    assert.throws(() => rooms.list(a.id, 'tree'), Notice)
    assert.deepEqual(rooms.list(a.id).entries.map(it => it.name), ['bad', 'binary'])
    assert.deepEqual(rooms.destroy(a.id), { preserved: true })
    assert.equal(fs.readFileSync(outside, 'utf8'), 'private')
    assert.equal(fs.readdirSync(path).length, 7)
    assert.equal(rooms.identify(path), 'blocked')
    assert.equal((await rooms.ensure(a)).ready, false)
  })

  test('release only removes unchanged owned files; modified, moved and externally linked files remain', async t => {
    const { rooms, tmp } = fixture(t), a = fish(), { path } = await rooms.ensure(a)
    const user = join(path, 'project/user.txt')
    for (const f of ['mine', 'edit', 'swap', 'linked']) rooms.write(a.id, `project/${f}`, f)
    fs.writeFileSync(user, 'external', { mode: 0o600 })
    assert.equal(rooms.read(a.id, 'project/user.txt').content, 'external')
    fs.writeFileSync(join(path, 'project/edit'), 'changed')
    fs.renameSync(join(path, 'project/swap'), join(path, 'project/moved'))
    assert.throws(() => rooms.write(a.id, 'project/swap/replacement', 'no'), Notice)
    fs.writeFileSync(join(path, 'project/swap'), 'swap', { mode: 0o600 })
    fs.linkSync(join(path, 'project/linked'), join(tmp, 'linked'))
    for (const name of ['edit', 'swap', 'linked', 'user.txt']) {
      assert.throws(() => rooms.write(a.id, `project/${name}`, 'no'), Notice)
    }
    assert.equal(await rooms.retire(a.id), true)
    assert.deepEqual(rooms.destroy(a.id), { preserved: true })
    assert.deepEqual(rooms.destroy(a.id), { preserved: true })
    assert.deepEqual(fs.readdirSync(join(path, 'project')).sort(), ['edit', 'linked', 'moved', 'swap', 'user.txt'])
    assert.equal(fs.readFileSync(user, 'utf8'), 'external')
    assert.equal(fs.readFileSync(join(path, 'project/edit'), 'utf8'), 'changed')
    assert.throws(() => rooms.read(a.id, 'project/user.txt'), Notice)
  })

  test('per-fish byte, file and project limits survive restart and refuse oversized listings', async t => {
    const { rooms, root, ctx } = fixture(t), a = fish(), b = fish()
    const { path } = await rooms.ensure(a); await rooms.ensure(b)
    const chunk = 'x'.repeat(32768)
    for (let i = 0; i < 16; ++i) rooms.write(a.id, `f${i}`, chunk)
    const next = createRooms({ root, ctx })
    assert.throws(() => next.write(a.id, 'over', 'x'), Notice)
    next.write(a.id, 'f0', '')
    for (let i = 16; i < 64; ++i) next.write(a.id, `f${i}`, 'x')
    assert.throws(() => next.write(a.id, 'over', 'x'), Notice)
    for (let i = 0; i < 31; ++i) next.write(b.id, `d${i}/x`, 'x')
    assert.throws(() => next.write(b.id, 'extra/folder/x', 'x'), Notice)
    assert.equal(next.list(b.id).entries.length, 31)
    next.write(b.id, 'last/x', 'x')
    assert.throws(() => next.write(b.id, 'over/x', 'x'), Notice)
    for (let i = 0; i < 65; ++i) fs.writeFileSync(join(path, `u${i}`), 'u')
    assert.throws(() => next.list(a.id), Notice)
  })
}

async function integration() {
  const { Context } = await import('@deepseek-ai/cordis')
  const { SESSION_FORMAT_VERSION } = await import('@deepseek-ai/dsh-session')
  const root = '/tmp/family', a = fish(), b = fish(), sessions = []
  privateDir(root)
  let one, two
  async function start(run) {
    const ctx = new Context()
    try {
      for (const [key, config] of [['session-store', {}], ['session-persistence-jsonl', { root: '/tmp/sessions' }],
        ['storage', {}], ['storage-json', { root: '/tmp/storage' }], ['storage-domain', { backend: 'json' }], ['workspace', {}]]) {
        const module = await import('@deepseek-ai/dsh-' + key)
        assert.equal((await ctx.plugin(module.default ?? module, config)).state, 2, key)
      }
      await run(ctx, createRooms({ root, ctx }))
    } finally { await ctx.fiber.dispose() }
  }
  await start(async (ctx, rooms) => {
    one = await rooms.ensure(a); two = await rooms.ensure(b)
    assert.equal(one.ready, true, one.error); assert.equal(two.ready, true, two.error)
    assert.notEqual(one.workspaceId, two.workspaceId)
    assert.equal(ctx.workspaceRegistry.list().length, 2)
    assert.equal((await ctx.sessionPersistence.list()).length, 0) // no implicit session or model request
    for (const view of [one, one, two]) {
      const id = randomUUID()
      const handle = await ctx.sessionPersistence.create({ version: SESSION_FORMAT_VERSION, id, cwd: view.path, createdAt: Date.now(), isSeeded: false })
      try { await handle.flush() } finally { await handle.close() }
      await ctx.workspaceRegistry.get(view.workspaceId).attachSession(id)
      sessions.push(id)
    }
    await assert.rejects(ctx.workspaceRegistry.get(two.workspaceId).attachSession(sessions[0]))
    a.name = '新名字'
    one = await rooms.ensure(a)
    assert.equal(one.title, '小鱼 · 新名字')
    assert.deepEqual(ctx.workspaceRegistry.get(one.workspaceId).sessionIds, [sessions[1], sessions[0]])
    rooms.write(a.id, 'a.txt', 'A'); rooms.write(b.id, 'b.txt', 'B')
  })
  await start(async (ctx, rooms) => {
    assert.deepEqual(rooms.info(a), one)
    assert.deepEqual(await rooms.ensure(b), two)
    assert.deepEqual(ctx.workspaceRegistry.get(one.workspaceId).sessionIds, [sessions[1], sessions[0]])
    assert.deepEqual(ctx.workspaceRegistry.get(two.workspaceId).sessionIds, [sessions[2]])
    assert.equal(await rooms.retire(a.id), true)
    assert.equal(ctx.workspaceRegistry.get(one.workspaceId), undefined)
    assert.equal(rooms.read(a.id, 'a.txt').content, 'A')
    assert.deepEqual(rooms.destroy(a.id), { preserved: false })
    assert.equal(rooms.identify(one.path), 'blocked')
    fs.renameSync(root, '/tmp/archive')
    assert.equal(await rooms.prune([]), true)
    assert.equal(fs.existsSync(root), false)
    assert.equal(fs.readFileSync(`/tmp/archive/workspaces/${b.id}/b.txt`, 'utf8'), 'B')
  })
  await start(async (ctx, rooms) => {
    assert.deepEqual(ctx.workspaceRegistry.list(), [])
    assert.deepEqual((await ctx.sessionPersistence.list()).map(s => s.header.id).sort(), sessions.sort())
    assert.equal(rooms.identify(two.path), 'blocked')
  })
}
