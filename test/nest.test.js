import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import test from 'node:test'
import { createNest } from '../lib/nest.js'

async function fixture(t) {
  const tmp = await fs.mkdtemp('/tmp/dsh-mother-nest-')
  const original = await fs.lstat(tmp)
  async function verify() {
    assert.match(tmp, /^\/tmp\/dsh-mother-nest-[a-zA-Z0-9]{6}$/)
    assert.equal(await fs.realpath(tmp), tmp)
    const current = await fs.lstat(tmp)
    assert.ok(current.isDirectory() && current.uid === process.getuid())
    assert.equal(current.dev, original.dev)
    assert.equal(current.ino, original.ino)
  }
  await verify()
  t.after(async () => {
    await verify()
    await fs.rm(tmp, { recursive: true })
  })
  const root = `${tmp}/nursery`
  return { tmp, root, nest: createNest(root), a: randomUUID(), b: randomUUID() }
}

test('real bubblewrap: no inherited secrets, external interface, bind, host file or child permission', async t => {
  const { nest, root } = await fixture(t)
  const old = process.env.NODE_OPTIONS
  process.env.NODE_OPTIONS = '--require=/do-not-inherit/secret.cjs'
  try {
    const report = await nest.probe()
    assert.deepEqual(report, {
      backend: 'bubblewrap', interfaces: ['lo'], env: ['PWD'],
      network: 'denied', hostFiles: 'denied', childProcess: 'denied',
    })
    assert.deepEqual(await fs.readdir(root), []) // actual mount test leaves no scratch data
  } finally {
    if (old === undefined) delete process.env.NODE_OPTIONS
    else process.env.NODE_OPTIONS = old
  }
})

test('two private timelines, idempotent birth, atomic save, restart and exact destruction', async t => {
  const { nest, root, tmp, a, b } = await fixture(t)
  const input = { memories: [`$(touch ${tmp}/unexpected); \n \"👋`, '鱼'], sequence: [1, 2] }
  const other = { memories: ['not shared'] }
  assert.deepEqual(await Promise.all([nest.open(a, input), nest.open(b, other)]), [input, other])
  assert.deepEqual(await nest.open(a, { replacement: true }), input)
  const before = await fs.stat(`${root}/${a}/timeline.json`)
  assert.equal(before.mode & 0o777, 0o600)
  assert.equal((await fs.stat(`${root}/${a}`)).mode & 0o777, 0o700)
  input.memories.push('new')
  await nest.save(a, input)
  assert.notEqual((await fs.stat(`${root}/${a}/timeline.json`)).ino, before.ino)
  assert.deepEqual(await fs.readdir(`${root}/${a}`), ['timeline.json'])
  const restarted = createNest(root)
  assert.deepEqual(await restarted.load(a), input)
  assert.deepEqual(await restarted.load(b), other)
  await restarted.destroy(a)
  await restarted.destroy(a)
  await assert.rejects(restarted.load(a))
  await assert.rejects(restarted.save(a, other))
  assert.deepEqual(await restarted.load(b), other)
  await restarted.destroy(b)
  assert.deepEqual(await fs.readdir(root), [])
  assert.deepEqual(await fs.readdir(tmp), ['nursery'])
})

test('JSON limit is UTF-8 bytes, not characters; rejected save cannot erase a timeline', async t => {
  const { nest, a, b } = await fixture(t)
  const limit = 2 * 1024 * 1024
  const maximum = 'x'.repeat(limit - 2)
  const oversized = '鱼'.repeat(Math.ceil(limit / 3))
  assert.equal(await nest.open(a, maximum), maximum)
  await assert.rejects(nest.save(a, oversized), /2 MiB/)
  await assert.rejects(nest.save(a, undefined), /JSON/)
  await assert.rejects(nest.open(b, oversized), /2 MiB/)
  assert.equal(await nest.load(a), maximum)
  await nest.save(a, null)
  assert.equal(await nest.load(a), null)
  assert.equal(await nest.open(b, false), false)
})

test('reject path-like IDs, unowned directories, symlink roots and nonprivate parents', async t => {
  const { nest, tmp, root, a } = await fixture(t)
  for (const bad of ['..', '../outside', `${a}/..`, `${a}\n`, `${a};id`, `A${a.slice(1)}`, null, [a]]) {
    await assert.rejects(nest.open(bad, 1), /UUID/)
    await assert.rejects(nest.destroy(bad), /UUID/)
  }
  assert.throws(() => createNest('relative'))
  assert.throws(() => createNest(`${tmp}/../nursery`))
  await fs.mkdir(root, { mode: 0o700 })
  await fs.mkdir(`${root}/${a}`, { mode: 0o700 })
  await assert.rejects(nest.open(a, 1))
  await assert.rejects(nest.destroy(a))
  assert.deepEqual(await fs.readdir(`${root}/${a}`), [])
  await fs.symlink(root, `${tmp}/alias`)
  await assert.rejects(createNest(`${tmp}/alias`).open(randomUUID(), 1))
  await assert.rejects(createNest(`${tmp}/alias/nursery`).open(randomUUID(), 1))
  await fs.chmod(root, 0o755)
  await assert.rejects(createNest(`${root}/nested`).open(randomUUID(), 1))
})

