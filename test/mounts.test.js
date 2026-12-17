import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createMounts } from '../lib/mounts.js'
import { Notice } from '../lib/policy.js'

const NOTES = 'family-notes', SEARCH = 'dsh-free-search'
const NATIVE = '@deepseek-ai/dsh-tool-registry-native'
const modes = ['off', 'independent', 'inherit', 'shared']
const fish = id => ({ id, mounts: {} })
const show = (adapter, child, plugin) => adapter.list(child).find(r => r.id === plugin)
function change(adapter, child, plugin, mode, grants, actor = 'owner') {
  return adapter.change(child, { plugin, mode, grants, revision: show(adapter, child, plugin).revision }, actor)
}

// Fabricated loader and native tools only. No dependency on an installed
// profile, API keys or actual network. Registered tools must NEVER execute.
function fixture() {
  const registry = new Map(), defs = new Map(), children = new Map(), entries = [], calls = [], lookups = []
  let language = 'en', version = '0.9.82', reads = 0
  const forbidden = () => { reads++; throw Error('never expose private fixture data') }
  const services = {
    loader: { entries: () => entries.values() },
    pluginPackages: {
      resolution: { localPackageNames: [SEARCH, 'dsh-bili-subagent', 'dsh-meme', 'dsh-pet', 'x-unknown', 'file:///private', 'sk-private'] },
      packageOf: name => ({ name, version, get manifest() { return forbidden() } }),
    },
    tools: { get(name) { lookups.push(name); return defs.get(name) } },
  }
  const ctx = { get: name => services[name] ?? forbidden(), registry, tools: services.tools }
  function entry(name, id, ns, labels = []) {
    const effects = labels.map(label => ({ label }))
    const item = { id: `include:${id}`, options: { id, name, get config() { return forbidden() } },
      moduleNamespace: ns, parent: { tree: { ctx: { baseUrl: 'file:///synthetic/' } } } }
    const root = { entry: item, state: 2, ctx, getEffects: () => effects }
    item.fiber = Object.create(root)
    root.runtime = { callback: ns.apply, fibers: [root] }
    registry.set(ns, root.runtime); entries.push(item)
    return item
  }
  const search = entry(SEARCH, 'web-search-free', {
    name: 'web-search-free', apply: forbidden, BING_URL: 'https://www.bing.com/search', FREE_SEARCH_NS: 'web-search-free',
    TOOL_IDS: ['advanced_search', 'weather', 'web_search', 'cache_search', 'research', 'free_search_test'],
    getActiveOutputLanguage: () => language,
    async searchBing(query, count, config, signal) {
      calls.push({ query, count, config, signal })
      if (query === 'error') throw Error('private fixture error')
      return { sources: [{ url: 'https://example.org/abc', title: `title ${calls.length}`, snippet: 'a'.repeat(600), extra: 'hidden' },
        { url: 'javascript:bad' }, { url: 'https://credentials@example.org' }, { url: 'file:///private' }], private: 'not exposed' }
    },
  })
  const native = entry(NATIVE, 'tool-registry-native', { name: 'native-tool-registry', apply: forbidden }, ['tools.setRoot()'])
  entry('@deepseek-ai/dsh-tool-web', 'tool-web', { apply: forbidden })
  for (const [name, label, props] of [
    ['advanced_search', 'free-search: advanced search tool', ['query', 'maxResults', 'timeRange', 'engine']],
    ['weather', 'free-search: weather tool', ['location', 'days']],
    ['web_search', 'web search', ['queries']],
    ['free_search_test', 'free-search: test', []],
  ]) {
    const effects = [{ label }, { label: 'tools.register()' }]
    const child = { ctx, state: 2, entry: search, parent: { fiber: Object.getPrototypeOf(search.fiber) }, getEffects: () => effects }
    registry.set(child, { fibers: [child] }); children.set(name, child)
    defs.set(name, { name, parameters: { properties: Object.fromEntries(props.map(k => [k, {}])) },
      get description() { return forbidden() }, execute: forbidden, output: { render: forbidden }, finalizeContent: forbidden })
  }
  function exec(name, args) { return { name, arguments: args, definition: defs.get(name) } }
  return { ctx, adapter: createMounts(ctx), native, search, entries, children, calls, lookups, defs, exec,
    setVersion(value) { version = value }, setLanguage(value) { language = value }, reads: () => reads }
}

