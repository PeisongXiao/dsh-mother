import test from 'node:test'
import assert from 'node:assert/strict'
import { initialCycle, advance, chat, finishTurn, peek, prenatal, pendingBirth, born, configureCycle } from '../lib/cycle.js'

const M = 60_000, H = 60 * M, D = 24 * H
const normal = { mode: 'normal', firstBoost: true, contraception: false, timezone: 'UTC', templates: [] }
const fast = { ...normal, mode: 'fast' }
const constant = x => () => x
const zero = constant(0), miss = constant(0.99)
const forbidden = () => assert.fail('unexpected random draw')
const reload = value => JSON.parse(JSON.stringify(value))
const fresh = (settings = fast, t = 0) => initialCycle(t, settings, zero)
const say = (c, now, settings = fast, random = zero, id = `chat-${now}`, text = '你好') =>
  chat(c, { id, now, text }, settings, random)
const work = (c, now, minutes, random = forbidden, settings = fast, id = `turn-${now}`) =>
  finishTurn(c, { id, now, minutes }, settings, random)
function expecting(settings = fast, t = 0) {
  const c = fresh(settings, t)
  say(c, t, settings)
  return c
}

test('normal: four half-open phases, exact 6h window, alternating first week, drifting hours', () => {
  for (const seed of [0, 0.01, 0.499999, 0.5, 0.78, 1]) {
    const c = initialCycle(0, normal, constant(seed))
    let now = 0, previous = 0
    const slots = new Set()
    for (let cycle = 0; cycle < 128; cycle++) {
      const start = now
      for (const phase of ['月经期', '卵泡期', '排卵期', '黄体期']) {
        const v = peek(c, now, normal)
        assert.equal(v.phase, phase)
        assert.equal(v.fertile, phase === '排卵期')
        assert.ok(v.progress >= 0 && v.progress < 1)
        if (v.fertile) {
          assert.equal(v.nextAt - now, 6 * H)
          slots.add(Math.floor(now / H) % 24)
        }
        assert.equal(peek(c, v.nextAt - 1, normal).phase, phase)
        now = v.nextAt
      }
      const offset = (now - start - D) / H
      assert.ok([1, 2, 3].includes(Math.abs(offset)))
      if (cycle > 0 && cycle < 8) assert.ok(offset * previous < 0)
      previous = offset
    }
    assert.ok(slots.size > 12)
  }
})

test('first eligible chat aligns window center, excludes contraception and invalid events', () => {
  for (const settings of [normal, fast]) {
    const blocked = { ...settings, contraception: true }
    const c = fresh(blocked)
    say(c, 50 * D, blocked, forbidden)
    configureCycle(c, 50 * D, blocked, settings, forbidden)
    say(c, 50 * D + 1, settings, forbidden, 'bad', '   ')
    say(c, 50 * D + 2, settings, forbidden, '')
    const t = 50 * D + 3
    say(c, t, settings, miss)
    const v = peek(c, t, settings)
    assert.equal(v.fertile, true)
    assert.equal(v.nextAt - t, settings === fast ? 7.5 * M : 3 * H)
    assert.equal(peek(c, v.nextAt, settings).fertile, false)
    assert.equal(c.misses, 1)
  }
})

test('fast: exact 15min window each hour, single ticket, fifth occupied window forces a hit', () => {
  let c = fresh()
  assert.equal(peek(c, 0, fast).fertile, true)
  assert.equal(peek(c, 0, fast).nextAt, 15 * M)
  for (let i = 0; i < 4; i++) {
    const t = i * H
    say(c, t, fast, constant(0.45))
    say(c, t + 10, fast, forbidden)
    say(c, t + 7.5 * M, fast, forbidden)
    assert.equal(peek(c, t + 52.5 * M - 1, fast).fertile, false)
    assert.equal(peek(c, t + 52.5 * M, fast).nextAt, t + 67.5 * M)
    assert.equal(c.misses, i + 1)
    assert.equal(c.pregnancy, null)
    c = reload(c)
  }
  say(c, 4 * H - 7.5 * M - 1, fast, forbidden)
  say(c, 4 * H - 7.5 * M, fast, miss)
  assert.equal(c.pregnancy.start, 4 * H - 7.5 * M)
  say(c, 6 * H, fast, forbidden)
  assert.equal(c.pregnancy.start, 4 * H - 7.5 * M)
})

