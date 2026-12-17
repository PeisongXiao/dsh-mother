import { randomUUID } from 'node:crypto'
import { Notice, check, day, digest, text } from './policy.js'

const NOTES = 'family-notes', SEARCH = 'dsh-free-search'
const NATIVE = '@deepseek-ai/dsh-tool-registry-native', WEB = '@deepseek-ai/dsh-tool-web'
const ACTIVE = 2 // Cordis FiberState.ACTIVE, DSH 0.3.0-rc.2
const modes = ['off', 'independent', 'inherit', 'shared']
const unavailable = '插件未挂载或授权已失效，请主人重新确认'
const records = new Map([
  ['dsh-bili-subagent', '涉及登录账号、私信及公开互动，不能借用主人身份'],
  ['dsh-plugin-weixin', '涉及微信身份和消息收发，不能转授'],
  ['dsh-meme', '图库可接触主人文件与收藏，未提供按鱼隔离的只读接口'],
  ['dsh-meme-kb', '梗库有全局读写权限，不提供逐鱼数据边界'],
  ['dsh-mother', '家庭管理权限不能授给小鱼'],
  ['dsh-prime-memory', '包含主人私有记忆和跨会话资料'],
  ['dsh-context', '管理宿主上下文和历史，不能跨鱼访问'],
  ['dsh-reference-session-collector', '收集会话数据，不能读取其他会话'],
  ['dsh-remote', '涉及远程主机与文件访问'],
  ['dsh-vision-direct', '可读取本地文件并发送到外部视觉服务'],
  ['dsh-codex-subscription', '涉及订阅账号及付费路由'],
  ['dsh-token-total', '统计整个宿主的用量，不按鱼隔离'],
  ['dsh-subagent-omp', '可运行外部代理，不能继承小鱼的权限边界'],
  ['dsh-advisor', '外部评审可能传出私聊，未适配逐鱼授权'],
  [WEB, 'web_search 动态选择后端，无法锁定所属服务；请使用 Free Search 适配器'],
])

// Use only public package names and Loader metadata. In particular, do not
// serialize entries, diagnostics, tool descriptions, configs or package paths.
function inventory(ctx) {
  const rows = new Map(), names = new Set()
  const packages = ctx.get?.('pluginPackages')
  const safe = name => typeof name === 'string' && name.length <= 128 &&
    /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name) &&
    !/^(?:sk-|ghp_|github_pat_|xoxb-|constructor$|prototype$)/.test(name) && name !== NOTES
  for (const name of packages?.resolution?.localPackageNames ?? []) if (safe(name)) names.add(name)
  for (const entry of ctx.get?.('loader')?.entries() ?? []) {
    const { name, group } = entry.options
    if (group || !safe(name)) continue
    if (!name.startsWith('@deepseek-ai/') || name === WEB) names.add(name)
    if (!rows.has(name)) rows.set(name, [])
    rows.get(name).push(entry)
  }
  return { rows, names, packages }
}

// The Loader's entry.fiber can be a thenable inheriting the actual Fiber.
// An arbitrary module with the same display name is not an installation.
function installed(ctx, inventory, name, id) {
  const entries = inventory.rows.get(name)
  if (entries?.length !== 1) return
  const [entry] = entries, ns = entry.moduleNamespace
  if (entry.disabled || entry.options.id !== id || ![id, `include:${id}`].includes(entry.id) ||
      entry.fiber?.state !== ACTIVE || typeof ns?.apply !== 'function') return
  const runtime = ctx.registry.get(ns)
  if (!runtime || runtime.callback !== ns.apply || entry.fiber.runtime !== runtime) return
  const [fiber, other] = runtime.fibers
  if (!fiber || other || fiber.entry !== entry ||
      (entry.fiber !== fiber && Object.getPrototypeOf(entry.fiber) !== fiber)) return
  return { entry, ns, fiber }
}