test('neither a symlink nor a swapped real directory authorizes access to the other fish', async t => {
  const { nest, root, a, b } = await fixture(t)
  await nest.open(a, 'a')
  await nest.open(b, 'b')
  await fs.rename(`${root}/${a}`, `${root}/original`)
  await fs.symlink(`${root}/${b}`, `${root}/${a}`)
  await assert.rejects(nest.load(a))
  await assert.rejects(nest.destroy(a))
  assert.equal(await nest.load(b), 'b')
  await fs.rename(`${root}/${a}`, `${root}/alias`)
  await fs.rename(`${root}/${b}`, `${root}/${a}`)
  await assert.rejects(nest.save(a, 'overwritten'))
  await assert.rejects(nest.destroy(a))
  await fs.rename(`${root}/${a}`, `${root}/${b}`)
  assert.equal(await nest.load(b), 'b')
})

test('no traversal or recursive delete through symlinks, hard links, foreign records or unrelated files', async t => {
  const { nest, root, tmp, a, b } = await fixture(t)
  await nest.open(a, 'a')
  await nest.open(b, 'b')
  const state = `${root}/${a}/timeline.json`
  const other = `${root}/${b}/timeline.json`
  await fs.rename(state, `${tmp}/original`)
  await fs.symlink(other, state)
  await assert.rejects(nest.load(a))
  await assert.rejects(nest.save(a, 'overwrite'))
  await assert.rejects(nest.destroy(a))
  await fs.rename(state, `${tmp}/alias`)
  await fs.link(`${tmp}/original`, state)
  await assert.rejects(nest.load(a))
  await assert.rejects(nest.destroy(a))
  await fs.rename(state, `${tmp}/hardlink`)
  await fs.copyFile(other, state)
  await assert.rejects(nest.load(a))
  await assert.rejects(nest.destroy(a))
  await fs.writeFile(state, await fs.readFile(`${tmp}/original`))
  await fs.symlink(other, `${root}/${a}/timeline.next`)
  await assert.rejects(nest.save(a, 'overwrite'))
  await assert.rejects(nest.destroy(a))
  await fs.rename(`${root}/${a}/timeline.next`, `${tmp}/next`)
  await fs.writeFile(`${root}/${a}/keep`, 'unrelated')
  await assert.rejects(nest.destroy(a))
  assert.equal(await fs.readFile(`${root}/${a}/keep`, 'utf8'), 'unrelated')
  assert.equal(await fs.readFile(state, 'utf8'), await fs.readFile(`${tmp}/original`, 'utf8'))
  assert.equal(await nest.load(b), 'b')
})

test('unavailable sandbox never falls back to host reads, writes or deletion', async t => {
  const { nest, a, b } = await fixture(t)
  await nest.open(a, 'intact')
  const realSpawn = childProcess.spawn
  const broken = t.mock.method(childProcess, 'spawn', (file, args, options) => {
    assert.equal(file, '/usr/bin/bwrap')
    assert.equal(options.shell, false)
    assert.deepEqual(options.env, {})
    assert.ok(!args.includes('/usr') && !args.includes('/proc') && !args.includes('/bin/sh'))
    return realSpawn(file, ['--unknown-test-flag'], options)
  })
  syncBuiltinESMExports()
  try {
    await assert.rejects(nest.probe(), /isolation unavailable/)
    await assert.rejects(nest.open(b, 'not stored'), /isolation unavailable/)
    await assert.rejects(nest.load(a), /isolation unavailable/)
    await assert.rejects(nest.save(a, 'overwritten'), /isolation unavailable/)
    await assert.rejects(nest.destroy(a), /isolation unavailable/)
  } finally {
    broken.mock.restore()
    syncBuiltinESMExports()
  }
  assert.equal(await nest.load(a), 'intact')
  assert.equal(await nest.open(b, 'retried'), 'retried')
})

test('restart recovers a staged birth and retries either side of the final rmdir', async t => {
  const { nest, root, tmp, a, b } = await fixture(t)
  await nest.open(a, { saved: 1 })
  await nest.open(b, { saved: 2 })
  const state = `${root}/${a}/timeline.json`
  const next = `${root}/${a}/timeline.next`
  await fs.rename(state, next)
  assert.deepEqual(await createNest(root).open(a, 'replacement'), { saved: 1 })
  await fs.copyFile(state, next)
  await nest.save(a, 'committed')
  assert.deepEqual(await fs.readdir(`${root}/${a}`), ['timeline.json'])
  assert.equal(await nest.load(a), 'committed')
  await fs.rename(state, `${tmp}/saved`)
  await createNest(root).destroy(a)
  await fs.rename(`${root}/${b}/timeline.json`, `${tmp}/other`)
  const empty = `${root}/${b}`
  assert.equal(await fs.realpath(empty), empty)
  await fs.rmdir(empty)
  await createNest(root).destroy(b)
  assert.deepEqual(await fs.readdir(root), [])
})

test('missing, linked or forged ownership receipts never grant authority', async t => {
  const { nest, root, tmp, a, b } = await fixture(t)
  await nest.open(a, 'original')
  await nest.open(b, 'other')
  const receipt = `${root}/.${a}.owner`
  await fs.rename(receipt, `${tmp}/receipt`)
  await assert.rejects(nest.destroy(a))
  await fs.symlink(`${root}/.${b}.owner`, receipt)
  await assert.rejects(nest.destroy(a))
  await assert.rejects(nest.open(a, 'replacement'))
  await fs.rename(receipt, `${tmp}/symlink`)
  await fs.writeFile(receipt, `dsh-mother:v1:${a}:1:1`, { flag: 'wx', mode: 0o600 })
  await assert.rejects(nest.destroy(a))
  await assert.rejects(nest.save(a, 'replacement'))
  await fs.rename(receipt, `${tmp}/forged`)
  await fs.rename(`${tmp}/receipt`, receipt)
  assert.equal(await nest.load(a), 'original')
  assert.equal(await nest.load(b), 'other')
})