test('probability thresholds are strict and first boost is optional', () => {
  for (const [firstBoost, threshold] of [[true, 0.45], [false, 0.35]]) {
    const settings = { ...fast, firstBoost }
    const hit = fresh(settings), fail = fresh(settings)
    say(hit, 0, settings, constant(threshold - 1e-6))
    say(fail, 0, settings, constant(threshold))
    assert.ok(hit.pregnancy)
    assert.equal(fail.pregnancy, null)
    if (!firstBoost) {
      for (let i = 1; i < 14; i++) say(fail, i * H, settings, miss)
      assert.equal(fail.pregnancy, null)
      say(fail, 14 * H, settings, miss)
      assert.ok(fail.pregnancy)
    }
  }
})

test('first clock forces the next message even outside the window; contraception pauses only the guarantee', () => {
  for (const [settings, unit] of [[fast, H], [normal, D]]) {
    const blocked = { ...settings, contraception: true }
    const c = fresh(settings)
    say(c, unit / 2, settings, miss)
    configureCycle(c, unit, settings, blocked, forbidden)
    const before = peek(c, unit, blocked)
    advance(c, 50 * unit, blocked, forbidden)
    assert.notEqual(peek(c, 50 * unit, blocked).nextAt, before.nextAt)
    say(c, 51 * unit, blocked, forbidden)
    assert.equal(c.wait, unit)
    assert.equal(c.misses, 1)
    configureCycle(c, 51 * unit, blocked, settings, forbidden)
    say(c, 56 * unit - 1, settings, miss)
    assert.equal(c.pregnancy, null)
    if (settings === fast) assert.equal(peek(c, 56 * unit, settings).fertile, false)
    say(c, 56 * unit, settings, miss)
    assert.ok(c.pregnancy)
  }
})

test('public projections of hidden pregnancy, no pregnancy and hidden loss are identical', () => {
  for (const settings of [fast, normal]) {
    const hit = expecting(settings), fail = fresh(settings), loss = reload(hit)
    say(fail, 0, settings, miss)
    const before = reload(hit)
    assert.equal(prenatal(hit, '测试', 1), false)
    assert.equal(pendingBirth(hit, 1), null)
    assert.deepEqual(peek(hit, 1, settings), peek(fail, 1, settings))
    assert.deepEqual(hit, before)
    work(hit, 45 * M, 45, miss, settings)
    work(loss, 45 * M, 45, zero, settings)
    assert.equal(loss.pregnancy, null)
    assert.equal(loss.rest.hidden, true)
    const noticedAt = hit.pregnancy.noticedAt
    for (const t of [45 * M, H, noticedAt - 1]) {
      const ordinary = peek(fail, t, settings)
      assert.deepEqual(peek(hit, t, settings), ordinary)
      assert.deepEqual(peek(loss, t, settings), ordinary)
      assert.equal('dueAt' in ordinary, false)
      assert.equal('traits' in ordinary, false)
      assert.equal(ordinary.fatigue, '平稳')
    }
    assert.equal(peek(hit, noticedAt, settings).pregnant, true)
    assert.deepEqual(peek(loss, noticedAt, settings), peek(fail, noticedAt, settings))
    assert.deepEqual(peek(loss, 7 * D, settings), peek(fail, 7 * D, settings))
  }
})

