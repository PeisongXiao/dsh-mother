// Optional, Linux only: DSH_MOTHER_MEMORY_TEST=1 node --test test/compat-memory.test.js
// Real prime-memory internals (0.32.2) and DRSC (0.2.14); no plugin apply(),
// host, provider, existing sessions or config. The only writable data is tmpfs.
// Synthetic session events exercise capture and keyword recall, not host hook
// wiring, L2/L3, embeddings, remote telemetry or provider-side data retention.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readlinkSync, realpathSync, statfsSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { test } from 'node:test'

const entry = '/subject/test/compat-memory.test.js'
const ns = type => readlinkSync(`/proc/self/ns/${type}`)

if (import.meta.filename !== entry) {
  test('prime-memory: session capture → automatic L1 → cross-session recall, private state excluded', {
    skip: process.env.DSH_MOTHER_MEMORY_TEST !== '1' && 'opt in with DSH_MOTHER_MEMORY_TEST=1',
  }, () => {
    assert.equal(process.platform, 'linux')
    const { DSH_PROFILE_DIR, DSH_INSTALL_DIR } = process.env
    assert.ok(DSH_PROFILE_DIR && isAbsolute(DSH_PROFILE_DIR), 'need DSH_PROFILE_DIR')
    assert.ok(DSH_INSTALL_DIR && isAbsolute(DSH_INSTALL_DIR), 'need DSH_INSTALL_DIR')
    const modules = realpathSync(join(DSH_PROFILE_DIR, 'node_modules'))
    const sdk = realpathSync(resolve(DSH_INSTALL_DIR, '../..'))
    assert.equal(realpathSync(DSH_INSTALL_DIR), join(sdk, '@deepseek-ai/dsh'))
    assert.ok(sdk.endsWith('/node_modules') && modules.endsWith('/node_modules') && sdk !== modules)
    const mounts = []
    function mount(source, target) {
      assert.equal(realpathSync(source), source, `unexpected symlink: ${source}`)
      mounts.push('--ro-bind', source, target)
    }
    mount(sdk, '/node_modules')
    for (const pkg of ['dsh-prime-memory', 'dsh-reference-session-collector', '@huggingface/tokenizers',
      '@node-rs/jieba', `@node-rs/jieba-linux-${process.arch}-gnu`]) {
      const path = join(modules, pkg)
      if (!pkg.startsWith('@node-rs/') || existsSync(path)) mount(path, `/pkg/node_modules/${pkg}`)
    }
    mount(import.meta.filename, entry)
    mount(resolve(import.meta.dirname, '../lib'), '/subject/lib')
    // No writable bind mounts. Bubblewrap destroys the entire tmpfs (including
    // SQLite journals and any nested fish workspaces) even on error/timeout.
    const child = spawnSync('/usr/bin/bwrap', [
      '--unshare-all', '--die-with-parent', '--new-session', '--clearenv',
      '--ro-bind', '/usr', '/usr', '--symlink', 'usr/lib', '/lib', '--symlink', 'usr/lib', '/lib64',
      '--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp', '--chdir', '/tmp',
      '--setenv', 'HOME', '/tmp', '--setenv', 'PATH', '/usr/bin', ...mounts,
      '--', '/usr/bin/node', entry, ns('mnt'), ns('net'),
    ], { cwd: '/tmp', encoding: 'utf8', env: {}, timeout: 30_000 })
    assert.ifError(child.error)
    assert.equal(child.status, 0, child.stderr + child.stdout)
    assert.match(child.stdout, /compatibility checks passed/)
  })
} else {
  assert.equal(process.cwd(), '/tmp')
  assert.equal(process.env.HOME, '/tmp')
  assert.equal(statfsSync('/tmp').type, 0x01021994) // TMPFS_MAGIC
  for (const [index, type] of ['mnt', 'net'].entries()) {
    const outer = process.argv[index + 2]
    assert.ok(outer?.startsWith(`${type}:[`))
    assert.notEqual(ns(type), outer)
  }
  globalThis.fetch = () => assert.fail('network disabled')
  await exercise()
  console.log('compatibility checks passed')
}

