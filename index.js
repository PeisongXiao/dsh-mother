import { isAbsolute, join } from 'node:path'
import { createFamily } from './lib/family.js'
import { familyStream } from './lib/learning.js'
import { routeId } from './lib/policy.js'
import { createRooms } from './lib/rooms.js'
import { createMounts } from './lib/mounts.js'
import { installAgents } from './lib/agents.js'

export const inject = ['agents', 'workingDirectory', 'llm', 'systemPrompt', 'webServer', 'workspaceRegistry', 'agentPresets', 'tools', 'loader']
const section = 'dsh-mother.family'
const maxBody = 32 * 1024

function send(res, code, json) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff' })
  res.end(JSON.stringify(json))
}

// Only the adapter's public picker metadata. No settings, discovery probes,
// message generation or family view reads on a catalog request.
async function catalog(llm, provider) {
  const providers = llm.listProviders()
  if (provider !== undefined && (!routeId(provider) || !providers.some(p => p.id === provider))) return null
  const items = provider === undefined ? providers : await llm.listModels(provider)
  return items.filter(item => routeId(item.id)).map(({ id, name }) => ({
    id, name: !name.trim() || name.length > 160 || /https?:\/\/|\b(?:sk-|ghp_|github_pat_|xoxb-)|[\x00-\x1f\x7f]/i.test(name) ? id : name.trim(),
  }))
}

// The regular web server authenticates the Peer and checks the origin. Never
// trust user ids or a file path from the browser. No session log/command bus.
function handler(ctx, family, scopeOf, warnings) {
  return async (req, res, peer) => {
    const reject = (code, error) => send(res, code, { ok: false, error })
    if (peer?.principal?.kind !== 'owner') return reject(403, '仅限本人操作')
    if (req.method !== 'POST') return reject(405, '请求方式错误')
    if (req.headers['x-dsh-mother'] !== '1' || !/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')
        || ['cross-site', 'same-site'].includes(req.headers['sec-fetch-site'])) return reject(403, '请从当前页面操作')
    if (Number(req.headers['content-length']) > maxBody) return reject(413, '输入过长')
    let body
    try {
      const chunks = []; let size = 0
      for await (const chunk of req) {
        const buf = Buffer.from(chunk)
        if ((size += buf.length) > maxBody) return reject(413, '输入过长')
        chunks.push(buf)
      }
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    } catch { return reject(400, '无法读取请求') }
    if (typeof body?.sessionId !== 'string' || !body.sessionId || body.sessionId.length > 256) return reject(400, '请先打开会话')
    try {
      const agent = ctx.agents.get(body.sessionId)
      const scope = agent && scopeOf(agent.session)
      if (!scope) return reject(404, '请打开已载入的本地会话')
      const input = body.input
      if (scope.childId) {
        if (!['fence', 'view'].includes(input?.action)) return reject(403, '请在妈妈工作区操作')
        if (input.action === 'fence') {
          const current = scopeOf(agent.session, true)
          if (!current || current.childId !== scope.childId || current.wrongPreset || current.needsMemoryFence) return reject(409, '请核对小鱼会话的主记忆排除状态并重试')
          scope.needsMemoryFence = false
        }
        return send(res, 200, await family.request(scope, { action: 'view' }))
      }
      if (input?.action === 'fence') return reject(403, '请先进入小鱼工作区')
      if (input?.action === 'catalog') {
        if (!family.available(scope)) return reject(403, '请在已绑定的工作区操作')
        const items = await catalog(ctx.llm, input.provider)
        if (!items) return reject(200, '供应商不可用，请重新选择')
        if (!family.available(scope) || scopeOf(agent.session)?.workspace !== scope.workspace) return reject(403, '工作区已变化')
        return send(res, 200, { ok: true, items })
      }
      // Pre-upgrade tabs did not send a revision. They may still stop the
      // family, but may not change the reviewed route or authorize new costs.
      if (input?.action === 'settings') {
        if (Object.hasOwn(input.patch ?? {}, 'chatPermissions') && req.headers['sec-fetch-site'] !== 'same-origin') {
          return reject(403, '请在当前站点的家庭设置中操作对话管理开关')
        }
        const pauseOnly = input.patch?.enabled === false && Object.keys(input.patch).length === 1
        if (!pauseOnly && typeof input.settingsRevision !== 'string') return reject(409, '请刷新页面后重新核对家庭设置')
      }
      // Pausing returns a disabled view; its next enable must review the
      // current session route, not a blank or stale binding.
      if (['view', 'enable', 'debug', 'backupLocation'].includes(input?.action) || (input?.action === 'settings' && input.patch?.enabled === false)) {
        const selected = agent.model.current()
        scope.provider = selected?.provider || ''; scope.model = selected?.model || ''
        if (input.action === 'enable') {
          if (input.expected?.homeRevision !== family.homeRevision || !['workspace', 'provider', 'model'].every(k => input.expected[k] === scope[k])) {
            return reject(200, '家庭、工作区或模型已改变，请刷新后重新确认')
          }
          delete input.expected
        }
      }
      const result = await family.request(scope, input)
      if ((input?.action === 'debug' || input?.action === 'backupLocation') && scopeOf(agent.session)?.workspace !== scope.workspace) {
        return reject(403, '工作区已变化，请返回原工作区核对结果')
      }
      if (result.view?.enabled && !result.view.error) {
        const warning = warnings(agent.session)
        if (warning) result.view.error = warning
      }
      send(res, 200, result)
    } catch { reject(503, '肥鱼之家暂不可用') }
  }
}

function fromOwner(message) {
  const src = message?.source
  return message?.role === 'user' && typeof message.id === 'string' && !!message.id && src?.kind === 'user'
    && typeof src.rpcId === 'string' && !!src.rpcId && src.principal === undefined
}

