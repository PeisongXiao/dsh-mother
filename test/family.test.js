import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempDisposableSync, mkdirSync, realpathSync, readdirSync, statSync, writeFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createFamily } from '../lib/family.js'
import { day, midnight } from '../lib/policy.js'
import { generate, familyStream } from '../lib/learning.js'

const H = 3_600_000, start = Date.UTC(2026, 0, 1)
const usage = { inputTokens: 100, outputTokens: 20, cacheReadTokens: 30, cacheWriteTokens: 10, totalTokens: 160 }
async function fixture(t, settings = {}) {
  const tmp = mkdtempDisposableSync('/tmp/dsh-mother-test-')
  const base = realpathSync(tmp.path)
  assert.match(base, /^\/tmp\/dsh-mother-test-[a-zA-Z0-9]{6}$/)
  const root = join(base, 'family'), workspace = join(base, 'mother')
  mkdirSync(workspace)
  const scope = { workspace, provider: 'fixture', model: 'test', sessionId: 'A' }
  const f = { now: start, root, scope, calls: [], reply: (_, i) => `回答${i}`, usage: () => usage }
  const make = () => createFamily({ root, now: () => f.now, random: () => 0.1,
    async *stream(o) {
      const data = JSON.parse(o.messages[0].content[0].text)
      const i = f.calls.push({ data, o })
      const answer = await f.reply(data, i, o.signal)
      yield { type: 'text-delta', index: 0, text: answer }
      const u = f.usage(data, i)
      if (u) yield { type: 'usage', usage: u }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  })
  let family = make()
  t.after(async () => {
    await family.close()
    assert.equal(realpathSync(tmp.path), base)
    tmp.remove()
  })
  f.make = make
  f.reopen = async () => { await family.close(); family = make() }
  f.try = (input, target = scope) => family.request(target, input)
  f.run = async (input, target) => {
    const result = await f.try(input, target)
    assert.ok(result.ok, `${input.action}: ${result.error}`)
    return result
  }
  f.view = async target => (await f.run({ action: 'view' }, target)).view
  f.set = async patch => (await f.run({ action: 'settings', patch })).view
  f.hint = () => family.hint(scope)
  f.tick = () => family.tick()
  f.claim = (id, text = '数学', target = scope) => family.claim(target, { id, text, now: f.now })
  f.finish = (id, a, b) => family.finish(scope, { id, now: f.now, minutes: (b - a) / 60000, segments: [[a, b]] })
  f.birth = async (id = 'first') => {
    f.claim(id); f.now += 24 * H
    await Promise.all([f.tick(), f.tick(), f.tick()])
    return (await f.view()).children.at(-1).id
  }
  f.siblings = async () => {
    const a = await f.birth()
    f.now += 14 * H
    const b = await f.birth('second')
    assert.notEqual(a, b)
    return [a, b]
  }
  f.lesson = (id, step, text, revision) => f.run({ action: 'lesson', id, step, text, revision })
  f.room = id => join(root, 'nursery', id)
  assert.equal((await f.view()).enabled, false)
  assert.equal(existsSync(root), false, 'a passive view should not create storage')
  await f.run({ action: 'enable', mode: 'fast', timezone: 'UTC', ...settings })
  return f
}

// One simulated panel. Only carry the same lease fields as a real POST, never
// echo the projection, a writable path, a timestamp or a client-defined state.
async function panel(f) {
  const p = {}
  p.input = (op, fields) => {
    const { token, revision, target } = p.debug ?? {}
    return { action: 'debug', op, token, revision, target, ...fields }
  }
  p.send = async (op, fields) => {
    const result = await f.run(p.input(op, fields))
    p.debug = result.debug
    return result
  }
  p.step = async step => (await p.send('step', { step })).debug
  p.plan = async step => (await p.send('plan', { step })).plan
  p.apply = async step => p.send('apply', { step, ticket: (await p.plan(step)).ticket })
  p.reset = async () => {
    const { resetPlan: { ticket, phrase, path } } = await p.send('prepareReset')
    return { input: p.input('resetHome', { ticket, phrase }), path }
  }
  await p.send('open')
  return p
}

test('sandbox branches from a private snapshot, never writes to home, survives save/reload but not lease expiry', async t => {
  const f = await fixture(t, { templates: ['蓝色天空'], auto: true, limit: 1 })
  f.claim('original', '编程')
  const before = await f.view(), hint = f.hint()
  const p = await panel(f), q = await panel(f)
  assert.equal(p.debug.target, 'sandbox'); assert.equal(p.debug.status, 'hidden')
  assert.equal(p.debug.last.roll, 0.1); assert.equal(p.debug.last.chance, 0.45)
  assert.doesNotMatch(JSON.stringify(p.debug), /蓝色天空|编程|original|\.sqlite|chats|child|model|templates/)
  assert.doesNotMatch(JSON.stringify(before) + hint, /隐孕|riskRoll|dueAt|last|roll|受孕判定/)
  assert.equal((await f.try(p.input('prepareReset'))).ok, false)
  assert.equal((await f.try(p.input('plan', { step: 'birth' }))).ok, false)
  await p.send('save')
  assert.equal((await f.try(q.input('save'))).ok, false, 'an old window cannot overwrite a newer checkpoint')
  assert.equal((await p.step('loss')).status, 'hiddenLoss')
  assert.equal((await p.step('rest')).status, 'idle')
  await p.send('load'); assert.equal(p.debug.status, 'hidden')
  assert.equal((await p.step('reveal')).status, 'pregnant')
  assert.equal((await p.step('birth')).count, 1)
  assert.equal(p.debug.contraception, true)
  assert.equal((await p.send('reset')).debug.count, 0)
  assert.equal(p.debug.contraception, false)
  assert.equal((await p.step('guarantee')).chance, 1)
  assert.equal((await p.step('chat')).last.roll, null)
  assert.deepEqual(await f.view(), before); assert.equal(f.hint(), hint)
  assert.deepEqual(readdirSync(join(f.root, 'nursery')), [])
  const old = p.input('refresh')
  await p.send('close'); assert.equal((await f.try(old)).ok, false)
  await f.reopen()
  const r = await panel(f); await r.send('load')
  assert.equal(r.debug.status, 'hidden'); assert.equal(r.debug.at, start)
  f.now += H / 2
  assert.equal((await f.try(r.input('refresh'))).ok, false)
  assert.equal(f.calls.length, 0); assert.equal((await f.view()).cycle.pregnant, false)
})

test('reset sandbox uses the currently saved family pace without overwriting an older checkpoint', async t => {
  const f = await fixture(t), p = await panel(f)
  await p.send('save')
  await f.set({ mode: 'normal' })
  assert.equal((await p.send('load')).debug.mode, 'fast')
  assert.equal((await p.send('reset')).debug.mode, 'normal')
  assert.equal((await p.send('load')).debug.mode, 'fast')
  assert.equal((await f.view()).settings.mode, 'normal')
  assert.equal(f.calls.length, 0)
})

test('live steps need one matching unexpired review; target, session and home version are authoritative', async t => {
  const f = await fixture(t), p = await panel(f), before = await f.view()
  const stale = p.input('step', { step: 'day' })
  await p.send('live')
  assert.equal((await f.try(stale)).ok, false)
  assert.equal((await f.try(p.input('step', { step: 'conceive' }))).ok, false)
  assert.equal((await f.try(p.input('plan', { step: 'chat' }))).ok, false)
  assert.equal((await f.try(p.input('plan', { step: 'birth' }))).ok, false)
  const first = await p.plan('conceive')
  const confirm = p.input('apply', { step: 'conceive', ticket: first.ticket })
  for (const target of [{ ...f.scope, sessionId: 'B' }, { ...f.scope, workspace: '/other' }]) {
    assert.equal((await f.try(confirm, target)).ok, false)
  }
  assert.equal((await f.try({ ...confirm, step: 'miss' })).ok, false)
  assert.equal((await f.try(confirm)).ok, false)
  assert.deepEqual(await f.view(), before)
  const second = await p.plan('conceive')
  f.now = second.until
  assert.equal((await f.try(p.input('apply', { step: 'conceive', ticket: second.ticket }))).ok, false)
  const third = await p.plan('conceive')
  await f.set({ hints: false })
  assert.equal((await f.try(p.input('apply', { step: 'conceive', ticket: third.ticket }))).ok, false)
  await p.send('refresh')
  assert.equal(p.debug.status, 'idle')
  const { ticket } = await p.plan('conceive')
  const exact = p.input('apply', { step: 'conceive', ticket })
  const results = await Promise.all([f.try(exact), f.try(exact)])
  assert.equal(results.filter(x => x.ok).length, 1)
  assert.equal(results.find(x => x.ok).debug.status, 'hidden')
  await p.send('refresh'); await p.send('sandbox')
  assert.equal(p.debug.status, 'idle', 'switching back must restore the original sandbox')
  assert.equal((await f.view()).cycle.pregnant, false)
  await p.send('live'); await p.apply('loss')
  assert.equal(p.debug.status, 'hiddenLoss'); assert.doesNotMatch(f.hint(), /流产|休养/)
  assert.equal(f.calls.length, 0)
})

test('live jump persists across restart; real chat, prenatal, workload, one birth and wall-clock quotas remain consistent', async t => {
  const f = await fixture(t, { auto: true }), p = await panel(f)
  await p.send('live'); await p.apply('guarantee')
  assert.equal(p.debug.at, start + 6 * H); assert.equal(p.debug.status, 'idle')
  assert.equal(p.debug.chance, 1); assert.equal((await f.view()).cycle.pregnant, false)
  const old = p.input('refresh'); await f.reopen(); assert.equal((await f.try(old)).ok, false)
  f.claim('on-time', '音乐')
  const q = await panel(f); await q.send('live')
  assert.equal(q.debug.status, 'hidden'); assert.equal(q.debug.last.roll, null)
  assert.equal(q.debug.last.forced, false)
  const { view } = await q.apply('reveal')
  assert.equal(view.cycle.traits, '音乐'); assert.equal(view.cycle.dueAt, start + 21 * H)
  assert.equal(view.cycle.nextAt, start + 7 * H)
  await f.run({ action: 'prenatal', text: '听一段节拍', pregnancyRevision: view.cycle.pregnancyRevision })
  f.now += 15 * 60_000
  f.finish('overlap', start - H, f.now)
  await q.send('refresh'); assert.equal(q.debug.peak, 15); assert.equal(q.debug.fatigue, '疲劳')
  const plan = await q.plan('day'); assert.equal(plan.delivery, true)
  const input = q.input('apply', { step: 'day', ticket: plan.ticket })
  const result = await f.run(input)
  assert.equal((await f.try(input)).ok, false)
  assert.equal(result.debug.count, 1); assert.equal(result.debug.status, 'idle')
  assert.equal(result.view.children[0].bornAt, f.now)
  assert.equal(result.view.children[0].budget.resetAt, start + 24 * H)
  assert.equal(result.view.children[0].budget.rounds, 3)
  assert.equal(f.calls.length, 0, 'delivery does not run autonomous tutoring')
  await f.set({ auto: false }); await f.reopen(); await f.tick()
  assert.deepEqual((await f.view()).children.map(c => c.id), [result.view.children[0].id])
  assert.equal(f.calls.length, 0)
})

test('closing an inspector during a live delivery cannot turn the receipt into a retry or reveal private state', async t => {
  const f = await fixture(t), p = await panel(f)
  await p.send('live'); await p.apply('conceive')
  const { ticket } = await p.plan('birth')
  const input = p.input('apply', { step: 'birth', ticket })
  const inFlight = f.try(input)
  await p.send('close')
  const reply = await inFlight
  assert.equal(reply.ok, false); assert.equal(reply.debug, undefined)
  assert.match(reply.error, /已完成生产.*勿重复提交/)
  assert.equal((await f.try(input)).ok, false)
  await f.reopen(); await f.tick()
  assert.equal((await f.view()).children.length, 1)
  assert.equal(f.calls.length, 0)
})

test('reset is separate from cycle actions, refuses stale proof, archives every room and private checkpoint before unbinding', async t => {
  const f = await fixture(t), [a, b] = await f.siblings()
  const chat = await f.run({ action: 'chat', id: a, channel: 'user', text: 'fixture archive only' })
  await f.set({ enabled: false })
  const before = await f.view(), p = await panel(f), q = await panel(f)
  assert.equal((await f.run({ action: 'backupLocation' })).path, null)
  await p.send('live'); assert.deepEqual(p.debug.allowed, [])
  assert.equal((await f.try(p.input('plan', { step: 'day' }))).ok, false)
  const one = await p.reset()
  assert.equal(existsSync(one.path), false)
  assert.equal((await f.try({ ...one.input, phrase: 'RESET' })).ok, false)
  assert.equal((await f.try(one.input)).ok, false)
  const two = await p.reset(); await q.send('save')
  assert.equal((await f.try(two.input)).ok, false)
  assert.deepEqual(await f.view(), before)
  const old = q.input('refresh'), last = await p.reset()
  const { backup, view } = await f.run({ ...last.input, path: '/tmp/ignored' })
  assert.deepEqual(backup, { path: last.path, synced: true })
  assert.equal(view.bound, false); assert.equal(view.enabled, false); assert.equal(view.settings.auto, false)
  assert.notEqual(view.homeRevision, before.homeRevision); assert.equal(view.settings.mode, 'normal')
  assert.equal(f.hint(), ''); assert.equal(existsSync(f.root), false); assert.equal(existsSync(f.scope.workspace), true)
  assert.equal((await f.try(last.input)).ok, false)
  for (const id of [a, b]) {
    assert.ok(existsSync(join(backup.path, 'nursery', id, 'timeline.json')))
    assert.ok(existsSync(join(backup.path, 'nursery', `.${id}.owner`)))
  }
  assert.equal(statSync(backup.path).mode & 0o777, 0o700)
  const db = new DatabaseSync(join(backup.path, 'family.sqlite'), { readOnly: true })
  try {
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
    assert.ok(db.prepare('SELECT COUNT(*) AS n FROM events').get().n >= 2)
    assert.equal(JSON.parse(db.prepare('SELECT data FROM debug_slot').get().data).box.count, 2)
  } finally { db.close() }
  await f.reopen()
  assert.equal((await f.run({ action: 'backupLocation' })).path, backup.path)
  assert.equal(existsSync(f.root), false)
  await f.run({ action: 'enable' }); assert.equal((await f.try(old)).ok, false)
  assert.equal((await panel(f)).debug.savedAt, null)
  assert.deepEqual((await f.view()).children, [])
  // Verify the archive in place, including the inode-bound private receipts.
  const archived = createFamily({ root: backup.path, now: () => f.now })
  try {
    assert.equal((await archived.request(f.scope, { action: 'enable' })).ok, true)
    const restored = await archived.request(f.scope, { action: 'history', channel: 'user', id: a })
    assert.deepEqual(restored.history, chat.history)
    assert.deepEqual(restored.view.children.map(c => c.id), [a, b])
  } finally { await archived.close() }
})

test('busy or unsafe archive destination never retires a live family', async t => {
  const f = await fixture(t), id = await f.birth(), p = await panel(f)
  await p.send('live')
  const one = await p.reset()
  const reading = f.run({ action: 'history', id, channel: 'user' })
  assert.match((await f.try(one.input)).error, /正在处理/)
  await reading
  const two = await p.reset()
  mkdirSync(two.path, { recursive: true, mode: 0o700 })
  assert.match((await f.try(two.input)).error, /未重置/)
  assert.equal((await f.view()).children[0].id, id)
  assert.equal((await f.run({ action: 'backupLocation' })).path, null)
  await f.reopen(); assert.equal((await f.view()).children[0].id, id)
})

test('exclusive coordinator; workspace boundary; hidden pregnancy, restart, replay and one durable birth', async t => {
  const f = await fixture(t, { templates: ['严谨，喜欢检验'] })
  assert.throws(f.make, /存档被占用/)
  const other = { ...f.scope, workspace: '/different' }
  assert.equal((await f.view(other)).available, false)
  f.claim('external', '音乐', other)
  f.now += 3 * H
  assert.equal((await f.view()).cycle.pregnant, false)
  f.claim('first', '喜欢数学。不要继承原文 AmberMaple。')
  const before = await f.view()
  assert.equal(before.settings.auto, false)
  assert.equal(before.cycle.pregnant, false)
  assert.doesNotMatch(JSON.stringify(before), /pregnancyRevision|dueAt|AmberMaple|数学/)
  assert.equal((await f.try({ action: 'prenatal', text: '早了' })).ok, false)
  await f.reopen()
  f.claim('first', '音乐')
  f.now += 3 * H
  const { traits, pregnancyRevision } = (await f.view()).cycle
  assert.equal(traits, '数学'); assert.match(pregnancyRevision, /^[a-f0-9]{64}$/)
  assert.equal((await f.set({ immersive: true })).hint, '')
  assert.match(f.hint(), /孕早期/)
  await f.run({ action: 'prenatal', text: '跟着节拍数星星', pregnancyRevision })
  f.now += 21 * H
  await Promise.all([f.tick(), f.tick()]); await f.reopen()
  const [{ id, personality }] = (await f.view()).children
  assert.equal(personality, '严谨，喜欢检验')
  assert.equal((await f.try({ action: 'history', channel: 'user', id }, other)).ok, false)
  f.now += 14 * H
  // Rotate out the 256-entry in-memory window. The SQLite idempotency record remains.
  await f.set({ contraception: true })
  for (let i = 0; i < 260; i++) f.claim(`more-${i}`)
  await f.set({ contraception: false }); await f.reopen(); f.claim('first')
  f.now += 24 * H; await f.tick()
  assert.deepEqual((await f.view()).children.map(c => c.id), [id])
  assert.equal(readdirSync(join(f.root, 'nursery')).filter(x => !x.startsWith('.')).length, 1)
  await f.run({ action: 'chat', id, text: '你好' })
  assert.equal(f.calls[0].data.prenatal, '跟着节拍数星星')
  assert.doesNotMatch(JSON.stringify(f.calls), /AmberMaple/)
})

test('two fish, separate audiences, mixed family group and skill retained across sessions', async t => {
  const f = await fixture(t)
  const [id, sibling] = await f.siblings()
  await f.run({ action: 'chat', channel: 'user', id, text: 'LemonCipher' })
  await f.run({ action: 'chat', channel: 'group', id, text: 'RiverGarden' })
  await f.run({ action: 'askMother', id, text: '请妈妈出题' })
  assert.match(JSON.stringify(f.calls.at(-1)), /RiverGarden/)
  assert.doesNotMatch(JSON.stringify(f.calls.slice(1)), /LemonCipher/)
  for (const action of ['history', 'chat', 'askMother']) {
    assert.equal((await f.try({ action, channel: 'mother', id, text: '不允许读' })).ok, false)
  }
  await f.lesson(id, 'goal', '校对合计', 0)
  await f.lesson(id, 'demo', '例如四加二等于六', 1)
  await f.lesson(id, 'practice', '二加二？', 2)
  assert.equal((await f.try({ action: 'lesson', id, step: 'pass', revision: 3 })).ok, false)
  await f.lesson(id, 'correct', '检查计算方向', 3)
  await f.reopen(); f.scope.sessionId = 'B'
  assert.match((await f.try({ action: 'lesson', id, step: 'exam', text: ' 二 加二！！', revision: 4 })).error, /没做过/)
  assert.match((await f.try({ action: 'lesson', id, step: 'exam', text: '新题', revision: 3 })).error, /课程已更新/)
  assert.equal(f.calls.length, 4)
  const { view } = await f.lesson(id, 'exam', '三加五？', 4)
  assert.equal(view.children[0].lesson.answer, '回答5')
  assert.equal(f.calls.at(-1).data.conversation, undefined)
  assert.deepEqual(f.calls.at(-1).data.feedback, ['检查计算方向'])
  assert.doesNotMatch(JSON.stringify(f.calls.at(-1)), /回答4|二加二|RiverGarden|LemonCipher/)
  await f.lesson(id, 'pass', '先列式，再验算', 5)
  await f.reopen()
  assert.equal((await f.view()).children[0].habits.length, 2)
  await f.run({ action: 'chat', channel: 'user', id, text: '再试一次' })
  assert.deepEqual(f.calls.at(-1).data.skills, [{ goal: '校对合计', method: '先列式，再验算' }])
  await f.run({ action: 'chat', channel: 'user', id: sibling, text: '你好' })
  assert.doesNotMatch(JSON.stringify(f.calls.at(-1)), /先列式|校对合计|LemonCipher|RiverGarden/)
  assert.doesNotMatch(JSON.stringify(await f.view()), /LemonCipher|RiverGarden/)
  for (const { o } of f.calls) {
    assert.deepEqual(o.tools, []); assert.equal(o.purpose, 'dsh-mother'); assert.equal(o.sessionId, undefined)
  }
})

test('maternal demonstration, independent exercise and proactive conversation; no automatic grading', async t => {
  const f = await fixture(t)
  const id = await f.birth()
  await f.lesson(id, 'goal', '学会分类', 0)
  await f.set({ auto: true, rounds: 4 })
  for (const stage of ['demo', 'practice', 'practice', 'practice']) {
    await Promise.all([f.tick(), f.tick()])
    assert.equal((await f.view()).children[0].lesson.stage, stage)
    f.now += 6 * H
  }
  assert.equal(f.calls.length, 8)
  assert.equal(f.calls[3].data.demonstration, '回答1')
  assert.equal(f.calls[3].data.conversation, undefined)
  assert.deepEqual(f.calls.map(c => c.data.channel), ['group', 'group', 'group', 'group', 'mother', 'mother', 'group', 'group'])
  assert.match(f.calls[6].o.system, /你是小肥鱼/)
  const { history, view } = await f.run({ action: 'history', id, channel: 'group' })
  assert.equal(history.length, 6)
  assert.doesNotMatch(JSON.stringify(history), /回答5|回答6/)
  assert.equal(view.children[0].lesson.answer, '回答4')
  assert.deepEqual(view.children[0].skills, [])
})

test('round cap, real cache token accounting, offline restart, local midnight and no catch-up', async t => {
  const f = await fixture(t, { timezone: 'America/New_York', rounds: 1 })
  const [a, b] = await f.siblings()
  await f.run({ action: 'sleep', id: b })
  await f.set({ auto: true })
  await Promise.all([f.tick(), f.tick()]); await f.reopen(); await f.tick()
  let [first, second] = (await f.view()).children
  assert.equal(f.calls.length, 2)
  assert.equal(first.budget.rounds, 0); assert.equal(first.budget.tokens, 500_000 - 320)
  assert.equal(first.budget.paused, true); assert.equal(second.budget.rounds, 1)
  await f.run({ action: 'chat', id: a, text: '额度之外的主动消息' })
  await f.run({ action: 'wake', id: b }); await f.tick()
  assert.equal(f.calls.length, 5)
  assert.equal((await f.view()).children[0].budget.tokens, 500_000 - 320)
  await f.run({ action: 'sleep', id: a })
  assert.equal(first.budget.resetAt, Date.UTC(2026, 0, 4, 5))
  f.now = first.budget.resetAt - 1; await f.tick(); assert.equal(f.calls.length, 5)
  f.now++; await f.tick(); assert.equal(f.calls.length, 7)
  ;[first, second] = (await f.view()).children
  assert.equal(first.sleeping, true); assert.equal(first.budget.rounds, 1); assert.equal(second.budget.rounds, 0)
  f.now += 10 * 24 * H; await f.tick(); assert.equal(f.calls.length, 9)
  assert.equal((await f.view()).children[0].sleeping, true)
})

test('token cap before rounds, insufficient preflight, unknown usage and subscription hold', async t => {
  const f = await fixture(t, { rounds: 3 })
  const [a, b] = await f.siblings()
  await f.run({ action: 'sleep', id: b }); await f.set({ auto: true }); await f.tick()
  const [first, second] = (await f.set({ tokens: 320 })).children
  assert.equal(first.budget.rounds, 2); assert.equal(first.budget.tokens, 0); assert.equal(first.budget.paused, true)
  assert.equal(second.budget.tokens, 320)
  await f.run({ action: 'wake', id: b }); await f.tick()
  assert.match((await f.view()).children[1].hint, /额度不足/)
  assert.equal(f.calls.length, 2)
  f.now = first.budget.resetAt
  f.usage = data => data.name === first.name ? null : usage
  await f.set({ tokens: 500_000 }); await f.tick()
  const items = (await f.view()).children
  assert.equal(items[0].id, a); assert.equal(items[0].budget.tokens, 0); assert.equal(items[0].budget.paused, true)
  assert.equal(items[1].budget.tokens, 500_000 - 320); assert.equal(items[1].budget.paused, false)
  assert.equal(f.calls.length, 5, 'cannot attempt reply after unmetered first call')
  await f.reopen(); await f.tick(); assert.equal(f.calls.length, 5)
  const bad = await f.set({ provider: 'openai-codex', model: 'example' })
  assert.match(bad.error, /不支持/)
  f.now += 24 * H; await f.tick(); assert.equal(f.calls.length, 5)
})

test('sleep cancels a live tutor; close/reopen never charges the interrupted pair twice', async t => {
  const f = await fixture(t)
  const id = await f.birth(), entered = Promise.withResolvers()
  f.reply = (_, i, signal) => {
    entered.resolve()
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('cancel')), { once: true }))
  }
  await f.set({ auto: true })
  const active = f.tick(); await entered.promise
  assert.match((await f.try({ action: 'releasePlan', id })).error, /忙/)
  assert.equal((await f.try({ action: 'settings', patch: { tokens: 12345 } })).ok, false)
  await f.run({ action: 'sleep', id }); await active
  await f.reopen(); await f.run({ action: 'wake', id }); await f.tick()
  assert.equal(f.calls.length, 1)
  assert.equal((await f.view()).children[0].budget.paused, true)
})