async function exercise() {
  const load = path => import(`/pkg/node_modules/dsh-prime-memory/dist/${path}.js`)
  const { memorySchema } = await load('config')
  const { registerCapture } = await load('hooks/capture')
  const { registerRecall } = await load('hooks/recall')
  const { MemoryRunner } = await load('pipeline/runner')
  const { MemoryDb } = await load('store/sqlite')
  const { StateStore } = await load('store/state')
  const { DrscClient } = await load('clients/drsc')
  const { L1Store } = await load('store/l1')
  const { SessionModeStore } = await load('store/session-modes')
  const { NoopEmbeddingService } = await load('store/embedding')
  const drsc = await import('/pkg/node_modules/dsh-reference-session-collector/lib/index.js')
  const { createUserMessage, createSystemMessage } = await import('@deepseek-ai/dsh-llm')
  const { createFamily } = await import('../lib/family.js')
  const dataDir = '/tmp/prime'
  mkdirSync(dataDir)
  const cfg = memorySchema({
    dataDir, family: 'chat', llm: { provider: 'fixture', model: 'memory' },
    extract: { minMessages: 1 },
    recall: { strategy: 'keyword', scoreThreshold: 0, includePersona: false, includeSceneNav: false },
    l2: { enabled: false }, l3: { enabled: false },
  })
  const problems = []
  const logger = { info() {}, debug() {}, warn: s => problems.push(s), error: s => problems.push(s) }
  const live = { get: () => ({ enabled: true, capture: true, distill: true, recall: true }) }
  const modes = new SessionModeStore(dataDir, cfg.family, logger)
  const db = new MemoryDb(join(dataDir, 'memory.db'), 0, logger)
  const projection = drsc.openProjectionStore('/tmp/drsc')
  const query = drsc.createQueryContext(projection)
  const disposers = []
  try {
    db.init()
    assert.equal(db.getCapabilities().ftsSearch, true)
    const l1 = new L1Store(dataDir, db, new NoopEmbeddingService(), 'keyword', logger)
    await Promise.all([l1.init(), modes.init()])
    const tails = []
    const stores = {
      l1, state: new StateStore(StateStore.pathFor(dataDir), logger),
      // Real client/collector and query parser with an in-memory bridge instead
      // of the live singleton. No HTTP transport, server or session discovery.
      drsc: new DrscClient({ async read(url) {
        const params = new URLSearchParams(url)
        assert.equal(params.get('redact'), '1')
        if (params.has('tail')) tails.push(params.get('session'))
        let result
        await drsc.handleDrsRequest({ query }, { url }, {
          writeHead() {}, end(data) { result = JSON.parse(data) },
        })
        return result
      } }),
    }
    const hooks = new Map()
    const publicKey = 'LighthouseApricot', secondKey = 'MoonstoneHarbour'
    const privateKeys = ['CitrineWhisper', 'JuniperFin', 'RiverGlyph', 'PollenNest']
    const siblingKeys = ['OrchidCanal', 'RosewoodMinnow']
    const motherKey = 'LagoonBirch'
    const memoryCalls = []
    const privateCalls = []
    const ctx = {
      on(name, fn) {
        if (!hooks.has(name)) hooks.set(name, [])
        hooks.get(name).push(fn)
      },
      get() {}, effect(fn) { disposers.push(fn()) },
      llm: { async *stream(request) {
        if (request.model === 'family') {
          privateCalls.push(request)
          const { channel, name } = JSON.parse(request.messages[0].content[0].text)
          const text = channel === 'mother' ? `亲子答复 ${motherKey}`
            : `小鱼的回答 ${name === '小肥鱼 2' ? siblingKeys[1] : privateKeys[1]}`
          yield { type: 'text-delta', index: 0, text }
          yield { type: 'usage', usage: { inputTokens: 100, outputTokens: 50 } }
          yield { type: 'finish', reason: { kind: 'stop' } }
          return
        }
        memoryCalls.push(request)
        const text = request.messages[0].content[0].text
        const ids = Array.from(text.matchAll(/record_id: (mem_\w+)/g), m => m[1])
        // Do not filter the requests under test. Check extraction and dedup
        // inputs below even for data the synthetic provider would ignore.
        const result = ids.length
          ? ids.map(record_id => ({ record_id, action: 'store' }))
          : [{ scene_name: 'fixtures', memories: [{ type: 'user_info', priority: 80,
              content: text.includes(secondKey) ? `用户的船名是 ${secondKey}`
                : `用户偏爱的灯塔代号是 ${text.includes(publicKey) ? publicKey : 'UNKNOWN'}` }] }]
        yield { type: 'text-delta', text: JSON.stringify(result) }
        yield { type: 'finish', reason: { kind: 'stop' } }
      } },
    }
    const runner = new MemoryRunner(ctx, cfg, stores, logger, live, modes)
    await runner.init()
    disposers.push(() => runner.stop())
    registerCapture(ctx, cfg, runner, db.l0Watermark, logger, live, modes)
    registerRecall(ctx, cfg, stores, logger, live, modes, dataDir)
    const user = text => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
    const session = { id: 'main-a' }
    const events = []
    function emit(type, data) {
      const event = { type, data, seq: events.length + 1, time: Date.now() }
      events.push(event)
      if (type === 'turn/end') {
        const body = drsc.projectSessionEvents(events, { dirId: session.id })
        projection.replaceSession(body, Buffer.byteLength(JSON.stringify(events)), Date.now())
      }
      for (const fn of hooks.get('session/event')) fn(session, event)
    }
    // Simulate host turns, not a live DSH agent. Only the public prompt is
    // eligible for system/message. DRSC projects these events *without* filters.
    const scope = { workspace: '/tmp/project', provider: 'fixture', model: 'family', sessionId: session.id }
    mkdirSync(scope.workspace)
    const start = Date.now(), hour = 3_600_000
    let now = start
    const root = '/tmp/household'
    const reopen = () => createFamily({ root, stream: ctx.llm.stream, now: () => now, random: () => 0.01 })
    let family = reopen()
    const control = createFamily({ root: '/tmp/control', stream: ctx.llm.stream, now: () => now, random: () => 0.99 })
    const revisions = new Map()
    for (const f of [family, control]) {
      disposers.push(f === control ? () => control.close() : () => family.close())
      const enabled = await f.request(scope, { action: 'enable', mode: 'fast', auto: false })
      assert.equal(enabled.ok, true, JSON.stringify(enabled))
      const { homeRevision, settingsRevision } = enabled.view
      assert.match(homeRevision, /^[a-f0-9]{32}$/)
      assert.match(settingsRevision, /^[a-f0-9]{64}$/)
      revisions.set(f, { homeRevision, settingsRevision })
    }
    for (const key of ['homeRevision', 'settingsRevision']) assert.notEqual(revisions.get(family)[key], revisions.get(control)[key])
    async function turn(number, text, reply) {
      const id = `message-${number}`
      const data = { turn: number, step: 1 }
      const msg = user(text)
      emit('turn/start', { turn: number })
      for (const f of [family, control]) f.claim(scope, { id, text, now })
      emit('user/message', msg)
      emit('step/start', data)
      const hint = family.hint(scope)
      assert.ok(hint)
      if (number === 1) assert.equal(hint, control.hint(scope))
      emit('system/message', { ...data, message: createSystemMessage(hint) })
      emit('assistant/message', { ...data, message: {
        role: 'assistant', content: [{ type: 'text', text: reply }],
      } })
      now += 60_000
      for (const f of [family, control]) f.finish(scope, { id, minutes: 1, now })
      const done = Promise.withResolvers()
      runner.setAfterRun(done.resolve)
      const timer = setTimeout(() => done.reject(new Error('no automatic distillation')), 5000)
      try {
        emit('turn/end', { turn: number, reason: { kind: 'completed' } })
        await done.promise
      } finally { clearTimeout(timer) }
      assert.ok((await stores.drsc.sessionAll(session.id)).some(row => row.text.includes(hint)),
        'positive control: raw history must really contain the projected public prompt')
    }
    await turn(1, `请记住我偏爱的灯塔代号是 ${publicKey}。`, '收到，灯塔代号已确认。')
    assert.equal(db.countL1(), 1)
    assert.match(JSON.stringify(memoryCalls[0].messages), /灯塔代号已确认/)
    now = start + 3 * hour - 1
    await Promise.all([family.tick(), control.tick()])
    assert.equal(family.hint(scope), control.hint(scope))
    const publicView = async f => {
      const result = await f.request(scope, { action: 'view' })
      assert.equal(result.ok, true)
      return result.view
    }
    // Two unrelated homes have distinct anti-stale guards. Both must still
    // equal their *pre-conception* values; compare every other field exactly.
    const visible = async f => {
      const { homeRevision, settingsRevision, ...rest } = await publicView(f)
      assert.deepEqual({ homeRevision, settingsRevision }, revisions.get(f))
      assert.equal('pregnancyRevision' in rest.cycle, false)
      return rest
    }
    assert.deepEqual(await visible(family), await visible(control))
    const inspector = await family.request(scope, { action: 'debug', op: 'open' })
    assert.equal(inspector.debug.status, 'hidden')
    assert.equal(inspector.debug.target, 'sandbox')
    const { token } = inspector.debug
    assert.match(token, /^[a-f0-9]{48}$/)
    assert.deepEqual(inspector.view, await publicView(family))
    assert.equal((await family.request(scope, { action: 'debug', op: 'close', token })).ok, true)
    assert.deepEqual(await visible(family), await visible(control))
    assert.equal(privateCalls.length, 0)
    now++
    await Promise.all([family.tick(), control.tick()])
    const { pregnant, pregnancyRevision } = (await publicView(family)).cycle
    assert.equal(pregnant, true)
    assert.match(pregnancyRevision, /^[a-f0-9]{64}$/)
    assert.equal((await publicView(control)).cycle.pregnant, false)
    assert.notEqual(family.hint(scope), control.hint(scope))
    const request = async input => {
      const result = await family.request(scope, input)
      assert.equal(result.ok, true, JSON.stringify(result))
      return result.view
    }
    await request({ action: 'prenatal', text: privateKeys[3], pregnancyRevision })
    now = start + 24 * hour + 1
    await family.tick()
    const [{ id }] = (await request({ action: 'view' })).children
    assert.match(id, /^[\da-f-]{36}$/)
    const nest = join(root, 'nursery', id)
    assert.equal(realpathSync(nest), nest)
    await request({ action: 'chat', id, channel: 'user', text: privateKeys[0] })
    await request({ action: 'settings', patch: { auto: true } })
    await family.tick()
    assert.equal(privateCalls.length, 3, 'one private message and one autonomous pair')
    assert.ok(JSON.stringify(privateCalls[2]).includes(motherKey))
    assert.ok(!JSON.stringify(privateCalls.slice(1)).includes(privateKeys[0]))
    await request({ action: 'lesson', id, step: 'goal', revision: 0, text: privateKeys[2] })
    await request({ action: 'chat', id, channel: 'user', text: '还记得吗？' })
    assert.equal(privateCalls.length, 4)
    const reread = JSON.stringify(privateCalls.at(-1))
    for (const key of privateKeys) assert.ok(reread.includes(key), key)
    assert.ok(!reread.includes(motherKey))
    // A sibling and each direction of recall must work across a real close/open,
    // not just a lucky cache hit in the same session or model request.
    await request({ action: 'settings', patch: { auto: false } })
    now += 14 * hour
    family.claim(scope, { id: 'sibling', text: '一起听音乐', now })
    now += 24 * hour
    await family.tick()
    const sibling = (await publicView(family)).children[1].id
    assert.notEqual(sibling, id)
    await request({ action: 'chat', id: sibling, channel: 'user', text: siblingKeys[0] })
    await family.close(); family = reopen()
    for (const [target, positive, negative] of [
      [sibling, siblingKeys, privateKeys], [id, privateKeys, siblingKeys],
    ]) {
      const response = await family.request({ ...scope, sessionId: 'main-b' }, {
        action: 'chat', id: target, channel: 'user', text: '新会话，接着上次的话题',
      })
      assert.equal(response.ok, true, response.error)
      const prompt = JSON.stringify(privateCalls.at(-1))
      for (const key of positive) assert.ok(prompt.includes(key), key)
      for (const key of [...negative, motherKey]) assert.ok(!prompt.includes(key), key)
    }
    assert.equal(privateCalls.length, 7)
    for (const call of privateCalls) {
      assert.equal('sessionId' in call, false)
      assert.deepEqual(call.tools, [])
      assert.ok(!JSON.stringify(call).includes(session.id))
      assert.ok(!JSON.stringify(call).includes(scope.workspace))
      assert.ok(!JSON.stringify(call).includes(publicKey), 'main memory leaked to fish')
    }
    assert.equal(db.countL1(), 1)
    assert.equal(memoryCalls.length, 2)
    await turn(2, `我的船名是 ${secondKey}。`, '好，船名已确认。')
    assert.equal(db.l0Watermark.maxTurn(session.id), 2)
    assert.deepEqual(tails, [session.id, session.id])
    assert.equal(runner.pendingCount, 0)
    assert.equal(runner.sessionView(session.id, 'chat').producedRecords, 2)
    assert.equal(memoryCalls.length, 4)
    assert.ok(JSON.stringify(memoryCalls[2].messages).includes(publicKey), 'collector supplied prior turn')
    assert.equal(db.countL1(), 2)
    assert.deepEqual([...projection.summaries.keys()], [session.id])
    const [preStep] = hooks.get('agent/pre-step')
    const recalls = []
    for (const key of [publicKey, secondKey]) {
      assert.ok((await stores.drsc.search(key, 3)).length)
      assert.ok((await l1.search(key, 3)).length)
      const messages = [user(key)]
      const decision = await preStep({ agent: { id: 'main-b', session: { id: 'main-b' } },
        messages, signal: new AbortController().signal }, async () => ({ kind: 'enter', messages }))
      assert.equal(decision.messages[0].source.kind, 'plugin:memory')
      assert.ok(decision.messages[0].content[0].text.includes(key))
      recalls.push(decision)
    }
    const observed = JSON.stringify({ events, memoryCalls, records: db.getAllL1(), recalls,
      raw: drsc.sessionDetail(query, session.id), history: await stores.drsc.sessionAll(session.id) })
    for (const key of [...privateKeys, ...siblingKeys, motherKey, id, sibling, token, pregnancyRevision]) {
      assert.ok(!observed.includes(key), `private data leaked: ${key}`)
      assert.deepEqual(await stores.drsc.search(key, 3), [])
      assert.deepEqual(await l1.search(key, 3), [])
    }
    // Use the actual Prime on-disk format and async flush, not a fixture JSON.
    // Only the Loader identity is synthetic. Do not open any real profile data.
    const { memoryGate } = await import('../lib/agents.js')
    const prime = { options: { name: 'dsh-prime-memory' }, fiber: { state: 2, config: { dataDir } } }
    const gate = memoryGate({ get: key => key === 'loader' ? { entries: () => [prime] } : null })
    const room = { id: 'fish-1' }
    assert.equal(gate(room, true), false)
    modes.setExcluded(room.id, true)
    modes.set(room.id, 'off')
    await modes.flush()
    assert.equal(gate(room, true), false, 'a global recall default is not an explicit opt-out')
    modes.setRecall(room.id, true)
    await modes.flush()
    assert.equal(gate(room, true), false, 'off alone masks an enabled injection override')
    modes.setRecall(room.id, false)
    await modes.flush()
    assert.equal(gate(room), false, 'persistence alone cannot authorize a session')
    assert.equal(gate(room, true), true)
    assert.equal(gate(room), true)
    assert.equal(gate({ id: room.id }), false, 'reloaded session needs its own acknowledgement')
    assert.equal(gate({ id: 'fish-2' }, true), false)
    prime.fiber = { ...prime.fiber }
    assert.equal(gate(room), false, 'reloading Prime invalidates old acknowledgements')
    assert.equal(gate(room, true), true)
    modes.setExcluded(room.id, false)
    await modes.flush()
    assert.equal(gate(room), false, 'revoking exclusion closes the gate')
    assert.equal(modes.get(session.id), 'chat')
    assert.deepEqual(problems, [])
  } finally {
    for (const dispose of disposers.reverse()) await dispose?.()
    projection.close()
    db.close()
  }
}
