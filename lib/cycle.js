import { check, digest } from './policy.js'

// Private JSON state. Only peek() is a public projection. Times are Unix ms;
// the caller serializes events and persists a successful transition atomically.
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR
const unit = mode => mode === 'fast' ? HOUR : DAY
const draw = random => {
  const value = random()
  return Number.isFinite(value) ? Math.max(0, Math.min(1 - Number.EPSILON, value)) : 1 - Number.EPSILON
}
const integer = (random, n) => Math.floor(draw(random) * n)
const defaults = ['安静细致', '热情爽朗', '好奇爱探索', '温柔有耐心', '独立有主见', '俏皮爱幻想', '谨慎善观察', '坦率讲义气']

// Do not retain arbitrary words, regex captures, excerpts, hashes of chat text,
// or model-written summaries. Only these literal labels can cross the boundary.
const topics = [
  ['编程', /编程|代码|程序设计|\b(?:python|javascript|typescript|rust)\b/i],
  ['数学', /数学|几何|代数|微积分|概率论|\bmath(?:ematics)?\b/i],
  ['自然科学', /物理|化学|天文|星空|宇宙|科学|\bscience\b/i],
  ['音乐', /音乐|弹琴|钢琴|吉他|唱歌|\bmusic\b/i],
  ['阅读与写作', /读书|小说|诗歌|文学|写作|故事|\bfiction\b/i],
  ['美术', /画画|绘画|美术|插画|设计|\bpainting\b/i],
  ['运动', /健身|运动|跑步|篮球|足球|游泳|\bsports?\b/i],
  ['旅行', /旅行|旅游|徒步|风景|\btravel\b/i],
  ['美食', /美食|烹饪|做饭|菜谱|烘焙|\bcooking\b/i],
  ['动物', /猫咪|小猫|小狗|宠物|动物|\bpets?\b/i],
  ['游戏', /游戏|棋局|围棋|\bgaming\b/i],
]

function interest(text) {
  const labels = topics.filter(([, pattern]) => pattern.test(text)).map(([label]) => label)
  return labels.slice(0, 2).join('、') || '日常探索'
}

// Explicitly authored templates and prenatal notes are separate from chat.
function authored(value, limit) {
  if (typeof value !== 'string' || value.length > 4096) return ''
  if (/(?:密钥|密码|口令|令牌|api[ _-]?key|token|password|secret|authorization|bearer\s|-----BEGIN |(?:sk|ghp|gho|xoxb)[_-][a-z0-9_-]{6,})/i.test(value)) return ''
  if (value.match(/[a-z\d_+/=-]{32,}/gi)?.some(word => /\d/.test(word) && /[a-z]/i.test(word))) return ''
  return Array.from(value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim()).slice(0, limit).join('')
}

function fingerprint(id) {
  if (Number.isSafeInteger(id)) id = String(id)
  if (typeof id !== 'string' || !id.trim()) return null
  return digest(id).slice(0, 32)
}

function remember(recent, id) {
  const key = fingerprint(id)
  if (!key || recent.includes(key)) return null
  recent.push(key)
  if (recent.length > 256) recent.shift()
  return key
}