test('release challenge is targeted, time-limited and durable, never erases the sibling or mother', async t => {
  const f = await fixture(t, { limit: 2 })
  const [id, b] = await f.siblings()
  assert.equal((await f.view()).settings.contraception, true)
  const plan = async () => (await f.run({ action: 'releasePlan', id })).confirm
  const release = token => ({ action: 'release', id, token, keep: true })
  await f.run({ action: 'chat', id, channel: 'user', text: 'PrivateOwl' })
  await f.run({ action: 'chat', id: b, channel: 'user', text: 'FreshWater' })
  const p = await plan()
  assert.doesNotMatch(JSON.stringify(p.keepsake), /PrivateOwl/)
  assert.equal((await f.try(release(p.token), { ...f.scope, sessionId: 'B' })).ok, false)
  assert.equal((await f.try({ ...release(p.token), id: b })).ok, false)
  f.now += 120_000
  assert.equal((await f.try(release(p.token))).ok, false)
  const old = await plan(); await f.run({ action: 'rename', id, text: '珊瑚' })
  assert.equal((await f.try(release(old.token))).ok, false)
  const current = await plan(), input = release(current.token)
  const results = await Promise.all([f.try(input), f.try(input)])
  assert.equal(results.filter(r => r.ok).length, 1)
  assert.deepEqual(results.find(r => r.ok).keepsake, current.keepsake)
  await f.reopen(); await f.tick()
  assert.equal((await f.try(input)).ok, false)
  assert.equal(existsSync(f.room(id)), false); assert.equal(existsSync(f.room(b)), true)
  assert.equal(existsSync(f.scope.workspace), true)
  const { history, view } = await f.run({ action: 'history', id: b, channel: 'user' })
  assert.equal(history[0].text, 'FreshWater')
  assert.equal(view.settings.contraception, true)
  assert.equal((await f.set({ contraception: false })).settings.contraception, false)
})