// Only these two single-registration callbacks in Free Search 0.9.82 are
// audited. On Cordis a live registration and the localized wrapper are TWO
// effects on that child. The wrapper alone survives disabling the tool.
const sharedTools = new Map([
  ['advanced_search', ['free-search: advanced search tool', ['engine', 'maxResults', 'query', 'timeRange']]],
  ['weather', ['free-search: weather tool', ['days', 'location']]],
])
function sharedBindings(ctx, inventory, plugin) {
  const root = installed(ctx, inventory, NATIVE, 'tool-registry-native')
  if (!root || root.ns.name !== 'native-tool-registry' || !root.fiber.getEffects().some(x => x.label === 'tools.setRoot()')) return []
  const found = []
  for (const runtime of ctx.registry.values()) for (const child of runtime.fibers) {
    if (child.parent?.fiber !== plugin.fiber || child.entry !== plugin.entry || child.state !== ACTIVE) continue
    const effects = child.getEffects()
    const registrations = effects.filter(x => x.label === 'tools.register()')
    if (registrations.length !== 1) continue
    for (const [name, [label, params]] of sharedTools) {
      if (!plugin.ns.TOOL_IDS.includes(name) || !effects.some(x => x.label === label)) continue
      // Native global registrations reject duplicates. Check the registering
      // context and our unscoped lookup resolve the very same definition.
      const def = ctx.tools.get(name)
      if (!def || child.ctx.get('tools')?.get(name) !== def || def.name !== name ||
          def.host || def.resolveHost || def.origin || def.projectContent || def.isConcurrencySafe ||
          def.presentCall || def.presentResult || typeof def.execute !== 'function' ||
          typeof def.output?.render !== 'function' || typeof def.finalizeContent !== 'function' ||
          Object.keys(def.parameters?.properties ?? {}).sort().join() !== params.join()) continue
      found.push({ def, child, registration: registrations[0], root: root.fiber })
    }
  }
  return new Set(found.map(b => b.def.name)).size === found.length ? found : []
}

function publicSearch(ctx, inv) {
  const plugin = installed(ctx, inv, SEARCH, 'web-search-free')
  if (!plugin) return
  const { entry, ns, fiber } = plugin
  const pkg = inv.packages?.packageOf(SEARCH, entry.parent.tree.ctx.baseUrl)
  if (pkg?.name !== SEARCH || pkg.version !== '0.9.82' || ns.name !== 'web-search-free' ||
      ns.FREE_SEARCH_NS !== ns.name || ns.BING_URL !== 'https://www.bing.com/search' ||
      typeof ns.searchBing !== 'function' || typeof ns.getActiveOutputLanguage !== 'function') return
  let bindings = []
  try { bindings = sharedBindings(ctx, inv, plugin) } catch { /* no verified native registry */ }
  const refs = [entry, ns, fiber, ns.apply, ns.searchBing, ns.getActiveOutputLanguage]
  for (const { root, child, registration, def } of bindings) {
    refs.push(root, child, registration, def, def.name, def.execute, def.output.render, def.finalizeContent)
  }
  // A scoped inclusion may check live effects but must never recursively
  // resolve the tool registry. Dispatch additionally verifies the definitions.
  const live = () => entry.moduleNamespace === ns && fiber.state === ACTIVE && !entry.disabled &&
    bindings.every(({ root, child, registration }) => root.state === ACTIVE && child.state === ACTIVE &&
      child.entry === entry && child.getEffects().includes(registration))
  return { refs, bindings, live, search: ns.searchBing, language: ns.getActiveOutputLanguage }
}

function validInput(name, args) {
  if (!args || typeof args !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(args))) return false
  const [field, limit, number, max] = name === 'weather' ? ['location', 100, 'days', 7] : ['query', 300, 'maxResults', 5]
  return Reflect.ownKeys(args).every(k => k === field || k === number) && Object.hasOwn(args, field) &&
    typeof args[field] === 'string' && args[field].trim().length > 0 && args[field].length <= limit &&
    !args[field].includes('\0') && (!Object.hasOwn(args, number) ||
      (Number.isSafeInteger(args[number]) && args[number] >= 1 && args[number] <= max))
}

function sourcesOf(result) {
  const sources = []
  for (const item of (Array.isArray(result?.sources) ? result.sources : []).slice(0, 5)) {
    if (typeof item?.url !== 'string' || item.url.length > 2048 || !URL.canParse(item.url)) continue
    const url = new URL(item.url)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) continue
    const clip = (s, max) => typeof s === 'string' ? s.slice(0, max) : ''
    sources.push({ url: url.href, title: clip(item.title, 250), snippet: clip(item.snippet, 500) })
  }
  return sources
}

