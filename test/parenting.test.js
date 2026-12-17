import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, mkdtempDisposableSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { createFamily } from '../lib/family.js'
import { openJournal } from '../lib/journal.js'
import { createMounts } from '../lib/mounts.js'
import { Notice } from '../lib/policy.js'
import { createRooms } from '../lib/rooms.js'

const H = 3_600_000

// Real journal, isolated nursery and per-fish files. Never use a host registry,
// LLM or plugin service. As in DSH, create returns the existing entity by path.
async function fixture(t, { tickBeforeEnable = false } = {}) {
  const tmp = mkdtempDisposableSync('/tmp/dsh-mother-parenting-'), before = lstatSync(tmp.path)
  const base = realpathSync(tmp.path)
  assert.match(base, /^\/tmp\/dsh-mother-parenting-[a-zA-Z0-9]{6}$/)
  assert.equal(base, tmp.path)
  let family
  t.after(async () => {
    await family?.close()
    assert.equal(realpathSync(tmp.path), base)
    const after = lstatSync(tmp.path)
    assert.equal(after.dev, before.dev); assert.equal(after.ino, before.ino)
    tmp.remove()
  })
  const root = join(base, 'family'), workspace = join(base, 'mother')
  mkdirSync(workspace)
  const scope = { workspace, provider: 'fixture', model: 'test', sessionId: 'A' }
  const f = { scope, now: Date.UTC(2026, 0, 1), calls: 0, offline: false, lists: 0 }
  const records = new Map()
  const ctx = { workspaceRegistry: {
    list() { f.lists++; return [...records.values()] },
    async create(path, title) {
      if (f.offline) throw new Error('registry unavailable')
      const existing = this.list().find(w => w.path === path)
      if (existing) return existing
      const w = { id: randomUUID(), path, title, async setTitle(title) { this.title = title } }
      records.set(w.id, w)
      return w
    },
    async delete(id) { return records.delete(id) },
  } }
  const make = () => createFamily({ root, now: () => f.now, random: () => 0.1,
    rooms: createRooms({ root, ctx }), mounts: createMounts(ctx),
    async *stream() {
      f.calls++
      yield { type: 'text-delta', index: 0, text: 'PrivateReply' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  })
  family = make()
  f.ready = () => family.ready()
  await f.ready()
  if (tickBeforeEnable) await family.tick()
  assert.equal(f.lists, 0); assert.equal(existsSync(root), false)
  f.reopen = async inspect => {
    await family.close()
    if (inspect) {
      const db = openJournal(root)
      try { inspect(db) } finally { db.close() }
    }
    family = make()
  }
  f.request = (input, target = scope) => family.request(target, input)
  f.owner = async input => {
    const result = await f.request(input)
    assert.ok(result.ok, `${input.action}: ${result.error}`)
    return result
  }
  f.view = async () => (await f.owner({ action: 'view' })).view
  f.parent = (input, target = scope, recheck) => family.parent(target, input, recheck)
  f.room = (id, input, signal) => family.room(id, input, signal)
  f.attach = (id, header, fresh) => family.attach(id, header, fresh)
  f.claim = (id = 'first') => family.claim(scope, { id, now: f.now, text: '数学 PrivatePrompt' })
  f.tick = () => family.tick()
  f.birth = async (id = 'first') => {
    f.claim(id); f.now += 24 * H; await f.tick()
    return (await f.view()).children.at(-1)
  }
  const { view } = await f.owner({ action: 'enable', mode: 'fast', timezone: 'UTC' })
  assert.equal(view.error, undefined, 'a new family has no failed room registrations')
  return f
}

test('owner: hidden pregnancy is not probeable; birth and rename preserve the story and workspace', async t => {
  const f = await fixture(t)
  const probe = async () => {
    const results = []
    for (const action of ['story', 'nickname', 'suggest', 'prenatal', 'rename']) {
      const result = await f.request({ action, text: '太早了' })
      assert.equal(result.ok, false); results.push(result)
    }
    return results
  }
  const empty = await probe()
  f.claim(); f.now += 3 * H - 1
  assert.deepEqual(await probe(), empty)
  assert.doesNotMatch(JSON.stringify(await f.view()), /pregnancyRevision|dueAt|数学|PrivatePrompt/)
  f.now++
  const { pregnancyRevision } = (await f.view()).cycle
  assert.match(pregnancyRevision, /^[a-f0-9]{64}$/)
  await f.owner({ action: 'nickname', text: '豆豆', pregnancyRevision })
  await f.reopen()
  assert.equal((await f.view()).cycle.pregnancyRevision, pregnancyRevision)
  await f.owner({ action: 'suggest', text: '夏至', reason: '白天最长', pregnancyRevision })
  await f.owner({ action: 'prenatal', text: '一起数星星', pregnancyRevision })
  const { story } = await f.owner({ action: 'story' })
  assert.deepEqual(story, { nickname: '豆豆', names: [],
    candidates: [{ name: '夏至', reason: '白天最长', by: 'owner', at: f.now }],
    notes: [{ text: '一起数星星', by: 'owner', at: f.now }] })
  assert.equal((await f.request({ action: 'rename', text: '夏至' })).ok, false)
  f.now += 21 * H
  assert.deepEqual(await probe(), empty, 'no edits at the due date, even before delivery runs')
  assert.equal('pregnancyRevision' in (await f.view()).cycle, false)
  assert.equal((await f.request({ action: 'prenatal', text: '迟到了', pregnancyRevision })).ok, false)
  await f.tick()
  const [{ id, name, room }] = (await f.view()).children
  assert.equal(name, '豆豆'); assert.equal(room.ready, true)
  assert.deepEqual((await f.owner({ action: 'story', id })).story, story)
  await f.owner({ action: 'rename', id, text: '夏至', reason: '选定了' })
  await f.reopen()
  const [saved] = (await f.view()).children
  assert.equal(saved.id, id); assert.equal(saved.name, '夏至'); assert.equal(saved.nickname, '豆豆')
  assert.deepEqual(saved.room, { ...room, title: '小鱼 · 夏至' })
  assert.deepEqual((await f.owner({ action: 'story', id })).story, { ...story,
    names: [{ name: '夏至', previous: '豆豆', reason: '选定了', by: 'owner', at: f.now }] })
})

test('prenatal edits cannot follow the user into a different pregnancy', async t => {
  const f = await fixture(t)
  f.claim(); f.now += 3 * H
  const previous = (await f.parent({ action: 'status' })).cycle.pregnancyRevision
  assert.ok(previous)
  f.now += 21 * H; await f.tick()
  f.now += 14 * H; f.claim('second'); f.now += 3 * H
  const current = (await f.view()).cycle.pregnancyRevision
  assert.ok(current); assert.notEqual(current, previous)
  assert.equal((await f.parent({ action: 'status' })).cycle.pregnancyRevision, current)
  for (const action of ['nickname', 'suggest', 'prenatal']) {
    for (const pregnancyRevision of [undefined, previous]) {
      const stale = { action, text: '上一胎的草稿', pregnancyRevision }
      assert.equal((await f.request(stale)).ok, false)
      await assert.rejects(f.parent(stale), Notice)
    }
  }
  assert.deepEqual((await f.owner({ action: 'story' })).story, { nickname: '', names: [], candidates: [], notes: [] })
  await f.parent({ action: 'prenatal', text: '新的歌', pregnancyRevision: current })
  assert.equal((await f.owner({ action: 'story' })).story.notes[0].text, '新的歌')
})

test('ready restores rooms without advancing a due pregnancy or invoking autonomous tuition', async t => {
  const f = await fixture(t, { tickBeforeEnable: true }), { id } = await f.birth()
  await f.owner({ action: 'settings', patch: { auto: true } })
  f.now += 14 * H; f.claim('second'); f.now += 24 * H
  await f.reopen()
  const before = f.lists
  await f.ready()
  assert.ok(f.lists > before)
  assert.equal((await f.room(id, { action: 'status' })).id, id)
  const { cycle, children } = await f.view()
  assert.equal(cycle.pregnant, true); assert.equal('pregnancyRevision' in cycle, false)
  assert.deepEqual(children.map(c => c.id), [id]); assert.equal(f.calls, 0)
})

test('a failed room registration is retried without another birth or coordinator restart', async t => {
  const f = await fixture(t)
  f.offline = true
  const { id, room } = await f.birth()
  assert.equal(room.ready, false)
  await assert.rejects(f.room(id, { action: 'status' }), Notice)
  f.offline = false
  await f.tick()
  const { children } = await f.view()
  assert.deepEqual(children.map(c => c.id), [id])
  assert.equal(children[0].room.ready, true)
})

test('mother: public cycle only; formal naming needs this call’s explicit delegation', async t => {
  const f = await fixture(t)
  f.claim()
  const hidden = await f.parent({ action: 'status' })
  assert.equal(hidden.cycle.pregnant, false); assert.deepEqual(hidden.children, [])
  assert.doesNotMatch(JSON.stringify(hidden), /pregnancyRevision|dueAt|noticedAt|数学|PrivatePrompt/)
  for (const action of ['story', 'nickname', 'suggest', 'prenatal']) {
    await assert.rejects(f.parent({ action, text: '太早了' }), Notice)
  }
  f.now += 3 * H
  const { pregnant, pregnancyRevision } = (await f.parent({ action: 'status' })).cycle
  assert.equal(pregnant, true); assert.equal(pregnancyRevision, (await f.view()).cycle.pregnancyRevision)
  await f.parent({ action: 'nickname', text: '团团', pregnancyRevision })
  await f.parent({ action: 'suggest', text: '小满', reason: '知足', pregnancyRevision })
  await f.owner({ action: 'prenatal', text: '看星星', pregnancyRevision })
  await f.parent({ action: 'prenatal', text: '听海浪', pregnancyRevision })
  await assert.rejects(f.parent({ action: 'rename', text: '小满', pregnancyRevision, delegated: true }), Notice)
  const { story } = await f.parent({ action: 'story' })
  assert.equal(story.candidates[0].by, 'mother')
  assert.deepEqual(story.notes.map(n => n.by), ['owner', 'mother'])
  f.now += 21 * H; await f.tick()
  const [{ id }] = (await f.parent({ action: 'status' })).children
  await assert.rejects(f.parent({ action: 'report' }), Notice)
  const report = await f.parent({ action: 'report', id })
  assert.equal(report.name, '团团'); assert.equal(report.prenatal, '看星星\n听海浪')
  assert.deepEqual((await f.owner({ action: 'story', id })).story, story)
  const input = { action: 'rename', id, text: '小满' }
  await assert.rejects(f.parent(input), Notice)
  for (const delegated of [false, 1, 'true', null]) {
    await assert.rejects(f.parent({ ...input, delegated }), Notice)
  }
  for (const text of ['', '\u200b', '一\n二', '长'.repeat(33)]) {
    await assert.rejects(f.parent({ ...input, delegated: true, text }), Notice)
  }
  assert.deepEqual((await f.parent({ action: 'story', id })).story.names, [])
  await f.parent({ ...input, delegated: true })
  const { names } = (await f.owner({ action: 'story', id })).story
  assert.deepEqual(names.map(n => [n.previous, n.name, n.by]), [['团团', '小满', 'delegated']])
  assert.equal((await f.view()).children[0].room.title, '小鱼 · 小满')
  await assert.rejects(f.parent({ ...input, text: '夏至' }), Notice)
  assert.equal(f.calls, 0)
})

test('status distinguishes siblings by birth and id; a contextual choice affects only its live target', async t => {
  const f = await fixture(t), a = await f.birth()
  f.now += 14 * H
  const b = await f.birth('second')
  for (const { id } of [a, b]) await f.owner({ action: 'rename', id, text: '团团' })
  const { children } = await f.parent({ action: 'status' })
  assert.ok(children[0].bornAt < children[1].bornAt)
  const rename = { action: 'rename', delegated: true, text: 'Luna May' }
  await assert.rejects(f.parent(rename), Notice)
  await assert.rejects(f.parent({ ...rename, id: randomUUID() }), Notice)
  await f.parent({ ...rename, id: children[1].id })
  assert.deepEqual((await f.view()).children.map(c => [c.id, c.name]), [[a.id, '团团'], [b.id, 'Luna May']])
})

test('per-call attribution allows original stories and lessons without an owner transcript or extra calls', async t => {
  const f = await fixture(t)
  f.claim(); f.now += 3 * H
  const { pregnancyRevision } = (await f.parent({ action: 'status' })).cycle
  const note = { action: 'prenatal', text: '小贝壳把第一朵浪花藏在了耳朵里。', pregnancyRevision, delegated: true }
  await f.parent(note)
  await f.parent({ action: 'prenatal', text: '晚安，宝贝。', pregnancyRevision })
  await f.parent({ action: 'suggest', text: '听海', pregnancyRevision, delegated: true })
  const { story } = await f.parent({ action: 'story' })
  assert.equal(story.candidates[0].by, 'delegated')
  assert.deepEqual(story.notes.map(n => n.by), ['delegated', 'mother'])
  assert.equal(story.notes[0].text, note.text)
  f.now += 21 * H; await f.tick()
  const [{ id }] = (await f.view()).children
  const message = { action: 'message', id, text: '晚安' }
  assert.equal((await f.parent({ ...message, delegated: true })).message.by, 'delegated')
  assert.equal((await f.parent(message)).message.by, 'mother')
  await f.parent({ action: 'study', step: 'goal', id, text: '画星星', revision: 0, delegated: true })
  assert.match(JSON.stringify((await f.parent({ action: 'report', id })).progress), /妈妈受托/)
  assert.equal(f.calls, 0)
})

test('group messages are signed, shared with this fish only, and separate from private chat and admin actions', async t => {
  const f = await fixture(t), { id, room } = await f.birth()
  const childScope = { ...f.scope, workspace: room.path, childId: id }
  const chat = await f.owner({ action: 'chat', channel: 'user', id, text: 'PrivateQuestion' })
  assert.equal(chat.history.at(-1).text, 'PrivateReply')
  for (const input of [
    { action: 'history', channel: 'user', id }, { action: 'chat', channel: 'user', text: '偷看', id },
    { action: 'settings', patch: { enabled: false } }, { action: 'debug', op: 'open' },
    { action: 'sleep', id }, { action: 'releasePlan', id }, { action: 'release', id },
  ]) await assert.rejects(f.parent({ ...input, delegated: true }), Notice)
  await assert.rejects(f.parent({ action: 'status' }, childScope), Notice)
  assert.equal((await f.request({ action: 'report', id }, childScope)).ok, false)
  await f.owner({ action: 'message', id, text: '先读题' })
  await f.parent({ action: 'message', id, text: '再画图' })
  assert.equal((await f.view()).children[0].pending, false)
  for (const [action, text] of [['message', '好的'], ['help', '从哪开始？'], ['work', '我画了三角形']]) {
    await f.room(id, { action, text })
    const view = await f.view(), status = await f.parent({ action: 'status' })
    assert.equal(view.children[0].pending, true); assert.equal(status.children[0].pending, true)
    if (action !== 'message') assert.match(view.hint, action === 'help' ? /求助/ : /作品/)
    assert.doesNotMatch(JSON.stringify([view, status]), /从哪开始|我画了三角形|PrivateQuestion|PrivateReply/)
  }
  const status = await f.room(id, { action: 'status' })
  const report = await f.parent({ action: 'report', id })
  assert.deepEqual(status.group, report.group)
  assert.deepEqual(status.group, (await f.owner({ action: 'history', channel: 'group', id })).history)
  assert.deepEqual(status.group.map(m => [m.from, m.kind, m.text]), [
    ['user', 'message', '先读题'], ['mother', 'message', '再画图'], ['child', 'message', '好的'],
    ['child', 'help', '从哪开始？'], ['child', 'work', '我画了三角形'],
  ])
  assert.doesNotMatch(JSON.stringify([status, report, await f.parent({ action: 'status' })]), /PrivateQuestion|PrivateReply/)
  await f.parent({ action: 'message', id, text: '看到了' })
  assert.equal((await f.view()).children[0].pending, false)
  assert.equal(f.calls, 1, 'only the explicit private chat used the local stream')
})

test('both parents teach; only the native child can submit against the current assignment', async t => {
  const f = await fixture(t), { id } = await f.birth()
  const study = (step, revision, text) => ({ action: 'study', id, step, revision, text })
  await f.owner(study('goal', 0, '加法'))
  await f.parent(study('demo', 1, '一加一等于二'))
  await f.parent(study('practice', 2, '二加三等于几？'))
  const assigned = await f.room(id, { action: 'status' })
  assert.equal(assigned.lesson.question, '二加三等于几？')
  await assert.rejects(f.parent(study('submit', 3, '代答')), Notice)
  assert.equal((await f.request(study('submit', 3, '代答'))).ok, false)
  await f.room(id, { action: 'work', text: '草稿' })
  await assert.rejects(f.room(id, { action: 'submit', revision: 2, text: '过期' }), Notice)
  await f.room(id, { action: 'submit', revision: assigned.lesson.revision, text: '答案是五' })
  await assert.rejects(f.room(id, { action: 'submit', revision: 3, text: '重复' }), Notice)
  assert.equal((await f.parent({ action: 'report', id })).answer, '答案是五')
  await f.owner(study('correct', 4, '再说说方法'))
  await f.parent(study('exam', 5, '三加四等于几？'))
  const exam = await f.room(id, { action: 'status' })
  assert.equal(exam.lesson.revision, 6); assert.doesNotMatch(JSON.stringify(exam), /答案是五/)
  await f.room(id, { action: 'submit', revision: 6, text: '从三数四次，得七' })
  assert.equal((await f.owner({ action: 'report', id })).answer, '从三数四次，得七')
  await f.parent(study('pass', 7, '从第一个数往后数'))
  assert.deepEqual((await f.room(id, { action: 'status' })).skills, [{ goal: '加法', method: '从第一个数往后数' }])
  assert.equal(f.calls, 0)
})

test('native rooms isolate siblings, reject explicit target overrides, and stop on sleep or pause', async t => {
  const f = await fixture(t), { id } = await f.birth()
  f.now += 14 * H
  const { id: other } = await f.birth('second')
  assert.notEqual(id, other)
  await assert.rejects(f.parent({ action: 'rename', id, text: '小满' }), Notice)
  await f.parent({ action: 'message', id, text: '只给老大' })
  await assert.rejects(f.room(other, { action: 'write', path: 'cancel.txt', content: '中止' }, AbortSignal.abort()), Notice)
  await f.room(id, { action: 'write', path: 'draft.txt', content: '第一稿' })
  assert.deepEqual((await f.room(id, { action: 'list' })).entries.map(e => e.name), ['draft.txt'])
  assert.deepEqual((await f.room(other, { action: 'status' })).group, [])
  assert.deepEqual((await f.room(other, { action: 'list' })).entries, [])
  for (const input of [
    { action: 'read', path: 'draft.txt' }, { action: 'read', path: `../${id}/draft.txt` },
    { action: 'status', id }, { action: 'message', id, text: '冒名' }, { action: 'read', id, path: 'draft.txt' },
    { action: 'history', channel: 'user' }, { action: 'rename', text: '擅自改名' },
  ]) await assert.rejects(f.room(other, input), Notice)
  await f.room(other, { action: 'write', path: 'draft.txt', content: '第二稿' })
  await f.owner({ action: 'sleep', id })
  await assert.rejects(f.room(id, { action: 'status' }), Notice)
  await assert.rejects(f.room(id, { action: 'read', path: 'draft.txt' }), Notice)
  assert.equal((await f.room(other, { action: 'read', path: 'draft.txt' })).content, '第二稿')
  await f.owner({ action: 'wake', id })
  await f.owner({ action: 'settings', patch: { enabled: false } })
  await assert.rejects(f.room(id, { action: 'write', path: 'draft.txt', content: '不应覆盖' }), Notice)
  await assert.rejects(f.room(other, { action: 'message', text: '暂停中' }), Notice)
  await f.owner({ action: 'enable' })
  assert.equal((await f.room(id, { action: 'read', path: 'draft.txt' })).content, '第一稿')
  assert.deepEqual((await f.room(other, { action: 'status' })).group, [])
})

test('native session headers stay bound to the original child across restarts; leaving retires access', async t => {
  const f = await fixture(t), { id, room } = await f.birth()
  const header = { id: randomUUID(), createdAt: f.now, cwd: room.path }
  assert.equal(f.attach(id, header, false), false, 'do not adopt a pre-existing session')
  assert.equal(f.attach(id, header, true), true)
  f.now += 14 * H
  const other = await f.birth('second')
  await f.reopen(); await f.tick()
  assert.equal(f.attach(id, header, false), true)
  assert.equal(f.attach(id, { ...header, createdAt: f.now }, true), false)
  assert.equal(f.attach(other.id, { ...header, cwd: other.room.path }, true), false)
  const { confirm } = await f.owner({ action: 'releasePlan', id })
  const release = { action: 'release', id, token: confirm.token, keep: false }
  await assert.rejects(f.parent({ ...release, delegated: true }), Notice)
  const { view } = await f.owner(release)
  assert.deepEqual(view.children.map(c => c.id), [other.id])
  assert.equal(f.attach(id, header, false), false)
  await assert.rejects(f.room(id, { action: 'status' }), Notice)
  assert.equal((await f.room(other.id, { action: 'status' })).id, other.id)
})

test('mother can switch only granted note modes; shared and independent books stay separate', async t => {
  const f = await fixture(t), { id, mountsRevision } = await f.birth()
  const mount = { action: 'mount', id, plugin: 'family-notes', mountsRevision, mode: 'independent' }
  const list = { action: 'notes', op: 'list' }
  await assert.rejects(f.room(id, list), Notice)
  await assert.rejects(f.parent(mount), Notice)
  await assert.rejects(f.parent({ ...mount, delegated: true }), Notice)
  await assert.rejects(f.parent({ ...mount, delegated: true, grants: ['independent'] }), Notice)
  const grant = await f.owner({ ...mount, grants: ['shared'] })
  await f.room(id, { action: 'notes', op: 'append', text: 'PrivateNotebook' })
  assert.deepEqual((await f.parent(list)).notes, [])
  const current = await f.parent({ action: 'mounts', id })
  assert.equal(current.mountsRevision, grant.mountsRevision)
  assert.doesNotMatch(JSON.stringify([current, await f.room(id, { action: 'status' })]), /PrivateNotebook/)
  const share = { ...mount, mode: 'shared', mountsRevision: current.mountsRevision }
  await assert.rejects(f.parent({ ...share, mode: 'inherit' }), Notice)
  await assert.rejects(f.parent({ ...share, grants: ['shared', 'inherit'] }), Notice)
  const shared = await f.parent(share)
  await assert.rejects(f.parent(share), Notice, 'an old grant revision is not reusable')
  await f.parent({ action: 'notes', op: 'append', text: '妈妈的便签' })
  await f.room(id, { action: 'notes', op: 'append', text: '小鱼的便签' })
  await f.reopen(); await f.tick()
  for (const book of [await f.room(id, list), await f.parent(list)]) {
    assert.deepEqual(book.notes.map(n => n.text), ['妈妈的便签', '小鱼的便签'])
  }
  const outdated = await f.request({ ...mount, grants: [], mountsRevision: shared.mountsRevision })
  assert.equal(outdated.ok, false); assert.match(outdated.error, /授权已变化/)
  const latest = await f.owner({ action: 'mounts', id })
  assert.deepEqual(permissions(latest), { mode: 'shared', grants: ['shared'] })
  const revoked = await f.owner({ ...mount, grants: [], mountsRevision: latest.mountsRevision })
  assert.deepEqual((await f.room(id, list)).notes.map(n => n.text), ['PrivateNotebook'])
  await assert.rejects(f.parent({ ...share, mountsRevision: revoked.mountsRevision }), Notice)
  assert.equal(f.calls, 0)
})

const switchChat = (view, chatPermissions) => ({ action: 'settings', settingsRevision: view.settingsRevision, patch: { chatPermissions } })
const grantNotes = ({ id, mountsRevision }, patch) => ({ action: 'mount', id, plugin: 'family-notes', delegated: true, mountsRevision, ...patch })
const permissions = result => {
  const { mode, grants } = result.mounts.find(p => p.id === 'family-notes')
  return { mode, grants }
}

test('old families default to off without rewriting the journal; opt-in survives restart and pause, revisions do not', async t => {
  const f = await fixture(t), { id } = await f.birth()
  let original
  await f.reopen(db => {
    db.commit(db.state, s => { delete s.settings.chatPermissions; delete s.mountPolicyEpoch })
    original = structuredClone(db.state)
  })
  await f.ready()
  const old = await f.view()
  assert.equal(old.settings.chatPermissions, false)
  assert.equal((await f.parent({ action: 'status' })).chatPermissions, false)
  await assert.rejects(f.parent(grantNotes(old.children[0], { mode: 'shared' })), /预授权/)
  await f.reopen(db => assert.deepEqual(db.state, original))
  await f.ready()
  const view = await f.view(), optIn = switchChat(view, true)
  assert.equal((await f.request({ ...optIn, settingsRevision: undefined })).ok, false)
  await assert.rejects(f.parent({ ...optIn, delegated: true }), Notice)
  const on = (await f.owner(optIn)).view
  assert.equal(on.settings.chatPermissions, true)
  assert.deepEqual(on.cycle, old.cycle)
  const beforeRestart = grantNotes(on.children[0], { mode: 'shared' })
  await f.reopen(db => {
    assert.equal(db.state.settings.chatPermissions, true)
    assert.deepEqual(db.state.cycle, original.cycle)
  })
  await f.ready()
  assert.equal((await f.parent({ action: 'status' })).chatPermissions, true)
  await assert.rejects(f.parent(beforeRestart), /已变化/)
  const current = await f.view(), beforePause = grantNotes(current.children[0], { mode: 'independent' })
  await f.owner({ action: 'settings', patch: { enabled: false } })
  await assert.rejects(f.parent(beforePause), Notice)
  assert.equal((await f.request({ action: 'enable', chatPermissions: true })).ok, false)
  const resumed = (await f.owner({ action: 'enable' })).view
  assert.equal(resumed.settings.chatPermissions, true)
  assert.notEqual(resumed.settingsRevision, current.settingsRevision)
  await assert.rejects(f.parent(beforePause), /已变化/)
  assert.deepEqual(permissions(await f.parent({ action: 'mounts', id })), { mode: 'off', grants: [] })
  assert.equal(f.calls, 0)
})

test('chat changes only the requested fish, preserves omitted fields, and never lets a child grant access', async t => {
  const f = await fixture(t), { id } = await f.birth()
  f.now += 14 * H
  const sibling = await f.birth('younger')
  const enabled = (await f.owner(switchChat(await f.view(), true))).view
  const inspect = who => f.parent({ action: 'mounts', id: who })
  const first = enabled.children[0], second = await inspect(sibling.id)
  const start = grantNotes(first, { mode: 'independent' })
  assert.equal(second.chatPermissions, true)
  for (const patch of [{ delegated: 'true' }, { delegated: false }, { delegated: undefined }, { mode: 'global' },
    { grants: ['shared', 'shared'] }, { grants: null }, { grants: 'off' }, { plugin: 'dsh-prime-memory' },
    { id: sibling.id }, { mountsRevision: second.mountsRevision }]) await assert.rejects(f.parent({ ...start, ...patch }), Notice)
  await assert.rejects(f.parent(start, { ...f.scope, workspace: '/other' }), Notice)
  await assert.rejects(f.parent(start, { ...f.scope, childId: id }), Notice)
  await assert.rejects(f.room(id, { action: 'mount', plugin: 'family-notes', delegated: true, mode: 'shared' }), Notice)
  await assert.rejects(f.room(id, switchChat(enabled, true)), Notice)
  const change = (snapshot, patch) => f.parent(grantNotes({ id, ...snapshot }, patch))
  const current = await f.parent(start)
  assert.deepEqual(permissions(current), { mode: 'independent', grants: [] })
  const allow = await change(current, { grants: ['independent', 'off'] })
  assert.deepEqual(permissions(allow), { mode: 'independent', grants: ['independent', 'off'] })
  await assert.rejects(change(current, { grants: ['shared'] }), /已变化/)
  const shared = await change(allow, { mode: 'shared' })
  assert.deepEqual(permissions(shared), { mode: 'shared', grants: ['independent', 'off'] })
  const revoke = await change(shared, { grants: [] })
  assert.deepEqual(permissions(revoke), { mode: 'shared', grants: [] })
  await assert.rejects(change(revoke, { delegated: false, mode: 'independent' }), /预授权/)
  assert.deepEqual((await f.room(id, { action: 'status' })).mounts, [{ id: 'family-notes', mode: 'shared' }])
  const off = await change(revoke, { mode: 'off', grants: [] })
  assert.deepEqual(permissions(off), { mode: 'off', grants: [] })
  assert.deepEqual(await inspect(sibling.id), second)
  assert.deepEqual((await f.room(id, { action: 'status' })).mounts, [])
  assert.equal((await f.view()).settingsRevision, enabled.settingsRevision)
  assert.equal(f.calls, 0)
})

test('revocation wins before validation, never acknowledges over an in-flight grant, and invalidates an earlier opt-in', async t => {
  const f = await fixture(t), { id } = await f.birth()
  const on = (await f.owner(switchChat(await f.view(), true))).view
  const stale = grantNotes(on.children[0], { mode: 'shared' })
  const pending = f.parent(stale)
  const [, off] = await Promise.all([assert.rejects(pending, Notice), f.owner(switchChat(on, false))])
  assert.equal(off.view.settings.chatPermissions, false)
  const second = (await f.owner(switchChat(off.view, true))).view
  await assert.rejects(f.parent(stale), /已变化/)
  const request = grantNotes(second.children[0], { mode: 'independent', grants: ['off'] })
  await assert.rejects(f.parent(request, f.scope, () => { throw new Notice('turn ended') }), /turn ended/)
  let revoke, pause
  const saved = await f.parent(request, f.scope, () => {
    // Runs after the load, in the first microtask after the write has started.
    queueMicrotask(() => {
      revoke = f.request(switchChat(second, false))
      pause = f.request({ action: 'settings', patch: { enabled: false } })
    })
  })
  for (const conflict of await Promise.all([revoke, pause])) {
    assert.equal(conflict.ok, false); assert.match(conflict.error, /正在保存插件权限/)
  }
  const done = await f.owner(switchChat(second, false))
  assert.equal(done.view.settings.chatPermissions, false)
  const after = await f.parent({ action: 'mounts', id })
  assert.deepEqual(permissions(after), permissions(saved))
  assert.notEqual(after.mountsRevision, saved.mountsRevision)
  assert.equal(f.calls, 0)
})