// Domain-separated entropy also keeps different births distinct in deterministic
// simulations where random() is constant. The ID is fixed before any delivery.
function birthId(c, key, random) {
  const bits = Array.from({ length: 4 }, () => integer(random, 2 ** 32))
  const hex = digest(['birth', key, c.at, c.births, ...bits].join(':'))
  const variant = (8 | (parseInt(hex[16], 16) & 3)).toString(16)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

export function initialCycle(now, settings, random = Math.random) {
  // In fast mode the first preview opens on a full window, even before chat.
  const anchor = settings.mode === 'fast' ? now - 30 * MIN : now
  return {
    at: now, anchor, seed: integer(random, 2 ** 32), aligned: false,
    used: null, wait: 0, misses: 0, births: 0, pregnancy: null, rest: null,
    chats: [], turns: [],
  }
}

// Shuffle eight signed offsets per block. Their sum is ±1h, so the local
// window drifts even with a constant RNG. Fixed block length gives O(1) seeking
// across long outages. The first block alternates long/short cycles. A separate
// deterministic stream keeps public timing independent of all private draws.
function normalLengths(seed, block, sign) {
  const offsets = [1, -2, 3, -1, 2, -3, 3, -2]
  let x = seed ^ Math.imul(block + 1, 0x9e3779b9)
  const step = block === 0 ? 2 : 1
  for (let i = offsets.length - 1; i >= step; --i) {
    x ^= x << 13; x ^= x >>> 17; x ^= x << 5
    const j = i % step + ((x >>> 0) % (1 + Math.floor(i / step))) * step
    ;[offsets[i], offsets[j]] = [offsets[j], offsets[i]]
  }
  return offsets.map(hours => DAY + sign * hours * HOUR)
}

function rhythm(c, now, mode) {
  const elapsed = now - c.anchor
  let start = c.anchor + Math.floor(elapsed / HOUR) * HOUR
  let length = HOUR
  if (mode !== 'fast') {
    const sign = c.seed < 2 ** 31 ? 1 : -1
    const span = 8 * DAY + sign * HOUR
    const block = Math.floor(elapsed / span)
    start = c.anchor + block * span
    for (length of normalLengths(c.seed, block, sign)) {
      if (now < start + length) break
      start += length
    }
  }
  const window = unit(mode) / 4
  const a = (length - window) / 3
  const bounds = [0, a, 2 * a, 2 * a + window, length]
  const offset = now - start
  const phase = bounds.findIndex(end => end > offset) - 1
  const fraction = (offset - bounds[phase]) / (bounds[phase + 1] - bounds[phase])
  return { start, bounds, phase, fraction, progress: offset / length, nextAt: start + bounds[phase + 1] }
}

// Keep the underlying clock running during contraception, pregnancy and rest.
// At term the state deliberately stays pending until delivery is acknowledged.
export function advance(c, now, settings, random = Math.random) {
  if (!Number.isFinite(now) || now <= c.at) return
  if (!settings.contraception) {
    c.wait += now - c.at
    const p = c.pregnancy
    if (p) {
      p.fromConception += now - c.at
      p.fromBirth += Math.max(0, now - Math.max(c.at, p.dueAt))
    }
  }
  if (c.rest && now >= c.rest.end) c.rest = null
  c.at = now
}

export function configureCycle(c, now, prev, next, random = Math.random) {
  advance(c, now, prev, random)
  if (prev.mode === next.mode) return
  // Preserve the current phase, spent ticket and fractional guarantee. Dates
  // already fixed for a pregnancy or recovery never depend on the new mode.
  const old = rhythm(c, c.at, prev.mode)
  c.wait *= unit(next.mode) / unit(prev.mode)
  c.anchor = c.at
  const { bounds } = rhythm(c, c.at, next.mode)
  const i = old.phase
  c.anchor -= bounds[i] + Math.floor(old.fraction * (bounds[i + 1] - bounds[i]))
  c.used = c.used === old.start ? c.anchor : null
}

function conceive(c, key, text, settings, random) {
  const fast = settings.mode === 'fast'
  const noticedAt = c.at + (fast ? 3 * HOUR : 2 * DAY + integer(random, DAY))
  const dueAt = c.at + (fast ? DAY : 8 * DAY + integer(random, 2 * DAY))
  const duration = unit(settings.mode)
  const recovery = 2 * duration + integer(random, duration)
  const templates = Array.isArray(settings.templates) ? settings.templates : []
  const custom = templates.map(value => authored(value, 80)).filter(Boolean)
  const pool = custom.length ? custom : defaults
  c.pregnancy = {
    start: c.at, noticedAt, dueAt, recovery, fromConception: 0, fromBirth: 0, days: {},
    child: {
      id: birthId(c, key, random), bornAt: dueAt,
      personality: pool[integer(random, pool.length)], interest: interest(text), prenatal: '',
    },
  }
}

// Evaluate the next valid message without spending its ticket or aligning the
// public clock. The first eligible message will always land at window center.
function ticket(c, settings) {
  const boost = !c.births && settings.firstBoost !== false
  const waitMs = Math.max(0, Math.ceil((boost ? 6 : 14) * unit(settings.mode) - c.wait))
  const x = rhythm(c.aligned ? c : { anchor: c.at, seed: c.seed }, c.at, settings.mode)
  if (!c.aligned) {
    x.start -= (x.bounds[2] + x.bounds[3]) / 2
    x.phase = 2
  }
  const open = !c.pregnancy && !c.rest && !settings.contraception
  const available = x.phase === 2 && x.start !== c.used
  let chance = 0
  if (open && (waitMs === 0 || available)) {
    const guaranteed = waitMs === 0 || (boost && c.misses >= 4)
    chance = guaranteed ? 1 : boost ? 0.45 : 0.35
  }
  return { open, boost, chance, waitMs, window: x.phase === 2 ? x.start : null }
}

function attempt(c, key, text, settings, random, override) {
  const { open, boost, chance, window } = ticket(c, settings)
  if (!open || (chance === 0 && override !== true)) return
  if (!c.aligned) {
    c.anchor = window
    c.aligned = true
  }
  if (window !== null) c.used = window
  const forced = override !== undefined
  const roll = forced || chance === 1 ? null : draw(random)
  const success = forced ? override : chance === 1 || roll < chance
  c.last = { at: c.at, chance, roll, success, forced }
  if (success) return conceive(c, key, text, settings, random)
  // Only boosted misses count toward the fifth-window guarantee. The private
  // counter also covers later births and can resume from an RC3 checkpoint.
  c.failedWindows = (c.failedWindows ?? c.misses) + 1
  if (boost) c.misses++
}

export function chat(c, { id, text, now }, settings, random = Math.random) {
  if (!Number.isFinite(now) || typeof text !== 'string' || !text.trim()) return
  advance(c, now, settings, random)
  const key = remember(c.chats, id)
  if (key) attempt(c, key, text, settings, random)
}

// Split a turn into local civil dates, not fixed 24-hour buckets. The search
// only covers the intersection with this pregnancy, including across DST.
function calendar(timeZone) {
  // Configuration is validated by the host. If local ICU lacks the zone,
  // fall back consistently, rather than throwing only on a hidden pregnancy.
  try {
    const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: timeZone || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' })
    return t => fmt.format(t)
  } catch (error) {
    if (!(error instanceof RangeError)) throw error
    return t => new Date(t).toISOString().slice(0, 10)
  }
}

function dayEnd(start, end, day, date) {
  if (date(end - 1) === day) return end
  let lo = start, hi = end
  while (hi - lo > 1) {
    const mid = lo + Math.floor((hi - lo) / 2)
    if (date(mid) === day) lo = mid
    else hi = mid
  }
  return hi
}

// Within ONE turn take the union of effective work intervals, then total by
// date. Across turns only the maximum matters. Never retain the intervals.
function byDay(segments, first, now, date) {
  const totals = new Map()
  const parts = segments.filter(pair => Array.isArray(pair) && Number.isFinite(pair[0]) && Number.isFinite(pair[1]))
    .sort((a, b) => a[0] - b[0])
  let cursor = first
  for (const [a, b] of parts) {
    let start = Math.max(cursor, Math.round(a))
    const stop = Math.min(now, Math.round(b))
    if (start >= stop) continue
    while (start < stop) {
      const key = date(start)
      const end = dayEnd(start, stop, key, date)
      const total = totals.get(key) ?? { ms: 0, end }
      total.ms += end - start
      total.end = end
      totals.set(key, total)
      start = end
    }
    cursor = stop
  }
  return totals
}

export function finishTurn(c, { id, now, minutes, segments }, settings, random = Math.random) {
  if (!Number.isFinite(now)) return
  if (!Array.isArray(segments)) {
    if (!Number.isFinite(minutes) || minutes <= 0) return
    segments = [[now - minutes * MIN, now]]
  }
  advance(c, now, settings, random)
  if (!remember(c.turns, id)) return
  applyWork(c, segments, now, settings, random)
}

const riskFor = minutes => Math.max(0, Math.min(20, minutes - 20)) / 2000
const fatigueAt = (daily, now) => now < daily?.exhaustedUntil ? '过劳' : now < daily?.tiredUntil ? '疲劳' : '平稳'

function lose(c, settings) {
  // Preserve both guarantees. Until awareness, even recovery is private.
  const p = c.pregnancy
  c.rest = { start: c.at, end: c.at + p.recovery, loss: true, hidden: c.at < p.noticedAt }
  const day = calendar(settings.timezone)(c.at), daily = p.days[day]
  if (daily) c.rest.work = { day, peak: daily.peak, roll: daily.roll }
  c.pregnancy = null
}

function applyWork(c, segments, now, settings, random) {
  const p = c.pregnancy
  // Once delivery can be pending, a late turn must never undo it.
  if (!p || c.at >= p.dueAt || now <= p.start) return
  for (const [key, { ms, end }] of byDay(segments, p.start, now, calendar(settings.timezone))) {
    const daily = p.days[key] ??= { peak: 0, roll: null, tiredUntil: 0, exhaustedUntil: 0 }
    const duration = ms / MIN
    if (duration > 10) daily.tiredUntil = Math.max(daily.tiredUntil, end + 2 * HOUR)
    if (duration > 20) daily.exhaustedUntil = Math.max(daily.exhaustedUntil, end + 2 * HOUR)
    if (duration <= daily.peak) continue
    daily.peak = duration
    if (duration <= 20) continue
    daily.roll ??= draw(random)
    if (daily.roll < riskFor(duration)) return lose(c, settings)
  }
}

export function prenatal(c, text, now) {
  const p = c.pregnancy
  if (!p || !Number.isFinite(now) || now < p.noticedAt || Math.max(c.at, now) >= p.dueAt) return false
  if (typeof text !== 'string' || text.length > 1000 || Array.from(text).length > 500) return false
  const value = authored(text, 500)
  if (!value) return false
  const notes = [p.child.prenatal, value].filter(Boolean).join('\n')
  if (Array.from(notes).length > 1024) return false
  p.child.prenatal = notes
  return true
}

export function pendingBirth(c, now) {
  const p = c.pregnancy
  return p && now >= p.dueAt ? { ...p.child } : null
}

export function born(c, now, settings, random = Math.random) {
  const p = c.pregnancy
  if (!p || !Number.isFinite(now) || now < p.dueAt) return false
  advance(c, now, settings, random)
  c.births++
  c.misses = 0
  c.failedWindows = 0
  c.wait = settings.mode === 'fast' ? p.fromBirth : p.fromConception
  c.pregnancy = null
  const end = p.dueAt + p.recovery
  c.rest = c.at < end ? { start: p.dueAt, end, loss: false, hidden: false } : null
  return true
}

const cyclePhases = [
  ['月经期', [18, 10, 12], '语气放轻，想安静休息一会儿。'],
  ['卵泡期', [55, 12, 22], '精神渐好，说话轻快些。'],
  ['排卵期', [90, 24, 95], '心情明亮，语气可以活泼一点。'],
  ['黄体期', [48, 80, 15], '情绪细腻，表达温和一些。'],
]
const pregnancyPhases = [
  ['孕早期', [55, 65, 8], '刚察觉有了宝宝，惊喜里带一点小心，说话轻柔些。'],
  ['孕中期', [72, 78, 6], '状态安稳，语气温暖，合适时可以聊聊胎教。'],
  ['孕晚期', [86, 91, 5], '临近见面，有些期待，语速放缓、表达简短一些。'],
  ['待产期', [90, 95, 5], '到了约定见面的日子，安静等待宝宝到来。'],
]

function view([phase, [雌激素, 孕酮, 促黄体素], hint], progress, nextAt, fertile = false) {
  return { phase, fertile, progress, nextAt, hormones: { 雌激素, 孕酮, 促黄体素 }, pregnant: false, fatigue: '平稳', hint }
}

export function peek(c, now, settings) {
  now = Math.max(c.at, now)
  const p = c.pregnancy
  if (p && now >= p.noticedAt) {
    const span = p.dueAt - p.noticedAt
    const ends = [p.noticedAt + Math.floor(span / 3), p.noticedAt + Math.floor(2 * span / 3), p.dueAt]
    const stage = ends.filter(t => now >= t).length
    const progress = now >= p.dueAt ? 1 : (now - p.start) / (p.dueAt - p.start)
    const result = view(pregnancyPhases[stage], progress, ends[stage] ?? p.dueAt)
    const daily = p.days[calendar(settings.timezone)(now)]
    result.pregnant = true
    result.dueAt = p.dueAt
    result.traits = p.child.interest
    result.fatigue = fatigueAt(daily, now)
    if (result.fatigue === '过劳') result.hint += '今天有些过劳，想多歇一会儿。'
    else if (result.fatigue === '疲劳') result.hint += '今天有点累了。'
    return result
  }
  const r = c.rest
  if (r && !r.hidden && now < r.end) {
    const phase = r.loss ? '休养期' : '产后恢复期'
    const hint = r.loss ? '需要一点时间恢复，语气安静些，不责怪任何人。' : '初见宝宝，温柔而喜悦，也需要一些休息。'
    return view([phase, [22, 18, 9], hint], (now - r.start) / (r.end - r.start), r.end)
  }
  const x = rhythm(c, now, settings.mode)
  return view(cyclePhases[x.phase], x.progress, x.nextAt, x.phase === 2)
}

// Only the explicit debugger uses this projection and these controls. Every
// offered operation has a target time; no handler can bypass its prerequisites.
const workMinutes = { tired: 15, exhausted: 40 }
function debugPlan(c, settings) {
  const { at, pregnancy: p, rest: r } = c
  const { chance, waitMs } = ticket(c, settings)
  const visible = peek(c, at, settings)
  let phase = visible.phase, status = 'idle'
  const steps = { hour: at + HOUR, day: at + DAY }
  if (p) {
    if (at >= p.dueAt) return { phase, status: 'due', chance, waitMs: null, steps: { birth: at } }
    if (at < p.noticedAt) {
      phase = '隐孕期'; status = 'hidden'; steps.reveal = p.noticedAt
    } else {
      status = 'pregnant'; steps.stage = visible.nextAt
    }
    steps.due = p.dueAt
    steps.loss = steps.birth = at
    // A full single turn must fit on one local date before delivery. If it
    // would straddle midnight, start it at the next civil date boundary.
    const date = calendar(settings.timezone), day = date(at)
    for (const [step, minutes] of Object.entries(workMinutes)) {
      const length = minutes * MIN
      let end = at + length
      if (date(end) !== day) end = dayEnd(at, end + 1, day, date) + length
      if (end < p.dueAt) steps[step] = end
    }
  } else if (r) {
    status = r.hidden ? 'hiddenLoss' : r.loss ? 'loss' : 'recovery'
    if (r.hidden) phase = '隐性休养期'
    steps.rest = r.end
  } else {
    const x = rhythm(c, at, settings.mode)
    const next = x.phase < 2 ? x : rhythm(c, x.start + x.bounds[4], settings.mode)
    steps.next = x.nextAt
    steps.window = next.start + next.bounds[2]
    if (!settings.contraception) {
      if (waitMs) steps.guarantee = at + waitMs
      if (chance) steps.chat = at
      steps.conceive = at
      if (chance && chance < 1) steps.miss = at
    }
  }
  return { phase, status, chance, waitMs: p ? null : waitMs, steps }
}

export function inspectCycle(c, settings) {
  const { at, pregnancy: p, rest: r } = c
  const { phase, status, chance, waitMs, steps } = debugPlan(c, settings)
  const day = calendar(settings.timezone)(at)
  const daily = p?.days[day] ?? (r?.work?.day === day ? r.work : null)
  const peak = daily?.peak ?? 0
  let last = null
  if (c.last) {
    const { at, chance, roll, success, forced } = c.last
    last = { at, chance, roll, success, forced }
  }
  return {
    at, phase, status, allowed: Object.keys(steps), chance, last,
    misses: c.failedWindows ?? c.misses, waitMs, peak, risk: riskFor(peak), riskRoll: daily?.roll ?? null,
    fatigue: fatigueAt(daily, at), noticedAt: p?.noticedAt ?? null, dueAt: p?.dueAt ?? null, restEnd: r?.end ?? null,
  }
}

export function debugStep(c, step, settings, random = Math.random) {
  const { steps } = debugPlan(c, settings)
  check(typeof step === 'string' && Object.hasOwn(steps, step), '当前状态不支持这个调试操作')
  advance(c, steps[step], settings, random)
  // Synthetic events never evict real IDs from either deduplication ledger.
  if (step === 'chat' || step === 'conceive' || step === 'miss') {
    attempt(c, `debug:${step}`, '', settings, random, step === 'chat' ? undefined : step === 'conceive')
  } else if (Object.hasOwn(workMinutes, step)) {
    applyWork(c, [[c.at - workMinutes[step] * MIN, c.at]], c.at, settings, random)
  } else if (step === 'loss') lose(c, settings)
  else if (step === 'birth') {
    // Do not move an already pending delivery or regenerate its identity.
    const p = c.pregnancy
    p.noticedAt = Math.min(p.noticedAt, c.at)
    p.child.bornAt = p.dueAt = Math.min(p.dueAt, c.at)
  }
}