test('inventory projects safe install metadata only, denying unknown, sensitive and dynamic backends', () => {
  const { adapter, reads, lookups } = fixture(), f = fish('a')
  const rows = adapter.list(f)
  assert.equal(rows[0].id, NOTES); assert.equal(rows[1].id, SEARCH)
  assert.deepEqual(rows[1].tools, ['advanced_search', 'weather'])
  assert.deepEqual(rows[1].modes, modes)
  assert.ok(rows.every(row => row.mode === 'off' && row.grants.length === 0 && row.reason))
  for (const id of ['dsh-bili-subagent', 'dsh-meme', 'dsh-pet', 'x-unknown', '@deepseek-ai/dsh-tool-web']) {
    assert.deepEqual(rows.find(r => r.id === id).modes, ['off'])
    assert.throws(() => change(adapter, f, id, 'shared'), Notice)
  }
  for (const plugin of ['__proto__', 'constructor', 'unknown', 'weather']) {
    assert.throws(() => adapter.change(f, { plugin, mode: 'off' }, 'owner'), Notice)
  }
  assert.doesNotMatch(JSON.stringify(rows), /private|synthetic|file:|forbidden|config/)
  assert.deepEqual(adapter.allowed(f), [])
  assert.ok(lookups.every(name => name === 'weather' || name === 'advanced_search'))
  assert.equal(reads(), 0)
  assert.deepEqual(createMounts({}).list(f).map(r => r.id), [NOTES])
})

test('a private mode, an inherited mode and a family book have independent histories', async () => {
  const adapter = createMounts({}), a = fish('a'), b = fish('b'), shared = {}, settings = { timezone: 'Asia/Shanghai' }
  const book = (f, text) => adapter.notes(f, { plugin: NOTES, op: text === undefined ? 'list' : 'append', text }, shared, settings)
  assert.throws(() => book(a), Notice)
  for (const f of [a, b]) change(adapter, f, NOTES, 'independent')
  assert.equal(book(a, 'A-only').timezone, 'UTC')
  assert.deepEqual(book(b).notes, [])
  assert.deepEqual(shared, {})
  change(adapter, a, NOTES, 'inherit')
  assert.deepEqual(book(a).notes, [])
  assert.equal(book(a, 'A-inherited').timezone, settings.timezone)
  settings.timezone = 'Europe/Paris'
  assert.equal(book(a).timezone, settings.timezone)
  change(adapter, b, NOTES, 'inherit')
  assert.deepEqual(book(b).notes, [])
  change(adapter, a, NOTES, 'shared')
  assert.deepEqual(book(a).notes, [])
  book(a, 'Family')
  assert.deepEqual(book(b).notes, [])
  change(adapter, b, NOTES, 'shared')
  const result = await adapter.use(b, { plugin: NOTES, op: 'list' }, { shared, settings })
  assert.deepEqual(result.notes.map(n => n.text), ['Family'])
  assert.match(result.notes[0].date, /^\d{4}-\d{2}-\d{2}$/)
  result.notes[0].text = 'tamper'
  assert.equal(shared.notes[0].text, 'Family')
  change(adapter, a, NOTES, 'off')
  assert.throws(() => book(a), Notice)
  change(adapter, a, NOTES, 'independent')
  assert.equal(book(a).notes[0].text, 'A-only')
  change(adapter, a, NOTES, 'inherit')
  assert.equal(book(a).notes[0].text, 'A-inherited')
  assert.doesNotMatch(JSON.stringify(adapter.list(a)), /A-only|A-inherited|Family/)
  assert.throws(() => book(a, ' '), Notice); assert.throws(() => book(a, 'x'.repeat(501)), Notice)
  for (let i = 0; i < 51; i++) book(a, `entry ${i}`)
  assert.equal(book(a).notes.length, 50); assert.equal(book(a).notes[0].text, 'entry 1')
  const persisted = JSON.parse(JSON.stringify(a))
  assert.equal(createMounts({}).notes(persisted, { plugin: NOTES, op: 'list' }, {}, settings).notes.length, 50)
})

