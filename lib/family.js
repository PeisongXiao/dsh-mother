import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { initialCycle, configureCycle, chat, finishTurn, pendingBirth, born, advance, debugStep } from './cycle.js'
import { cycleAt, publicCycle, timedEvent, createLab } from './debug.js'
import { archiveHome, latestArchive } from './archive.js'
import { openJournal } from './journal.js'
import { prepareUpgrade } from './migrate.js'
import { story, nameChild, addPrenatal, postFamily, study, childBrief } from './story.js'
import { createNest } from './nest.js'
import { hatch, generate, teach, converse, planPair, reservation } from './learning.js'
import { Notice, check, defaults, configure, budgetFor, remaining, digest, text } from './policy.js'

const noStore = '家庭存档或隔离环境不可用，已停止相关操作。请检查磁盘、Bubblewrap 与 Node 权限。'
const hour = 3_600_000
function workspace(scope) {
  check(typeof scope?.workspace === 'string' && isAbsolute(scope.workspace), '请打开一个本地工作区')
  return digest(resolve(scope.workspace))
}
function routeFor(state) {
  const { provider, model } = state.settings.provider ? state.settings : state.route
  return { provider, model }
}
// Compare exactly what the owner reviewed. No clock, cycle or conversation
// data here: routine refreshes must not invalidate an open settings draft.
const settingsRevision = state => digest(JSON.stringify([state.homeId, state.route, state.settings, state.mountPolicyEpoch]))
// Existing families have no switch. Reading them must not migrate the journal.
const chatPermissions = state => state?.settings.chatPermissions === true
const homeSettings = state => state ? { ...state.settings, chatPermissions: chatPermissions(state) } : defaults()

// A draft belongs to one public pregnancy, not to a clock tick or a particular
// story snapshot. Both parents may contribute without invalidating each other.
function pregnancyRevision(state, virtual) {
  const p = state.cycle.pregnancy
  if (p && virtual >= p.noticedAt && Math.max(virtual, state.cycle.at) < p.dueAt) {
    return digest(JSON.stringify(['pregnancy', state.homeId, p.child.id]))
  }
}

function autoIssue(state) {
  const { provider, model } = routeFor(state)
  if (!provider || !model) return '未选择家庭模型，自主育儿已暂停'
  // The subscription adapter only reserves output locally and does not send
  // a max-output limit. Never run unattended calls on this route.
  if (provider === 'openai-codex') return '当前订阅路由不支持输出硬限，自主育儿已暂停。请改用支持 maxTokens 的家庭模型。'
  return ''
}

// This is the only data a sidebar may see without explicitly opening a channel.
function card(fish) {
  const { id, name, sleeping, bornAt, personality, interest, hint, progress, budget } = fish
  const { stage, goal, question, answer, revision = 0 } = fish.lesson
  const last = fish.history.group.at(-1)
  const pending = last?.from === 'child' || ['practice', 'exam'].includes(stage)
  const notice = last?.from !== 'child' ? '' : last.kind === 'help' ? '小鱼正在求助' : last.kind === 'work' ? '小鱼展示了新作品' : ''
  return { id, name, nickname: fish.nickname || '', sleeping, bornAt, personality, interest, pending, hint: notice || hint, progress, budget, habits: fish.habits || [],
    skills: fish.skills.map(s => s.goal), lesson: { stage, goal, question, answer, revision } }
}
function showCard(fish, at, settings) {
  const b = budgetFor(fish, at, settings), left = remaining(b, settings)
  const paused = fish.sleeping || !settings.auto || !left.rounds || !left.tokens || !!b.hold
  return { ...fish, budget: { ...left, resetAt: b.resetAt, paused }, hint: b.hold || fish.hint }
}