export function createMounts(ctx) {
  const caches = new Map(), pins = new Map()
  let service
  function invalidate(id) {
    if (id === undefined) {
      for (const cache of caches.values()) cache.stop.abort()
      caches.clear()
    } else {
      caches.get(id)?.stop.abort()
      caches.delete(id)
    }
  }
  function forget(id) {
    invalidate(id)
    if (id === undefined) pins.clear()
    else pins.delete(id)
  }

  // Never called from tools.include. A grant names an actual running service,
  // not just its package: removal, reload or replacement requires owner review.
  function refresh() {
    let inv = { rows: new Map(), names: new Set() }, next
    try { inv = inventory(ctx); next = publicSearch(ctx, inv) } catch { /* absent or incompatible */ }
    if (!next || !service || service.refs.length !== next.refs.length || service.refs.some((v, i) => v !== next.refs[i])) {
      service = next && { ...next, version: randomUUID() }
      invalidate()
    }
    return inv
  }
  // The journal and the dispatch policy are different snapshots. Once a mode
  // changes, an earlier policy must not restore it, even for the same fish.
  const signature = value => JSON.stringify([value.nonce, value.mode, value.grants])
  function access(fish, id) {
    const value = fish.mounts?.[id]
    const version = id === NOTES ? 'notes:1' : id === SEARCH ? service?.version : undefined
    if (!version || !fish.id || !value || value.fish !== fish.id || value.plugin !== id || value.version !== version ||
        typeof value.nonce !== 'string' || !modes.includes(value.mode) || !Array.isArray(value.grants) ||
        value.grants.some(g => !modes.includes(g))) return
    const pin = pins.get(fish.id)?.[id]
    if ((pin || id === SEARCH) && pin !== signature(value)) return
    return value
  }
  function list(fish) {
    const { rows, names } = refresh()
    if (fish.mounts?.[SEARCH]) names.add(SEARCH)
    const ids = [NOTES, ...[...names].sort()]
    if (names.has(SEARCH)) { ids.splice(ids.indexOf(SEARCH), 1); ids.splice(1, 0, SEARCH) }
    return ids.map(id => {
      let title = id, available = ['off'], tools = [], reason
      if (id === NOTES) {
        title = '家庭便签'; available = [...modes]
        reason = '独立用 UTC，继承用家庭时区，各自保留私簿；共享会读写同一家庭簿。每簿保留最近 50 条。'
      } else if (id === SEARCH) {
        title = 'Free Search'
        tools = service?.bindings.map(b => b.def.name) ?? []
        if (service) {
          available = tools.length ? [...modes] : modes.slice(0, 3)
          reason = '独立、继承使用免密 Bing 适配器，缓存按鱼分开。独立用中文；继承跟随母实例最近一次搜索的公开输出语言（默认中文）。'
            + (tools.length ? '共享使用宿主工具和额度，可能计费；不开放引擎选择。' : '无法核验宿主工具归属，不开放共享。')
            + '重启或服务变更后需主人重新授权。'
        } else reason = '需唯一运行中的 Free Search 0.9.82 和可核验的安装信息；不自动启用或升级。'
      } else {
        reason = records.get(id) ?? (/sidebar|web-mobile|pet/.test(id) ? '界面插件，没有独立的小鱼工具' : '尚无经过核验的逐鱼权限与数据隔离适配器')
        if (!rows.has(id)) reason = `未发现宿主入口。${reason}`
      }
      const grant = access(fish, id), mode = grant?.mode ?? 'off', grants = [...(grant?.grants ?? [])]
      if (Object.hasOwn(fish.mounts ?? {}, id) && !grant) reason = `旧授权失效，需主人重新确认。${reason}`
      const revision = digest(JSON.stringify([fish.id, id, available, mode, grants, grant?.nonce, id === SEARCH && service?.version]))
      return { id, title, modes: available, mode, grants, tools, reason, revision }
    })
  }
  function change(fish, input, by) {
    check(typeof fish.id === 'string' && fish.id && ['owner', 'mother', 'delegated'].includes(by), '只有主人或妈妈能管理挂载')
    const { plugin, mode, revision } = input
    const row = list(fish).find(r => r.id === plugin)
    check(row && (plugin === NOTES || plugin === SEARCH) && row.modes.includes(mode), '不支持这项插件或模式')
    check(revision === undefined || revision === row.revision, '插件授权已变化，请重新确认')
    if (by === 'mother') check(input.grants === undefined && row.grants.includes(mode), '只能切到预授权模式。调整权限需主人在「肥鱼之家 → 家庭设置」开启对话管理，并在本轮明确委托。')
    const grants = input.grants === undefined ? row.grants : input.grants
    check(Array.isArray(grants) && grants.length <= modes.length && new Set(grants).size === grants.length &&
      grants.every(g => row.modes.includes(g)), '请核对授权模式')
    const previous = fish.mounts?.[plugin]
    const books = plugin === NOTES && previous?.fish === fish.id && previous.plugin === NOTES ? previous.notes : undefined
    fish.mounts ??= {}
    if (plugin === SEARCH && !service) {
      check(mode === 'off' && grants.length === 0); delete fish.mounts[plugin]
    } else {
      fish.mounts[plugin] = { plugin, fish: fish.id, version: plugin === NOTES ? 'notes:1' : service.version,
        nonce: randomUUID(), mode, grants: [...grants], ...(plugin === NOTES ? { notes: books ?? {} } : {}) }
    }
    if (!pins.has(fish.id)) pins.set(fish.id, {})
    pins.get(fish.id)[plugin] = fish.mounts[plugin] && signature(fish.mounts[plugin])
    if (plugin === SEARCH) invalidate(fish.id)
    return list(fish).find(r => r.id === plugin)
  }

  // tools.include is re-entrant: offer only pinned objects, never call
  // tools.get here. permits re-resolves the live registry at dispatch.
  function definitions(fish) {
    if (access(fish, SEARCH)?.mode !== 'shared') return []
    try { if (service.live()) return service.bindings.map(b => b.def) } catch { /* stale effect */ }
    service = undefined
    invalidate()
    return []
  }
  function allowed(fish) { refresh(); return definitions(fish).map(def => def.name) }
  function permits(fish, exec) {
    if (!exec || exec.parent !== undefined || exec.host !== undefined || exec.signal?.aborted || !sharedTools.has(exec.name)) return false
    refresh()
    return definitions(fish).some(def => def === exec.definition && def.name === exec.name) && validInput(exec.name, exec.arguments)
  }

  function notes(fish, input, shared, settings) {
    const grant = access(fish, NOTES)
    check(input.plugin === NOTES && grant && grant.mode !== 'off', unavailable)
    check(['append', 'list'].includes(input.op), '便签仅支持查看和追加')
    const mode = grant.mode, timezone = mode === 'independent' ? 'UTC' : settings?.timezone ?? 'UTC'
    const book = mode === 'shared' ? shared : grant.notes, key = mode === 'shared' ? 'notes' : mode
    check(book && typeof book === 'object' && !Array.isArray(book), '便签存储不可用')
    let rows = book[key] ?? []
    check(Array.isArray(rows), '便签存储不可用')
    if (input.op === 'append') rows = [...rows.slice(-49), { text: text(input.text, 500), at: Date.now() }]
    const notes = rows.map(({ text, at }) => ({ text, at, date: day(at, timezone) }))
    if (input.op === 'append') book[key] = rows
    return { plugin: NOTES, op: input.op, mode, timezone, notes }
  }

  async function use(fish, input, { signal, shared, settings, current = () => fish } = {}) {
    check(!signal?.aborted, '操作已取消')
    if (input.plugin === NOTES) return notes(fish, input, shared, settings)
    check(input.plugin === SEARCH && input.op === 'search', '不支持这项插件操作')
    refresh()
    const grant = access(fish, SEARCH), query = text(input.query, 300)
    check(grant && ['independent', 'inherit'].includes(grant.mode), unavailable)
    const stillGranted = () => {
      const latest = current()
      return latest?.id === fish.id && access(latest, SEARCH)?.nonce === grant.nonce
    }
    check(stillGranted(), unavailable)
    let language = 'zh'
    if (grant.mode === 'inherit') {
      try { language = service.language() } catch { throw new Notice(unavailable) }
      check(language === 'zh' || language === 'en', unavailable)
    }
    const key = digest(JSON.stringify([grant.nonce, language, query]))
    let cache = caches.get(fish.id)
    if (!cache) { cache = { stop: new AbortController(), items: new Map() }; caches.set(fish.id, cache) }
    const { items, stop } = cache
    for (const [id, item] of items) if (item.until <= Date.now()) items.delete(id)
    let sources = items.get(key)?.sources
    if (!sources) {
      const abort = AbortSignal.any([stop.signal, AbortSignal.timeout(20000), ...(signal ? [signal] : [])])
      // 0.9.82 may retry an HTTP request even after cancellation. Signal the
      // engine, but do not depend on it settling before a fish loses access.
      const cancel = Promise.withResolvers()
      const onAbort = () => cancel.reject(new Error())
      abort.addEventListener('abort', onAbort, { once: true })
      try {
        const result = service.search(query, 5, {
          lang: language, bingMarket: language === 'zh' ? 'zh-CN' : 'en-US', safeSearch: 'strict',
        }, abort)
        sources = sourcesOf(await Promise.race([cancel.promise, result]))
      } catch { throw new Notice(abort.aborted ? '公开搜索已取消或超时' : '公开搜索失败，请稍后再试') }
      finally { abort.removeEventListener('abort', onAbort) }
      refresh()
      check(!abort.aborted && stillGranted() && caches.get(fish.id) === cache, unavailable)
      if (items.size >= 12) items.delete(items.keys().next().value)
      items.set(key, { until: Date.now() + 180000, sources })
    }
    return { plugin: SEARCH, op: 'search', mode: grant.mode, language, sources: structuredClone(sources), untrusted: true }
  }
  return { list, change, allowed, definitions, permits, notes, use, forget }
}