test('owner grants are per fish; mother cannot expand or replay permissions', () => {
  const { adapter } = fixture(), a = fish('a'), b = fish('b')
  for (const plugin of [NOTES, SEARCH]) {
    assert.throws(() => change(adapter, a, plugin, 'shared', undefined, 'mother'), Notice)
    assert.throws(() => change(adapter, a, plugin, 'shared', modes, 'fish'), Notice)
    assert.throws(() => change(adapter, a, plugin, 'shared', ['shared', 'shared']), Notice)
    assert.throws(() => change(adapter, a, plugin, 'independent', ['anything']), Notice)
    const row = change(adapter, a, plugin, 'off', ['independent', 'off'])
    row.grants.push('shared')
    assert.throws(() => change(adapter, a, plugin, 'shared', undefined, 'mother'), Notice)
    assert.throws(() => change(adapter, a, plugin, 'independent', ['shared'], 'mother'), Notice)
    assert.equal(change(adapter, a, plugin, 'independent', undefined, 'mother').mode, 'independent')
    assert.throws(() => adapter.change(a, { plugin, mode: 'off', revision: row.revision }, 'mother'), Notice)
    b.mounts[plugin] = structuredClone(a.mounts[plugin])
    assert.equal(show(adapter, b, plugin).mode, 'off')
    assert.throws(() => change(adapter, b, plugin, 'independent', undefined, 'mother'), Notice)
    change(adapter, a, plugin, 'off', [])
    assert.throws(() => change(adapter, a, plugin, 'independent', undefined, 'mother'), Notice)
  }
})

test('delegated changes use the same verified adapters as the owner, never generic plugin or host permissions', () => {
  const { adapter, calls, reads, setVersion } = fixture(), a = fish('a'), b = fish('b')
  for (const plugin of ['dsh-bili-subagent', 'dsh-prime-memory', 'x-unknown', 'constructor', '__proto__']) {
    assert.throws(() => adapter.change(a, { plugin, mode: 'shared', grants: ['shared'] }, 'delegated'), Notice)
  }
  change(adapter, a, SEARCH, 'shared', ['independent'], 'delegated')
  assert.deepEqual(adapter.allowed(a), ['advanced_search', 'weather'])
  assert.deepEqual(adapter.allowed(b), [])
  assert.throws(() => change(adapter, a, SEARCH, 'shared', ['shared'], 'mother'), Notice)
  const before = show(adapter, a, SEARCH)
  setVersion('0.9.83')
  assert.deepEqual(adapter.allowed(a), [])
  assert.throws(() => adapter.change(a, { plugin: SEARCH, revision: before.revision, mode: 'shared' }, 'delegated'), Notice)
  assert.throws(() => change(adapter, a, SEARCH, 'off', ['shared'], 'delegated'), Notice)
  assert.equal(change(adapter, a, SEARCH, 'off', [], 'delegated').mode, 'off')
  assert.equal(reads(), 0); assert.equal(calls.length, 0)
})