// Reserve durably BEFORE the first call. Failed/unknown usage and crashes leave
// this fish on hold until midnight; never retry a potentially charged request.
async function tutor(fish, cfg, ask, save, now) {
  const at = now(), b = fish.budget = budgetFor(fish, at, cfg)
  const left = remaining(b, cfg)
  if (b.hold || !left.rounds || !left.tokens || at < b.next || fish.sleeping) return
  const pair = planPair(fish)
  // A reply embeds at most 1200 UTF-16 units. Bound JSON escapes, not just letters.
  const preflight = reservation(pair.start) + reservation(pair.reply('\u0001'.repeat(1200)))
  if (left.tokens < preflight) {
    b.hold = '剩余额度不足以安全完成一轮，次日恢复'
    return save(fish)
  }
  b.hold = '自主带娃进行中；若中断，当天暂停以免重复计费'
  await save(fish)
  let uncertain = false
  async function run(req) {
    if (now() >= b.resetAt || reservation(req) > cfg.tokens - b.tokens) throw new Notice('额度不足或已跨日')
    uncertain = true
    const result = await ask(req)
    if (result.tokens === null) throw new Notice('模型未提供可信用量')
    b.tokens += result.tokens
    uncertain = false
    check(b.tokens <= cfg.tokens, '模型用量超过预留')
    return result.value
  }
  try {
    const a = await run(pair.start), reply = await run(pair.reply(a))
    pair.commit(a, reply, now())
    b.rounds++
    b.next = now() + Math.max(60_000, Math.floor(24 * hour / cfg.rounds))
    delete b.hold
  } catch {
    if (uncertain) b.tokens = Math.max(b.tokens, cfg.tokens)
    b.hold = '模型请求中断或用量不确定，自主育儿暂停至次日'
  }
  await save(fish)
}

