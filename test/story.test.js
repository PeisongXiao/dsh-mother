import test from 'node:test'
import assert from 'node:assert/strict'
import { initialCycle, chat, prenatal, pendingBirth } from '../lib/cycle.js'
import { hatch, prompt, teach, planPair } from '../lib/learning.js'
import { Notice } from '../lib/policy.js'
import { addPrenatal, nameChild, postFamily, story, childBrief, study } from '../lib/story.js'

const wall = 1_800_000_000_000
const reload = value => JSON.parse(JSON.stringify(value))
const newborn = () => hatch({ id: 'one', bornAt: wall, personality: '好奇', interest: '数学', prenatal: '' }, 1)
const body = request => JSON.parse(request.messages[0].content[0].text)
function expecting() {
  const settings = { mode: 'fast', firstBoost: true, contraception: false, timezone: 'UTC', templates: [] }
  const cycle = initialCycle(0, settings, () => 0)
  chat(cycle, { id: 'private-id', now: 0, text: '画画 private-chat' }, settings, () => 0)
  return cycle
}
function rejectUnchanged(target, run, error = Notice) {
  const snapshot = structuredClone(target)
  assert.throws(run, error)
  assert.deepEqual(target, snapshot)
}

test('legacy prenatal text stays intact and undated; virtual eligibility and real authorship survive delivery', () => {
  const cycle = expecting(), { child, noticedAt, dueAt } = cycle.pregnancy
  assert.equal(prenatal(cycle, '旧留言一', noticedAt), true)
  assert.equal(prenatal(cycle, '旧留言二', noticedAt), true)
  const snapshot = reload(child)
  const legacy = { text: '旧留言一\n旧留言二', by: 'legacy', at: null }
  assert.deepEqual(story(child), { nickname: '', candidates: [], names: [], notes: [legacy] })
  assert.deepEqual(child, snapshot)
  for (const [input, by, virtual] of [['太早', 'owner', noticedAt - 1], ['太晚', 'owner', dueAt],
    ['sk-abcdef12345', 'mother', noticedAt], ['晚安', 'child', noticedAt], ['诗'.repeat(501), 'owner', noticedAt]]) {
    rejectUnchanged(cycle, () => addPrenatal(cycle, input, by, wall, virtual))
  }
  addPrenatal(cycle, ' 早安\u200b宝贝 ', 'mother', wall, noticedAt)
  const view = addPrenatal(cycle, '爸爸的歌', 'delegated', wall + 1, dueAt - 1)
  assert.deepEqual(view.notes, [legacy, { text: '早安 宝贝', by: 'mother', at: wall }, { text: '爸爸的歌', by: 'delegated', at: wall + 1 }])
  const fish = hatch(pendingBirth(reload(cycle), dueAt), 2)
  assert.deepEqual(story(fish), view)
  assert.equal(fish.prenatal, '旧留言一\n旧留言二\n早安 宝贝\n爸爸的歌')
  assert.equal(body(prompt(fish, 'child', 'group', '早上好')).prenatal, fish.prenatal)
  assert.doesNotMatch(JSON.stringify(fish), /private-|sk-|太早|太晚/)
})

test('prenatal character budget counts emoji and inter-note separators exactly as RC4', () => {
  const cycle = expecting(), { noticedAt, child } = cycle.pregnancy
  for (const length of [500, 500, 22]) addPrenatal(cycle, '🐟'.repeat(length), 'owner', wall, noticedAt)
  assert.equal(Array.from(child.prenatal).length, 1024)
  assert.equal(story(child).notes.length, 3)
  rejectUnchanged(cycle, () => addPrenatal(cycle, '满', 'mother', wall, noticedAt))
})