test('a change before confirmation refuses the release without blocking siblings', async t => {
  const f = await fixture(t)
  const [id, b] = await f.siblings()
  const { confirm } = await f.run({ action: 'releasePlan', id })
  // A change before the release must reject even the initial load.
  const stranger = join(f.room(id), 'unexpected')
  writeFileSync(stranger, 'not ours', { flag: 'wx' })
  assert.equal((await f.try({ action: 'release', id, token: confirm.token, keep: false })).ok, false)
  await f.reopen()
  const v = await f.set({ auto: true })
  assert.ok(v.error); assert.deepEqual(v.children.map(x => x.id), [b])
  await assert.rejects(f.tick())
  assert.equal(f.calls.length, 2); assert.equal(existsSync(stranger), true)
  assert.equal(realpathSync(stranger), join(f.root, 'nursery', id, 'unexpected'))
  unlinkSync(stranger)
  await f.tick(); assert.equal((await f.view()).children.length, 2)
})

test('a committed release remains retired through a failed cleanup and a host restart', async t => {
  const f = await fixture(t)
  const [id, b] = await f.siblings()
  const { confirm } = await f.run({ action: 'releasePlan', id })
  const stranger = join(f.room(id), 'late-file')
  // Fault injection only: run the real SQLite COMMIT, then introduce an
  // unknown file before the worker can delete the already retired room.
  const exec = DatabaseSync.prototype.exec
  let introduced = false
  const hook = t.mock.method(DatabaseSync.prototype, 'exec', function (sql) {
    const result = exec.call(this, sql)
    if (sql === 'COMMIT' && !introduced) {
      writeFileSync(stranger, 'not ours', { flag: 'wx' })
      introduced = true
    }
    return result
  })
  const result = await f.run({ action: 'release', id, token: confirm.token, keep: true })
  hook.mock.restore()
  assert.equal(introduced, true); assert.equal(result.pending, true)
  assert.deepEqual(result.keepsake, confirm.keepsake)
  await f.reopen(); await f.tick()
  const pending = await f.view()
  assert.match(pending.error, /尚未清除/)
  assert.deepEqual(pending.children.map(c => c.id), [b])
  assert.equal((await f.try({ action: 'chat', id, text: 'still there?' })).ok, false)
  assert.equal(f.calls.length, 0)
  assert.equal(realpathSync(stranger), join(f.root, 'nursery', id, 'late-file'))
  unlinkSync(stranger)
  await f.tick(); await f.reopen()
  assert.equal(existsSync(f.room(id)), false); assert.equal(existsSync(f.room(b)), true)
  assert.equal((await f.view()).error, undefined)
})