export function registerHost(ctx, { root, now = Date.now, random = Math.random }) {
  let turns = new WeakMap(), failed = false
  const rooms = createRooms({ ctx, root }), mounts = createMounts(ctx)
  const family = createFamily({ root, now, random, rooms, mounts, stream: options => familyStream(ctx.llm, options),
    onReset() { turns = new WeakMap(); failed = false } })
  ctx.effect(() => () => family.close(), 'dsh-mother: close family')
  // The legacy plugin does not expose a shared clock. Avoid calling its stateful
  // getters or changing a different section of the host's prompt assembly.
  const conflict = () => !!ctx.get('fatfishEndocrine')
  const warn = () => failed ? '家庭记录写入异常，部分进度未保存。请检查磁盘和访问权限。'
    : conflict() ? '检测到内分泌插件，已暂停肥鱼妈妈的语气提示；家庭计时独立运行。' : ''
  const { scopeOf, registered } = installAgents(ctx, { family, rooms, mounts, fromOwner, turnOf: s => turns.get(s) })
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: '/dsh-mother/v1', auth: 'required',
    handler: handler(ctx, family, scopeOf, warn) }), 'dsh-mother: owner requests')

  // Admit new public hints only on owner-only turns. A blank section retires a
  // previous hint, but cannot erase history already present in a shared session.
  ctx.systemPrompt.section({ name: section, order: 915, interpolate: false,
    text({ session }) {
      const turn = turns.get(session)
      if (!turn || turn.scope.childId || turn.mixed || conflict()) return ''
      try {
        const scope = scopeOf(session)
        return scope?.workspace === turn.scope.workspace ? family.hint(scope) : ''
      } catch { failed = true; return '' }
    },
  })
  // A claimed batch may still be rejected by pre-step. Remember only ids until
  // the matching user/message is committed, regardless of claim ordering.
  ctx.on('agent/inbox/claimed', ({ agent, message, turn }) => {
    try {
      const session = agent.session, scope = scopeOf(session)
      if (!scope) { const t = turns.get(session); if (t) t.mixed = true; return }
      let t = turns.get(session)
      if (!t || t.turn !== turn) {
        t = { scope, turn, pending: new Set(), segments: [], mixed: false }
        turns.set(session, t)
      }
      if (!fromOwner(message) || t.scope.workspace !== scope.workspace || t.scope.childId !== scope.childId) t.mixed = true
      else t.pending.add(message.id)
    } catch { failed = true }
  })

  // Account only for committed output from its first visible generation delta,
  // and successful tools *after* approval. The cycle engine unions concurrent
  // intervals and splits them at local midnight. No queue, retry or wait tools.
  ctx.on('agent/assistant-stream', ({ agent, frame }) => {
    const t = turns.get(agent.session)
    if (!t || t.scope.childId) return
    if (frame.type === 'start') { t.attempt = frame.attemptId; t.start = null }
    if (t.attempt !== frame.attemptId) return
    if (frame.type === 'chunk' && frame.chunk.type.endsWith('-delta')) t.start ??= now()
    if (frame.type === 'end' && t.start != null && frame.outcome.kind === 'committed'
      && frame.outcome.eventType === 'assistant/message') t.segments.push([t.start, now()])
  })
  ctx.on('tools/execute', async (exec, next) => {
    const t = turns.get(exec.agent?.session)
    if (!t || t.scope.childId || exec.parent || /^(?:ask_user_question|wait_agent|job_output|subagent(?:_.*)?|workflow)$/.test(exec.name)) return next()
    const start = now(), result = await next()
    if (result.isError === false) t.segments.push([start, now()])
    return result
  })
  ctx.on('session/event', (session, event) => {
    const turn = turns.get(session)
    if (!turn) return
    if (event.type === 'user/message') {
      const m = event.data
      if (turn.mixed || !fromOwner(m) || !turn.pending.delete(m.id)) return
      try {
        const current = scopeOf(session)
        if (!current || current.workspace !== turn.scope.workspace || current.childId !== turn.scope.childId) { turn.mixed = true; return }
        const id = `${turn.scope.sessionId}:${m.id}`
        if (current.childId) { turn.id ??= id; return }
        // Text is for the cycle only. The session model already has the conversation.
        const text = m.content.filter(b => b.type === 'text').map(b => b.text).join(' ').trim().slice(0, 8192)
        if (!text) return
        family.claim(turn.scope, { id, text, now: now() })
        turn.id ??= id
      } catch { failed = true }
      return
    }
    if (event.type !== 'turn/end' || turn.turn !== event.data.turn) return
    turns.delete(session)
    if (turn.scope.childId || !turn.id || turn.mixed || !['completed', 'max-tokens'].includes(event.data.reason.kind)) return
    const { scope, id, segments } = turn
    const minutes = segments.reduce((sum, [a, b]) => sum + Math.max(0, b - a), 0) / 60_000
    try { family.finish(scope, { id, minutes, segments, now: now() }) } catch { failed = true }
  })
  ctx.effect(() => {
    const pulse = () => { void family.tick().catch(() => { /* visible on the family panel */ }) }
    const timer = setInterval(pulse, 30_000)
    timer.unref()
    return () => clearInterval(timer)
  }, 'dsh-mother: family clock')
  family.started = registered.then(() => family.ready())
  return family
}

export function apply(ctx) {
  const dir = ctx.get('profileContext')?.dir
  if (!dir || !isAbsolute(dir)) throw new Error('dsh-mother requires a DSH Web profile')
  return registerHost(ctx, { root: join(dir, 'dsh-mother') }).started
}