test('nickname and suggestions survive hatch independently of owner naming history and RC4 names', () => {
  const cycle = expecting(), { child, dueAt } = cycle.pregnancy
  const name = (who, action, text, by = 'mother', reason) => nameChild(who, { action, text, reason }, by, wall)
  rejectUnchanged(child, () => name(child, 'rename', '太早', 'owner'))
  name(child, 'nickname', '团团')
  name(child, 'suggest', '云舒', 'mother', '愿你自在')
  const fish = hatch(pendingBirth(cycle, dueAt), 3)
  assert.equal(fish.name, '团团')
  assert.equal(newborn().name, '小肥鱼 1')
  assert.deepEqual(story(fish).candidates, [{ name: '云舒', reason: '愿你自在', by: 'mother', at: wall }])
  child.candidates[0].name = '外部改动'
  for (const bad of [['rename', '越权'], ['suggest', '越权', 'child'], ['nickname', 'a\nb'], ['nickname', '\u200b'], ['suggest', '字'.repeat(33)], ['bad', '无效']]) {
    rejectUnchanged(fish, () => name(fish, ...bad))
  }
  name(fish, 'rename', '团团', 'owner', '就叫乳名')
  name(fish, 'rename', '云舒', 'delegated', '主人选定')
  name(fish, 'nickname', '圆圆')
  assert.equal(fish.name, '云舒')
  assert.equal(body(prompt(fish, 'child', 'group', '你好')).nickname, '圆圆')
  assert.equal(fish.candidates[0].name, '云舒')
  assert.deepEqual(story(reload(fish)).names, [
    { previous: '团团', name: '团团', by: 'owner', at: wall, reason: '就叫乳名' },
    { previous: '团团', name: '云舒', by: 'delegated', at: wall, reason: '主人选定' },
  ])
  const legacy = { ...newborn(), name: '正式旧名' }
  name(legacy, 'nickname', '新乳名')
  assert.equal(legacy.name, '正式旧名')
  assert.equal(name(legacy, 'rename', '新名', 'owner').names[0].previous, '正式旧名')
})

test('public projections are detached allowlists, not raw archives, prompts or past answers', () => {
  const fish = newborn()
  fish.history.user.push({ from: 'user', text: 'hidden-owner' })
  fish.history.mother.push({ from: 'mother', text: 'hidden-mother' })
  fish.history.group.push({ from: 'child', text: 'hidden-group' })
  fish.notes = [{ text: '胎教', by: 'owner', at: wall, private: 'hidden-note' }]
  fish.candidates = [{ name: '名字', reason: '寓意', by: 'mother', at: wall, debug: 'hidden-suggestion' }]
  fish.names = [{ name: '新', previous: '旧', reason: '', by: 'owner', at: wall, debug: 'hidden-name' }]
  fish.skills = [{ goal: '总结', method: '列要点', result: 'hidden-result', exam: 'hidden-exam' }]
  fish.habits = ['多检查']
  Object.assign(fish.lesson, { answer: 'hidden-answer', seen: ['hidden-hash'], corrections: ['反馈'] })
  const view = story(fish), brief = childBrief(fish)
  assert.doesNotMatch(JSON.stringify({ view, brief }), /hidden|history|tools|system|budget/)
  assert.deepEqual(brief.skills, [{ goal: '总结', method: '列要点' }])
  view.notes[0].text = view.names[0].name = view.candidates[0].name = '改'
  brief.lesson.corrections[0] = brief.habits[0] = brief.skills[0].method = '改'
  assert.doesNotMatch(JSON.stringify(fish), /改/)
  const group = prompt(fish, 'child', 'group', '一起聊')
  assert.match(JSON.stringify(group), /hidden-group/)
  assert.doesNotMatch(JSON.stringify(group), /hidden-owner|hidden-mother|hidden-answer|hidden-result/)
  assert.doesNotMatch(JSON.stringify(prompt(fish, 'child', 'group', '独立完成', { independent: true })), /hidden/)
})

test('one public post, one attributed receipt; child help/work is not a submission or an implicit reply', () => {
  const fish = newborn(), first = structuredClone(fish.lesson)
  for (const [by, kind, from] of [['mother', 'message', 'mother'], ['owner', 'message', 'user'],
    ['delegated', 'message', 'mother'], ['child', 'help', 'child'], ['child', 'work', 'child']]) {
    const { message } = postFamily(fish, kind, ' 一段正文 ', by, wall)
    assert.deepEqual(message, { text: '一段正文', from, kind, by, at: wall })
    message.text = '篡改'
    assert.equal(fish.history.group.at(-1).text, '一段正文')
  }
  assert.equal(fish.history.group.length, 5)
  assert.deepEqual([fish.history.user, fish.history.mother], [[], []])
  assert.deepEqual(fish.lesson, first)
  assert.doesNotMatch(JSON.stringify(fish.progress), /正文/)
  for (const [by, kind] of [['mother', 'help'], ['owner', 'work'], ['child', 'private'], ['guest', 'message']]) {
    rejectUnchanged(fish, () => postFamily(fish, kind, '越权', by, wall))
  }
  for (let i = 0; i < 60; i++) postFamily(fish, 'message', String(i), 'child', wall + i)
  assert.equal(fish.history.group.length, 24)
  assert.equal(fish.progress.length, 50)
})