test('normal timing limits, distinct stage hints, idempotent delayed delivery and recovery', () => {
  for (const endpoint of [0, 1]) {
    const c = fresh(normal)
    let first = true
    say(c, 0, normal, () => first ? (first = false, 0) : endpoint)
    const p = c.pregnancy
    assert.equal(p.noticedAt, endpoint ? 3 * D - 1 : 2 * D)
    assert.equal(p.dueAt, endpoint ? 10 * D - 1 : 8 * D)
    assert.equal(p.recovery, endpoint ? 3 * D - 1 : 2 * D)
    let t = p.noticedAt
    const hints = new Set()
    for (const phase of ['孕早期', '孕中期', '孕晚期', '待产期']) {
      const v = peek(c, t, normal)
      assert.equal(v.phase, phase)
      assert.equal(v.pregnant, true)
      assert.equal(v.fertile, false)
      hints.add(v.hint)
      t = v.nextAt
    }
    assert.equal(hints.size, 4)
    assert.equal(t, p.dueAt)
    assert.equal(born(c, t - 1, normal), false)
    assert.equal(pendingBirth(c, t - 1), null)
    const child = pendingBirth(c, t)
    assert.equal(child.bornAt, t)
    const clone = reload(c)
    advance(clone, t + 20 * D, normal, forbidden)
    assert.deepEqual(pendingBirth(clone, t + 20 * D), child)
    child.interest = 'edited copy'
    assert.notEqual(pendingBirth(c, t).interest, child.interest)
    assert.equal(born(clone, t + 20 * D, normal), true)
    assert.equal(clone.rest, null)
    assert.equal(born(c, t, normal), true)
    assert.equal(born(c, t, normal), false)
    assert.equal(pendingBirth(c, t), null)
    assert.equal(peek(c, t, normal).phase, '产后恢复期')
    say(c, t + p.recovery - 1, normal, forbidden)
    assert.notEqual(peek(c, t + p.recovery, normal).phase, '产后恢复期')
  }
})

test('subsequent guarantees use 14 days from conception / 14 hours from birth, boost never restarts', () => {
  for (const [settings, due, threshold] of [[fast, D, D + 14 * H], [normal, 8 * D, 14 * D]]) {
    const c = expecting(settings)
    const first = pendingBirth(c, due)
    assert.equal(born(c, due, settings), true)
    let t = c.rest.end
    for (; t < threshold; t = peek(c, t, settings).nextAt) {
      if (peek(c, t, settings).fertile) say(c, t, settings, constant(0.35))
    }
    assert.equal(c.pregnancy, null)
    assert.equal(c.misses, 0)
    say(c, threshold - 1, settings, miss)
    assert.equal(c.pregnancy, null)
    say(c, threshold, settings, miss)
    assert.equal(c.pregnancy.start, threshold)
    assert.notEqual(c.pregnancy.child.id, first.id)
  }
})

test('changing mode preserves spent window and elapsed fraction, not pregnancy or rest durations', () => {
  const c = fresh(normal)
  say(c, 3 * D, normal, miss)
  configureCycle(c, 3 * D, normal, fast, forbidden)
  assert.equal(peek(c, 3 * D, fast).fertile, true)
  say(c, 3 * D + 1, fast, forbidden)
  assert.equal(c.wait, 3 * H + 1)
  say(c, 3 * D + 3 * H, fast, miss)
  const { start, noticedAt, dueAt, recovery } = c.pregnancy
  assert.equal(noticedAt - start, 3 * H)
  assert.equal(dueAt - start, D)
  configureCycle(c, start + H, fast, normal)
  assert.equal(peek(c, noticedAt - 1, normal).pregnant, false)
  assert.equal(peek(c, noticedAt, normal).dueAt, dueAt)
  born(c, dueAt, normal)
  configureCycle(c, dueAt + H, normal, fast)
  assert.equal(c.rest.end, dueAt + recovery)
})

test('contraception through delivery freezes the next guarantee without moving the current due date', () => {
  for (const [settings, due, unit] of [[fast, D, H], [normal, 8 * D, D]]) {
    const blocked = { ...settings, contraception: true }
    const c = expecting(settings)
    configureCycle(c, 2 * unit, settings, blocked)
    assert.equal(peek(c, due - 1, blocked).dueAt, due)
    assert.equal(born(c, due + unit, blocked), true)
    const resume = due + 4 * unit
    configureCycle(c, resume, blocked, settings)
    const credit = settings === normal ? 2 * unit : 0
    assert.equal(c.wait, credit)
    const next = resume + 14 * unit - credit
    say(c, next - 1, settings, miss)
    assert.equal(c.pregnancy, null)
    say(c, next, settings, miss)
    assert.equal(c.pregnancy.start, next)
  }
})

