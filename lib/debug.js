import { randomBytes, randomInt } from 'node:crypto'
import { advance, born, debugStep, initialCycle, inspectCycle, peek, pendingBirth } from './cycle.js'
import { check } from './policy.js'
import { archivePath } from './archive.js'

// Only the reproductive clock can jump. Chat timestamps arrive in real time;
// the public cards, nursery, release tickets and model budgets stay on that clock.
export const cycleAt = (home, wall) => wall + (home.cycleOffset ?? 0)

export function publicCycle(home, wall) {
  const view = peek(home.cycle, cycleAt(home, wall), home.settings)
  for (const key of ['nextAt', 'dueAt']) if (Number.isFinite(view[key])) view[key] -= home.cycleOffset ?? 0
  return view
}

export function timedEvent(home, event) {
  if (!home.cycleOffset) return event
  const result = { ...event, now: cycleAt(home, event.now) }
  if (Array.isArray(event.segments)) {
    // A jump is never time spent working. Do not attribute a pre-jump segment
    // to a later day or a pregnancy created during an outstanding turn.
    result.segments = event.segments.map(([a, b]) => [cycleAt(home, Math.max(a, home.skippedAt)), cycleAt(home, b)])
  }
  return result
}

const nonce = () => randomBytes(24).toString('hex')
const stale = '调试状态已变化，请刷新后重新核对'
const expired = '调试已结束或已超时，请退出后重新打开'
const invalid = '确认已失效，请重新核对操作和目标'
const timeout = 30 * 60_000

function current(home, wall) {
  const c = structuredClone(home.cycle)
  advance(c, cycleAt(home, wall), home.settings)
  return c
}

// Never carry actual credentials, templates, IDs, prenatal notes, fingerprints
// or conversations into the sandbox, not even in its on-disk checkpoint.
function sandbox(home, wall, fresh) {
  const { mode, firstBoost, timezone, contraception, limit } = home.settings
  const settings = { mode, firstBoost, timezone, contraception: !fresh && contraception, limit }
  const cycle = fresh ? initialCycle(wall, settings) : current(home, wall)
  cycle.chats = []; cycle.turns = []
  if (cycle.pregnancy) cycle.pregnancy.child = { bornAt: cycle.pregnancy.dueAt }
  return { cycle, settings, count: fresh ? 0 : home.ids.length }
}

function simulate(box, step) {
  const next = structuredClone(box)
  const { cycle, settings } = next
  debugStep(cycle, step, settings)
  if (born(cycle, cycle.at, settings)) {
    next.count++
    if (next.count >= settings.limit) settings.contraception = true
  }
  return next
}

function preview(home, at, step) {
  const c = current(home, at)
  const { status, phase, chance, allowed } = inspectCycle(c, home.settings)
  check(home.enabled && step !== 'chat' && allowed.includes(step), '当前不能执行这项正式操作')
  // Exercise the real timing rules on a throwaway copy. No draw from the
  // family's random stream and no preselected outcome, even for overwork.
  debugStep(c, step, home.settings, () => 0.99)
  const delivery = !!pendingBirth(c, c.at)
  return { afterAt: c.at, delivery, guard: JSON.stringify([status, phase, chance, delivery]) }
}

// All calls are serialized synchronously through the owning coordinator. Only
// the final, already-committed delivery can require an async nursery operation.
export function createLab({ root, now, version, commitStep, resetHome }) {
  const leases = new Map()
  function run(scope, input, home, journal) {
    const wall = now(), { op, step } = input
    check(typeof scope.sessionId === 'string' && scope.sessionId.length > 0)
    for (const [key, l] of leases) if (wall >= l.until) leases.delete(key)
    let l = leases.get(input.token)
    if (op === 'open') {
      if (leases.size >= 12) leases.delete(leases.keys().next().value)
      l = { token: nonce(), revision: 0, session: scope.sessionId, target: 'sandbox', box: sandbox(home, wall, false) }
      leases.set(l.token, l)
    } else {
      check(l && l.session === scope.sessionId, expired)
      if (op === 'close') { leases.delete(l.token); return {} }
      check(op === 'refresh' || (l.target === input.target && l.revision === input.revision), stale)
    }
    const prior = l.plan
    l.plan = null
    const live = l.target === 'live'
    let slot = journal.checkpoint()
    check(!slot || (slot.version === 1 && slot.workspace === home.workspace), '无法识别沙盒存档')
    const reply = {}
    if (op === 'live' || op === 'sandbox') l.target = op
    else if (op === 'step') {
      check(!live)
      l.box = simulate(l.box, step)
    } else if (op === 'reset') {
      check(!live)
      l.box = sandbox(home, wall, true)
    } else if (op === 'save' || op === 'load') {
      check(!live && l.saved === slot?.key, '其他窗口已更新沙盒存档，请先刷新')
      if (op === 'load') {
        check(slot, '还没有沙盒存档')
        l.box = slot.box
      } else {
        slot = { version: 1, key: nonce(), workspace: home.workspace, savedAt: wall, box: l.box }
        journal.saveCheckpoint(slot)
      }
    } else if (op === 'plan' || op === 'prepareReset') {
      check(live && l.seen === version(), stale)
      const confirm = { ticket: nonce(), until: wall + 120_000 }
      if (op === 'prepareReset') {
        reply.resetPlan = { ...confirm, path: archivePath(root, wall), phrase: `RESET ${randomInt(1000, 10000)}` }
        l.plan = { ...reply.resetPlan, op: 'resetHome', saved: slot?.key }
      } else {
        const { guard, ...effect } = preview(home, wall, step)
        reply.plan = { ...confirm, step, ...effect }
        l.plan = { ...reply.plan, op: 'apply', guard }
      }
    } else if (op === 'apply' || op === 'resetHome') {
      check(live && prior?.op === op && prior.ticket === input.ticket && wall < prior.until, invalid)
      check(l.seen === version(), stale)
      if (op === 'resetHome') {
        check(input.phrase === prior.phrase && prior.saved === slot?.key, invalid)
        return { backup: resetHome(prior.path) }
      }
      check(step === prior.step, invalid)
      const effect = preview(home, wall, step)
      check(effect.guard === prior.guard && Math.abs(effect.afterAt - prior.afterAt) <= 120_000, stale)
      home = commitStep(step, wall)
    } else check(['open', 'refresh', 'cancel'].includes(op))
    l.saved = slot?.key
    l.until = wall + timeout
    l.revision++
    return { ...reply, debug: describe(l, home, wall, slot?.savedAt) }
  }

  function describe(l, home, wall, savedAt) {
    const live = l.target === 'live'
    const { mode, timezone, contraception, limit } = live ? home.settings : l.box.settings
    const info = live ? inspectCycle(current(home, wall), home.settings) : inspectCycle(l.box.cycle, l.box.settings)
    if (live) info.allowed = home.enabled ? info.allowed.filter(s => s !== 'chat') : []
    l.seen = version()
    return { ...info, target: l.target, token: l.token, revision: l.revision, mode, timezone, contraception,
      count: live ? home.ids.length : l.box.count, limit, savedAt: savedAt ?? null, auto: home.settings.auto }
  }

  function afterCommit(debug, home) {
    const l = leases.get(debug.token)
    check(l && l.revision === debug.revision, stale)
    return describe(l, home, now(), debug.savedAt)
  }
  return { run, afterCommit, clear: () => leases.clear() }
}