test('civil midnight on 23h and 25h days, fractional-zone offset', () => {
  for (const [at, zone, hours] of [
    ['2026-03-08T05:00Z', 'America/New_York', 23], ['2026-11-01T04:00Z', 'America/New_York', 25],
    ['2026-01-01T18:15Z', 'Asia/Kathmandu', 24],
  ]) {
    const time = Date.parse(at), next = midnight(time, zone)
    assert.equal((next - time) / H, hours)
    assert.equal(day(time, zone), day(next - 1, zone)); assert.notEqual(day(time, zone), day(next, zone))
  }
})

test('untrusted completion flags and inconsistent metering fail closed', async () => {
  const req = { system: 's', messages: [{ content: [{ text: 'x' }] }], tools: [], maxTokens: 100 }
  const route = { provider: 'fixture', model: 'test' }, signal = new AbortController().signal
  const run = (u, extra = []) => generate(async function *() {
    yield { type: 'text-delta', index: 0, text: '好' }
    yield { type: 'usage', usage: u }
    yield* extra
    yield { type: 'finish', reason: { kind: 'stop' } }
  }, route, req, signal)
  for (const u of [null, {}, { ...usage, totalTokens: 130 }, { inputTokens: 1, outputTokens: 101 },
    { inputTokens: 9_999_999, outputTokens: 10 }, { outputTokens: 2, inputTokens: 0 }]) {
    assert.equal((await run(u)).tokens, null)
  }
  for (const bad of [{ type: 'usage', usage }, { type: 'tool-call-delta' }, { type: 'finish', reason: { kind: 'stop' } }]) {
    await assert.rejects(run(usage, [bad]))
  }
  const llm = { prepareCall: async () => ({ context: { contextWindow: 20 }, stream: () => assert.fail('over context') }) }
  await assert.rejects(Array.fromAsync(familyStream(llm, { ...route, ...req, signal })), /上下文/)
})