test('independent and inherit call only the keyless engine, isolate cache and project results', async () => {
  const { adapter, calls, setLanguage, reads } = fixture(), a = fish('a'), b = fish('b')
  const ask = (f, query = 'test', options) => adapter.use(f, { plugin: SEARCH, op: 'search', query }, options)
  await assert.rejects(ask(a), Notice)
  change(adapter, a, SEARCH, 'independent'); change(adapter, b, SEARCH, 'inherit')
  assert.deepEqual(adapter.allowed(a), []); assert.deepEqual(adapter.definitions(b), [])
  const one = await ask(a)
  assert.equal(one.untrusted, true); assert.equal(one.language, 'zh'); assert.equal(one.sources.length, 1)
  assert.equal(one.sources[0].snippet.length, 500)
  assert.doesNotMatch(JSON.stringify(one), /hidden|private|credentials|javascript/)
  assert.deepEqual(calls[0].config, { lang: 'zh', bingMarket: 'zh-CN', safeSearch: 'strict' })
  assert.equal(calls[0].count, 5); assert.ok(calls[0].signal instanceof AbortSignal)
  one.sources[0].title = 'tamper'
  assert.equal((await ask(a)).sources[0].title, 'title 1'); assert.equal(calls.length, 1)
  assert.equal((await ask(b)).language, 'en'); assert.equal(calls.length, 2)
  assert.deepEqual(calls[1].config, { lang: 'en', bingMarket: 'en-US', safeSearch: 'strict' })
  setLanguage('zh')
  assert.equal((await ask(b)).sources[0].title, 'title 3')
  setLanguage('unexpected'); await assert.rejects(ask(b), Notice)
  assert.equal((await ask(a)).language, 'zh')
  await assert.rejects(ask(a, 'error'), e => e instanceof Notice && !e.message.includes('private'))
  await assert.rejects(ask(a, 'x'.repeat(301)), Notice)
  await assert.rejects(ask(a, 'test', { signal: AbortSignal.abort() }), Notice)
  await assert.rejects(ask(a, 'test', { current: () => b }), Notice)
  change(adapter, a, SEARCH, 'shared'); await assert.rejects(ask(a), Notice)
  assert.equal(reads(), 0)
})

test('native dispatch allows only pinned local definitions, root calls and bounded fields', () => {
  const { adapter, lookups, defs, exec, reads } = fixture(), a = fish('a'), b = fish('b')
  change(adapter, a, SEARCH, 'shared')
  assert.deepEqual(adapter.allowed(a), ['advanced_search', 'weather'])
  const n = lookups.length
  assert.deepEqual(adapter.definitions(a), [defs.get('advanced_search'), defs.get('weather')])
  assert.equal(lookups.length, n, 'tools.include must not re-enter the registry')
  const weather = exec('weather', { location: 'Shanghai', days: 4 })
  assert.equal(adapter.permits(a, weather), true); assert.equal(adapter.permits(b, weather), false)
  assert.equal(adapter.permits(a, exec('advanced_search', { query: 'test', maxResults: 5 })), true)
  for (const invalid of [{ ...weather, definition: {} }, { ...weather, host: {} }, { ...weather, parent: {} },
    { ...weather, signal: AbortSignal.abort() },
    exec('advanced_search', Object.defineProperty({ query: 'test' }, 'engine', { value: 'paid' })),
    exec('weather', { location: 'x', days: 8 }), exec('weather', { location: '', days: 1 }),
    exec('advanced_search', { query: 'test', engine: 'paid' }), exec('advanced_search', { query: 'test', timeRange: 'day' }),
    exec('advanced_search', { query: 'test', maxResults: 6 }), exec('advanced_search', { query: 'test', maxResults: 1.5 }),
    exec('advanced_search', Object.assign(Object.create({ engine: 'paid' }), { query: 'test' })),
    exec('web_search', { queries: ['test'] }), exec('free_search_test', {}), exec('bash', {})]) {
    assert.equal(adapter.permits(a, invalid), false)
  }
  const old = structuredClone(a)
  change(adapter, a, SEARCH, 'off')
  assert.equal(adapter.permits(old, weather), false); assert.equal(adapter.permits(a, weather), false)
  assert.equal(reads(), 0)
})

test('include drops unregistered effects immediately without a recursive lookup', () => {
  const { adapter, children, lookups } = fixture(), a = fish('a')
  change(adapter, a, SEARCH, 'shared')
  const count = lookups.length
  children.get('weather').getEffects().pop()
  assert.deepEqual(adapter.definitions(a), [])
  assert.equal(lookups.length, count)
  assert.deepEqual(adapter.allowed(a), [])
})

