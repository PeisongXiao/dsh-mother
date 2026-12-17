import { createHash } from 'node:crypto'

export class Notice extends Error {}
export function check(ok, message = '请求无效') { if (!ok) throw new Notice(message) }
export const digest = value => createHash('sha256').update(value).digest('hex')
export function text(value, max = 2000) {
  check(typeof value === 'string' && value.trim() && value.length <= max && !value.includes('\0'), `请填写 1～${max} 个字符`)
  return value.trim()
}

const ranges = { limit: [1, 12], rounds: [1, 100], tokens: [1, 5_000_000] }
// Only offer route IDs which this family can actually store. Empty strings
// are reserved for the paired “use the captured model” setting.
export function routeId(value) {
  return typeof value === 'string' && /^[\p{L}\p{M}\p{N}_.:@/+~-]{1,128}$/u.test(value) && !/^(?:sk-|ghp_|github_pat_|xoxb-|https?:)/i.test(value)
}

export function defaults() {
  return {
    mode: 'normal', contraception: false, firstBoost: true, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    templates: ['好奇型，爱追问原理', '严谨型，喜欢找反例', '浪漫型，善于比喻', '实干型，先尝试再总结',
      '温和型，善于倾听', '独立型，敢于提出不同意见', '活泼型，爱从游戏中学习', '沉静型，习惯先列出观察'],
    limit: 3, rounds: 3, tokens: 500_000, auto: false, cycleTracker: true, childTracker: true,
    hints: true, immersive: false, chatPermissions: false, provider: '', model: '',
  }
}

export function configure(previous, patch, count = 0) {
  check(patch && typeof patch === 'object' && !Array.isArray(patch))
  const next = { ...previous }
  for (const [key, value] of Object.entries(patch)) {
    check(Object.hasOwn(previous, key), '不支持这项设置')
    if (Object.hasOwn(ranges, key)) {
      const [min, max] = ranges[key]
      check(Number.isSafeInteger(value) && value >= min && value <= max, `请输入 ${min}～${max} 的整数`)
    } else if (typeof previous[key] === 'boolean') check(typeof value === 'boolean')
    else if (key === 'mode') check(['normal', 'fast'].includes(value), '请选择标准或极速模式')
    else if (key === 'timezone') {
      try { Intl.DateTimeFormat('en', { timeZone: text(value, 80) }) } catch { throw new Notice('请输入有效时区') }
    } else if (key === 'templates') {
      check(Array.isArray(value) && value.length >= 1 && value.length <= 16, '请设置 1～16 个性格模板')
      next.templates = value.map(v => text(v, 80)); continue
    } else check(value === '' || routeId(value), '请选择有效的供应商和模型')
    next[key] = value
  }
  check(Boolean(next.provider) === Boolean(next.model), '请选择完整的供应商和模型，或使用绑定快照')
  check(next.limit >= count, '上限不能低于现有小鱼数量')
  if (count >= next.limit) next.contraception = true
  return next
}

// Find the next local date boundary, not “now + 24 h” (DST and half-hour zones).
const formats = new Map()
export function day(ms, timezone) {
  if (!formats.has(timezone)) {
    if (formats.size > 16) formats.clear()
    formats.set(timezone, new Intl.DateTimeFormat('sv-SE', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }))
  }
  return formats.get(timezone).format(ms)
}
export function midnight(ms, timezone) {
  const key = day(ms, timezone)
  let a = ms, b = ms + 36 * 3600_000
  while (b - a > 1) {
    const mid = Math.floor((a + b) / 2)
    if (day(mid, timezone) === key) a = mid
    else b = mid
  }
  return b
}

export function budgetFor(fish, at, settings) {
  const b = fish.budget
  if (b && b.resetAt > at) return b
  return { rounds: 0, tokens: 0, resetAt: midnight(at, settings.timezone), next: at }
}
export function remaining(b, settings) {
  return { rounds: Math.max(0, settings.rounds - b.rounds), tokens: Math.max(0, settings.tokens - b.tokens) }
}
