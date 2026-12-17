import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Script, compileFunction } from 'node:vm'
import { configure, defaults } from '../lib/policy.js'

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

// Parse but do not execute the browser script. Exercise only the side-effect-free policy
// and dictionary literals; no emulated loader, React, DOM, network or DSH context.
function expression(start, end) {
  const a = source.indexOf(start), b = source.indexOf(end, a)
  assert.ok(a >= 0 && b > a, `missing source boundary: ${start} → ${end}`)
  const literal = source.slice(a, b).trim().replace(/^const copy = /, '')
  return compileFunction(`'use strict'; return (${literal})`)()
}
const policy = expression('function clientPolicy()', 'const policy = clientPolicy()')()
const inspector = expression('function debugPolicy()', 'const inspector = debugPolicy()')()
const copy = expression('const copy = ', 'const css = ')

function family() {
  return {
    available: true, enabled: true, bound: true, homeRevision: 'generation-one', workspace: '/sample', route: { provider: 'local', model: 'small' },
    settings: { ...defaults(), timezone: 'UTC' }, children: [{ id: 'x', lesson: { stage: 'practice' } }],
    cycle: { phase: '卵泡期', progress: .2, pregnant: false }, hint: '作业待批',
  }
}

test('classic client, native slots, effect cleanup and only React at runtime', () => {
  assert.doesNotThrow(() => new Script(source))
  assert.match(source, /^window\.__ModuleLoader__\.load\(\{\s+id: 'dsh-mother'/)
  assert.deepEqual([...source.matchAll(/require\('([^']+)'\)/g)].map(m => m[1]), ['react'])
  assert.equal(manifest.exports['./client'], './client.js')
  for (const owner of ['layout', 'sidebar', 'sidebar-right', 'conversation', 'workspace']) {
    assert.ok(manifest.dsh.client.inject.includes(`@deepseek-ai/dsh-client-ui-${owner}`))
  }
  for (const name of ['sidebar.right.pane.tab', 'conversation.view', 'conversation.input.dock', 'conversation.composer.dock']) {
    assert.ok(source.includes(`register('${name}'`))
  }
  assert.match(source, /ctx\.effect\(\(\) => ctx\.sidebarRightTabs\.register/)
  assert.match(source, /ctx\.effect\(\(\) => ctx\.slots\.inject/)
  assert.match(source, /ctx\.effect\(\(\) => \(\) => feeds\.dispose\(\)/)
  assert.match(source, /clearInterval\(timer\)/)
  assert.match(source, /document\.removeEventListener\('visibilitychange', revalidate\)/)
  assert.match(source, /feeds\.useFamily\(props, true\)/)
  assert.match(source, /key: state\.scope/)
  assert.match(source, /useProjection\('workingDirectory'\)/)
  assert.doesNotMatch(source, /document\.(body|querySelector)|dangerouslySetInnerHTML|innerHTML|localStorage|sessionStorage/)
})

test('the left rail opens the family directly and only mounts the feed for a bound chat', () => {
  assert.match(source, /register\('sidebar\.panellist', \{ id: NS, order: \d+, label: \(\) => t\('title'\) \}, Fish\)/)
  assert.doesNotMatch(source, /register\('sidebar\.panellist\.actions'/)
  assert.match(source, /register\('main', \{\s*key: NS, children: \{ 'main\.dsh-mother': \{ kind: 'single', scope: 'session-maybe' \}/)
  assert.match(source, /renderSlot\('main\.dsh-mother', \{\}\)/)
  assert.match(source, /register\('main\.dsh-mother', \{\}, FamilyPage\)/)
  const page = source.slice(source.indexOf('function FamilyPage('), source.indexOf('function ChildGate('))
  assert.match(page, /if \(props\.sessionId\) return h\(Family, \{ \.\.\.props, onExit: toChat \}\)/)
  assert.match(page, /t\('noSession'\)/)
  assert.doesNotMatch(page, /openTab|useFamily|request\(|action:|\.send\(/)
  assert.match(source, /const toChat = \(\) => ctx\.layout\.selectPanel\(null\)/)
  assert.match(source, /home && onExit && button\(t\('toChat'\), onExit/)
  assert.match(source, /\(onExit \|\| !\(immersive && home\)\) && h\('strong'/)
  assert.match(source, /--dsh-frame-leading-clearance/)
  assert.match(source, /--dsh-frame-top-clearance/)
  for (const [i, lang] of ['zh', 'en'].entries()) {
    const { meta } = JSON.parse(readFileSync(new URL(`../locale/${lang}.json`, import.meta.url), 'utf8'))
    assert.ok(meta.description.includes(copy.title[i]))
  }
})

test('the family is a real conversation view, between trajectory and usage, not a sidebar shortcut', () => {
  assert.match(source, /register\('conversation\.view', \{ id: NS, order: 15, label: \(\) => t\('title'\) \}, FamilyView\)/)
  assert.doesNotMatch(source, /conversation\.session\.header\.|OpenFamily|dsh-mother-open/)
  const entry = source.slice(source.indexOf('function FamilyView('), source.indexOf('const toChat ='))
  assert.match(entry, /return h\(Family, \{ \.\.\.props, asView: true \}\)/)
  assert.doesNotMatch(entry, /openTab|useFamily|request\(|action:|\.send\(|selectPanel/)
  assert.match(source, /\.dsh-mother\.dm-view \.dm-body\{overflow:visible/)
  assert.match(source, /--dsh-chat-content-width/)
  assert.match(source, /\.dm-view \.dm-save\{bottom:var\(--dsh-composer-height,/)
  assert.match(source, /\.dm-view>\.dm-busy\{position:sticky;top:0/)
  assert.equal([...source.matchAll(/ctx\.sidebarRight\.openTab\(NS\)/g)].length, 1, 'only the dock still opens the side panel')
})

test('family and no-session headings show the package version without a network lookup', () => {
  assert.equal(source.match(/const VERSION = '([^']+)'/)?.[1], `v${manifest.version}`)
  assert.match(source, /h\('small', \{ className: 'dm-version', dir: 'ltr' \}, VERSION\)/)
  assert.match(source, /t\(home \? 'title' : page.kind\), version\(\)/)
  const page = source.slice(source.indexOf('function FamilyPage('), source.indexOf('function ChildGate('))
  assert.match(page, /t\('title'\), version\(\)/)
  assert.match(source, /\.dm-version\{display:block;/)
})

test('separate same-origin family and Prime adapters, no automatic enable or legacy mother impersonation', () => {
  assert.equal([...source.matchAll(/\bfetch\(/g)].length, 2)
  assert.match(source, /async function request\(ctx, sessionId, input, signal\)[\s\S]*fetch\('\/dsh-mother\/v1'/)
  assert.equal([...source.matchAll(/method: 'POST', credentials: 'same-origin', redirect: 'error'/g)].length, 2)
  assert.match(source, /'Content-Type': 'application\/json', 'X-Dsh-Mother': '1'/)
  assert.match(source, /JSON\.stringify\(\{ sessionId, input \}\)/)
  assert.equal([...source.matchAll(/action: 'enable'/g)].length, 1)
  assert.doesNotMatch(source, /channel:\s*'mother'|askMother|ctx\.remote|XMLHttpRequest|apiKey/)
  assert.deepEqual(policy.message('x', 'user', ' 你好 '), { action: 'chat', id: 'x', channel: 'user', text: '你好' })
  assert.deepEqual(policy.message('x', 'group', '问小鱼'), { action: 'chat', id: 'x', channel: 'group', text: '问小鱼' })
  assert.throws(() => policy.message('x', 'mother', '私聊'), /channel/)
})

test('disabled, mismatched or immersive sessions have no cards, dot or hints; trackers are independent', () => {
  const view = family()
  const hidden = policy.visible(null)
  assert.deepEqual(policy.visible({ ...view, enabled: false }), hidden)
  assert.deepEqual(policy.visible({ ...view, available: false }), hidden)
  assert.deepEqual(policy.visible({ ...view, settings: { ...view.settings, immersive: true } }), hidden)
  assert.equal(policy.visible(view).pending, true)
  assert.equal(policy.visible(view).dock, view.hint)
  view.settings.hints = false
  const muted = policy.visible(view)
  assert.equal(muted.dock, '')
  assert.equal(muted.pending, false)
  assert.equal(muted.tracker, true)
  assert.equal(muted.cycle, view.cycle)
  view.settings.childTracker = false
  assert.equal(policy.visible(view).tracker, false)
  assert.deepEqual(policy.visible(view).children, view.children, 'hiding growth does not hide direct chat')
  view.cycle.dueAt = 42
  assert.equal(policy.visible(view).prenatal, false, 'never infer pregnancy from other fields')
  view.cycle.pregnant = true
  assert.equal(policy.visible(view).prenatal, true)
  view.settings.cycleTracker = false
  assert.equal(policy.visible(view).cycle, null)
  assert.equal(policy.visible(view).prenatal, false)
})

test('setup uses the browser zone and explicit opt-in; resume keeps preferences and guards the captured scope', () => {
  const view = family()
  view.enabled = false
  view.bound = false
  view.settings.auto = true // Even if defaults change, never silently opt in on first use.
  const initial = policy.draftFor(view, 'Asia/Shanghai')
  assert.deepEqual(policy.enable(initial, view), {
    action: 'enable', timezone: 'Asia/Shanghai', mode: 'normal', auto: false, provider: '', model: '',
    expected: { workspace: '/sample', homeRevision: 'generation-one', provider: 'local', model: 'small' },
  })
  const custom = policy.enable({ ...initial, mode: 'fast', auto: true, provider: ' other ', model: ' demo-v1 ' }, view)
  assert.equal(custom.auto, true)
  assert.equal(custom.mode, 'fast')
  assert.equal(custom.provider, 'other')
  assert.equal(custom.model, 'demo-v1')
  assert.match(copy.billing[0], /计费账号.*不锁定账号.*不是账单硬限.*maxTokens.*完整用量回报/)
  assert.match(source, /note\(t\('billing'\)\)/)
  view.route.model = 'new'
  assert.notDeepEqual(custom.expected, policy.expected(view))
  view.bound = true
  const resumed = policy.draftFor(view, 'Asia/Shanghai')
  assert.equal(resumed.timezone, 'UTC')
  assert.equal(resumed.auto, true)
})

test('first setup submits both daily limits with the selected zone only after opting in', () => {
  const view = { ...family(), enabled: false, bound: false }
  const draft = policy.draftFor(view, 'America/New_York')
  assert.equal(draft.auto, false)
  assert.deepEqual([draft.rounds, draft.tokens], [3, 500_000])
  const input = policy.enable({ ...draft, auto: true, rounds: '8', tokens: '240000', timezone: ' Asia/Shanghai ' }, view)
  assert.equal(policy.valid(input), '')
  const { action, expected, ...patch } = JSON.parse(JSON.stringify(input))
  assert.equal(action, 'enable')
  assert.deepEqual(expected, policy.expected(view))
  assert.deepEqual(patch, { mode: 'normal', auto: true, provider: '', model: '', timezone: 'Asia/Shanghai', rounds: 8, tokens: 240_000 })
  const saved = configure(view.settings, patch)
  assert.deepEqual([view.settings.rounds, view.settings.tokens, view.settings.auto], [3, 500_000, false])
  const paused = { ...view, bound: true, settings: saved }
  const resume = policy.draftFor(paused, 'Europe/Paris')
  assert.deepEqual(policy.enable(resume, paused), input)
  const off = policy.enable({ ...resume, auto: false, rounds: '', tokens: '123' }, paused)
  assert.equal(policy.valid(off), '')
  assert.equal('rounds' in off || 'tokens' in off, false, 'collapsed edits must not replace saved limits')
  assert.equal(off.timezone, 'Asia/Shanghai')
  assert.equal(off.auto, false)
})

test('setup checks the same integer bounds as the host even without settings-only fields', () => {
  const view = { ...family(), enabled: false, bound: false }
  const draft = { ...policy.draftFor(view, 'UTC'), auto: true }
  const input = override => policy.enable({ ...draft, ...override }, view)
  for (const [key, max] of [['rounds', 100], ['tokens', 5_000_000]]) {
    for (const value of ['1', String(max)]) assert.equal(policy.valid(input({ [key]: value })), '')
    for (const value of [undefined, '', '0', '-1', '1.5', 'NaN', String(max + 1)]) {
      const invalid = input({ [key]: value })
      assert.equal(policy.valid(invalid), 'rangeError', `${key}=${value}`)
      assert.throws(() => configure(view.settings, { [key]: invalid[key] }), /整数/)
    }
  }
  assert.equal(policy.valid(input({ timezone: '   ' })), 'zoneError')
  assert.equal(policy.valid(input({ auto: false, timezone: 'invalid/zone' })), 'zoneError')
  const form = source.slice(source.indexOf('function Configuration('), source.indexOf('function Cycle('))
  assert.match(form, /showQuota = !setup \|\| draft\.auto/)
  assert.match(form, /showQuota && h\('div', .*numericField\('rounds'\), numericField\('tokens'\)/)
  assert.match(form, /showQuota \? 'resetZone' : 'timezone'/)
  assert.match(copy.resetZone[0], /家庭时区.*零点/)
  assert.match(form, /initial\.bound && original\.timezone !== draft\.timezone\.trim\(\).*note\(t\('zoneChange'\)\)/)
  assert.match(form, /setup && draft\.auto && note\(t\('quotaConfirm', \{ button: confirmLabel \}\)\)/)
  assert.match(form, /'aria-invalid': !policy.inRange/)
  assert.match(form, /if \(!issue && await act\(input,/)
  assert.match(form, /route, pace, cost, original\.chatPermissions === true && note\(t\('chatResume'\)\), commit/)
})

test('catalog search ranks exact then prefix, supports mixed name and ID words, and never mutates adapter order', () => {
  const entries = Object.freeze([
    { id: 'local/fast', name: '离线 快速' }, { id: 'fast-2', name: '极速二代' },
    { id: 'fast', name: 'One' }, { id: 'p/fast', name: 'Flash 1' },
  ])
  const ids = (q, current) => policy.search(entries, q, current).map(item => item.id)
  assert.deepEqual(ids('   ', 'fast'), ['fast', 'local/fast', 'fast-2', 'p/fast'])
  assert.deepEqual(ids(' ＦaＳＴ ', 'p/fast'), ['fast', 'fast-2', 'p/fast', 'local/fast'])
  assert.deepEqual(ids('快   LOCAL'), ['local/fast'])
  assert.deepEqual(ids('FlAsH  p/'), ['p/fast'])
  assert.deepEqual(ids('['), [])
  assert.deepEqual(ids(''), ['local/fast', 'fast-2', 'fast', 'p/fast'])
  assert.deepEqual(policy.search([], 'a', ''), [])
  for (const [key, start, count, end] of [['ArrowDown', 0, 2, 1], ['ArrowUp', 0, 4, 0], ['ArrowUp', 3, 5, 2],
    ['PageDown', 2, 4, 3], ['PageUp', 9, 12, 4], ['ArrowDown', 0, 0, 0]]) assert.equal(policy.move(key, start, count), end)
})

test('the picker uses a private cancellable catalog, supports IME and changes only the draft on model selection', () => {
  assert.doesNotMatch(source, /field\(t\('(?:provider|model)'\)/)
  assert.match(source, /catalog: \(provider, signal\) => request\(ctx, sessionId, \{ action: 'catalog', provider \}, signal\)/)
  const picker = source.slice(source.indexOf('function CatalogList('), source.indexOf('function Configuration('))
  for (const role of ['combobox', 'listbox', 'option']) assert.ok(picker.includes(`role: '${role}'`))
  assert.match(picker, /'aria-activedescendant'/)
  assert.match(picker, /isComposing/)
  assert.match(picker, /if \(!ctl.signal.aborted\) receive\(reply\)/)
  assert.match(picker, /return \(\) => ctl.abort\(\)/)
  assert.match(picker, /key: provider,/)
  assert.match(picker, /provider \? select\(provider, id\) : browse\(id\)/)
  assert.match(picker, /setDraft\(draft => \(\{ \.\.\.draft, provider, model \}\)\)/)
  assert.match(picker, /const blocked = Boolean\(changed \|\| ui.busy \|\| ui.stale\)/)
  assert.match(picker, /if \(blocked\) open\(null\)/)
  assert.match(picker, /!blocked && picker !== null && h\(RoutePicker/)
  assert.match(source, /:where\(button,input,textarea,select,\.dm-link\)/)
  assert.match(source, /@media\(pointer:coarse\).*font-size:16px.*min-height:40px/)
  assert.doesNotMatch(picker, /\b(?:act|send|request|fetch)\(/)
})

test('review is invalidated by a changed setup route or settings revision, not by a tracker refresh', () => {
  const initial = { ...family(), settingsRevision: 'A' }
  const refreshed = { ...initial, hint: 'changed', cycle: { progress: .42 } }
  assert.equal(policy.changedSinceReview(false, initial, refreshed), false)
  assert.equal(policy.changedSinceReview(false, initial, { ...refreshed, settingsRevision: 'B' }), true)
  assert.equal(policy.changedSinceReview(true, initial, refreshed), false)
  assert.equal(policy.changedSinceReview(true, initial, { ...refreshed, workspace: '/other' }), true)
  assert.equal(policy.changedSinceReview(true, initial, { ...refreshed, homeRevision: 'new-home' }), true)
  assert.equal(policy.changedSinceReview(true, initial, { ...refreshed, route: { provider: 'remote', model: 'large' } }), true)
  assert.match(source, /action: 'settings', patch, settingsRevision: initial.settingsRevision/)
  assert.match(source, /review\(view\); setDraft\(policy.draftFor\(view\)\)/)
})

test('custom settings send pairs even when IDs coincide, and reset restores the captured session model', () => {
  const view = family(), draft = policy.draftFor(view, 'UTC')
  assert.deepEqual(policy.route(draft, view.route), { ...view.route, captured: true })
  assert.deepEqual(policy.route(draft, null), { provider: '', model: '', captured: false })
  const custom = { ...view.settings, provider: 'other', model: 'small' }
  assert.deepEqual(policy.route(custom, view.route), { provider: 'other', model: 'small', captured: false })
  assert.deepEqual(policy.changes(custom, { ...draft, ...view.route }), view.route)
  assert.deepEqual(policy.changes(custom, { ...draft, provider: 'other', model: 'large' }), { provider: 'other', model: 'large' })
  assert.deepEqual(policy.changes(custom, draft), { provider: '', model: '' })
  assert.equal(policy.valid(configure(view.settings, { provider: '本地', model: '通用/模型-2' })), '')
  for (const provider of ['sk-fixture', 'https://invalid.test', 'not valid', 'x'.repeat(129)]) {
    assert.equal(policy.valid({ ...custom, provider }), 'routeError')
    assert.throws(() => configure(view.settings, { provider, model: 'small' }))
  }
})

test('settings submit only edited fields and enforce the host ranges, route pairing and templates', () => {
  const view = family()
  const original = view.settings
  const draft = policy.draftFor(view, 'UTC')
  assert.deepEqual(policy.changes(original, draft), {})
  const patch = policy.changes(original, { ...draft, limit: '12', rounds: '100', tokens: '5000000', auto: true,
    provider: 'local', model: 'models/foo-v1', templates: '独立\r\n  喜欢追问\n\n', unexpected: true })
  assert.deepEqual(patch, { limit: 12, rounds: 100, tokens: 5_000_000, auto: true, provider: 'local', model: 'models/foo-v1', templates: ['独立', '喜欢追问'] })
  assert.equal(policy.valid(configure(original, patch)), '')
  for (const [key, limit] of Object.entries(policy.limits)) {
    for (const bad of [0, .1, limit + 1, NaN]) {
      assert.equal(policy.valid({ ...original, [key]: bad }), 'rangeError')
      assert.throws(() => configure(original, { [key]: bad }))
    }
  }
  assert.equal(policy.valid({ ...original, timezone: 'not-a-zone' }), 'zoneError')
  assert.equal(policy.valid({ ...original, model: 'x' }), 'routeError')
  for (const templates of [[], Array(17).fill('a'), ['x'.repeat(81)]]) {
    assert.equal(policy.valid({ ...original, templates }), 'templatesError')
  }
})

test('lesson progression requires a new test before acceptance, no pending mark for sleeping fish', () => {
  const stages = {
    empty: ['goal'], goal: ['demo', 'goal'], demo: ['practice', 'demo', 'goal'], practice: ['correct', 'goal'],
    correct: ['exam', 'practice', 'demo', 'goal'], exam: ['pass', 'retry', 'goal'], passed: ['goal'],
  }
  for (const [stage, choices] of Object.entries(stages)) {
    assert.deepEqual(policy.choices(stage), choices)
    assert.equal(policy.needsReview({ lesson: { stage } }), ['practice', 'exam'].includes(stage))
    assert.equal(policy.needsReview({ lesson: { stage }, sleeping: true }), false)
  }
  assert.deepEqual(policy.age(0, 51 * 3_600_000), { days: 2, hours: 3 })
  assert.deepEqual(policy.age(1000, 0), { days: 0, hours: 0 })
})

test('release is challenge-bound; download available before confirmation and after deletion; pending is not final', () => {
  const modal = { id: 'x', token: 'proof', description: 'host text', keepsake: { name: 'mm' } }
  assert.deepEqual(policy.release(modal, true), { action: 'release', id: 'x', token: 'proof', keep: true })
  assert.equal(policy.release(modal, false).keep, false)
  assert.throws(() => policy.release({ id: 'x' }, true), /confirmation/)
  assert.throws(() => policy.release(modal), /confirmation/)
  assert.match(source, /action: 'releasePlan', id/)
  assert.match(source, /h\(Keepsake, \{ t, value: modal\.keepsake/)
  assert.match(source, /ui\.remember\(result\.keepsake\)/)
  assert.match(source, /result\.pending \? 'deleting'/)
  assert.match(source, /URL\.revokeObjectURL\(local\)/)
})

test('transient read failures preserve the existing view and drafts; revoked access clears them', () => {
  const base = { view: family() }
  const failure = (action, status, transport) => ({ ...base, ...policy.failure({ action }, { status, transport, error: 'failed' }) })
  assert.equal(failure('view', 503, true).view, base.view)
  assert.equal(failure('view', 503, true).stale, true)
  assert.equal(failure('chat', 0, true).stale, true)
  assert.equal(failure('enable', 200, false).stale, true)
  assert.equal(failure('lesson', 200, false).stale, false)
  assert.equal(policy.failure({ action: 'settings' }, { status: 200, stale: true }).stale, true)
  assert.equal(failure('settings', 200, false).stale, false)
  for (const status of [401, 403, 404]) assert.equal(failure('history', status, true).view, null)
  assert.match(source, /snapshot\.stale && input\.action !== 'view'/)
})

test('sandbox uses narrow requests and only the allowed steps, never real chat or live tickets', () => {
  const base = { token: 'private', target: 'sandbox', revision: 1 }
  const d = { ...base, allowed: ['hour', 'chat', 'unknown'], savedAt: null, status: 'hidden', last: { roll: 0 } }
  const call = (op, step) => inspector.input(op, d, step, { ticket: 'unused' }, 1)
  assert.deepEqual(call('open'), { action: 'debug', op: 'open' })
  assert.deepEqual(call('close'), { action: 'debug', op: 'close', token: 'private' })
  assert.deepEqual(inspector.input('close', { token: d.token }), call('close'))
  assert.equal(inspector.input('close', null), null)
  for (const op of ['refresh', 'save', 'reset', 'live']) {
    assert.deepEqual(call(op, 'hour'), { action: 'debug', op, ...base })
  }
  for (const step of ['hour', 'chat']) assert.deepEqual(call('step', step), { action: 'debug', op: 'step', ...base, step })
  for (const step of ['day', 'unknown', 'constructor', undefined]) assert.equal(call('step', step), null)
  for (const op of ['plan', 'apply', 'cancel', 'sandbox', 'load']) assert.equal(call(op, 'hour'), null)
  assert.deepEqual(inspector.input('load', { ...d, savedAt: 0 }), { action: 'debug', op: 'load', ...base })
  for (const patch of [{ token: '' }, { revision: 0 }, { revision: '1' }, { target: '__proto__' }, { allowed: null }]) {
    assert.equal(inspector.input('step', { ...d, ...patch }, 'hour'), null)
  }
})

test('live mutations require a permitted step, matching plan and unexpired confirmation', () => {
  const base = { token: 'private', revision: 4, target: 'live' }
  const d = { ...base, savedAt: 99, allowed: ['day', 'chat', 'birth', 'unknown'] }
  const plan = { ticket: 'once', step: 'birth', until: 100, afterAt: 200, delivery: true }
  const input = (op, step = 'birth') => inspector.input(op, d, step, plan, 99)
  for (const op of ['step', 'save', 'load', 'reset', 'live']) assert.equal(input(op), null)
  for (const op of ['refresh', 'cancel', 'sandbox']) assert.deepEqual(input(op), { action: 'debug', op, ...base })
  for (const step of ['chat', 'hour', 'unknown']) assert.equal(input('plan', step), null)
  assert.deepEqual(input('plan'), { action: 'debug', op: 'plan', ...base, step: 'birth' })
  assert.deepEqual(input('apply'), { action: 'debug', op: 'apply', ...base, step: 'birth', ticket: 'once' })
  assert.equal(input('apply', 'day'), null)
  for (const now of [100, 101, NaN]) assert.equal(inspector.input('apply', d, 'birth', plan, now), null)
  for (const patch of [{ step: 'day' }, { ticket: '' }, { delivery: null }, { afterAt: null }, { until: NaN }]) {
    assert.equal(inspector.input('apply', d, 'birth', { ...plan, ...patch }, 99), null)
  }
  assert.equal(inspector.input('apply', { ...d, allowed: [] }, 'birth', plan, 99), null)
  assert.equal(inspector.input('apply', d, 'birth', null, 99), null)
})

test('inspector starts in a sandbox, guards scope and can recover a lost switch response via refresh only', () => {
  const view = family(), debug = { token: 'this', target: 'sandbox', revision: 1, timezone: 'UTC', peak: 0, at: 0, auto: false, allowed: [] }
  const open = inspector.input('open')
  const result = { ok: true, view, debug }
  const match = (input, reply, pending) => inspector.matches(input, reply, view.workspace, pending)
  assert.ok(match(open, result))
  const live = { ...result, debug: { ...debug, target: 'live', revision: 2 } }
  assert.equal(match(open, live), false)
  assert.ok(match(inspector.input('live', debug), live))
  const refresh = inspector.input('refresh', debug)
  assert.equal(match(refresh, live), false)
  assert.ok(match(refresh, live, 'live'))
  assert.equal(match(refresh, { ...live, debug: { ...live.debug, token: 'other' } }, 'live'), false)
  assert.ok(match(refresh, { ...result, view: { ...view, enabled: false } }), 'paused but bound families can inspect and archive')
  for (const patch of [{ workspace: '/elsewhere' }, { available: false }, { bound: false }]) {
    assert.equal(match(refresh, { ...result, view: { ...view, ...patch } }), false)
  }
  for (const patch of [{ token: 'other' }, { revision: -1 }, { timezone: 'bad/zone' }, { at: null }, { allowed: 'hour' }]) {
    assert.equal(match(refresh, { ...result, debug: { ...debug, ...patch } }), false)
  }
  assert.equal(match(refresh, { ok: false, error: 'expired' }), false)
  assert.equal(match(refresh, { ok: true, view }), false)
})

test('a whole-home reset is not the sandbox reset: live ticket, explicit typed challenge and an unexpired plan, never a client path', () => {
  const d = { token: 'secret', revision: 4, target: 'live' }
  const plan = { path: '/profile/private-backups/preview', ticket: 'once', until: 100, phrase: 'RESET 1943' }
  const reset = (phrase, p = plan, now = 99) => inspector.input('resetHome', d, undefined, p, now, phrase)
  assert.deepEqual(inspector.input('prepareReset', d), { action: 'debug', op: 'prepareReset', ...d })
  assert.deepEqual(reset(plan.phrase), { action: 'debug', op: 'resetHome', ...d, ticket: plan.ticket, phrase: plan.phrase })
  assert.equal(inspector.input('reset', d), null)
  for (const op of ['prepareReset', 'resetHome']) {
    assert.equal(inspector.input(op, { ...d, target: 'sandbox' }, undefined, plan, 99, plan.phrase), null)
  }
  for (const typed of ['', null, undefined, 'RESET', 'reset 1943', 'RESET 1942', 'RESET 1943 ']) assert.equal(reset(typed), null)
  for (const time of [100, 101, NaN]) assert.equal(reset(plan.phrase, plan, time), null)
  for (const patch of [{ ticket: '' }, { path: null }, { path: 'relative' }, { until: null }, { phrase: 'RESET' }]) {
    const bad = { ...plan, ...patch }
    assert.equal(reset(bad.phrase, bad), null)
  }
  assert.match(copy.resetScope[0], /正式家庭.*私聊.*解除工作区绑定/)
  assert.match(copy.resetUncertain[0], /不要重复提交/)
  assert.match(source, /disabled: !ready \|\| \(reset && phrase !== plan\.phrase\)/)
  assert.match(source, /postDebug\(migration \? \{ action: 'migration' \} : \{ action: 'backupLocation' \}\)/)
  assert.match(source, /ui\.archived\(view\.homeRevision, result\.view\.homeRevision, result\.backup\)/)
  assert.match(source, /ui\.unconfirmed\(view\.workspace, review\.plan\.path\)/)
  assert.match(source, /receipt\?\.uncertain \? receipt\.workspace === props\.state\.view\?\.workspace/)
  assert.match(source, /receipt\?\.uncertain && view\?\.available && card/)
  assert.match(copy.resetExpected[0], /不代表已创建/)
  assert.match(source, /key: generation \|\| 'pending'/)
  assert.match(source, /threads\.clear\(\); publish\(empty\)/)
  assert.match(source, /result\.view\.homeRevision !== view\.homeRevision/)
})

test('inspector uses the family zone, preserves zero versus absent times and covers every step and state', () => {
  const debugTime = expression('function debugTime(', 'function DebugReadings(')
  assert.equal(debugTime('en-US', 'UTC')(null), '—')
  assert.match(debugTime('en-US', 'UTC')(0), /1970/)
  assert.match(debugTime('en-US', 'America/Toronto')(0), /1969/)
  assert.equal(inspector.duration(null), null)
  assert.deepEqual(inspector.duration(0), { days: 0, hours: 0, minutes: 0, seconds: 0 })
  assert.deepEqual(inspector.duration(93_784_001), { days: 1, hours: 2, minutes: 3, seconds: 5 })
  const steps = ['hour', 'day', 'next', 'window', 'guarantee', 'reveal', 'stage', 'due', 'rest',
    'chat', 'conceive', 'miss', 'tired', 'exhausted', 'loss', 'birth']
  assert.deepEqual([...inspector.clock, ...inspector.events], steps)
  for (const step of steps) assert.ok(copy[`debugStep_${step}`], step)
  for (const state of ['idle', 'hidden', 'pregnant', 'due', 'recovery', 'loss', 'hiddenLoss']) assert.ok(copy[`debugStatus_${state}`], state)
  for (const key of ['debugHelp', 'debugAuto', 'debugLiveIntro', 'debugDelivery', 'debugReset']) assert.ok(copy[key], key)
  assert.match(copy.debugHelp[0], /隐孕/)
  assert.match(copy.debugAuto[0], /费用/)
  assert.match(copy.debugLiveIntro[0], /不可撤销/)
  assert.match(copy.debugResetHelp[0], /正式档当前保存的节奏/)
  assert.match(copy.sandboxPaused[0], /不会恢复育儿/)
  assert.match(source, /view\.enabled \? 'sandboxRunning' : 'sandboxPaused'/)
})

test('static privacy boundary: opt-in dialog, local errors and cleanup, public reads only for feed synchronization', () => {
  const config = source.slice(source.indexOf('function Configuration('), source.indexOf('function Cycle('))
  assert.ok(config.indexOf('if (setup) return') < config.indexOf("t('debugEnter')"))
  assert.match(config, /ui\.show\(\{ kind: 'debug', workspace: view\.workspace \}\)/)
  assert.match(source, /modal.kind === 'debug' \? view.bound && \(modal.paused \? !view.enabled : settings\) && modal.workspace === view.workspace/)
  assert.match(source, /const postDebug = input => request\(ctx, props\.sessionId, input\)/)
  const feed = source.slice(source.indexOf('function createFeeds('), source.indexOf('function Fish('))
  const dock = source.slice(source.indexOf('function Dock('))
  const panel = source.slice(source.indexOf('function DebugPanel('), source.indexOf('function Panel('))
  for (const section of [feed, dock]) assert.doesNotMatch(section, /\bdebug\b|\.plan\b|ticket|postDebug|riskRoll|hiddenLoss|receipt|backupLocation|resetHome/)
  assert.doesNotMatch(panel, /\bact\(|notify\(|publish\(|console\.|location\.|history\.|\.remember\(|\.watch\(|setInterval\(/)
  assert.doesNotMatch(panel, /\bsend\((?!\{ action: 'view' \})/)
  assert.match(panel, /slot\.busy = true[\s\S]*await postDebug\(input\)/)
  assert.match(panel, /owner\.current = null; release\(slot\); el\.close\(\)/)
  assert.match(panel, /slot !== owner\.current/)
  assert.match(panel, /setTimeout\(\(\) => expire\(slot\), 30 \* 60_000\)/)
  assert.match(panel, /run\(live \? 'plan' : 'step', step\)/)
  assert.match(panel, /review\.plan \? run\('cancel'\)/)
  assert.match(panel, /button\(t\('debugExit'\), close\)/)
  const review = source.slice(source.indexOf('function DebugReview('), source.indexOf('function DebugPanel('))
  for (const key of ['workspace', 'plan.afterAt', 'plan.delivery', 'd.auto', 'irreversible', 'plan.until', 'disabled: !ready', 'el.showModal()']) {
    assert.ok(review.includes(key), key)
  }
  const view = family(), draft = policy.draftFor(view)
  assert.deepEqual(policy.changes(view.settings, { ...draft, debug: { status: 'hidden' } }), {})
  assert.deepEqual(policy.visible({ ...view, debug: { status: 'hidden' } }), policy.visible(view))
})

test('native navigation uses a freshly checked workspace id, the fish preset and an explicit click', () => {
  const room = { ready: true, workspaceId: 'native-id', title: 'Fish A', path: '/fish/a' }
  assert.equal(policy.roomTarget({ room }), room.workspaceId)
  assert.equal(policy.roomTarget({ room, sleeping: true }), null)
  for (const patch of [{ ready: false }, { ready: 1 }, { workspaceId: undefined }, { workspaceId: ' ' }]) {
    assert.equal(policy.roomTarget({ room: { ...room, ...patch } }), null)
  }
  const links = source.slice(source.indexOf('function Workspace('), source.indexOf('function Child('))
  assert.match(links, /async function enter\(\)[\s\S]+await ui\.act\(\{ action: 'view' \}\)[\s\S]+policy\.roomTarget\(latest\) !== target[\s\S]+await openRoom\(target\)/)
  assert.match(links, /button\(t\('roomOpen'\), enter/)
  assert.match(source, /ctx\.uiWorkspace\.openWorkspace\(id, undefined, \{ agentPreset: 'family-fish' \}\)/)
  assert.doesNotMatch(source, /startSession\(|createSession\(|setDefaultPreset|window\.open\(/)
  assert.match(copy.roomLocate[0], /左栏.*工作区/)
  assert.match(copy.roomSafety[0], /共用 DSH 宿主.*不是独立进程/)
  assert.match(copy.unregister[0], /工作区.*不会删除 DSH/)
  assert.match(copy.resetHelp[0], /工作区.*不删除 DSH/)
})

test('a fish panel is identity-only; a disabled, incorrect or absent fish cannot trigger the Prime check', () => {
  const childRoom = { name: 'A', sleeping: false, needsMemoryFence: true }
  const view = { ...family(), childRoom }
  assert.deepEqual(policy.visible(view), policy.visible(null), 'even a malformed view with children must hide the parent controls')
  assert.equal(policy.childNotice(view), 'memoryGate')
  assert.equal(policy.needsFence('abc', view), true)
  for (const id of ['', ' ', undefined, 7]) assert.equal(policy.needsFence(id, view), false)
  for (const patch of [{ available: false }, { enabled: false }, { bound: false }, { homeRevision: undefined }, { workspace: '' }, { childRoom: undefined }]) {
    assert.equal(policy.needsFence('abc', { ...view, ...patch }), false)
  }
  for (const [patch, reason] of [[{ wrongPreset: true }, 'wrongPreset'], [{ sleeping: true }, 'childSleeping'],
    [{ needsMemoryFence: false }, ''], [{ needsMemoryFence: 'true' }, '']]) {
    const other = { ...view, childRoom: { ...childRoom, ...patch } }
    assert.equal(policy.childNotice(other), reason)
    assert.equal(policy.needsFence('abc', other), false)
  }
  assert.equal(policy.childNotice({ ...view, enabled: false }), 'pausedRoom')
  assert.match(source, /if \(view\?\.childRoom\) return h\([\s\S]*?t\('childIdentity'/)
  assert.match(source, /useProjection\('agentPreset'\)/)
  assert.match(copy.wrongPreset[0], /工作区.*family-fish.*空白会话/)
  assert.match(copy.wrongPreset[1], /workspace.*blank chat.*family-fish/)
  assert.match(source, /!state\.stale && !state\.error && h\('p', null, t\(policy\.childNotice\(view\) \|\| 'childHelp'\)\)/)
})

test('workspace and Prime notices grow with their contents instead of scrolling inside the composer', () => {
  const css = source.slice(source.indexOf('const css = `'), source.indexOf('`', source.indexOf('const css = `') + 13))
  const dock = css.split('\n').filter(line => /\.dm-(?:fence|notice)/.test(line)).join('\n')
  assert.match(dock, /\.dm-fence\{[^}]*flex:none;[^}]*height:auto;[^}]*overflow:visible/)
  assert.doesNotMatch(dock, /max-height|overflow(?:-y)?:(?:auto|scroll|hidden|clip)|line-clamp|white-space:nowrap/)
  assert.match(dock, /\.dm-notice\{[^}]*flex-wrap:wrap/)
  assert.match(dock, /\.dm-notice-text\{[^}]*overflow-wrap:anywhere/)
  assert.match(dock, /\.dm-notice button\{[^}]*height:auto;white-space:normal/)
  assert.match(dock, /@container [^{]+\{\.dsh-mother \.dm-notice button\{width:100%/)
  for (const fn of ['ChildGate', 'MemoryFence']) {
    const start = source.indexOf(`function ${fn}(`)
    assert.match(source.slice(start, source.indexOf('\n\n', start)), /return h\(RoomNotice,/)
  }
  assert.match(source, /className: 'dm-notice', 'aria-label': title, 'aria-busy': busy/)
  assert.match(source, /role: error \? 'alert' : 'status'/)
  assert.match(source, /const reason = blocked && t\('roomBlocked'\)/)
  for (const hint of copy.roomBlocked) assert.ok(hint.length <= 18 && !hint.includes('\n'))
})

test('Prime results must confirm the same session, exclusion, off mode, recall override and both resolved flags', () => {
  const value = { sessionId: 'fish', mode: 'off', excluded: true, recall: false, recallResolved: false, extractResolved: false }
  const status = patch => policy.memoryStatus('fish', { ok: true, value: { ...value, ...patch } })
  assert.equal(status({}), 'ready')
  for (const patch of [{ excluded: false }, { recall: true }, { recall: null }, { recallResolved: true }, { extractResolved: true }, ...['auto', 'chat', 'work'].map(mode => ({ mode }))]) {
    assert.equal(status(patch), 'needed')
  }
  for (const patch of [{ sessionId: 'mother' }, { excluded: 1 }, { recall: undefined }, { recall: 'false' }, { recallResolved: undefined }, { extractResolved: null }, { mode: 'unknown' }]) {
    assert.equal(status(patch), 'invalid')
  }
  for (const result of [null, { value }, { ok: false, value }, { ok: true }]) assert.equal(policy.memoryStatus('fish', result), 'invalid')
})

test('fish preset stays blocked until a fresh view, even on initial failure; ordinary chats are unaffected', () => {
  const gate = (state, preset = 'family-fish') => policy.childGate('abc', { ...state, preset })
  const view = { ...family(), childRoom: { name: 'fish', sleeping: false, needsMemoryFence: true } }
  assert.deepEqual(gate({}), { blocked: true, waiting: false, message: 'loading' })
  for (const failure of [{ stale: true }, { error: 'offline' }, { stale: true, error: 'timeout' }]) {
    assert.deepEqual(gate(failure), { blocked: true, waiting: false, message: 'roomCheckFailed' })
    assert.deepEqual(gate({ ...failure, view }, 'pending'), { blocked: true, waiting: false, message: 'roomCheckFailed' })
    assert.deepEqual(gate(failure, 'ordinary'), { blocked: false, waiting: false, message: '' })
    assert.equal(gate({ ...failure, view: family() }, 'ordinary').blocked, false)
  }
  assert.equal(gate({}, 'ordinary').blocked, false)
  assert.deepEqual(gate({ view }), { blocked: true, waiting: true, message: 'memoryGate' })
  const confirmed = { ...view, childRoom: { ...view.childRoom, needsMemoryFence: false } }
  assert.deepEqual(gate({ view: confirmed }), { blocked: false, waiting: false, message: '' })
  for (const preset of ['ordinary', 'family-fish']) {
    assert.equal(gate({ view: family() }, preset).blocked, false)
    for (const [patch, message] of [[{ wrongPreset: true }, 'wrongPreset'], [{ sleeping: true }, 'childSleeping'], [{}, 'pausedRoom']]) {
      const denied = { ...confirmed, enabled: message !== 'pausedRoom', childRoom: { ...confirmed.childRoom, ...patch } }
      for (const stale of [true, false]) assert.deepEqual(gate({ view: denied, stale }, preset), { blocked: true, waiting: false, message })
    }
  }
  const feed = source.slice(source.indexOf('function createFeeds('), source.indexOf('function Fish('))
  assert.match(feed, /retryRead = \(input\.action === 'view' \|\| quiet\) && !result\.ok && !\[401, 403, 404\]/)
  assert.match(feed, /timer = setInterval\(\(\) => \{\s*if \(retryRead\) return revalidate\(\)/)
  assert.match(feed, /\(!snapshot\.error \|\| retryRead\)\) void send\(\{ action: 'view' \}, true\)/)
})

test('the input strip never auto-writes or auto-acks, rechecks after SET, and only removes its own composer block', () => {
  const strip = source.slice(source.indexOf('function ChildGate('), source.indexOf('function Dock('))
  assert.match(strip, /policy\.childGate\(sessionId, state\)/)
  assert.match(strip, /button\(t\('refresh'\), \(\) => state\.send\(\{ action: 'view' \}\)/)
  assert.match(strip, /if \(!blocked\) return[\s\S]+if \(store\.getSnapshot\(\) === undefined\) blocks\.set\(sessionId, own\)/)
  assert.match(strip, /unsubscribe\(\)[\s\S]+if \(store\.getSnapshot\(\) === own\) blocks\.set\(sessionId, undefined\)/)
  assert.match(strip, /if \(waiting\) return h\(MemoryFence/)
  const gate = source.slice(source.indexOf('async function memoryRequest('), source.indexOf('function createFeeds('))
  assert.match(gate, /fetch\(write \? '\/dsh-memory\/rpc\/session-mode-set' : '\/dsh-memory\/rpc\/session-mode-get'/)
  assert.match(gate, /JSON\.stringify\(write \? \{ sessionId, mode: 'off', recall: false, excluded: true \} : \{ sessionId \}\)/)
  assert.match(gate, /if \(write && result\?\.value\?\.recall !== false\) return 'invalid'/)
  assert.match(gate, /const write = confirmed && phase === 'needed'/)
  assert.match(gate, /await send\(\{ action: 'view' \}\)[\s\S]+if \(!valid\(\)\) return[\s\S]+await memoryRequest\(sessionId, write/)
  assert.match(gate, /if \(status !== 'ready'\) return[\s\S]+await memoryRequest\(sessionId, false, ctl\.signal\) !== 'ready'[\s\S]+if \(confirmed && valid\(\)\) await send\(\{ action: 'fence' \}\)/)
  assert.equal([...source.matchAll(/action: 'fence'/g)].length, 1)
  assert.match(gate, /useLayoutEffect\(\(\) => \{\s*void check\(false\)[\s\S]+task\.current\?\.abort\(\)/)
  assert.match(gate, /button\(t\(phase === 'needed' \? 'memoryDisable' : 'memoryConfirm'\), \(\) => check\(true\)/)
  assert.match(copy.memoryInfo[0], /仅当前会话.*宿主仍保存会话.*第三方插件.*可能过期.*不要放机密/)
})

test('story requests address only the current pregnancy or a named fish; an official name requires birth', () => {
  const pregnancyRevision = 'p1'
  assert.deepEqual(policy.storyInput('nickname', undefined, ' 鱼丸 ', 'extra', pregnancyRevision), { action: 'nickname', text: '鱼丸', pregnancyRevision })
  assert.deepEqual(policy.storyInput('suggest', undefined, '枝', ' 树枝 ', pregnancyRevision), { action: 'suggest', text: '枝', reason: '树枝', pregnancyRevision })
  assert.deepEqual(policy.storyInput('rename', 'x', '林', '树木'), { action: 'rename', id: 'x', text: '林', reason: '树木' })
  const text = '🐟'.repeat(500)
  assert.deepEqual(policy.storyInput('prenatal', undefined, text, '', pregnancyRevision), { action: 'prenatal', text, pregnancyRevision })
  assert.equal(policy.storyInput('prenatal', undefined, text + 'a', '', pregnancyRevision), null)
  assert.equal(policy.storyInput('rename', undefined, 'a', '', pregnancyRevision), null)
  for (const action of ['prenatal', 'nickname', 'suggest']) {
    for (const bad of [undefined, null, 1, '', ' ']) assert.equal(policy.storyInput(action, undefined, 'name', '', bad), null)
  }
  assert.equal(policy.pregnancy({ pregnant: false, pregnancyRevision }), null)
  assert.match(source, /page\.pregnancyRevision === policy\.pregnancy\(visible\.cycle\)/)
  assert.match(source, /if \(page\.kind === 'story' && !story\) navigate\(\{ kind: 'home' \}\)/)
  assert.match(source, /key: fish\?\.id \|\| page\.pregnancyRevision/)
  for (const args of [['prenatal', 'x', 'a'], ['prenatal', undefined, text + 'a'], ['rename', undefined, 'a'],
    ['suggest', null, 'a'], ['suggest', '', 'a'], ['suggest', 'x', 'a', 'b'.repeat(501)], ['other', 'x', 'a']]) {
    assert.equal(policy.storyInput(...args), null)
  }
  for (const bad of ['', ' ', '\u200b', 'a\u202eb', 'a\nb', 'a'.repeat(33)]) assert.equal(policy.storyInput('nickname', 'x', bad), null)
  assert.match(source, /Number\.isFinite\(entry\.at\) \? time\(entry\.at, true\) : t\('storyTime'\)/)
  assert.match(source, /entry\.previous.*→.*entry\.name/)
  assert.match(source, /entries\('storyNotes', story\.notes\).*entries\('storyCandidates'.*fish && entries\('storyNames'/)
})

test('private detail responses cannot cross a generation, a pregnancy, a workspace or a hidden view', () => {
  const view = { ...family(), cycle: { pregnant: true, dueAt: 70, pregnancyRevision: 'p1' }, children: [{ id: 'x', sleeping: true, mountsRevision: 'r' }] }
  const story = { nickname: 'A', names: [], candidates: [], notes: [{ by: 'legacy', at: null, text: 'first\nsecond' }] }
  const list = { mounts: [], mountsRevision: 'r' }
  const reply = { ok: true, view, story, ...list }
  assert.equal(policy.record('story', undefined, view, reply), story)
  assert.equal(policy.record('story', 'x', view, reply), story)
  assert.deepEqual(policy.record('mounts', 'x', view, reply), list)
  assert.equal(policy.record('mounts', 'x', view, { ...reply, mountsRevision: 'old' }), null)
  assert.equal(policy.record('mounts', undefined, view, reply), null)
  assert.equal(policy.record('story', 'y', view, reply), null)
  for (const patch of [{ cycle: { ...view.cycle, pregnancyRevision: 'p2' } }, { cycle: { pregnant: true, dueAt: 75 } }, { cycle: { pregnant: false } }, { settings: { cycleTracker: false } }]) {
    assert.equal(policy.record('story', undefined, view, { ...reply, view: { ...view, ...patch } }), null)
  }
  for (const patch of [{ enabled: false }, { available: false }, { workspace: '/other' }, { homeRevision: 'new' }, { childRoom: {} }, { children: [] }]) {
    for (const action of ['story', 'mounts']) assert.equal(policy.record(action, 'x', view, { ...reply, view: { ...view, ...patch } }), null)
  }
  const feed = source.slice(source.indexOf('function createFeeds('), source.indexOf('function Fish('))
  assert.doesNotMatch(feed, /\.(story|mounts|migration|backup|grants|notes|history)\b|result\.value\b|publish\(result\)/)
  assert.match(source, /migration \? response\.migration\?\.backup : response\.path/)
  assert.doesNotMatch(source, /view\.migration\??\.backup/)
})

test('no upgrade badge or backup prompt on the active home; settings and pause retain manual lookup', () => {
  assert.equal(Object.hasOwn(copy, 'migrated'), false)
  assert.doesNotMatch(source, /t\('migrated'\)/)
  const config = source.slice(source.indexOf('function Configuration('), source.indexOf('function Cycle('))
  const home = source.slice(source.indexOf('function Home('), source.indexOf('function Chat('))
  const active = home.indexOf('if (!visible.active) return null')
  assert.ok(active > 0)
  const lookup = /view\.migration && h\(BackupLookup, \{ ui, migration: true, key: view\.migration\.at \}\)/
  assert.match(config.slice(config.indexOf('if (setup) return')), lookup)
  assert.match(home.slice(0, active), lookup)
  assert.doesNotMatch(home.slice(active), /migration|BackupLookup/)
})

test('chat management is an explicit family settings edit, never part of setup or automatic care', () => {
  const view = family(), original = view.settings
  assert.equal(original.chatPermissions, false)
  for (const value of [true, false]) {
    const settings = { ...original, chatPermissions: !value }
    const draft = policy.draftFor({ ...view, settings })
    assert.deepEqual(policy.changes(settings, draft), {})
    draft.chatPermissions = value
    assert.deepEqual(policy.changes(settings, draft), { chatPermissions: value })
    assert.equal(configure(settings, { chatPermissions: value }).auto, false)
    for (const auto of [false, true]) assert.ok(!('chatPermissions' in policy.enable({ ...draft, auto }, view)))
  }
  for (const value of [0, 1, 'false', 'true', null, {}]) assert.throws(() => configure(original, { chatPermissions: value }))
  const config = source.slice(source.indexOf('function Configuration('), source.indexOf('function MountReview('))
  assert.match(config, /if \(setup\) return[\s\S]+chatResume[\s\S]+typeof original\.chatPermissions === 'boolean'[\s\S]+toggle\(t\('chatPermissions'\)/)
  assert.match(config, /patch\.chatPermissions \? 'chatSaveOn' : 'chatSaveOff'/)
  assert.match(config, /draft\.chatPermissions && note\(t\('chatRisk'\)\)/)
  assert.match(copy.chatScope[0], /全家.*保存/)
  assert.match(copy.chatOffHelp[0], /保留.*清空预授权/)
  assert.match(copy.chatExample[0], /\{name\}/)
})

test('chat management feedback survives immersion but not a conflicting setting or different workspace', () => {
  const view = family()
  for (const active of [true, false]) {
    view.settings.chatPermissions = active
    const current = active ? 'chatOn' : 'chatOff'
    for (const immersive of [true, false]) {
      assert.equal(policy.showNotice(current, view, immersive), true)
      assert.equal(policy.showNotice(active ? 'chatOff' : 'chatOn', view, immersive), false)
      for (const invalid of [null, { ...view, enabled: false }, { ...view, available: false }, { ...view, childRoom: {} }]) {
        assert.equal(policy.showNotice(current, invalid, immersive), false)
      }
      assert.equal(policy.showNotice('saved', view, immersive), !immersive)
    }
  }
})

test('installed plugin filtering is distinct from per-fish mode, delegation and compatibility', () => {
  const item = { id: 'notes', title: '家庭便签', modes: ['off', 'independent', 'inherit', 'shared'], mode: 'off', grants: ['inherit'], tools: ['note'] }
  const off = { id: 'disabled', modes: ['off'], mode: 'off', grants: [] }
  const list = { mounts: [off, item], mountsRevision: 'r' }
  const fish = { id: 'x', mountsRevision: 'r' }
  assert.deepEqual(policy.plugins(list.mounts, 'ＮＯＴ 便签', false), [item])
  assert.deepEqual(policy.plugins(list.mounts, '', true), [item])
  assert.deepEqual(policy.plugins(list.mounts, '', false), list.mounts)
  assert.deepEqual(policy.modes, item.modes)
  for (const mode of policy.modes) {
    assert.deepEqual(policy.mount(fish, list, item, mode, ['shared', 'off']), {
      action: 'mount', id: 'x', plugin: 'notes', mode, grants: ['off', 'shared'], mountsRevision: 'r',
    })
  }
  assert.deepEqual(policy.mount(fish, list, item, 'off', []).grants, [], 'explicitly revoking all grants is allowed')
  assert.equal(policy.mount(fish, list, item, 'off', item.grants), null)
  assert.equal(policy.mount(fish, list, off, 'shared', []), null)
  assert.equal(policy.mount(fish, list, off, 'off', ['off']), null)
  assert.equal(policy.mount(fish, list, item, 'off', ['inherit', 'inherit']), null)
  assert.equal(policy.mount(fish, list, item, 'unknown', []), null)
  assert.equal(policy.mount(fish, list, { ...item }, 'shared', []), null)
  assert.equal(policy.mount({ ...fish, mountsRevision: 'new' }, list, item, 'shared', []), null)
  assert.equal(policy.mount({ id: 'x' }, { mounts: [item] }, item, 'shared', []), null)
  assert.deepEqual(item.grants, ['inherit'])
})

test('mode and delegation edits both require review, stale receipts return to a reload instead of replay', () => {
  const editor = source.slice(source.indexOf('function MountReview('), source.indexOf('function BackupPath('))
  assert.match(editor, /el\.showModal\(\)/)
  assert.match(editor, /input\.mode === 'shared' \|\| input\.grants\.includes\('shared'\)/)
  assert.match(editor, /diff\('pluginMode'[\s\S]+diff\('pluginGrants'[\s\S]+t\('pluginShared'\)/)
  assert.match(editor, /if \(!input \|\| !review \|\| ui\.stale \|\| ui\.busy\) return[\s\S]+await save\(input\)/)
  assert.match(editor, /list\.mountsRevision !== fish\.mountsRevision\) return[\s\S]+button\(t\('pluginReload'\), refresh\)/)
  assert.doesNotMatch(editor, /setInterval|setTimeout|\.send\(|\.act\(/)
  for (const mode of policy.modes) assert.ok(copy[`${mode}Help`])
})

test('legacy history remains accessible during sleep and assigned exercises wait for the native fish', () => {
  for (const stage of ['assigned', 'testing']) {
    assert.deepEqual(policy.choices(stage), ['goal'])
    assert.equal(policy.needsReview({ lesson: { stage } }), false)
    assert.ok(copy[stage])
  }
  assert.match(source, /details\(t\('legacy'\)[\s\S]+disabled: sleeping && key === 'lesson'/)
  assert.match(source, /if \(fish\.sleeping\) return\s+const reply = await act\(policy\.message/)
  assert.match(copy.awaitWork[0], /fish_home/)
  assert.match(copy.familyTool[0], /fish_family.*fish_home/)
})

test('localized labels have matching interpolation keys and styles use only theme colors', () => {
  for (const [key, [zh, en]] of Object.entries(copy)) {
    assert.ok(zh && en, key)
    const placeholders = s => (s.match(/\{\w+\}/g) || []).sort()
    assert.deepEqual(placeholders(zh), placeholders(en), key)
  }
  for (const match of source.matchAll(/\bt\('([\w]+)'/g)) assert.ok(copy[match[1]], match[1])
  assert.match(source, /--dsw-alias-brand-primary/)
  assert.doesNotMatch(source, /#[a-f0-9]{3,8}\b|\brgba?\(/i)
})