test('mismatched package, owner, effects, name, or root do not authorize lookalikes', () => {
  for (const disable of [
    host => { host.search.disabled = true }, host => { host.search.fiber.state = 3 },
    host => { host.search.id = 'different' }, host => { host.entries.push({ ...host.search }) },
    host => { host.setVersion('next') }, host => { host.search.fiber.runtime.callback = () => {} },
  ]) {
    const host = fixture(), f = fish('a'); disable(host)
    assert.deepEqual(show(host.adapter, f, SEARCH).modes, ['off'])
    assert.throws(() => change(host.adapter, f, SEARCH, 'independent'), Notice)
  }
  for (const disable of [
    host => { host.native.disabled = true }, host => { Object.getPrototypeOf(host.native.fiber).getEffects = () => [] },
    host => { for (const c of host.children.values()) c.entry = host.native },
    host => { for (const c of host.children.values()) c.parent = { fiber: {} } },
    host => { for (const c of host.children.values()) c.getEffects().pop() },
    host => { for (const c of host.children.values()) c.ctx = { get: () => ({ get: () => ({}) }) } },
    host => { for (const d of host.defs.values()) d.host = {} },
    host => { for (const d of host.defs.values()) d.name = 'other' },
  ]) {
    const host = fixture(), f = fish('a'); disable(host)
    assert.deepEqual(show(host.adapter, f, SEARCH).modes, ['off', 'independent', 'inherit'])
    assert.throws(() => change(host.adapter, f, SEARCH, 'shared'), Notice)
  }
})

test('re-registration, restarts, service removal and tool replacement expire prior owner grants', () => {
  for (const replace of [
    host => { host.children.get('weather').getEffects()[1] = { label: 'tools.register()' } },
    host => { host.defs.get('weather').execute = () => {} },
    host => { host.defs.set('weather', Object.create(host.defs.get('weather'))) },
    host => { host.search.moduleNamespace.searchBing = () => {} },
    host => { host.search.disabled = true },
  ]) {
    const host = fixture(), f = fish('a')
    const old = change(host.adapter, f, SEARCH, 'shared', ['shared'])
    const exec = host.exec('weather', { location: 'Shanghai' })
    assert.equal(createMounts(host.ctx).permits(f, exec), false)
    replace(host)
    assert.equal(host.adapter.permits(f, exec), false)
    assert.deepEqual(host.adapter.definitions(f), [])
    const fresh = show(host.adapter, f, SEARCH)
    assert.equal(fresh.mode, 'off'); assert.deepEqual(fresh.grants, [])
    assert.notEqual(old.revision, fresh.revision)
    assert.throws(() => change(host.adapter, f, SEARCH, 'shared', undefined, 'mother'), Notice)
    assert.throws(() => host.adapter.change(f, { plugin: SEARCH, mode: 'shared', revision: old.revision }, 'owner'), Notice)
  }
})

test('in-flight results cannot cross a revocation or replacement', async () => {
  for (const revoke of [
    (host, f) => change(host.adapter, f, SEARCH, 'off'),
    (host, f) => host.adapter.forget(f.id), host => { host.search.disabled = true },
  ]) {
    const host = fixture(), f = fish('a')
    change(host.adapter, f, SEARCH, 'independent')
    const pending = host.adapter.use(structuredClone(f), { plugin: SEARCH, op: 'search', query: 'test' })
    assert.equal(host.calls.length, 1)
    revoke(host, f)
    await assert.rejects(pending, Notice)
  }
})

test('revocation signals a stuck provider without cancelling another fish', async () => {
  const { adapter, search } = fixture(), a = fish('a'), b = fish('b'), signals = []
  search.moduleNamespace.searchBing = (_q, _n, _cfg, signal) => {
    signals.push(signal)
    return new Promise(() => {})
  }
  for (const f of [a, b]) change(adapter, f, SEARCH, 'independent')
  const pending = [a, b].map(f => adapter.use(f, { plugin: SEARCH, op: 'search', query: 'pending' }))
  change(adapter, a, SEARCH, 'off')
  assert.equal(signals[0].aborted, true); assert.equal(signals[1].aborted, false)
  await assert.rejects(pending[0], Notice)
  adapter.forget()
  assert.equal(signals[1].aborted, true)
  await assert.rejects(pending[1], Notice)
})