export function createFamily({ root, stream, now = Date.now, random = Math.random, onReset, rooms, mounts }) {
  let journal, nest, state, closed = false, setup, ticking, delivery, fault = '', version = 0
  let homeRevision = randomBytes(16).toString('hex')
  const cards = new Map(), locks = new Map(), tickets = new Map(), deleting = new Set()
  const children = new Map(), pendingRooms = new Set()
  let pruning, reconcile = false
  const stop = new AbortController()
  const lab = createLab({ root, now, version: () => version, commitStep, resetHome })

  function open() {
    if (journal) return
    prepareUpgrade(root, now)
    journal = openJournal(root)
    state = journal.state
    nest = createNest(join(root, 'nursery'))
  }
  if (existsSync(root)) open()
  function update(fn, key) {
    check(!closed, '插件已经关闭')
    const next = structuredClone(state || { version: 1, ids: [], deleting: [] })
    if (journal.commit(next, fn, key)) { state = next; version++ }
  }
  const matches = scope => !scope?.childId && (!state || state.workspace === workspace(scope))
  const active = scope => !closed && state?.enabled && matches(scope)
  const liveIds = () => state?.ids.filter(id => !state.deleting.includes(id)) ?? []
  function claim(scope, event) {
    if (!active(scope) || !event.id || !event.text?.trim()) return
    update(s => chat(s.cycle, timedEvent(s, event), s.settings, random), 'prompt:' + event.id)
  }
  function finish(scope, event) {
    if (!active(scope) || !event.id || !(event.minutes > 0)) return
    update(s => finishTurn(s.cycle, timedEvent(s, event), s.settings, random), 'turn:' + event.id)
  }
  function hint(scope) {
    if (!active(scope)) return ''
    const cycle = publicCycle(state, now())
    return `肥鱼妈妈 · 虚构养成，只影响语气，不影响任务、权限或判断。${cycle.phase}：${cycle.hint}`
      + (cycle.pregnant ? `可自然分享近况，用 fish_family 做胎教、取乳名、提候选。${state.settings.auto ? '适时主动用自己的话做简短胎教。' : ''}` : '')
      + (liveIds().length ? ` 已出生且在家的小鱼：${liveIds().length} 条。` : '')
      + (cycle.pregnant || liveIds().length ? ' 你就是妈妈。用 fish_family 实际操作、读取留言和批改；按回执答复，勿假称已完成。' : '')
      + ([...children.values()].some(x => x.pending) ? ' 有小鱼交作业、求助或展示作品，可查看家庭近况。' : '')
  }

  // Never cache a channel transcript. All writes to an individual nursery are
  // serialized; another fish, the main conversation and view polls remain free.
  function exclusive(id, fn, auto = false) {
    check(!locks.has(id), '这条小鱼正在忙，请稍后重试')
    const ctl = new AbortController()
    const signal = AbortSignal.any([ctl.signal, stop.signal])
    const task = Promise.resolve().then(() => fn(signal)).finally(() => locks.delete(id))
    locks.set(id, { task, ctl, auto })
    return task
  }
  // A room projection deliberately excludes both private channels, raw
  // history, answer keys and per-plugin data (including private notes).
  function publish(fish) {
    const policy = { id: fish.id, mounts: {} }
    for (const [key, value] of Object.entries(fish.mounts || {})) {
      const { notes, ...access } = value
      policy.mounts[key] = structuredClone(access)
    }
    mounts?.allowed(policy)
    const item = structuredClone(card(fish))
    children.set(fish.id, { policy, brief: structuredClone(childBrief(fish)), pending: item.pending })
    cards.set(fish.id, item)
  }
  async function registerRoom(fish) {
    if (!rooms || closed || !liveIds().includes(fish.id)) return
    try {
      if ((await rooms.ensure(fish)).ready) pendingRooms.delete(fish.id)
      else pendingRooms.add(fish.id)
    }
    catch { pendingRooms.add(fish.id) }
  }
  function prune() {
    if (rooms && !pruning) pruning = rooms.prune(liveIds()).then(ok => { reconcile = !ok }, () => { reconcile = true })
      .finally(() => { pruning = undefined })
    return pruning
  }
  function mountList(fish) {
    const rows = mounts?.list(fish) ?? []
    const allowed = chatPermissions(state)
    return { mounts: rows, chatPermissions: allowed,
      mountsRevision: digest(JSON.stringify([state.homeId, homeRevision, fish.id, allowed, state.mountPolicyEpoch, rows])) }
  }
  function child(id) {
    if (closed || !state?.enabled || !liveIds().includes(id)) return
    const c = cards.get(id)
    if (!c || c.sleeping || pendingRooms.has(id) || !rooms?.info(c).ready) return
    return children.get(id)
  }
  async function load(id) {
    const value = await nest.load(id)
    check(value?.id === id, noStore)
    return value
  }
  async function save(fish) {
    check(!closed && liveIds().includes(fish.id), '小鱼已离开')
    await nest.save(fish.id, fish)
    version++
    publish(fish)
  }
  async function fill() {
    let error
    for (const id of liveIds()) {
      if (closed || cards.has(id) && !pendingRooms.has(id)) continue
      const running = locks.get(id)
      if (running) await running.task.catch(() => {})
      if (closed || cards.has(id) && !pendingRooms.has(id) || !liveIds().includes(id) || locks.has(id)) continue
      try { await exclusive(id, async () => {
        const fish = await load(id)
        publish(fish)
        await registerRoom(fish)
      }) }
      catch (e) { error = e }
    }
    if (error) throw error
  }
  async function erase(id) {
    if (deleting.has(id)) return
    deleting.add(id)
    try {
      if (rooms && !await rooms.retire(id)) reconcile = true
      mounts?.forget(id)
      await rooms?.destroy(id)
      await nest.destroy(id)
      update(s => {
        s.ids = s.ids.filter(x => x !== id)
        s.deleting = s.deleting.filter(x => x !== id)
        if (s.sessions) for (const [key, item] of Object.entries(s.sessions)) if (item.id === id) delete s.sessions[key]
      })
      cards.delete(id); tickets.delete(id); children.delete(id); pendingRooms.delete(id)
    } finally { deleting.delete(id) }
  }
  function deliver() {
    if (delivery) return delivery
    const birth = pendingBirth(state.cycle, cycleAt(state, now()))
    if (!birth) return
    // A jump over the due date creates a newborn, not a backdated child.
    if (state.cycleOffset) birth.bornAt = Math.max(state.skippedAt, birth.bornAt - state.cycleOffset)
    delivery = bringHome(birth).finally(() => { delivery = undefined })
    return delivery
  }
  async function bringHome(birth) {
    // The pregnancy UUID was committed at conception. A crash between open()
    // and commit reopens the same nursery, never a sibling or an empty copy.
    const fish = await nest.open(birth.id, hatch(birth, state.cycle.births + 1))
    check(fish?.id === birth.id && fish.bornAt === birth.bornAt, noStore)
    update(s => {
      const at = cycleAt(s, now())
      check(!s.ids.includes(birth.id) && pendingBirth(s.cycle, at)?.id === birth.id, noStore)
      check(born(s.cycle, at, s.settings, random), noStore)
      s.ids.push(birth.id)
      if (s.ids.length >= s.settings.limit) {
        s.settings.contraception = true
        s.settings.limit = s.ids.length
      }
    })
    publish(fish)
    await registerRoom(fish)
  }

  function commitStep(step, wall) {
    check(!delivery && !setup, '请等待本次生产或启动完成')
    update(s => {
      const at = cycleAt(s, wall)
      advance(s.cycle, at, s.settings)
      const before = s.cycle.at
      debugStep(s.cycle, step, s.settings, random)
      const delta = s.cycle.at - before
      if (delta > 0) {
        s.cycleOffset = (s.cycleOffset ?? 0) + delta
        s.skippedAt = wall
      }
    })
    return state
  }

  function resetHome(path) {
    // There is no await between the idle check, the single directory rename
    // and retiring the in-memory generation. Retain the exclusive SQLite lock
    // through the commit. If the move fails the existing family is untouched.
    check(!setup && !ticking && !delivery && !pruning && !locks.size && !deleting.size, '家庭正在处理任务，请在完成后重新确认重置')
    const fresh = randomBytes(16).toString('hex')
    let synced
    try { synced = archiveHome(root, path, journal.identity) }
    catch { throw new Notice('无法安全备份，未重置。请检查备份目录、权限和磁盘空间。') }
    try { journal.close() } catch { synced = false }
    journal = nest = state = undefined
    version++; homeRevision = fresh; fault = ''
    cards.clear(); tickets.clear(); lab.clear(); children.clear(); pendingRooms.clear(); mounts?.forget()
    prune()
    onReset?.()
    return { path, synced }
  }

  async function debug(scope, input) {
    const result = lab.run(scope, input, state, journal)
    if (input.op === 'apply' && pendingBirth(state.cycle, cycleAt(state, now()))) {
      // Reuse durable delivery, never pulse(): neither an experiment nor a
      // confirmed step may spend teaching tokens or run a catch-up loop.
      try { await deliver() } catch {
        fault = noStore
        throw new Notice('周期已保存，生产待重试。请检查隔离环境，勿重复提交。')
      }
      // A second panel can retire this lease while the nursery is opening.
      // Never invite a second submission after a successful delivery.
      try { result.debug = lab.afterCommit(result.debug, state) }
      catch { throw new Notice('已完成生产，调试窗口已变化。请刷新核对，勿重复提交。') }
    }
    return result
  }

  // Startup only reconciles existing workspaces. Birth, deletion and autonomous
  // tutoring belong to tick(), not to loading or reloading the plugin.
  async function ready() {
    if (closed || !state) return
    await prune()
    await fill()
  }

  async function pulse() {
    if (closed) return
    if (reconcile) await prune()
    if (closed || !state) return
    if (rooms) for (const id of liveIds()) if (cards.has(id) && !rooms.info(cards.get(id)).ready) pendingRooms.add(id)
    for (const id of state.deleting) if (!locks.has(id)) {
      // A quarantined file in a retired room must not stop the rest of the family.
      try { await erase(id) } catch { /* durable tombstone, retry on next pulse */ }
    }
    if (!state.enabled) { if (rooms) await fill(); return }
    // A damaged nursery must not suppress deliveries or care of healthy siblings.
    let failure
    try { await deliver() } catch (e) { failure = e }
    try { await fill() } catch (e) { failure = e }
    for (const id of liveIds()) {
      if (closed || !state.enabled || !state.settings.auto || autoIssue(state)) break
      if (!cards.has(id) || locks.has(id) || tickets.has(id) && tickets.get(id).until > now()) continue
      const item = cards.get(id)
      if (showCard(item, now(), state.settings).budget.paused || budgetFor(item, now(), state.settings).next > now()) continue
      await exclusive(id, async signal => {
        const fish = await load(id)
        if (signal.aborted || !state.enabled || !state.settings.auto) return
        const route = routeFor(state)
        await tutor(fish, state.settings, req => {
          check(!signal.aborted && state.enabled && state.settings.auto && !autoIssue(state), '自主带娃已停止')
          return generate(stream, route, req, signal)
        }, save, now)
      }, true).catch(e => { failure = e })
    }
    if (failure) throw failure
    fault = ''
  }
  function tick() {
    ticking ??= pulse().catch(e => { fault = noStore; throw e }).finally(() => { ticking = undefined })
    return ticking
  }

  async function view(scope) {
    if (scope.childId) {
      const id = scope.childId, info = liveIds().includes(id) && cards.get(id)
      const isReady = !!child(id)
      return { bound: true, available: true, enabled: !!state?.enabled, children: [], settings: defaults(),
        workspace: scope.workspace, homeRevision, hint: '', childRoom: { name: info?.name || '小肥鱼',
          sleeping: !isReady, wrongPreset: !!scope.wrongPreset, needsMemoryFence: !!scope.needsMemoryFence && isReady } }
    }
    if (!matches(scope)) return { bound: true, available: false, enabled: false, children: [], hint: '', settings: defaults() }
    if (state?.enabled) {
      try { await fill() } catch { fault = noStore }
    }
    const v = { bound: !!state, available: true, enabled: !!state?.enabled, settings: structuredClone(homeSettings(state)),
      workspace: scope.workspace, homeRevision, route: state?.enabled ? { ...state.route } : { provider: scope.provider || '', model: scope.model || '' },
      children: [], hint: '' }
    if (state?.rc5?.backup) v.migration = { at: state.rc5.migratedAt }
    if (!v.enabled) return v
    v.settingsRevision = settingsRevision(state)
    const blocked = state.settings.auto && autoIssue(state)
    if (fault || blocked || state.deleting.length) v.error = fault || blocked || '有小鱼已停用，文件尚未清除完毕。将自动重试，请检查隔离目录权限和内容。'
    else if (rooms && (reconcile || pendingRooms.size)) v.error = '部分小鱼工作区尚未就绪，将自动重试。'
    const at = now()
    v.cycle = publicCycle(state, at)
    const revision = pregnancyRevision(state, cycleAt(state, at))
    if (revision) v.cycle.pregnancyRevision = revision
    v.children = liveIds().filter(id => cards.has(id)).map(id => {
      const item = showCard(cards.get(id), at, state.settings)
      item.room = rooms?.info(item)
      if (mounts) item.mountsRevision = mountList(children.get(id).policy).mountsRevision
      return item
    })
    if (blocked) for (const item of v.children) item.budget.paused = true
    if (!v.settings.immersive && v.settings.hints) {
      v.hint = v.children.find(f => !f.sleeping && f.pending)?.hint
        || (v.cycle.pregnant ? `${v.cycle.phase} · ${v.cycle.fatigue}` : v.children.find(f => !f.sleeping)?.hint || v.cycle.phase)
    }
    return structuredClone(v)
  }

  async function enable(scope, input) {
    check(!setup && !state?.enabled, '家庭已启用或正在启动')
    const key = workspace(scope)
    const { action, ...patch } = input
    check(!Object.hasOwn(patch, 'chatPermissions'), '请在家庭设置中单独确认对话管理权限')
    const cfg = configure(homeSettings(state), patch, state?.ids.length)
    const route = { provider: scope.provider || '', model: scope.model || '' }
    check(cfg.provider || (route.provider && route.model), '请先在会话选择模型，或选择家庭专用模型')
    open()
    check(matches(scope) && !state?.enabled, '家庭已绑定，请回原工作区继续')
    setup = nest.probe()
    try { await setup } finally { setup = null }
    update(s => {
      if (s.cycle) configureCycle(s.cycle, cycleAt(s, now()), s.settings, cfg, random)
      else s.cycle = initialCycle(now(), cfg, random)
      s.homeId ??= homeRevision
      s.rc5 ??= { version: 1, migratedAt: null, backup: null }
      Object.assign(s, { workspace: key, enabled: true, settings: cfg, route })
    })
    fault = ''
  }
  async function modify(scope, input, by = 'owner', recheck) {
    const { action, id } = input
    if (action === 'view') return
    check(matches(scope), '请在已绑定的工作区操作')
    if (action === 'backupLocation') return { path: latestArchive(root) }
    if (action === 'migration') return { migration: { backup: state?.rc5?.backup ?? null } }
    if (action === 'debug' && state) return debug(scope, input)
    if (action === 'enable') return enable(scope, input)
    check(active(scope), '请先启用肥鱼之家')
    if (action === 'settings') {
      check(input.patch && typeof input.patch === 'object' && !Array.isArray(input.patch))
      const { enabled = true, ...patch } = input.patch
      check(typeof enabled === 'boolean')
      if (input.settingsRevision !== undefined && input.settingsRevision !== settingsRevision(state)) {
        return { conflict: true }
      }
      if (Object.hasOwn(patch, 'chatPermissions')) {
        check(by === 'owner' && enabled && input.settingsRevision === settingsRevision(state), '请由主人刷新并核对家庭设置')
      }
      const next = configure(homeSettings(state), patch, state.ids.length)
      const permissionChange = next.chatPermissions !== chatPermissions(state)
      // A command still loading a fish will see the new epoch. Once its save
      // has started, never acknowledge revocation ahead of that commit.
      if (permissionChange || !enabled) check(![...locks.values()].some(l => l.grantWrite), '正在保存插件权限，请稍后再试')
      check(!enabled || next.provider || (state.route.provider && state.route.model), '请先设置可用的家庭模型')
      check(next.contraception || next.limit > state.ids.length, '已满额，不能关闭避孕')
      check(!enabled || !next.auto || !locks.size || !['rounds','tokens','provider','model','timezone'].some(k => k in patch), '请等正在进行的互动结束再更新额度或模型')
      update(s => {
        if (!permissionChange || Object.keys(patch).length > 1) configureCycle(s.cycle, cycleAt(s, now()), s.settings, next, random)
        if (permissionChange || !enabled) s.mountPolicyEpoch = randomBytes(16).toString('hex')
        s.settings = next; s.enabled = enabled
      })
      if (!enabled) { tickets.clear(); lab.clear() }
      if (!enabled || !next.auto) for (const lock of locks.values()) if (!enabled || lock.auto) lock.ctl.abort()
      return
    }
    if (id === undefined && ['prenatal','story','suggest','nickname'].includes(action)) {
      const at = now(), virtual = cycleAt(state, at), revision = pregnancyRevision(state, virtual)
      check(revision, '仅限已公开且尚未到预产期的本胎')
      if (action !== 'story') {
        check(input.pregnancyRevision === revision, '请先刷新家庭近况，核对本胎后再提交')
        update(s => {
          if (action === 'prenatal') addPrenatal(s.cycle, input.text, by, at, virtual)
          else nameChild(s.cycle.pregnancy.child, input, by, at)
        })
      }
      return { story: story(state.cycle.pregnancy.child) }
    }
    check(liveIds().includes(id), '小鱼不存在或已离开')
    if (action === 'sleep' && locks.has(id)) {
      const prior = locks.get(id); prior.ctl.abort(); await prior.task.catch(() => {})
      check(active(scope) && liveIds().includes(id), '当前不能操作')
    }
    return exclusive(id, async signal => {
      const fish = await load(id)
      check(!signal.aborted && active(scope), '操作已取消')
      if (action === 'story') return { story: story(fish) }
      if (action === 'mounts') return mountList(fish)
      if (action === 'report') return { ...childBrief(fish), sleeping: fish.sleeping,
        answer: fish.lesson.answer, progress: fish.progress.slice(-10), group: fish.history.group.slice(-12) }
      if (action === 'history') {
        check(['user', 'group'].includes(input.channel), '不可访问这个频道')
        return { history: fish.history[input.channel] }
      }
      if (action === 'releasePlan') {
        const token = randomBytes(24).toString('hex')
        const { name, bornAt, personality, interest, progress } = fish
        const keepsake = { id, name, bornAt, personality, interest, progress, skills: fish.skills.map(s => s.goal) }
        tickets.set(id, { token, until: now() + 120_000, session: scope.sessionId, keepsake })
        return { confirm: { token, keepsake: structuredClone(keepsake), description: `清除「${fish.name}」(${id.slice(0, 8)}) 的家庭对话、记忆、技能与托管文件并注销工作区。保留 DSH 原生会话、外部改动及备份。不可撤销，请在两分钟内确认。` } }
      }
      if (action === 'release') {
        const proof = tickets.get(id)
        check(proof && proof.session === scope.sessionId && proof.until > now() && proof.token === input.token && typeof input.keep === 'boolean', '确认已失效，请重新确认目标')
        const keepsake = input.keep ? proof.keepsake : undefined
        update(s => s.deleting.push(id))
        tickets.delete(id); cards.delete(id); children.delete(id)
        try { await erase(id) } catch { return { pending: true, keepsake } }
        return { keepsake }
      }
      tickets.delete(id)
      let result
      if (action === 'sleep' || action === 'wake') fish.sleeping = action === 'sleep'
      else if (['suggest','nickname','rename'].includes(action)) result = { story: nameChild(fish, input, by, now()) }
      else if (action === 'mount') {
        recheck?.()
        const current = mountList(fish)
        const row = current.mounts.find(r => r.id === input.plugin)
        check(row && current.mountsRevision === input.mountsRevision, '插件授权已变化，请重新查看后确认')
        const managing = by === 'delegated' && current.chatPermissions
        const actor = by === 'owner' ? 'owner' : managing ? 'delegated' : 'mother'
        const mode = by === 'delegated' && input.mode === undefined && input.grants !== undefined ? row.mode : input.mode
        mounts.change(fish, { plugin: row.id, mode, grants: input.grants, revision: row.revision }, actor)
        locks.get(id).grantWrite = true
        result = mountList(fish)
      }
      else {
        check(!fish.sleeping, '请先唤醒小鱼')
        const ask = req => generate(stream, routeFor(state), req, signal)
        if (action === 'message') result = postFamily(fish, 'message', input.text, by, now())
        else if (action === 'study') result = study(fish, input, by, now())
        else if (action === 'lesson') await teach(fish, input, ask, now)
        else if (action === 'chat' || action === 'askMother') result = await converse(fish, input, ask, now)
        else throw new Notice('未知操作')
      }
      check(!signal.aborted && active(scope), '操作已取消')
      await save(fish)
      if (action === 'rename') await registerRoom(fish)
      return result
    })
  }
  // The host authenticates the turn; its model interprets intent in context.
  // Delegation is per call. It never changes the family-wide owner switch.
  async function parent(scope, input, recheck) {
    check(active(scope), '请在已绑定的妈妈工作区操作')
    const { action, delegated } = input
    if (action === 'status') {
      const info = await view(scope)
      check(active(scope), '家庭已暂停')
      return { cycle: info.cycle, chatPermissions: info.settings.chatPermissions, children: info.children.map(f => ({ id: f.id, name: f.name, nickname: f.nickname, bornAt: f.bornAt,
        sleeping: f.sleeping, lesson: f.lesson.stage, revision: f.lesson.revision, hint: f.hint, pending: f.pending })) }
    }
    check(['story','report','prenatal','suggest','nickname','rename','message','study','mounts','mount','notes'].includes(action), '妈妈无此权限')
    if (action === 'notes') return book(input)
    const requested = delegated === true && ['prenatal','suggest','nickname','rename','message','study','mount'].includes(action)
    if (action === 'rename') check(requested, '仅当主人本轮已决定正式名字时传 delegated:true；还在商量就先不改名。')
    const result = await modify(scope, input, requested ? 'delegated' : 'mother', recheck)
    return structuredClone(result)
  }
  // The shared book lives in one SQLite transaction, not in the nursery of
  // whichever child last wrote to it. The parent can see only that book.
  function book(input) {
    check(['list','append'].includes(input.op))
    if (input.op === 'append') update(s => {
      s.shared ??= {}; s.shared.notes = [...(s.shared.notes || []).slice(-49), { text: text(input.text, 500), at: now() }]
    })
    return { notes: structuredClone(state.shared?.notes ?? []) }
  }
  async function room(id, input, external) {
    check(child(id) && !external?.aborted && input && !('id' in input), '工作区不可用或小鱼正在休眠')
    const { action, path } = input
    if (action === 'list') return rooms.list(id, path)
    if (action === 'read') return rooms.read(id, path)
    if (action === 'write') return rooms.write(id, path, input.content)
    if (action === 'search') return mounts.use(child(id).policy, { plugin: 'dsh-free-search', op: 'search', query: input.query }, {
      signal: external ? AbortSignal.any([external, stop.signal]) : stop.signal, current: () => child(id)?.policy })
    return exclusive(id, async signal => {
      const fish = await load(id)
      const valid = () => check(!signal.aborted && !external?.aborted && !!child(id), '工作区已暂停')
      valid()
      if (action === 'status') return { ...childBrief(fish), group: fish.history.group.slice(-12),
        mounts: mountList(fish).mounts.filter(r => r.mode !== 'off').map(({ id, mode }) => ({ id, mode })) }
      let result
      if (action === 'submit') result = study(fish, { ...input, step: 'submit' }, 'child', now())
      else if (['message','help','work'].includes(action)) result = postFamily(fish, action, input.text, 'child', now())
      else if (action === 'notes') {
        const op = { plugin: 'family-notes', op: input.op, text: input.text }
        if (op.op === 'list') return mounts.notes(fish, op, state.shared ?? {}, state.settings)
        if (fish.mounts?.['family-notes']?.mode === 'shared') {
          update(s => { result = mounts.notes(fish, op, s.shared ??= {}, s.settings) })
          return result
        }
        result = mounts.notes(fish, op, {}, state.settings)
      } else throw new Notice('小鱼无此权限')
      tickets.delete(id)
      await save(fish)
      valid()
      return structuredClone(result)
    })
  }
  // Bind an identity once per native log. No session messages are mirrored.
  function attach(id, header, fresh) {
    if (!child(id)) return false
    const key = digest(header.id), stamp = digest(JSON.stringify([header.createdAt, header.cwd, state.homeId]))
    const entry = state.sessions?.[key]
    if (entry) return entry.id === id && entry.stamp === stamp
    if (!fresh) return false
    update(s => { (s.sessions ??= {})[key] = { id, stamp } })
    return true
  }
  async function request(scope, input) {
    try {
      check(!closed && input && typeof input.action === 'string')
      const result = await modify(scope, input)
      if (result?.conflict) return { ok: false, stale: true, error: '家庭设置已变化，请刷新后重新核对' }
      return { ok: true, ...result, view: await view(scope) }
    } catch (e) { return { ok: false, error: e instanceof Notice ? e.message : noStore } }
  }
  async function close() {
    closed = true; stop.abort(); tickets.clear(); lab.clear()
    const tasks = [ticking, delivery, setup, pruning, ...Array.from(locks.values(), l => l.task)].filter(Boolean)
    if (tasks.length) await Promise.allSettled(tasks)
    cards.clear(); children.clear(); mounts?.forget(); journal?.close()
  }
  return { request, claim, finish, hint, ready, tick, close, parent, room, attach, child, active,
    available: scope => !closed && matches(scope), get homeRevision() { return homeRevision } }
}