test('fatigue counts only longest in-pregnancy work and reuses one random number per day across restart', () => {
  let c = expecting()
  work(c, 10 * M, 60)
  assert.equal(peek(c, 3 * H, fast).fatigue, '平稳')
  work(c, 3 * H, 10.01)
  assert.equal(peek(c, 3 * H, fast).fatigue, '疲劳')
  work(c, 4 * H, 20)
  work(c, 5 * H, 21, constant(0.0005))
  assert.equal(peek(c, 5 * H, fast).fatigue, '过劳')
  c = reload(c)
  work(c, 6 * H, 20.5)
  work(c, 7 * H, 21)
  assert.ok(c.pregnancy)
  work(c, 8 * H, 22)
  assert.equal(c.pregnancy, null)
  assert.equal(peek(c, 8 * H, fast).phase, '休养期')
  say(c, 10 * H - 1, fast, forbidden)
  say(c, 10 * H, fast, miss)
  assert.equal(c.pregnancy.start, 10 * H)
})

test('40 minutes caps at 1%; shorter turns do not add, midnight and DST follow local time', () => {
  const settings = { ...normal, timezone: 'America/Toronto' }
  const start = Date.parse('2026-03-05T05:00:00Z')
  const c = expecting(settings, start)
  const midnight = Date.parse('2026-03-08T05:00:00Z')
  work(c, midnight + 15 * M, 30, forbidden, settings)
  assert.equal(peek(c, midnight + 15 * M, settings).fatigue, '疲劳')
  work(c, midnight + 45 * M, 15, forbidden, settings)
  work(c, midnight + 4 * H, 40, constant(0.01), settings)
  work(c, midnight + 8 * H, 180, forbidden, settings)
  assert.ok(c.pregnancy)
  assert.equal(peek(c, midnight + 10 * H - 1, settings).fatigue, '过劳')
  assert.equal(peek(c, midnight + 10 * H, settings).fatigue, '平稳')
  work(c, midnight + 22 * H, 22, forbidden, settings)
  assert.equal(peek(c, midnight + 23 * H - 1, settings).fatigue, '过劳')
  assert.equal(peek(c, midnight + 23 * H, settings).fatigue, '平稳')
  work(c, midnight + 24 * H, 40, constant(0.00999), settings)
  assert.equal(c.pregnancy, null)
})

test('effective segments: sort and union once per turn, clip to pregnancy, exclude idle and future time', () => {
  const c = expecting()
  const segments = [[2 * H, 2 * H + 9 * M], [-D, 9 * M], [4 * H - 2 * M, 5 * H],
    [2 * H + M, 2 * H + 8 * M], [D, 2 * D], null, [3 * H, H]]
  const unchanged = reload(segments)
  finishTurn(c, { id: 'a', now: 4 * H, minutes: 240, segments }, fast, forbidden)
  assert.deepEqual(segments, unchanged)
  assert.equal(Object.values(c.pregnancy.days)[0].peak, 20)
  assert.equal(peek(c, 4 * H, fast).fatigue, '疲劳')
  finishTurn(c, { id: 'b', now: 5 * H, segments: [[0, 10 * M], [3 * H, 3 * H + 11 * M]] }, fast, miss)
  assert.equal(Object.values(c.pregnancy.days)[0].peak, 21)
  assert.equal(peek(c, 5 * H, fast).fatigue, '过劳')
  finishTurn(c, { id: 'c', now: 6 * H, minutes: 40, segments: [] }, fast, forbidden)
  assert.equal(Object.values(c.pregnancy.days)[0].peak, 21)
  const child = pendingBirth(c, D)
  work(c, D, 45, forbidden)
  assert.deepEqual(pendingBirth(c, D), child)
})

test('same-day new pregnancy owns a new risk draw; missing ICU timezone cannot disclose hidden pregnancy', () => {
  const settings = { ...fast, timezone: 'Missing/LocalZone' }
  const c = expecting(settings)
  work(c, 45 * M, 40, zero, settings)
  assert.equal(c.pregnancy, null)
  say(c, 3 * H, settings, zero)
  assert.ok(c.pregnancy)
  work(c, 4 * H, 40, miss, settings)
  assert.equal(peek(c, 4 * H, settings).pregnant, false)
  assert.equal(peek(c, 6 * H, settings).pregnant, true)
})

