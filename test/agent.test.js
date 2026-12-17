// Linux / DSH 0.3.0-rc.2: DSH_MOTHER_HOST_TEST=1 node --test test/agent.test.js
// Only the inner process imports Cordis or the subject. No profile, server,
// external model or network; isolation failure must never fall back to the host.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readlinkSync, realpathSync, statfsSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { test } from 'node:test'

const entry = '/subject/test/agent.test.js'
const ns = type => readlinkSync(`/proc/self/ns/${type}`)
const preset = 'family-fish'
const route = { provider: 'offline', model: 'in-memory' }

if (import.meta.filename !== entry) {
  test('offline native fish: real workspace, preset selection, identity and turn isolation', {
    skip: process.env.DSH_MOTHER_HOST_TEST !== '1' && 'opt in with DSH_MOTHER_HOST_TEST=1',
  }, () => {
    assert.equal(process.platform, 'linux')
    const { DSH_INSTALL_DIR } = process.env
    assert.ok(DSH_INSTALL_DIR && isAbsolute(DSH_INSTALL_DIR), 'need DSH_INSTALL_DIR')
    const sdk = realpathSync(resolve(DSH_INSTALL_DIR, '../..'))
    assert.ok(sdk.endsWith('/node_modules'))
    assert.equal(realpathSync(DSH_INSTALL_DIR), join(sdk, '@deepseek-ai/dsh'))
    const mounts = ['package.json', 'index.js', 'lib', 'test/agent.test.js'].flatMap(name => {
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
    assert.match(child.stdout, /native fish checks passed/)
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
  console.log('native fish checks passed')
}

async function exercise(ctx) {
  const { default: Loader } = await import('@deepseek-ai/cordis-plugin-loader')
  const { LlmAdapter, createUserMessage } = await import('@deepseek-ai/dsh-llm')
  const { extractTextContent } = await import('@deepseek-ai/dsh-llm/message')
  const mother = await import('../index.js')
  assert.equal((await ctx.plugin(Loader, { baseUrl: import.meta.url })).state, 2)
  const config = {
    'session-persistence-jsonl': { root: '/tmp/sessions' }, 'storage-json': { root: '/tmp/storage' },
    'storage-domain': { backend: 'json' }, 'agent-preset-registry': { default: 'ordinary' },
    'system-prompt': { includeHarnessIdentity: false, includeRuntimeContext: false },
  }
  for (const key of ['session-data-persisted', 'session-store', 'session-persistence-jsonl', 'storage',
    'storage-json', 'storage-domain', 'workspace', 'session-projection', 'fs-local', 'working-directory',
    'system-prompt', 'tools', 'tool-registry-native', 'llm', 'agent', 'agent-loop', 'agent-preset-registry']) {
    const pkg = await import('@deepseek-ai/dsh-' + key)
    assert.equal((await ctx.plugin(pkg.default ?? pkg, config[key] ?? {})).state, 2, `${key} not ACTIVE`)
  }
  ctx.provide('profileContext', { dir: '/tmp/profile' })
  ctx.provide('webServer', { register: () => () => {} })
  const unregister = await ctx.agentPresets.register({ id: 'ordinary', name: 'Ordinary', plugins: [] })
  // Positive controls: both contributions must actually reach a non-fish agent.
  ctx.systemPrompt.section({ name: 'fixture.host', order: 900, text: 'HOST_ONLY_PROMPT' })
  ctx.tools.register({ name: 'host_sentinel', description: 'Host only', parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'string' }, render: (_, text) => [{ type: 'text', text }] },
    async execute() { throw new Error('unexpected host tool call') },
  })
  const calls = []
  let nextTools = [], nextReply
  ctx.llm.registerAdapter([route.provider], new class extends LlmAdapter {
    providerInfo(id) { return { id, name: id } }
    async listModels(provider) { return [{ provider, id: route.model, name: 'Offline' }] }
    async *stream(options) {
      options.signal?.throwIfAborted()
      calls.push(options)
      // Feed a real tool-call block to the loop: the next model request must
      // contain the result of the host's own dispatch, not a canned receipt.
      if (nextTools.length) {
        const { id, name, input } = nextTools.shift()
        // Later steps can only derive a revision from the model-visible receipt.
        const args = typeof input === 'function'
          ? input(JSON.parse(extractTextContent(options.messages.findLast(m => m.role === 'tool').content))) : input
        yield { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: JSON.stringify(args) }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
        return
      }
      const text = nextReply
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text }
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      yield { type: 'usage', usage: { inputTokens: 3, outputTokens: 2 } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }())

  let family, now = Date.UTC(2026, 0, 1)
  const plugin = await ctx.plugin({ inject: mother.inject, apply(scope) {
    family = mother.registerHost(scope, { root: '/tmp/profile/dsh-mother', now: () => now, random: () => 0 })
    return family.started
  } })
  assert.equal(plugin.state, 2)
  const row = (await ctx.agentPresets.compositionInventory()).find(p => p.id === preset)
  assert.ok(row, 'the host must register family-fish')
  assert.equal(row.name, '小鱼 · 家庭')
  assert.deepEqual(row.rows, [])
  const handles = []
  async function create(workspace, id = 'ordinary', selectLater = false) {
    const initial = selectLater ? 'ordinary' : id
    const handle = await ctx.agents.create({ sessionId: randomUUID(), meta: { cwd: workspace.path, agentPreset: initial },
      agentOptions: { ...route, maxTokens: 256 }, setup: async agentCtx => { await ctx.agentPresets.mount(agentCtx, initial) },
    })
    handles.push(handle)
    const { agent } = handle
    await workspace.attachSession(agent.id)
    assert.ok(workspace.sessionIds.includes(agent.id))
    if (selectLater) assert.equal(await ctx.agentPresets.select(agent, id), id)
    assert.equal(ctx.agentPresets.composedPreset(agent.ctx), id)
    assert.equal(ctx.agentPresets.presetForSession(agent.session), id)
    return agent
  }

  const owner = () => ({ kind: 'user', rpcId: randomUUID() })
  const guest = { ...owner(), principal: { kind: 'guest' } }, scheduled = { kind: 'schedule' }
  async function turn(agent, text, { sources = [owner()], blocked = false, tool, input = { action: 'status' },
    reply = '离线回复', error, follow = [] } = {}) {
    const before = calls.length, events = [], claimed = []
    const script = tool ? [{ input, error }, ...follow].map(step => ({ ...step, id: randomUUID(), name: tool })) : []
    nextReply = reply
    nextTools = script.slice()
    const messages = sources.map((source, index) => createUserMessage({ source,
      content: [Array.isArray(text) ? text[index] : text].flat().map(text => ({ type: 'text', text })),
    }))
    const offClaim = ctx.on('agent/inbox/claimed', e => { if (e.agent.id === agent.id) claimed.push(e.message.id) })
    const offEvent = ctx.on('session/event', (s, event) => { if (s.id === agent.id) events.push(event) })
    try {
      for (const message of messages.slice(0, -1)) agent.inject(message)
      agent.followup(messages.at(-1))
      await agent.whenIdle()
    } finally { offClaim(); offEvent() }
    const ids = messages.map(m => m.id)
    assert.deepEqual(claimed, ids)
    const reason = events.find(e => e.type === 'turn/end')?.data.reason
    assert.equal(reason?.kind, blocked ? 'blocked' : 'completed', `${text}: ${JSON.stringify(reason)}`)
    if (blocked) {
      assert.equal(calls.length, before)
      assert.ok(!events.some(e => e.type === 'user/message' || e.type === 'step/start'))
      return
    }
    assert.equal(calls.length, before + script.length + 1)
    assert.deepEqual(events.filter(e => e.type === 'user/message' && e.data.source.kind !== 'runtime-context').map(e => e.data.id), ids)
    assert.equal(extractTextContent(events.findLast(e => e.type === 'assistant/message').data.message.content), reply)
    const results = script.map(({ id, input, error }, index) => {
      const receipt = calls[before + index + 1].messages.find(m => m.role === 'tool' && m.toolCallId === id)
      assert.ok(receipt, `missing ${tool} result`)
      const content = extractTextContent(receipt.content)
      assert.equal(receipt.isError, !!error, content)
      if (error) return assert.match(content, error)
      const result = JSON.parse(content)
      assert.equal(result.ok, true)
      if (input.action === 'status') assert.match(content, /珊瑚星/)
      return result
    })
    const call = calls[before]
    const system = call.messages.filter(m => m.role === 'system').map(m => extractTextContent(m.content)).join('\n')
    const steps = calls.slice(before)
    for (const step of steps) assert.deepEqual(step.tools.map(t => t.name), call.tools.map(t => t.name))
    return { result: results.at(-1), results, system, tools: call.tools.map(t => t.name),
      payload: JSON.stringify(steps.map(step => step.messages)) }
  }
  const reject = (agent, text, sources) => turn(agent, text, { sources, blocked: true })

  const home = await create(await ctx.workspaceRegistry.create('/tmp/work'))
  const scope = { workspace: '/tmp/work', sessionId: home.id, ...route }
  async function request(input) {
    const result = await family.request(scope, input)
    assert.ok(result.ok, result.error)
    return result.view
  }
  await request({ action: 'enable', mode: 'fast', auto: false })
  family.claim(scope, { id: randomUUID(), text: '数学', now })
  now += 24 * 3_600_000
  await family.tick()
  const { children } = await request({ action: 'view' })
  assert.equal(children.length, 1)
  const { id } = children[0]
  const fish = (await request({ action: 'rename', id, text: '珊瑚星' })).children[0]
  assert.equal(fish.room.ready, true, fish.room.error)
  const room = await ctx.workspaceRegistry.resolveByPath(fish.room.path)
  assert.equal(room.id, fish.room.workspaceId)
  assert.equal(room.title, '小鱼 · 珊瑚星')
  assert.equal(calls.length, 0)

  const main = await turn(home, '主会话私有内容', { tool: 'fish_family' })
  assert.match(main.system, /肥鱼妈妈/)
  assert.ok(main.tools.includes('fish_family'))
  assert.ok(!main.tools.includes('fish_home'))
  const schema = calls.at(-1).tools.find(t => t.name === 'fish_family')
  assert.match(schema.description, /上下文/)
  assert.match(schema.description, /仅讨论/)
  assert.equal(schema.parameters.properties.delegated.type, 'boolean')
  const { grants, action } = schema.parameters.properties
  assert.equal(grants.type, 'array')
  assert.equal(grants.items.type, 'string')
  assert.deepEqual(grants.items.enum, ['off', 'independent', 'inherit', 'shared'])
  assert.ok(!action.enum.includes('settings') && !('chatPermissions' in schema.parameters.properties))
  assert.equal(schema.parameters.additionalProperties, false)
  assert.equal(main.result.chatPermissions, false)
  assert.equal(main.result.children[0].id, id)
  for (const sources of [[guest], [scheduled], [owner(), guest], [scheduled, owner()]]) {
    const mixed = await turn(home, '非本人独占', { sources })
    assert.ok(!mixed.tools.some(name => name.startsWith('fish_')))
  }
  const other = await ctx.workspaceRegistry.create('/tmp/other')
  const ordinary = await turn(await create(other), '普通会话')
  assert.match(ordinary.system, /HOST_ONLY_PROMPT/)
  assert.doesNotMatch(ordinary.system, /肥鱼妈妈|珊瑚星/)
  assert.deepEqual(ordinary.tools, ['host_sentinel'])
  await reject(await create(other, preset), '只有小鱼预设但没有房间')

  // Same durable child, distinct native session logs. One starts already
  // composed; the other switches the actual preset before its first turn.
  function checkChild(result) {
    assert.match(result.system, /珊瑚星/)
    assert.doesNotMatch(result.payload, /HOST_ONLY_PROMPT|主会话私有内容|肥鱼妈妈|fish_family/)
    assert.ok(result.tools.includes('fish_home'))
    assert.ok(!result.tools.includes('fish_family') && !result.tools.includes('host_sentinel'))
  }
  await reject(await create(room, preset), '新会话首批混合来源', [owner(), guest])
  const first = await create(room, preset)
  checkChild(await turn(first, '第一条会话的私信', { tool: 'fish_home' }))
  const second = await create(room, preset, true)
  assert.notEqual(first.id, second.id)
  const fresh = await turn(second, '另开一个会话', { tool: 'fish_home' })
  checkChild(fresh)
  assert.doesNotMatch(fresh.payload, /第一条会话的私信/)
  await reject(await create(room), '普通预设误入小鱼房间')
  for (const source of [guest, scheduled]) {
    await reject(first, '拒绝外来来源', [source])
    await reject(first, '拒绝混入甲', [source, owner()])
    await reject(first, '拒绝混入乙', [owner(), source])
  }
  const resumed = await turn(first, '本人重新发言')
  checkChild(resumed)
  assert.doesNotMatch(resumed.payload, /拒绝混入|拒绝外来来源|另开一个会话/)
  await request({ action: 'sleep', id })
  await reject(second, '已休眠')
  await request({ action: 'wake', id })
  checkChild(await turn(second, '醒来继续'))

  // Script only the session model's decisions, not their receipts. The host
  // must accept contextual choices and must not reparse owner text or call
  // another model. This does not measure the model's semantic accuracy.
  const tool = 'fish_family'
  const settings = (chatPermissions, { settingsRevision }) => ({ action: 'settings', patch: { chatPermissions }, settingsRevision })
  const optIn = settings(true, await request({ action: 'view' }))
  await turn(home, '直接在对话里打开代管开关', { tool, input: { ...optIn, delegated: true }, error: /核对操作及参数/ })
  const inspect = { action: 'mounts', id }
  const grant = ({ mountsRevision }) => ({ action: 'mount', id, plugin: 'family-notes', mode: 'independent',
    grants: ['off'], delegated: true, mountsRevision })
  const notes = result => result.mounts.find(row => row.id === 'family-notes')
  const denied = /只能切到预授权模式/, review = /本轮先用 mounts/
  const closed = await turn(home, '请给珊瑚星开独立便签，以后你只能自行关闭', {
    tool, input: inspect, follow: [{ input: grant, error: denied }],
  })
  assert.equal(closed.results[0].chatPermissions, false)
  assert.equal(notes(closed.results[0]).mode, 'off')
  assert.deepEqual(notes(closed.results[0]).grants, [])

  const enabled = await request(optIn)
  const autonomous = await turn(home, '只查一下便签权限', { tool, input: inspect,
    follow: [{ input: result => ({ ...grant(result), delegated: false }), error: denied }],
  })
  const snapshot = (await turn(home, '再查一下，暂时别改', { tool, input: inspect })).result
  assert.deepEqual(snapshot, autonomous.results[0])
  assert.equal(snapshot.chatPermissions, true)
  assert.match(snapshot.mountsRevision, /^[0-9a-f]{64}$/)
  assert.equal(snapshot.mountsRevision, enabled.children[0].mountsRevision)
  await turn(home, '沿用上一轮的查询结果开便签', { tool, input: grant(snapshot), error: review })

  // A successful change returns a valid new revision, but is not itself a review.
  const changed = await turn(home, '现在请给珊瑚星开独立便签，以后你只能自行关闭', {
    tool, input: inspect, follow: [{ input: grant },
      { input: result => ({ ...grant(result), grants: ['shared'] }), error: review }, { input: inspect }],
  })
  assert.equal(changed.results[0].mountsRevision, snapshot.mountsRevision)
  assert.notEqual(changed.results[1].mountsRevision, snapshot.mountsRevision)
  assert.deepEqual(changed.result, changed.results[1])
  assert.equal(notes(changed.result).mode, 'independent')
  assert.deepEqual(notes(changed.result).grants, ['off'])
  const listNotes = { tool: 'fish_home', input: { action: 'notes', op: 'list' } }
  const usable = await turn(first, '查看我的便签', listNotes)
  checkChild(usable)
  assert.equal(usable.result.mode, 'independent')

  const disabled = await request(settings(false, enabled))
  const revoked = await turn(home, '允许你自行切换到共享便签，再切过去', { tool, input: inspect,
    follow: [{ input: result => ({ ...grant(result), mode: undefined, grants: ['shared'] }), error: denied },
      { input: inspect }, { input: result => ({ ...grant(result), mode: 'shared', grants: undefined }), error: denied }],
  })
  const current = revoked.results[0]
  assert.deepEqual(revoked.results[2], current)
  assert.equal(current.chatPermissions, false)
  assert.equal(current.mountsRevision, disabled.children[0].mountsRevision)
  assert.deepEqual(notes(current), notes(changed.result), 'opt-out preserves the existing grant')
  const off = await turn(home, '按原有预授权关闭便签', { tool, input: { action: 'mount', id,
    plugin: 'family-notes', mode: 'off', mountsRevision: current.mountsRevision } })
  assert.equal(notes(off.result).mode, 'off')
  assert.deepEqual(notes(off.result).grants, ['off'])
  await turn(first, '再次查看便签', { ...listNotes, error: /未挂载或授权已失效/ })

  const story = 'Once, a little shell kept the sound of the sea for a friend.'
  const bedtime = await turn(home, [['今晚我忙，', '帮我给它讲个海边的故事好不好？'], '用英文，短一点。'], {
    sources: [owner(), owner()], tool, input: { action: 'message', id, text: story, delegated: true },
  })
  assert.equal(bedtime.result.message.text, story)
  assert.equal(bedtime.result.message.by, 'delegated')
  const naming = { action: 'rename', id, text: '小满' }
  await turn(home, '我在举例：「宝宝以后就叫小满吧」', { tool, input: naming, error: /正式名字/ })
  assert.equal(room.title, '小鱼 · 珊瑚星')
  await turn(home, '还是用我们刚才挑的第二个名字？', { reply: '你想给珊瑚星正式定名为小满吗？' })
  const picked = await turn(home, '嗯，就这个。', { tool, input: { ...naming, delegated: true } })
  assert.match(picked.payload, /你想给珊瑚星正式定名为小满吗？/)
  assert.deepEqual(picked.result.story.names.at(-1), { name: '小满', previous: '珊瑚星', reason: '', by: 'delegated', at: now })
  assert.equal(room.title, '小鱼 · 小满')
  await turn(home, '再考虑一下', { tool, input: { ...naming, text: '别名' }, error: /正式名字/ })
  assert.equal((await request({ action: 'view' })).children[0].name, '小满')
  for (const handle of handles) await handle.dispose()
  await plugin.dispose()
  assert.ok(!(await ctx.agentPresets.list()).some(p => p.id === preset))
  await unregister()
}
