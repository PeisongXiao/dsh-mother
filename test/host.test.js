// Linux, opt in: DSH_MOTHER_HOST_TEST=1 node --test test/host.test.js
// The profile directory, HTTP transport, model, clock and randomness are
// fixtures. Never fall back to testing on the host if isolation fails.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readlinkSync, realpathSync, statfsSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { test } from 'node:test'

const entry = '/subject/test/host.test.js'
const ns = type => readlinkSync(`/proc/self/ns/${type}`)
const endpoint = '/dsh-mother/v1'

if (import.meta.filename !== entry) {
  test('offline DSH host: owner turns, scoped hints, conflict, birth, model routing and disposal', {
    skip: process.env.DSH_MOTHER_HOST_TEST !== '1' && 'opt in with DSH_MOTHER_HOST_TEST=1',
  }, () => {
    assert.equal(process.platform, 'linux')
    const { DSH_INSTALL_DIR } = process.env
    assert.ok(DSH_INSTALL_DIR && isAbsolute(DSH_INSTALL_DIR), 'need DSH_INSTALL_DIR')
    const sdk = realpathSync(resolve(DSH_INSTALL_DIR, '../..'))
    assert.ok(sdk.endsWith('/node_modules'))
    assert.equal(realpathSync(DSH_INSTALL_DIR), join(sdk, '@deepseek-ai/dsh'))
    const mounts = ['package.json', 'index.js', 'lib', 'test/host.test.js'].flatMap(name => {
      const path = resolve(import.meta.dirname, '..', name)
      assert.equal(realpathSync(path), path, `unexpected symlink: ${path}`)
      return ['--ro-bind', path, `/subject/${name}`]
    })
    const child = spawnSync('/usr/bin/bwrap', [
      '--unshare-all', '--unshare-user', '--new-session', '--die-with-parent', '--clearenv', '--cap-drop', 'ALL',
      '--ro-bind', '/usr/lib', '/usr/lib', '--symlink', 'usr/lib', '/lib', '--symlink', 'usr/lib', '/lib64',
      '--ro-bind', '/usr/bin/node', '/usr/bin/node', '--ro-bind', '/usr/bin/bwrap', '/usr/bin/bwrap',
      '--ro-bind', sdk, '/node_modules', ...mounts, '--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp',
      '--dir', '/tmp/home', '--dir', '/tmp/profile', '--dir', '/tmp/work', '--dir', '/tmp/other',
      '--setenv', 'HOME', '/tmp/home', '--setenv', 'TZ', 'UTC', '--chdir', '/tmp/work', '--remount-ro', '/',
      '--', '/usr/bin/node', entry, ns('mnt'), ns('net'),
    ], { cwd: '/tmp', env: {}, encoding: 'utf8', timeout: 30_000 })
    assert.ifError(child.error)
    assert.equal(child.status, 0, child.stderr + child.stdout)
    assert.match(child.stdout, /host checks passed/)
  })
} else {
  assert.equal(process.cwd(), '/tmp/work')
  assert.equal(statfsSync('/tmp').type, 0x01021994) // TMPFS_MAGIC
  for (const [index, type] of ['mnt', 'net'].entries()) {
    const outside = process.argv[index + 2]
    assert.ok(outside?.startsWith(`${type}:[`))
    assert.notEqual(ns(type), outside)
  }
  const { Context } = await import('@deepseek-ai/cordis')
  const ctx = new Context().extend({ baseUrl: import.meta.url })
  try { await exercise(ctx) } finally { await ctx.fiber.dispose() }
  console.log('host checks passed')
}