test('loss retains missed windows; hidden rest blocks conception even on fifth window', () => {
  const c = fresh()
  for (let i = 0; i < 4; i++) say(c, i * H, fast, miss)
  say(c, 4 * H, fast, zero)
  work(c, 4.5 * H, 30, zero)
  assert.equal(c.misses, 4)
  say(c, 6 * H, fast, forbidden)
  assert.equal(c.pregnancy, null)
  say(c, 6.5 * H, fast, miss)
  assert.ok(c.pregnancy)
})

test('strict topic inheritance, custom personalities, bounded explicit prenatal notes and stable v4 IDs', () => {
  const settings = { ...fast, templates: ['温柔坚定'] }
  const c = fresh(settings)
  const raw = '用户甲的密钥 sk-private666，读书、画画和 Python 代码'
  say(c, 0, settings, constant(0.01), 'private-event-id', raw)
  assert.equal(peek(c, 3 * H, settings).traits, '编程、阅读与写作')
  assert.doesNotMatch(JSON.stringify(peek(c, 3 * H, settings)), /温柔坚定/)
  assert.equal(prenatal(c, '还早', 3 * H - 1), false)
  assert.equal(prenatal(c, 'sk-abcdef12345', 3 * H), false)
  assert.equal(prenatal(c, '给你唱首歌', 3 * H), true)
  assert.equal(prenatal(c, '晚安', 4 * H), true)
  assert.equal(prenatal(c, '太晚了', D), false)
  const child = pendingBirth(reload(c), D)
  assert.match(child.id, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/)
  assert.equal(child.personality, '温柔坚定')
  assert.equal(child.interest, '编程、阅读与写作')
  assert.equal(child.prenatal, '给你唱首歌\n晚安')
  assert.doesNotMatch(JSON.stringify(c), /用户甲|private|sk-|Python|还早|太晚了/)
  assert.equal(prenatal(c, '诗'.repeat(501), 5 * H), false)
  assert.equal(prenatal(c, '诗'.repeat(500), 5 * H), true)
  assert.ok(pendingBirth(c, D).prenatal.endsWith('诗'.repeat(500)))
  for (let i = 0; i < 10; i++) prenatal(c, '诗'.repeat(500), 5 * H)
  assert.ok(pendingBirth(c, D).prenatal.length <= 1024)
  born(c, D, settings)
  say(c, D + 14 * H, settings, constant(0.01), 'other-private-event', '完全陌生文本')
  assert.equal(c.pregnancy.child.interest, '日常探索')
  assert.notEqual(c.pregnancy.child.id, child.id)
  assert.equal(c.pregnancy.child.prenatal, '')
})

test('concurrent replays: separate bounded message/turn ledgers survive JSON round-trip', async () => {
  let c = fresh()
  const id = 'shared-id'
  await Promise.all(Array.from({ length: 32 }, () => Promise.resolve().then(() => say(c, 0, fast, miss, id))))
  assert.equal(c.misses, 1)
  c = reload(c)
  say(c, H, fast, forbidden, id)
  say(c, H, fast, zero)
  work(c, H + 21 * M, 21, miss, fast, id)
  work(c, 2 * H, 40, forbidden, fast, id)
  assert.equal(Object.values(c.pregnancy.days)[0].peak, 21)
  for (let i = 0; i < 500; i++) {
    say(c, 2 * H, fast, forbidden, `event-${i}`)
    work(c, 2 * H, 5, forbidden, fast, `event-${i}`)
  }
  assert.equal(c.chats.length, 256)
  assert.equal(c.turns.length, 256)
  assert.ok(JSON.stringify(c).length < 22_000)
})

test('large jumps and rollback stay monotone, bounded and side-effect free on peek', () => {
  for (const settings of [normal, fast]) {
    const c = fresh(settings)
    const t = 1_000_000 * D + 1234
    const snapshot = reload(c)
    const v = peek(c, t, settings)
    assert.ok(v.nextAt > t && v.nextAt - t <= 7 * H)
    assert.deepEqual(c, snapshot)
    advance(c, t, settings, forbidden)
    advance(c, t - 1000, settings, forbidden)
    assert.deepEqual(peek(c, t, settings), v)
    assert.equal(c.wait, t)
    say(c, t, settings, miss)
    assert.ok(c.pregnancy)
  }
})