test('two-party teaching: explicit hand-in, revision checks, new exam, retry and teacher-only pass', () => {
  let fish = newborn()
  const act = (step, text, by = 'mother', revision = fish.lesson.revision) => study(fish, { step, text, revision }, by, wall)
  const refuse = (...args) => rejectUnchanged(fish, () => act(...args))
  refuse('goal', '不许自评', 'child')
  refuse('submit', '抢答', 'child')
  act('goal', '计数')
  act('demo', '一加一等于二')
  refuse('practice', '一加一等于二！')
  assert.deepEqual(act('practice', '２加二？'), { stage: 'assigned', revision: 3 })
  fish = reload(fish)
  assert.deepEqual(childBrief(fish).lesson, { stage: 'assigned', revision: 3, goal: '计数', question: '２加二？', demo: '一加一等于二', corrections: [] })
  assert.equal(fish.lesson.answer, '')
  refuse('submit', '代答')
  refuse('submit', '旧答案', 'child', 2)
  refuse('correct', '越级')
  assert.deepEqual(act('submit', '旧答案', 'child'), { stage: 'practice', revision: 4 })
  assert.equal(fish.lesson.answer, '旧答案')
  refuse('submit', '重复', 'child')
  refuse('pass')
  act('correct', '检查单位')
  refuse('exam', ' 2 加二！')
  assert.deepEqual(act('exam', '三加五？'), { stage: 'testing', revision: 6 })
  assert.equal(fish.lesson.answer, '')
  assert.doesNotMatch(JSON.stringify(childBrief(fish)), /旧答案|２加二/)
  assert.deepEqual(childBrief(fish).lesson.corrections, ['检查单位'])
  refuse('pass')
  refuse('retry')
  act('submit', '答错了', 'child')
  refuse('retry', {})
  act('retry')
  assert.equal(fish.lesson.stage, 'demo')
  refuse('practice', '三加五')
  act('practice', '五加三')
  act('submit', '八', 'child')
  act('correct', '再检查一次')
  act('exam', '十减二')
  act('submit', '八', 'child')
  refuse('pass', '自评', 'child')
  assert.deepEqual(act('pass', '验算一次'), { stage: 'passed', revision: 14 })
  assert.deepEqual(childBrief(fish).skills, [{ goal: '计数', method: '验算一次' }])
  assert.deepEqual([fish.skills[0].by, fish.skills[0].at, fish.skills[0].result], ['mother', wall, '八'])
  assert.deepEqual(fish.history.group, [])
})

test('legacy teach is atomic with one revision; auto pairs and stale requests cannot fill an assigned lesson', async () => {
  const fish = newborn(), clock = () => wall
  let calls = 0
  const mock = async req => {
    calls++
    assert.equal(body(req).conversation, undefined)
    return { value: '模拟答卷' }
  }
  const manual = (step, text, revision, ask = mock) => teach(fish, { step, text, revision }, ask, clock)
  await manual('goal', '分类', 0)
  await manual('demo', '苹果是水果', 1)
  const initial = structuredClone(fish)
  await assert.rejects(manual('practice', '青菜呢？', 2, async () => { throw Error('mock offline') }), /mock offline/)
  await assert.rejects(manual('practice', '青菜呢？', 2, async () => null), Notice)
  assert.deepEqual(fish, initial)
  await manual('practice', '青菜呢？', 2)
  assert.deepEqual([fish.lesson.stage, fish.lesson.answer, fish.lesson.revision], ['practice', '模拟答卷', 3])
  study(fish, { step: 'correct', text: '看特征', revision: 3 }, 'mother', wall)
  await assert.rejects(manual('exam', '青菜呢', 4), /没做过/)
  const stalePair = planPair(fish)
  const late = manual('exam', '早先的题', 4)
  study(fish, { step: 'exam', text: '黄瓜呢？', revision: 4 }, 'mother', wall)
  await assert.rejects(late, /课程已更新/)
  rejectUnchanged(fish, () => stalePair.reply('过期示范'), /课程已更新/)
  rejectUnchanged(fish, () => stalePair.commit('过期示范', '过期回答', wall), /课程已更新/)
  await assert.rejects(manual('submit', '代交', 5), Notice)
  await assert.rejects(manual('practice', '抢答', 5), Notice)
  await assert.rejects(manual('pass', '跳级', 5), Notice)
  assert.equal(calls, 2)
  const pending = structuredClone(fish.lesson)
  planPair(fish).commit('自主聊天', '没有交卷', wall)
  assert.deepEqual(fish.lesson, pending)
  study(fish, { step: 'submit', text: '蔬菜', revision: 5 }, 'child', wall)
  await manual('pass', '先看特征', 6)
  assert.deepEqual([fish.lesson.revision, fish.skills[0].exam, fish.skills[0].result], [7, '黄瓜呢？', '蔬菜'])
})