async function exercise(ctx) {
  const { LlmAdapter, createUserMessage } = await import('@deepseek-ai/dsh-llm')
  const { extractTextContent } = await import('@deepseek-ai/dsh-llm/message')
  const mother = await import('../index.js')
  const { default: Loader } = await import('@deepseek-ai/cordis-plugin-loader')
  assert.equal((await ctx.plugin(Loader, { baseUrl: import.meta.url })).state, 2)
  const settings = { 'storage-json': { root: '/tmp/storage' }, 'storage-domain': { backend: 'json' },
    'agent-preset-registry': { default: 'ordinary' }, 'session-persistence-jsonl': { root: '/tmp/sessions' } }
  for (const key of ['session-data-persisted', 'session-store', 'session-persistence-jsonl', 'storage', 'storage-json',
    'storage-domain', 'workspace', 'session-projection', 'fs-local', 'working-directory', 'system-prompt', 'tools',
    'tool-registry-native', 'llm', 'agent', 'agent-loop', 'agent-preset-registry']) {
    const pkg = await import('@deepseek-ai/dsh-' + key)
    const config = key === 'system-prompt' ? { includeHarnessIdentity: false, includeRuntimeContext: false } : settings[key] ?? {}
    assert.equal((await ctx.plugin(pkg.default ?? pkg, config)).state, 2, `${key} not ACTIVE`)
  }

  const profile = '/tmp/profile'
  ctx.provide('profileContext', { dir: profile })
  const routes = new Map()
  ctx.provide('webServer', { register(route) {
    assert.equal(route.kind, 'exact')
    assert.equal(route.auth, 'required')
    assert.ok(!routes.has(route.path))
    routes.set(route.path, route)
    return () => routes.delete(route.path)
  } })
  const owner = { kind: 'owner' }, guest = { kind: 'guest' }
  const sessionId = 'host-fixture'
  async function post(input = { action: 'view' }, { principal = owner, id = sessionId, site = 'same-origin',
    expectedStatus = principal === owner ? 200 : 403, ok = expectedStatus === 200 } = {}) {
    const req = Readable.from([Buffer.from(JSON.stringify({ sessionId: id, input }))])
    req.method = 'POST'; req.url = endpoint
    req.headers = { 'x-dsh-mother': '1', 'content-type': 'application/json' }
    if (site !== null) req.headers['sec-fetch-site'] = site
    let status, body
    await routes.get(endpoint).handler(req, {
      writeHead(code) { status = code }, end(data) { body = JSON.parse(data) },
    }, { principal })
    assert.equal(status, expectedStatus, body?.error)
    assert.equal(body.ok, ok, body.error)
    return body
  }

  const hour = 3_600_000, calls = [], lists = []
  let now = Date.UTC(2026, 0, 1), duration = 0
  const route = { provider: 'offline', model: 'in-memory' }
  ctx.llm.registerAdapter([route.provider, 'alternate', 'empty', 'failing', 'sk-test'], new class extends LlmAdapter {
    providerInfo(id) { return { id, name: id === 'offline' ? '离线供应商' : id } }
    async listModels(provider) {
      lists.push(provider)
      if (provider === 'empty') return []
      if (provider === 'failing') throw new Error('fixture-internal-error')
      return [
        { provider, id: 'in-memory', name: '离线一号', description: 'fixture-hidden-metadata' },
        { provider, id: 'vendor/demo-v2:fast', name: 'https://example.invalid/' },
        { provider, id: 'sk-test', name: 'hidden' }, { provider, id: 'x'.repeat(129), name: 'hidden' },
      ]
    }
    async *stream(options) {
      options.signal?.throwIfAborted()
      calls.push(options)
      const text = options.system ? '家庭回复' : '正常回复'
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text }
      now += duration
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      yield { type: 'usage', usage: { inputTokens: 3, outputTokens: 2 } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }())

  // Observe the real loop; no synthetic emissions or direct family claims.
  let sections, claimed, events, frames
  ctx.on('system-prompt/assemble', async (_initial, _context, next) => {
    const result = await next()
    sections = result.sections
    return result
  })
  ctx.on('agent/inbox/claimed', ({ message }) => { claimed?.push(message.id) })
  ctx.on('session/event', (_session, event) => { events?.push(event) })
  ctx.on('agent/assistant-stream', ({ frame }) => { frames?.push(frame) })
  const create = (sessionId, cwd) => ctx.agents.create({ sessionId, meta: { cwd }, agentOptions: { ...route, maxTokens: 256 } })
  const main = await create(sessionId, '/tmp/work')
  const other = await create('unrelated', '/tmp/other')
  assert.deepEqual(main.agent.model.current(), route)
  let rpc = 0
  const personal = () => ({ kind: 'user', rpcId: `rpc-${++rpc}` })
  async function turn(source = personal(), { handle = main, blocked = false } = {}) {
    sections = undefined; claimed = []; events = []; frames = []
    const before = calls.length
    const batch = [source].flat().map(source => createUserMessage({ source, content: [{ type: 'text', text: '主会话独有内容' }] }))
    const ids = batch.map(m => m.id)
    const unblock = blocked && ctx.on('agent/pre-step', async () => ({ kind: 'reject' }))
    try {
      // A queued next-step injection and the waking follow-up are claimed together, in order.
      for (const message of batch.slice(0, -1)) handle.agent.inject(message)
      handle.agent.followup(batch.at(-1))
      await handle.agent.whenIdle()
    } finally { if (blocked) unblock() }
    assert.deepEqual(claimed, ids)
    const reason = events.find(e => e.type === 'turn/end')?.data.reason
    if (blocked) {
      assert.equal(reason?.kind, 'blocked', JSON.stringify(reason))
      assert.ok(!events.some(e => e.type === 'user/message' || e.type === 'step/start'))
      assert.equal(calls.length, before)
      return
    }
    assert.equal(reason?.kind, 'completed', JSON.stringify(reason))
    assert.deepEqual(events.filter(e => e.type === 'user/message' && e.data.source.kind !== 'runtime-context').map(e => e.data.id), ids)
    assert.equal(extractTextContent(events.find(e => e.type === 'assistant/message').data.message.content), '正常回复')
    assert.equal(frames[0].type, 'start')
    assert.ok(frames.some(f => f.chunk?.type === 'text-delta' && f.chunk.text === '正常回复'))
    assert.equal(frames.at(-1).outcome.kind, 'committed')
    assert.equal(calls.length, before + 1)
    return sections.find(s => s.name === 'dsh-mother.family')
  }
  // DSH appends replacement/retirement notices; it does not erase past turns.
  const latestSystem = () => extractTextContent(calls.at(-1).messages.findLast(m => m.role === 'system').content)

  // Exercise the production entry point too, before substituting a clock.
  const original = await ctx.plugin(mother)
  assert.equal(original.state, 2)
  assert.equal((await post()).view.enabled, false)
  await original.dispose()
  assert.equal(routes.size, 0)
  let family
  const plugin = await ctx.plugin({ inject: mother.inject, apply(scope) {
    family = mother.registerHost(scope, { root: join(profile, 'dsh-mother'), now: () => now, random: () => 0 })
    return family.started
  } })
  assert.equal(plugin.state, 2)
  const expected = { workspace: '/tmp/work', ...route, homeRevision: (await post()).view.homeRevision }
  const enable = { action: 'enable', mode: 'fast', auto: false, expected }
  const catalog = { action: 'catalog' }, models = { ...catalog, provider: route.provider }
  const beforePicker = await post()
  assert.equal(beforePicker.view.settings.chatPermissions, false)
  await post(catalog, { principal: guest })
  await post(models, { site: 'cross-site', expectedStatus: 403 })
  await post(models, { id: 'missing', expectedStatus: 404 })
  for (const provider of ['not-registered', 'sk-test', null, {}, '']) await post({ ...catalog, provider }, { ok: false })
  assert.deepEqual(await post(catalog), { ok: true, items: [
    { id: route.provider, name: '离线供应商' }, { id: 'alternate', name: 'alternate' },
    { id: 'empty', name: 'empty' }, { id: 'failing', name: 'failing' },
  ] })
  assert.deepEqual(lists, [], 'opening providers never asks for all model catalogs')
  assert.deepEqual(await post(models), { ok: true, items: [
    { id: route.model, name: '离线一号' }, { id: 'vendor/demo-v2:fast', name: 'vendor/demo-v2:fast' },
  ] })
  assert.deepEqual(await post({ ...catalog, provider: 'empty' }), { ok: true, items: [] })
  const error = await post({ ...catalog, provider: 'failing' }, { expectedStatus: 503 })
  assert.doesNotMatch(JSON.stringify(error), /fixture-internal-error/)
  assert.deepEqual(lists, ['offline', 'empty', 'failing'])
  assert.equal(calls.length, 0, 'catalog browsing must not generate replies')
  assert.deepEqual(await post(), beforePicker, 'no binding, saves or model switches on browse')
  await post(enable, { principal: guest })
  assert.equal((await post()).view.bound, false)
  for (const field of Object.keys(expected)) {
    const stale = { ...expected, [field]: `${expected[field]}-stale` }
    const rejected = await post({ ...enable, expected: stale }, { ok: false })
    assert.ok(rejected.error, `stale ${field}`)
    assert.equal((await post()).view.bound, false)
  }
  const reviewed = { ...enable, auto: true, rounds: 8, tokens: 240_000, timezone: 'Asia/Shanghai' }
  for (const bad of [{ rounds: 0 }, { tokens: 5_000_001 }, { tokens: 1.5 }, { timezone: 'not-a-zone' }, { chatPermissions: true }]) {
    await post({ ...reviewed, ...bad }, { ok: false })
    assert.deepEqual(await post(), beforePicker, 'invalid setup must not bind or save a partial configuration')
  }
  const started = await post(reviewed)
  assert.deepEqual(started.view.settings, { ...beforePicker.view.settings, mode: 'fast', auto: true,
    rounds: 8, tokens: 240_000, timezone: 'Asia/Shanghai' })
  assert.equal(calls.length, 0, 'setting the limits does not generate a conversation')
  const suspended = await post({ action: 'settings', patch: { enabled: false } })
  assert.deepEqual(suspended.view.settings, started.view.settings)
  const { view } = await post(enable)
  assert.deepEqual(view.settings, { ...started.view.settings, auto: false }, 'hidden limits survive a manual-only resume')
  assert.equal(view.enabled, true)
  assert.deepEqual(view.children, [])
  assert.equal((await post(undefined, { id: 'unrelated' })).view.available, false)
  const listCount = lists.length
  await post(models, { id: 'unrelated', expectedStatus: 403 })
  assert.equal(lists.length, listCount)
  const custom = { provider: 'alternate', model: route.model }
  assert.match(view.settingsRevision, /^[0-9a-f]{64}$/)
  const picked = await post({ action: 'settings', patch: custom, settingsRevision: view.settingsRevision })
  assert.equal(picked.view.settings.provider, 'alternate')
  assert.deepEqual(picked.view.route, route, 'the snapshot must survive a family override')
  assert.deepEqual(main.agent.model.current(), route, 'family route does not change the conversation model')
  const current = picked.view.settingsRevision
  assert.notEqual(current, view.settingsRevision)
  for (const patch of [{ auto: true }, { enabled: false, auto: true }]) {
    await post({ action: 'settings', patch }, { expectedStatus: 409 })
  }
  const conflict = await post({ action: 'settings', patch: { auto: true }, settingsRevision: view.settingsRevision }, { ok: false })
  assert.match(conflict.error, /设置已变化/)
  assert.equal(conflict.stale, true)
  const afterConflict = (await post()).view
  assert.equal(afterConflict.settingsRevision, current)
  assert.equal(afterConflict.settings.auto, false, 'a stale pane cannot enable automatic spending on the new model')
  const reset = await post({ action: 'settings', patch: { provider: '', model: '' }, settingsRevision: current })
  assert.deepEqual(reset.view.settings, view.settings)
  assert.deepEqual(reset.view.route, route)
  assert.equal(reset.view.settingsRevision, view.settingsRevision)
  const visitor = { kind: 'user', rpcId: 'guest', principal: guest }, scheduled = { kind: 'schedule' }
  async function mixedTurns(withPriorHint) {
    for (const external of [visitor, scheduled]) {
      for (const ownerFirst of [false, true]) {
        if (withPriorHint) assert.match((await turn()).text, /孕早期/)
        const batch = ownerFirst ? [personal(), external] : [external, personal()]
        assert.equal((await turn(batch)).text, '', `mixed ${external.kind}, ownerFirst=${ownerFirst}`)
        if (withPriorHint) assert.match(latestSystem(), /dsh-mother\.family no longer apply/)
      }
    }
  }
  assert.equal((await turn(visitor)).text, '')
  assert.equal((await turn(scheduled)).text, '')
  assert.equal((await turn(undefined, { handle: other })).text, '')
  await turn(personal(), { blocked: true }) // claimed but never admitted: no conception
  now += 3 * hour
  assert.equal((await post()).view.cycle.pregnant, false)
  await mixedTurns(false)
  now += 3 * hour
  assert.equal((await post()).view.cycle.pregnant, false, 'mixed batches must not trigger conception')

  const start = now
  assert.match((await turn()).text, /肥鱼妈妈/)
  now = start + 3 * hour - 1
  assert.doesNotMatch((await turn()).text, /孕早期|有了宝宝/)
  const hidden = (await post()).view.cycle
  assert.equal(hidden.pregnant, false)
  assert.ok(!('dueAt' in hidden) && !('traits' in hidden))
  assert.doesNotMatch(latestSystem(), /孕早期|有了宝宝/)
  const open = { action: 'debug', op: 'open' }
  await post(open, { principal: guest })
  await post(open, { site: 'cross-site', expectedStatus: 403 })
  await post(open, { id: 'unrelated', ok: false })
  const checkpoint = calls.length
  const lease = (debug, op, extras = {}) => ({ action: 'debug', op, target: debug.target,
    revision: debug.revision, token: debug.token, ...extras })
  const box = await post(open)
  assert.equal(box.debug.status, 'hidden')
  assert.equal(box.debug.last.chance, 1); assert.equal(box.debug.last.roll, null, 'six hours: guaranteed, no draw')
  assert.deepEqual(box.view.cycle, hidden)
  assert.doesNotMatch(JSON.stringify(box.view), /riskRoll|hidden|dueAt|隐孕/)
  const trial = await post(lease(box.debug, 'step', { step: 'birth' }))
  assert.equal(trial.debug.count, 1); assert.deepEqual(trial.view, box.view)
  const exited = await post(lease(trial.debug, 'close'))
  assert.deepEqual(exited, { ok: true, view: box.view })
  assert.equal(calls.length, checkpoint)
  now++
  assert.equal((await post()).view.cycle.pregnant, true)
  duration = 11 * 60_000 // committed time between first delta and assistant/message
  assert.match((await turn()).text, /孕早期/)
  assert.match(latestSystem(), /孕早期/)
  duration = 0
  assert.equal((await post()).view.cycle.fatigue, '疲劳')

  const legacy = { name: 'fatfish-endocrine', order: 900, text: '旧插件周期' }
  const endocrine = await ctx.plugin({ inject: ['systemPrompt'], apply(scope) {
    scope.provide('fatfishEndocrine', { version: 1 })
    scope.systemPrompt.section(legacy)
  } })
  assert.equal(endocrine.state, 2)
  assert.equal(ctx.get('fatfishEndocrine').version, 1)
  assert.equal((await turn()).text, '')
  assert.deepEqual(sections.find(s => s.name === legacy.name), legacy)
  assert.match(latestSystem(), /旧插件周期/)
  assert.match(latestSystem(), /dsh-mother\.family no longer apply/)
  assert.match((await post()).view.error, /内分泌/)
  await endocrine.dispose()
  assert.equal(ctx.get('fatfishEndocrine'), undefined)
  assert.match((await turn()).text, /孕早期/)
  assert.ok(!sections.some(s => s.name === legacy.name && !s.retire))
  assert.equal((await turn(scheduled)).text, '')
  assert.match(latestSystem(), /dsh-mother\.family no longer apply/)
  await mixedTurns(true)

  now = start + 24 * hour
  await family.tick()
  const { children } = (await post()).view
  assert.equal(children.length, 1)
  const { history } = await post({ action: 'chat', id: children[0].id, channel: 'user', text: '孩子你好' })
  assert.equal(history.at(-1).text, '家庭回复')
  const { provider, model, system, messages, tools } = calls.at(-1)
  assert.deepEqual({ provider, model }, route)
  assert.match(system, /小肥鱼/)
  assert.deepEqual(tools, [])
  assert.equal(messages.length, 1)
  assert.equal(messages[0].role, 'user')
  assert.equal(messages[0].content[0].type, 'text')
  assert.equal(JSON.parse(messages[0].content[0].text).task, '孩子你好')
  assert.doesNotMatch(JSON.stringify({ system, messages }), /主会话独有内容/)

  // The switch is an owner web setting, never an implicit part of enable.
  // Even a legitimate child session with the correct family revision cannot set it.
  const beforePermissions = (await post()).view, callCount = calls.length
  assert.equal(beforePermissions.settings.chatPermissions, false)
  const optIn = { action: 'settings', settingsRevision: beforePermissions.settingsRevision, patch: { chatPermissions: true } }
  await post(optIn, { principal: guest })
  await post(optIn, { id: 'unrelated', ok: false })
  for (const site of ['cross-site', 'same-site', 'none', null]) await post(optIn, { site, expectedStatus: 403 })
  await post({ action: 'settings', patch: optIn.patch }, { expectedStatus: 409 })
  for (const chatPermissions of ['true', 1, null]) await post({ ...optIn, patch: { chatPermissions } }, { ok: false })
  await post({ ...optIn, patch: { ...optIn.patch, enabled: false } }, { ok: false })
  const child = await ctx.agents.create({ sessionId: 'child-fixture', agentOptions: { ...route, maxTokens: 256 },
    meta: { cwd: children[0].room.path, agentPreset: 'family-fish' },
    setup: async scope => { await ctx.agentPresets.mount(scope, 'family-fish') },
  })
  try {
    const id = child.agent.id
    assert.equal((await post(undefined, { id })).view.childRoom.wrongPreset, false)
    await post(optIn, { id, expectedStatus: 403 })
  } finally { await child.dispose() }
  assert.deepEqual((await post()).view, beforePermissions)
  const optedIn = (await post(optIn)).view
  assert.deepEqual(optedIn.settings, { ...beforePermissions.settings, chatPermissions: true })
  assert.notEqual(optedIn.settingsRevision, optIn.settingsRevision)
  assert.notEqual(optedIn.children[0].mountsRevision, beforePermissions.children[0].mountsRevision)
  assert.equal((await post()).view.settings.chatPermissions, true)
  const optOut = { action: 'settings', settingsRevision: optedIn.settingsRevision, patch: { chatPermissions: false } }
  const optedOut = (await post(optOut)).view
  assert.deepEqual(optedOut.settings, beforePermissions.settings)
  assert.notEqual(optedOut.children[0].mountsRevision, beforePermissions.children[0].mountsRevision)
  assert.equal((await post(optIn, { ok: false })).stale, true, 'a stale tab cannot re-enable after opt-out')
  assert.equal((await post()).view.settings.chatPermissions, false)
  assert.equal(calls.length, callCount, 'changing permissions never calls the model')

  assert.match((await turn()).text, /已出生/)
  const paused = await post({ action: 'settings', patch: { enabled: false } })
  assert.deepEqual(paused.view.route, route)
  assert.deepEqual({ workspace: paused.view.workspace, ...paused.view.route, homeRevision: paused.view.homeRevision }, expected)
  assert.equal((await turn()).text, '')
  assert.match(latestSystem(), /dsh-mother\.family no longer apply/)
  const resumed = await post({ ...reviewed, rounds: 5, tokens: 120_000, timezone: 'UTC' })
  assert.deepEqual(resumed.view.settings, { ...view.settings, auto: true, rounds: 5, tokens: 120_000, timezone: 'UTC' })
  assert.deepEqual(resumed.view.children.map(c => [c.budget.rounds, c.budget.tokens]), [[5, 120_000]])
  assert.match((await turn()).text, /已出生/)
  await plugin.dispose()
  assert.equal(routes.size, 0)
  assert.equal((await turn()).retire, true)
  assert.match(latestSystem(), /dsh-mother\.family no longer apply/)

  // The real entry point must reopen precisely the same tmpfs profile root.
  const reopened = await ctx.plugin(mother)
  assert.equal(reopened.state, 2)
  const reloaded = (await post()).view
  assert.equal(reloaded.enabled, true)
  assert.deepEqual(reloaded.settings, resumed.view.settings)
  // Initial hydration is asynchronous. Sleep waits for any outstanding load.
  const restored = await post({ action: 'sleep', id: children[0].id })
  assert.deepEqual(restored.view.children.map(c => [c.id, c.sleeping]), [[children[0].id, true]])
  assert.deepEqual((await post({ action: 'history', id: children[0].id, channel: 'user' })).history, history)
  const beforeArchive = calls.length
  const pausedAgain = await post({ action: 'settings', patch: { enabled: false } })
  const oldEnable = { ...enable, expected: { ...expected, homeRevision: pausedAgain.view.homeRevision } }
  const archive = { action: 'backupLocation' }
  await post(archive, { principal: guest }); await post(archive, { id: 'unrelated', ok: false })
  assert.equal((await post(archive)).path, null)
  const live = await post(lease((await post(open)).debug, 'live'))
  const confirm = await post(lease(live.debug, 'prepareReset'))
  const { phrase, ticket, path } = confirm.resetPlan
  const wipe = lease(confirm.debug, 'resetHome', { phrase, ticket })
  await post(wipe, { principal: guest }); await post(wipe, { site: 'same-site', expectedStatus: 403 })
  await post(wipe, { id: 'unrelated', ok: false })
  const fresh = await post(wipe)
  assert.equal(fresh.view.bound, false); assert.equal(fresh.view.enabled, false)
  assert.deepEqual(fresh.view.route, route)
  assert.deepEqual(fresh.backup, { path, synced: true }); assert.match(path, /^\/tmp\/profile\/dsh-mother-backups\//)
  assert.equal((await post(archive)).path, path)
  await post(oldEnable, { ok: false }); await post(wipe, { ok: false })
  assert.equal(calls.length, beforeArchive, 'archiving and debugging never call the model')
  assert.doesNotMatch(JSON.stringify(await post()), /dsh-mother-backups|RESET |ticket|token"|家庭回复/)
  await reopened.dispose()
  await other.dispose(); await main.dispose()
}
