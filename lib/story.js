import { prenatal } from './cycle.js'
import { append, learnHabit, record } from './learning.js'
import { check, text } from './policy.js'

export { study } from './learning.js'

const parents = ['owner', 'mother', 'delegated']

// RC4 only stored one string. Do not infer its author, timestamp or message
// boundaries. Reading a legacy record must not migrate it in place.
function notesOf(child) {
  if (child.notes?.length) return child.notes.map(({ text, by, at }) => ({ text, by, at }))
  return child.prenatal ? [{ text: child.prenatal, by: 'legacy', at: null }] : []
}

// Use an allowlist, including inside arrays. A nursery record also contains
// private channels and other state which never belongs in a family story.
export function story(child) {
  return {
    nickname: child.nickname || '',
    candidates: (child.candidates || []).map(({ name, reason, by, at }) => ({ name, reason, by, at })),
    names: (child.names || []).map(({ name, previous, reason, by, at }) => ({ name, previous, reason, by, at })),
    notes: notesOf(child),
  }
}

export function addPrenatal(cycle, value, by, wallAt, virtualAt) {
  check(parents.includes(by) && Number.isSafeInteger(wallAt))
  const child = cycle.pregnancy?.child
  const previous = child?.prenatal || '', notes = child && notesOf(child)
  check(prenatal(cycle, value, virtualAt), '仅限公开孕期，内容须不含敏感信息，每条不超过 500 字，累计不超过 1024 字')
  // Record exactly the accepted, sanitized suffix, never the unchecked input.
  const accepted = child.prenatal.slice(previous ? previous.length + 1 : 0)
  child.notes = [...notes, { text: accepted, by, at: wallAt }]
  return story(child)
}

export function nameChild(child, { action, text: value, reason }, by, at) {
  check(parents.includes(by) && Number.isSafeInteger(at))
  const name = text(value, 32)
  check(/[^\p{Cf}\s]/u.test(name) && !/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(name), '请填写一行可见的名字')
  const why = reason == null || reason === '' ? '' : text(reason, 500)
  if (action === 'nickname') {
    child.nickname = name
  } else if (action === 'suggest') {
    const candidates = child.candidates || []
    check(candidates.length < 64, '候选名已满')
    child.candidates = [...candidates, { name, reason: why, by, at }]
  } else {
    // A prenatal record already has bornAt (the due date). Only a hatched
    // child has a history. Delegation itself is verified by the coordinator.
    check(action === 'rename' && child.history && by !== 'mother', '出生后由主人决定正式名字')
    const names = child.names || []
    check(names.length < 128, '改名记录已满')
    check(!names.length || name !== child.name, '已经是这个名字了')
    child.names = [...names, { name, previous: child.name, reason: why, by, at }]
    child.name = name
    record(child, `${names.length ? '改名' : '定名'} · ${name}`, '名字已记入成长故事')
  }
  return story(child)
}

// A signed, single-author message. No simulated reply, no model call and no
// implicit promotion of a shared work sample into a lesson submission.
export function postFamily(fish, kind, value, by, at) {
  const child = by === 'child'
  check((child || parents.includes(by)) && Number.isSafeInteger(at))
  check(kind === 'message' || (child && ['help', 'work'].includes(kind)), '请由小鱼自己求助或展示作品')
  const from = child ? 'child' : by === 'owner' ? 'user' : 'mother'
  const message = append(fish, 'group', from, text(value), at, { by, kind })
  const who = child ? '小鱼' : by === 'owner' ? '用户' : by === 'delegated' ? '妈妈受托' : '妈妈'
  const action = kind === 'help' ? '向家人求助' : kind === 'work' ? '展示作品' : '在家庭群发言'
  if (kind === 'help') learnHabit(fish, '遇到难题愿意主动请教家人')
  record(fish, who + action, kind === 'help' ? '小鱼在等家人帮忙' : '家庭群有新消息')
  return { message }
}

// Data, not a prompt. Exclude transcripts, old answers, question hashes,
// storage details and tool policy even for the child's own native session.
export function childBrief(fish) {
  const { id, name, nickname = '', bornAt, personality, interest, prenatal = '', lesson } = fish
  const { stage, revision = 0, goal, question, demo = '', corrections = [] } = lesson
  return {
    id, name, nickname, bornAt, personality, interest, prenatal,
    habits: (fish.habits || []).slice(-3),
    skills: fish.skills.slice(-8).map(({ goal, method }) => ({ goal, method })),
    lesson: { stage, revision, goal, question, demo, corrections: corrections.slice(-3) },
  }
}
