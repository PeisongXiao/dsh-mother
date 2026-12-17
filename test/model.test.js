// Opt-in smoke test against a KEYLESS OpenAI-compatible test server. Only
// the host broker gets network, never the individual nested fish workspaces.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { realpathSync, statfsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import test from 'node:test'

const entry = '/subject/test/model.test.js'
if (import.meta.filename !== entry) {
  test('real pi-ai route: two-person lesson, feedback and unseen exam after reopen', {
    skip: process.env.DSH_MOTHER_MODEL_TEST !== '1' && 'only for an explicitly approved, free test endpoint',
  }, t => {
    const { DSH_INSTALL_DIR, DSH_MOTHER_PROBE_URL, DSH_MOTHER_PROBE_MODEL } = process.env
    const sdk = realpathSync(resolve(DSH_INSTALL_DIR, '../..'))
    assert.equal(realpathSync(DSH_INSTALL_DIR), join(sdk, '@deepseek-ai/dsh'))
    const url = new URL(DSH_MOTHER_PROBE_URL)
    assert.ok(url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash)
    assert.match(DSH_MOTHER_PROBE_MODEL, /^[\w./-]{1,100}$/)
    const child = spawnSync('/usr/bin/bwrap', [
      '--unshare-all', '--share-net', '--new-session', '--die-with-parent', '--clearenv', '--cap-drop', 'ALL',
      '--ro-bind', '/usr/lib', '/usr/lib', '--symlink', 'usr/lib', '/lib', '--symlink', 'usr/lib', '/lib64',
      '--ro-bind', '/usr/bin/node', '/usr/bin/node', '--ro-bind', '/usr/bin/bwrap', '/usr/bin/bwrap',
      '--ro-bind', '/etc/resolv.conf', '/etc/resolv.conf', '--ro-bind', sdk, '/node_modules',
      '--ro-bind', resolve(import.meta.dirname, '../lib'), '/subject/lib', '--ro-bind', import.meta.filename, entry,
      '--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp', '--setenv', 'HOME', '/tmp', '--chdir', '/tmp', '--remount-ro', '/',
      '--', '/usr/bin/node', entry, url.href.replace(/\/$/, ''), DSH_MOTHER_PROBE_MODEL,
    ], { cwd: '/tmp', env: {}, encoding: 'utf8', timeout: 180_000 })
    assert.ifError(child.error)
    assert.equal(child.status, 0, child.stderr + child.stdout)
    assert.match(child.stdout, /exam passed/)
    t.diagnostic(child.stdout.trim())
  })
} else {
  assert.equal(statfsSync('/tmp').type, 0x01021994)
  const { Context } = await import('@deepseek-ai/cordis')
  const { LlmRuntime } = await import('@deepseek-ai/dsh-llm')
  const pi = await import('@deepseek-ai/dsh-llm-pi-ai')
  const { createFamily } = await import('../lib/family.js')
  const { familyStream } = await import('../lib/learning.js')
  const ctx = new Context()
  const [, , baseURL, model] = process.argv
  const scope = { provider: 'teaching-fixture', model, workspace: '/tmp', sessionId: 'A' }
  let now = Date.UTC(2026, 0, 1), family
  const usage = []
  const make = () => createFamily({ root: '/tmp/test', now: () => now, random: () => 0.1,
    async *stream(options) {
      assert.equal(options.sessionId, undefined)
      assert.equal(options.purpose, 'dsh-mother')
      assert.deepEqual(options.tools, [])
      for await (const chunk of familyStream(ctx.llm, options)) {
        if (chunk.type === 'usage') usage.push(chunk.usage)
        if (chunk.type === 'finish' && chunk.reason.kind !== 'stop') console.error('route:', chunk.reason.kind, chunk.reason.failure?.code, chunk.reason.failure?.message?.slice(0, 220))
        yield chunk
      }
    },
  })
  async function run(input) {
    const result = await family.request(scope, input)
    assert.ok(result.ok, `${input.action}: ${result.error}`)
    return result.view
  }
  try {
    assert.equal((await ctx.plugin(LlmRuntime)).state, 2)
    // pi-ai's OpenAI client requires a nonempty string even on a keyless
    // server. Provide an inert literal, never resolve host credentials.
    ctx.provide('credentials', { resolve: key => key === 'DEMO_ONLY' ? { value: 'not-a-real-key' } : undefined })
    assert.equal((await ctx.plugin(pi, { providers: { [scope.provider]: {
      baseURL, apiKeyEnv: 'DEMO_ONLY', api: 'openai-completions', models: [{ id: model, contextWindow: 32768 }],
      compat: { maxTokensField: 'max_tokens', supportsUsageInStreaming: true }, retryPolicy: { mode: 'normal', maxRetries: 0 },
    } } })).state, 2)
    family = make()
    await run({ action: 'enable', mode: 'fast', auto: false, timezone: 'UTC' })
    family.claim(scope, { id: 'synthetic-1', text: '学数学', now })
    now += 86400_000; await family.tick()
    const [{ id }] = (await run({ action: 'view' })).children
    const lesson = async (step, text) => {
      const { revision } = (await run({ action: 'view' })).children[0].lesson
      return (await run({ action: 'lesson', step, text, id, revision })).children[0].lesson
    }
    await lesson('goal', '找出一列数字中所有偶数并求和，用一句话写出加法。')
    await run({ action: 'settings', patch: { auto: true, rounds: 1 } })
    await family.tick()
    const [fish] = (await run({ action: 'view' })).children
    assert.equal(fish.lesson.stage, 'demo', fish.hint)
    assert.equal(fish.budget.rounds, 0)
    assert.equal(usage.length, 2)
    const spent = usage.reduce((total, u) => total + u.inputTokens + u.outputTokens + (u.cacheReadTokens || 0) + (u.cacheWriteTokens || 0), 0)
    assert.equal(fish.budget.tokens, 500_000 - spent)
    const practice = await lesson('practice', '请算 3、4、7、8 中的偶数之和。')
    assert.match(practice.answer, /12|十二/)
    await lesson('correct', '验算时只加偶数，偶数按出现次数计，别忘记重复的数。')
    await family.close(); scope.sessionId = 'B'; family = make()
    const exam = await lesson('exam', '新题：2、2、9、10、11 中，偶数之和是多少？')
    assert.match(exam.answer, /14|十四/)
    await lesson('pass', '按出现次数加和，每个偶数都计一次。')
    const [done] = (await run({ action: 'view' })).children
    assert.deepEqual(done.skills, [exam.goal]); assert.equal(done.budget.tokens, 500_000 - spent)
    console.log(`${model}: exam passed; ${usage.length} calls; automatic pair used ${spent} tokens; practice=${practice.answer.slice(0, 128)}; exam=${exam.answer.slice(0, 128)}`)
  } finally { await family?.close(); await ctx.fiber.dispose() }
}
