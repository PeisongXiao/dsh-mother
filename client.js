window.__ModuleLoader__.load({
  id: 'dsh-mother',
  factory(require) {
    const React = require('react')
    const { createElement: h, useState, useEffect, useLayoutEffect, useRef, useMemo, useSyncExternalStore } = React
    const NS = 'dsh-mother'
    const VERSION = 'v0.1.0-rc7'

    // The host is authoritative. These helpers only narrow its projection and build explicit requests.
    function clientPolicy() {
      const limits = { limit: 12, rounds: 100, tokens: 5_000_000 }
      const flags = ['contraception', 'firstBoost', 'auto', 'cycleTracker', 'childTracker', 'hints', 'immersive', 'chatPermissions']
      const steps = {
        empty: ['goal'], goal: ['demo'], demo: ['practice', 'demo'], practice: ['correct'],
        correct: ['exam', 'practice', 'demo'], exam: ['pass', 'retry'], passed: ['goal'],
        assigned: ['goal'], testing: ['goal'],
      }
      function visible(view) {
        const s = view?.settings || {}
        const active = Boolean(view?.available && view.enabled && !view.childRoom && !s.immersive)
        const hints = active && s.hints === true
        const cycle = active && s.cycleTracker ? view.cycle : null
        const children = active && Array.isArray(view.children) ? view.children : []
        return {
          active, hints, cycle, prenatal: cycle?.pregnant === true,
          tracker: active && s.childTracker === true, children,
          pending: hints && children.some(needsReview),
          dock: hints && typeof view.hint === 'string' ? view.hint.trim() : '',
        }
      }
      function needsReview(fish) {
        return !fish.sleeping && (fish.pending === true || ['practice', 'exam'].includes(fish.lesson?.stage))
      }
      function age(bornAt, now) {
        const hours = Math.max(0, Math.floor((now - bornAt) / 3_600_000))
        return { days: Math.floor(hours / 24), hours: hours % 24 }
      }
      function draftFor(view, zone) {
        const cfg = view.settings
        return {
          ...cfg, templates: cfg.templates.join('\n'), auto: Boolean(view.bound && cfg.auto),
          timezone: !view.bound && zone ? zone : cfg.timezone,
        }
      }
      function modelSettings(draft) {
        return {
          mode: draft.mode, auto: draft.auto, timezone: draft.timezone.trim(),
          provider: draft.provider.trim(), model: draft.model.trim(),
        }
      }
      function expected(view) {
        return { workspace: view.workspace, homeRevision: view.homeRevision, provider: view.route?.provider || '', model: view.route?.model || '' }
      }
      function enable(draft, view) {
        const input = { action: 'enable', ...modelSettings(draft), expected: expected(view) }
        // Collapsed fields are drafts, not consent to change the saved limits on resume.
        if (draft.auto) {
          input.rounds = Number(draft.rounds)
          input.tokens = Number(draft.tokens)
        }
        return input
      }
      function changedSinceReview(setup, initial, view) {
        if (!setup) return initial.settingsRevision !== view.settingsRevision
        return !initial.workspace || JSON.stringify(expected(initial)) !== JSON.stringify(expected(view))
      }
      function changes(previous, draft) {
        const values = modelSettings(draft)
        for (const key of flags) values[key] = draft[key]
        for (const key of Object.keys(limits)) values[key] = Number(draft[key])
        values.templates = draft.templates.split(/\r?\n/).map(s => s.trim()).filter(Boolean)
        const patch = Object.fromEntries(Object.entries(values).filter(([k, v]) => JSON.stringify(previous[k]) !== JSON.stringify(v)))
        // A provider and model are one selection, including when both providers list the same model ID.
        if ('provider' in patch || 'model' in patch) Object.assign(patch, { provider: values.provider, model: values.model })
        return patch
      }
      function route(draft, snapshot) {
        const { provider, model } = draft.provider ? draft : snapshot || {}
        return { provider: provider || '', model: model || '', captured: !draft.provider && !!provider && !!model }
      }
      function search(items, query, selected) {
        const normalize = text => text.normalize('NFKC').toLowerCase().trim()
        const needle = normalize(query), words = needle.split(/\s+/)
        const groups = [[], [], [], []]
        for (const item of items) {
          const id = normalize(item.id), name = normalize(item.name)
          if (!words.every(word => id.includes(word) || name.includes(word))) continue
          const rank = !needle ? (item.id === selected ? 0 : 3) : id === needle || name === needle ? 0
            : id.startsWith(needle) || name.startsWith(needle) ? 1 : item.id === selected ? 2 : 3
          groups[rank].push(item)
        }
        return groups.flat()
      }
      function move(key, index, length) {
        if (!length) return 0
        const delta = { ArrowDown: 1, ArrowUp: -1, PageDown: 5, PageUp: -5 }[key] || 0
        return Math.max(0, Math.min(length - 1, index + delta))
      }
      function inRange(key, value) {
        return Number.isSafeInteger(value) && value >= 1 && value <= limits[key]
      }
      function valid(values) {
        const { provider, model, timezone, templates } = values
        if (Boolean(provider) !== Boolean(model)) return 'routeError'
        if (![provider, model].every(name => /^[\p{L}\p{M}\p{N}_.:@/+~-]{0,128}$/u.test(name) && !/^(?:sk-|ghp_|github_pat_|xoxb-|https?:)/i.test(name))) return 'routeError'
        try { Intl.DateTimeFormat('en', { timeZone: timezone }) } catch { return 'zoneError' }
        const numeric = templates ? Object.keys(limits) : values.auto ? ['rounds', 'tokens'] : []
        if (numeric.some(key => !inRange(key, values[key]))) return 'rangeError'
        if (templates && (!templates.length || templates.length > 16 || templates.some(s => s.length > 80))) return 'templatesError'
        return ''
      }
      function message(id, channel, text) {
        if (channel !== 'group' && channel !== 'user') throw new TypeError('channel')
        return { action: 'chat', id, channel, text: text.trim() }
      }
      function roomTarget(fish) {
        const room = fish?.room
        return !fish?.sleeping && room?.ready === true && typeof room.workspaceId === 'string' && room.workspaceId.trim()
          ? room.workspaceId : null
      }
      function needsFence(sessionId, view) {
        return Boolean(typeof sessionId === 'string' && sessionId.trim() && view?.available === true && view.bound === true &&
          view.enabled === true && view.workspace && view.homeRevision && view.childRoom?.sleeping === false &&
          !view.childRoom.wrongPreset && view.childRoom.needsMemoryFence === true)
      }
      function childNotice(view) {
        if (!view?.available || !view.childRoom) return ''
        if (!view.enabled) return 'pausedRoom'
        if (view.childRoom.wrongPreset) return 'wrongPreset'
        if (view.childRoom.sleeping) return 'childSleeping'
        if (view.childRoom.needsMemoryFence === true) return 'memoryGate'
        return ''
      }
      function childGate(sessionId, { preset, view, stale, error }) {
        const notice = childNotice(view)
        const pending = needsFence(sessionId, view)
        const unknown = !view?.available || stale || error
        // Only the fish preset is blocked speculatively. A confirmed fish workspace
        // must also stay blocked when opened with an ordinary (wrong) preset.
        const blocked = Boolean(sessionId && (notice || (preset === 'family-fish' && unknown)))
        if (!blocked) return { blocked, waiting: false, message: '' }
        if (notice && notice !== 'memoryGate') return { blocked, waiting: false, message: notice }
        if (pending && !unknown) return { blocked, waiting: true, message: 'memoryGate' }
        return { blocked, waiting: false, message: !view && !stale && !error ? 'loading' : 'roomCheckFailed' }
      }
      function memoryStatus(sessionId, result) {
        const v = result?.value
        if (!sessionId || result?.ok !== true || v?.sessionId !== sessionId || !['off', 'auto', 'chat', 'work'].includes(v.mode) ||
            (v.recall !== null && typeof v.recall !== 'boolean') ||
            ![v.excluded, v.recallResolved, v.extractResolved].every(x => typeof x === 'boolean')) return 'invalid'
        // Prime resolves recall to false in off mode even if the stored override is true.
        return v.mode === 'off' && v.excluded && v.recall === false && !v.recallResolved && !v.extractResolved ? 'ready' : 'needed'
      }
      function pregnancy(cycle) {
        const rev = cycle?.pregnancyRevision
        return cycle?.pregnant === true && typeof rev === 'string' && rev.trim() ? rev : null
      }
      function storyInput(action, id, value, why = '', pregnancyRevision) {
        const text = value.trim(), reason = why.trim()
        const prenatal = action === 'prenatal'
        if (!text || text.includes('\0') || (id !== undefined && (typeof id !== 'string' || !id))) return null
        if (id === undefined && (typeof pregnancyRevision !== 'string' || !pregnancyRevision.trim())) return null
        if (prenatal) return !id && Array.from(text).length <= 500 ? { action, text, pregnancyRevision } : null
        if (!['nickname', 'suggest', 'rename'].includes(action) || (!id && action === 'rename') ||
            text.length > 32 || !/[^\p{Cf}\s]/u.test(text) || /[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(text) ||
            reason.length > 500 || reason.includes('\0')) return null
        return { action, ...(id ? { id } : { pregnancyRevision }), text, ...(reason && action !== 'nickname' ? { reason } : {}) }
      }
      // Private replies belong only to the open detail page in this generation.
      function record(action, id, view, reply) {
        const next = reply?.view
        if (!reply?.ok || !view?.homeRevision || next?.homeRevision !== view.homeRevision || next.workspace !== view.workspace) return null
        const before = visible(view), after = visible(next)
        if (id === undefined) {
          if (action !== 'story' || !pregnancy(before.cycle) || pregnancy(before.cycle) !== pregnancy(after.cycle)) return null
        } else if (![before, after].every(v => v.children.some(f => f.id === id))) return null
        if (action === 'story') {
          const s = reply.story
          return s && [s.names, s.candidates, s.notes].every(Array.isArray) ? s : null
        }
        const { mounts, mountsRevision } = reply
        return action === 'mounts' && validRevision(mountsRevision) && Array.isArray(mounts) &&
          after.children.find(f => f.id === id)?.mountsRevision === mountsRevision ? { mounts, mountsRevision } : null
      }
      const modes = ['off', 'independent', 'inherit', 'shared']
      const validRevision = rev => (typeof rev === 'string' && !!rev) || (Number.isSafeInteger(rev) && rev >= 0)
      function mount(fish, list, item, mode, grants) {
        const rev = list?.mountsRevision
        if (!fish?.id || !validRevision(rev) || fish.mountsRevision !== rev || !item?.id || !list.mounts?.includes(item) ||
            !Array.isArray(item.modes) || !Array.isArray(grants) || grants.length !== new Set(grants).size ||
            (grants.length && !item.modes.some(m => modes.includes(m) && m !== 'off')) ||
            ![mode, ...grants].every(m => modes.includes(m) && item.modes.includes(m))) return null
        if (mode === item.mode && grants.length === item.grants.length && grants.every(m => item.grants.includes(m))) return null
        return { action: 'mount', id: fish.id, plugin: item.id, mode, grants: modes.filter(m => grants.includes(m)), mountsRevision: rev }
      }
      function plugins(list, query, active) {
        const names = list.filter(p => !active || p.mode !== 'off' || p.grants.length)
          .map(p => ({ id: p.id, name: p.title || p.id, plugin: p }))
        return search(names, query).map(x => x.plugin)
      }
      function choices(stage) {
        const choices = steps[stage] || steps.empty
        return choices.includes('goal') ? choices : [...choices, 'goal']
      }
      function release({ id, token }, keep) {
        if (!id || !token || typeof keep !== 'boolean') throw new TypeError('confirmation')
        return { action: 'release', id, token, keep }
      }
      function failure(input, result) {
        const denied = [401, 403, 404].includes(result.status)
        const stale = denied || ['view', 'enable'].includes(input.action) || result.transport === true || result.stale === true
        return { busy: '', error: result.error, stale, ...(denied ? { view: null } : {}) }
      }
      function showNotice(notice, view, immersive) {
        if (notice !== 'chatOn' && notice !== 'chatOff') return !!notice && !immersive
        return !!view?.available && !!view.enabled && !view.childRoom && view.settings?.chatPermissions === (notice === 'chatOn')
      }
      return { visible, showNotice, needsReview, age, draftFor, expected, enable, changedSinceReview, changes, route, search, move, valid, inRange, limits,
        message, choices, release, failure, roomTarget, needsFence, childNotice, childGate, memoryStatus, pregnancy, storyInput, record, modes, mount, plugins }
    }
    const policy = clientPolicy()

    // Nothing from the inspector belongs in the settings patch or the public feed.
    function debugPolicy() {
      const clock = ['hour', 'day', 'next', 'window', 'guarantee', 'reveal', 'stage', 'due', 'rest']
      const events = ['chat', 'conceive', 'miss', 'tired', 'exhausted', 'loss', 'birth']
      const operations = {
        sandbox: ['refresh', 'step', 'save', 'load', 'reset', 'live'],
        live: ['refresh', 'plan', 'apply', 'cancel', 'sandbox', 'prepareReset', 'resetHome'],
      }
      const allowed = (d, step) => (clock.includes(step) || events.includes(step)) &&
        (d.target === 'sandbox' || step !== 'chat') && Array.isArray(d.allowed) && d.allowed.includes(step)
      function validReset(plan, now) {
        return !!plan && typeof plan.ticket === 'string' && !!plan.ticket && Number.isFinite(now) &&
          Number.isFinite(plan.until) && now < plan.until && typeof plan.path === 'string' && plan.path.startsWith('/') &&
          typeof plan.phrase === 'string' && /^RESET [1-9]\d{3}$/.test(plan.phrase)
      }
      function input(op, d, step, plan, now, phrase) {
        const base = { action: 'debug', op }
        if (op === 'open') return base
        if (typeof d?.token !== 'string' || !d.token) return null
        const { token, revision, target } = d
        if (op === 'close') return { ...base, token }
        if (!Object.hasOwn(operations, target) || !operations[target].includes(op) ||
            !Number.isSafeInteger(revision) || revision < 1 || (op === 'load' && !Number.isFinite(d.savedAt))) return null
        const request = { ...base, token, revision, target }
        if (op === 'resetHome') return validReset(plan, now) && phrase === plan.phrase
          ? { ...request, ticket: plan.ticket, phrase } : null
        if (!['step', 'plan', 'apply'].includes(op)) return request
        if (!allowed(d, step)) return null
        if (op !== 'apply') return { ...request, step }
        if (!plan || plan.step !== step || typeof plan.ticket !== 'string' || !plan.ticket ||
            !Number.isFinite(now) || !Number.isFinite(plan.until) || now >= plan.until ||
            !Number.isFinite(plan.afterAt) || typeof plan.delivery !== 'boolean') return null
        return { ...request, step, ticket: plan.ticket }
      }
      function matches(request, result, workspace, pendingTarget) {
        const { view, debug } = result
        const target = request.op === 'live' ? 'live' : ['open', 'sandbox'].includes(request.op) ? 'sandbox' : request.target
        // A switch may have succeeded even if its response was lost. Only a
        // refresh following that explicit choice can recover a changed target.
        const switched = request.op === 'refresh' && pendingTarget && pendingTarget === debug?.target
        try { Intl.DateTimeFormat('en', { timeZone: debug?.timezone }) } catch { return false }
        return Boolean(result.ok && workspace && view?.bound && view.available && view.workspace === workspace &&
          (debug?.target === target || switched) && (!request.token || request.token === debug.token) && input('refresh', debug) &&
          Array.isArray(debug.allowed) && Number.isFinite(debug.at) && Number.isFinite(debug.peak) && typeof debug.auto === 'boolean' &&
          typeof debug.timezone === 'string' && debug.timezone)
      }
      function duration(ms) {
        if (!Number.isFinite(ms)) return null
        const seconds = Math.max(0, Math.ceil(ms / 1000))
        return { days: Math.floor(seconds / 86400), hours: Math.floor(seconds / 3600) % 24,
          minutes: Math.floor(seconds / 60) % 60, seconds: seconds % 60 }
      }
      return { clock, events, allowed, input, matches, duration, validReset }
    }
    const inspector = debugPolicy()

    const copy = {
      title: ['肥鱼之家', 'Fish family'],
      toChat: ['返回会话', 'Back to chat'],
      noSession: ['请先打开一个本地会话，再从左侧进入「肥鱼之家」。', 'Open a local chat first, then select Fish family in the left sidebar.'],
      guide: ['查成长记录、进小鱼工作区、管理插件授权', 'Visit a fish workspace, read its story or manage plugins'],
      settings: ['家庭设置', 'Family settings'], refresh: ['刷新', 'Refresh'], back: ['返回', 'Back'], close: ['关闭', 'Close'],
      loading: ['正在读取…', 'Loading…'], working: ['正在处理…', 'Working…'], thinking: ['正在等回复…', 'Waiting for a reply…'],
      error: ['无法读取，请刷新重试。', 'Unable to load. Refresh to try again.'],
      stale: ['内容可能已过期，刷新后可继续。', 'This view may be outdated. Refresh to continue.'],
      uncertain: ['未确认结果，请先刷新核对，不要重复提交。', 'Result unknown. Refresh before resubmitting.'],
      unavailable: ['请在已绑定的妈妈工作区打开。', 'Open this in the workspace linked to Mom.'],
      welcome: ['给小鱼安个家', 'Make a home for the little fish'],
      intro: ['把当前工作区绑定给妈妈。和她照常聊天，就有机会迎来小鱼；出生后，每条小鱼都有自己的 DSH 工作区。', 'Link this workspace to Mom. Everyday conversations may bring a little fish into the family. Each fish gets its own DSH workspace at birth.'],
      familyGuide: ['胎教、起名、教本领，直接在主会话跟妈妈说。找小鱼聊天，从左栏打开它的工作区。', 'Talk to Mom in the main chat about notes, names and lessons. To chat with a fish, use its workspace in the left sidebar.'],
      familyTool: ['妈妈用 fish_family 照料家人，小鱼在自己的会话里用 fish_home 回家、交作业。', 'Mom uses fish_family to care for the family. A fish uses fish_home in its own sessions to check in and submit work.'],
      roomSafety: ['这些工作区共用 DSH 宿主，不是独立进程。宿主、其他全局插件和日志仍可能接触会话内容。', 'These workspaces share a DSH host, not isolated processes. The host, other global plugins and logs may still have access to chat content.'],
      childIdentity: ['{name}的工作区', 'Workspace · {name}'],
      roomBlocked: ['请先查看上方提示', 'See notice above'],
      childHelp: ['在这里直接聊天。家庭管理只在妈妈的工作区开放。', 'Chat here. Family controls are available only in Mom’s workspace.'],
      childSleeping: ['正在休眠。请在妈妈的工作区唤醒小鱼。', 'Sleeping. Wake this fish from Mom’s workspace.'],
      wrongPreset: ['在这条小鱼的工作区，用「小鱼 · 家庭」（family-fish）新建空白会话，或切换到该预设后刷新。', 'In this fish’s workspace, start a blank chat with “小鱼 · 家庭” (family-fish), or switch to that preset and refresh.'],
      pausedRoom: ['家庭暂停中。请回妈妈的工作区恢复。', 'The family is paused. Resume it from Mom’s workspace.'],
      memoryGate: ['先在会话输入框上方确认主记忆已停用。', 'Check the memory notice above the chat input before starting.'],
      roomCheckFailed: ['无法核实小鱼工作区或主记忆状态。请重新读取后再开始。', 'Could not verify the fish workspace or memory setting. Refresh before starting.'],
      memoryCheck: ['正在核对本会话的主记忆…', 'Checking main memory for this chat…'],
      memoryInfo: ['开始前请确认仅当前会话停用 Prime 主记忆。宿主仍保存会话，第三方插件可能留存，排除记录可能过期。不要放机密。', 'Confirm Prime Memory is off for this chat only. DSH saves chats, other plugins may retain them and exclusions can expire. Don’t share secrets.'],
      memoryConfirm: ['确认仅本次并开始', 'Confirm and start'],
      memoryDisable: ['本会话停用主记忆并开始', 'Disable memory and start'],
      memoryFailed: ['无法确认主记忆已停用。请先核对 Prime Memory 再开始。', 'Could not verify that main memory is off. Check Prime Memory before starting.'],
      memoryRetry: ['重新核对', 'Check again'],
      migrationBackup: ['查看迁移备份路径', 'Show migration backup path'],
      start: ['设置并开启', 'Set up and enable'], resume: ['恢复家庭', 'Resume family'], paused: ['家庭已暂停', 'Family paused'],
      bind: ['绑定当前工作区', 'Link this workspace'], bindHelp: ['只在这个工作区生效。开启后，新的日常对话会参与模拟。', 'Only this workspace is linked. New conversations here will participate in the simulation.'],
      cancel: ['取消', 'Cancel'], save: ['保存设置', 'Save settings'], saved: ['已保存', 'Saved'], enabled: ['已开启', 'Enabled'],
      mode: ['成长节奏', 'Pace'], normal: ['标准', 'Standard'], fast: ['极速', 'Fast'],
      normalHelp: ['周期约 24 小时，受孕后约 8～10 天出生。', 'A cycle takes about 24 hours; birth follows conception in 8–10 days.'],
      fastHelp: ['周期 1 小时，受孕后约 24 小时出生。', 'One-hour cycles; birth about 24 hours after conception.'],
      nextMode: ['切换不改变已有的预产时间。', 'Changing pace does not move an existing due date.'],
      auto: ['允许自主育儿', 'Allow autonomous care'],
      autoOff: ['打开开关可设置每日轮数和 Token 上限。确认后才允许妈妈和小鱼在后台交流。', 'Turn this on to set daily rounds and token limits. Background chats are allowed only after you confirm.'],
      quotaConfirm: ['点击「{button}」后，自主育儿和以上额度才会生效。', 'Autonomous care and these limits take effect only when you select “{button}”.'],
      cost: ['每条小鱼单独计算。妈妈和小鱼一问一答算 1 轮，双方的输入和输出都计入 Token。', 'Each fish has its own allowance. One exchange with Mom counts as one round. Tokens include input and output on both sides.'],
      billing: ['双方共用所选的宿主模型路由和计费账号，路由名不锁定账号。额度是预估保护，不是账单硬限。请选择支持 maxTokens 和完整用量回报的路由。', 'Both sides use the selected host route and billing account. A route name does not lock the account. This estimate is not a hard billing cap. Choose a route supporting maxTokens and complete usage reports.'],
      quotaHelp: ['任一项用尽或剩余额度不足一轮，该鱼就暂停自主育儿。手动聊天和出题不占额度，但仍可能收费。', 'Care pauses for that fish when either limit is reached or too little remains for a round. Manual chats and exercises may still incur charges outside these limits.'],
      route: ['家庭模型', 'Family model'],
      snapshot: ['快照取自开启或恢复时的会话模型，供旧版互动和自主育儿使用。新建 DSH 会话按会话本身的模型设置运行。', 'A snapshot on start or resume supplies legacy interactions and autonomous care. Native DSH chats use their own session models.'],
      changed: ['工作区或会话模型已变化，请重新核对。', 'Workspace or model changed. Please check again.'],
      rebind: ['重新核对', 'Review again'],
      settingsChanged: ['其他窗口已修改家庭设置，请核对后再保存。', 'Family settings changed elsewhere. Review them before saving.'],
      reloadSettings: ['放弃草稿，载入最新设置', 'Discard draft and load current settings'],
      workspace: ['当前工作区', 'Workspace'], captured: ['绑定快照', 'Snapshot'], custom: ['家庭专用', 'Custom'],
      resetRoute: ['恢复绑定快照', 'Use snapshot'], noModel: ['请先选择供应商和模型。', 'Choose a provider and model first.'],
      provider: ['供应商', 'Provider'], model: ['模型', 'Model'], timezone: ['家庭时区', 'Family time zone'],
      resetZone: ['家庭时区（每日零点重置额度）', 'Family time zone (limits reset at midnight)'],
      zoneChange: ['本期额度的重置时间不变，下期起按新时区计算。', 'The current reset time stays the same. The new time zone applies from the next period.'],
      routeError: ['请重新选择供应商和模型。', 'Select a provider and model again.'],
      chooseProvider: ['选择供应商', 'Choose a provider'], chooseModel: ['选择模型', 'Choose a model'],
      changeProvider: ['更换供应商', 'Change provider'], clearSearch: ['清空搜索', 'Clear search'],
      searchProvider: ['搜索供应商名称或 ID', 'Search providers by name or ID'], searchModel: ['搜索模型名称或 ID', 'Search models by name or ID'],
      searchHelp: ['↑ ↓ 移动 · Enter 选择 · Esc 取消', '↑ ↓ Move · Enter Select · Esc Cancel'],
      matches: ['{count} 项', '{count} results'], noMatches: ['没有匹配项，试试更短的关键词。', 'No matches. Try a shorter search.'],
      noProviders: ['暂无可选供应商，请先在 DSH 中配置。', 'No providers available. Configure one in DSH first.'],
      noModels: ['暂无可选模型。请检查 DSH 中的模型配置，或更换供应商。', 'No models listed. Check model settings in DSH or change providers.'],
      catalogError: ['列表加载失败，原选择未改变。', 'Could not load the list. Your selection has not changed.'],
      manualOnly: ['此供应商仅支持手动互动，自主育儿将暂停。', 'Manual interactions only. Autonomous care will pause with this provider.'],
      zoneError: ['请输入有效的时区，如 Asia/Shanghai。', 'Enter a valid time zone, e.g. Asia/Shanghai.'],
      templatesError: ['请保留 1～16 行，每行最多 80 个字符。', 'Use 1–16 lines, up to 80 characters each.'],
      rangeError: ['请按标出的范围填写整数。', 'Use whole numbers in the ranges shown.'],
      display: ['显示与提醒', 'Display and hints'], immersive: ['沉浸模式', 'Immersive mode'],
      immersiveHelp: ['隐藏所有追踪卡、红点和轻提示，仅保留设置入口。不会暂停自主育儿。', 'Hide trackers, dots and hints. Only settings remain. This does not pause autonomous care.'],
      hints: ['轻提示与红点', 'Hints and dots'], cycleTracker: ['妈妈周期追踪', 'Cycle tracker'], childTracker: ['小鱼成长追踪', 'Growth tracker'],
      prenatalTracker: ['胎教留言入口也在周期卡中。', 'Prenatal notes are available on the cycle card.'],
      contraception: ['避孕', 'Prevent conception'], firstBoost: ['首胎加成', 'First-birth boost'],
      familyHelp: ['达到上限后自动避孕。避孕期间周期照常推进，暂停首胎加成与保底计时。', 'The family limit turns prevention on. Cycles continue, but the first-birth boost and guarantee timer pause.'],
      templates: ['性格模板', 'Personality templates'], templateHelp: ['每行一种，1～16 行，每行最多 80 个字符。', 'One per line, 1–16 lines, up to 80 characters each.'],
      limit: ['小鱼上限', 'Family limit'], rounds: ['每日互动轮数上限', 'Daily round limit'], tokens: ['每日 Token 上限', 'Daily token limit'],
      pause: ['暂停整个家庭', 'Pause the family'], pauseHelp: ['暂停后台活动，不冻结周期和孕期。恢复时补办到期出生，不补做自主育儿。', 'Background activity stops but time and pregnancy continue. Due births are processed on resume; missed care is not replayed.'],
      mother: ['肥鱼妈妈', 'Mom'], fertile: ['易孕', 'Fertile'], hormones: ['激素水平', 'Hormone levels'],
      cycleProgress: ['进度', 'Progress'], next: ['下一阶段', 'Next stage'], due: ['预产时间', 'Due'],
      prenatal: ['胎教留言', 'Prenatal note'], prenatalHelp: ['写给小鱼，不含私密信息。每次最多 500 字，累计 1024 字。', 'No secrets. Up to 500 characters per note, 1,024 in total.'],
      addNote: ['送出留言', 'Send note'], children: ['小鱼', 'Little fish'],
      story: ['胎教与名字', 'Notes and names'], prenatalStory: ['这次孕期', 'This pregnancy'], storyNotes: ['胎教全文', 'Prenatal notes'],
      storyNames: ['正式名字与改名记录', 'Official name history'], storyCandidates: ['候选名', 'Name suggestions'],
      storyEmpty: ['暂无记录', 'No entries yet'], storyTime: ['旧记录 · 时间不详', 'Legacy entry · time unknown'],
      authorOwner: ['主人', 'Owner'], authorMother: ['妈妈', 'Mom'], authorDelegated: ['妈妈代办', 'Delegated via Mom'], authorLegacy: ['旧版记录', 'Legacy entry'],
      nickname: ['乳名', 'Nickname'], saveNickname: ['保存乳名', 'Save nickname'], suggest: ['提名', 'Suggest a name'], setName: ['正式命名', 'Give official name'],
      storyEdit: ['为小鱼取名', 'Name this fish'], beforeBirth: ['出生后才能正式命名。', 'Choose an official name after birth.'],
      nameReason: ['名字背后的故事（可选）', 'Story behind the name (optional)'], chooseName: ['用这个名字', 'Use this name'],
      storyReload: ['记录可能有变，请重新读取后核对。', 'Records may have changed. Reload and review them first.'],
      roomReady: ['工作区就绪', 'Workspace ready'], roomMissing: ['工作区未就绪', 'Workspace unavailable'],
      roomOpen: ['在此工作区新建会话', 'New chat in this workspace'], roomReuse: ['上方按钮使用小鱼预设，DSH 可能复用空白会话。', 'The button above uses the fish preset. DSH may reuse an empty chat.'],
      roomLocate: ['也可在左栏按工作区分组，找到「{title}」并打开已有会话，或点 ＋ 选择「小鱼 · 家庭」预设。', 'In the left sidebar, group by workspace and find “{title}”. Open an existing chat or select + and choose the family-fish preset.'],
      roomFailed: ['无法打开，请刷新状态或从左栏进入。', 'Could not open the workspace. Refresh or use the left sidebar.'],
      roomDetails: ['工作区位置与安全', 'Workspace location and safety'],
      mounts: ['插件与授权', 'Plugins and permissions'], pluginFilter: ['筛选已安装的插件或 ID', 'Filter installed plugins by name or ID'],
      chatPermissions: ['允许妈妈通过对话管理小鱼插件权限', 'Let Mom manage fish plugin permissions in chat'],
      chatScope: ['适用于全家。保存后，你可以在妈妈工作区直接指定小鱼和插件，让妈妈切换模式、增加或撤销预授权。仅限已适配的插件。', 'Applies to the whole family. After saving, name a fish and a supported plugin in Mom’s workspace to change its mode or add or revoke grants.'],
      chatRisk: ['开启不会自动授权。妈妈按你当轮的意思办理，模型可能理解错；共享模式可能开放家庭数据或使用付费额度。', 'Turning this on grants no plugin access by itself. Mom acts on your request, which the model may misinterpret. Sharing may expose family data or use paid quotas.'],
      chatOffHelp: ['关闭后保留当前模式和预授权，妈妈只能切换到已授权的模式。要彻底停用某个插件，请在该鱼的「插件与授权」中关闭它并清空预授权。', 'Turning this off keeps current modes and grants. Mom can switch only to pre-approved modes. To disable a plugin completely, set it to Off and clear its grants under that fish’s Plugins and permissions.'],
      chatOn: ['对话管理已开启', 'Chat management is on'], chatOff: ['对话管理已关闭', 'Chat management is off'],
      chatSaveOn: ['保存并开启对话管理', 'Save and enable chat management'], chatSaveOff: ['保存并关闭对话管理', 'Save and disable chat management'],
      chatResume: ['恢复后，妈妈仍可按你的要求管理小鱼插件权限。可在家庭设置中关闭。', 'Chat management of fish plugin permissions will resume. You can turn it off in Family settings.'],
      chatWhere: ['在「家庭设置」中开启后，可直接告诉妈妈要改哪条小鱼的哪些权限。', 'Enable chat management in Family settings to tell Mom which permissions to change for this fish.'],
      chatExample: ['试试说：「给{name}开独立便签。」', 'Try “Enable independent notes for {name}.”'],
      pluginNone: ['暂无已安装的插件。', 'No installed plugins.'], pluginActive: ['只看已启用或已授权', 'Only enabled or delegated'],
      pluginModes: ['为这条小鱼选择模式', 'Mode for this fish'], pluginAccess: ['妈妈可自行切换到', 'Mom may switch to on her own'],
      pluginHint: ['勾选是预授权，妈妈以后无需你再委托就能切换到这些模式。不会立即切换，也不影响其他小鱼。', 'These grants let Mom switch this fish to selected modes later without a new request. They do not change the current mode or other fish.'],
      pluginTools: ['可用工具', 'Tools'], pluginNoGrant: ['未授权', 'No grants'], pluginSave: ['核对变更…', 'Review changes…'], pluginConfirm: ['确认变更', 'Confirm changes'],
      pluginMode: ['当前模式', 'Current mode'], pluginGrants: ['给妈妈的授权', 'Grants to Mom'], pluginNoChange: ['当前模式与授权未变。', 'No changes to mode or grants.'],
      pluginShared: ['共享可能开放同一份家庭数据、宿主服务或付费额度。授权妈妈共享，也意味着她以后可以自行开启共享。', 'Sharing may expose common family data, host services or paid quotas. Granting it lets Mom enable sharing later.'],
      pluginUnavailable: ['这个插件目前只能关闭，不能授权妈妈。', 'This plugin is currently off-only. No modes can be delegated.'],
      pluginStale: ['插件或授权可能有变。请重新读取并核对后再修改。', 'Plugins or permissions may have changed. Reload and review before editing.'],
      pluginReload: ['重新读取插件', 'Reload plugins'], pluginOff: ['关闭', 'Off'], pluginIndependent: ['独立', 'Independent'], pluginInherit: ['继承', 'Inherit'], pluginSharedMode: ['共享', 'Shared'],
      offHelp: ['关闭工具，保留小鱼的私有数据。', 'Disable tools and keep the fish’s private data.'],
      independentHelp: ['小鱼单独使用自己的配置与数据。', 'Use the fish’s own settings and data.'],
      inheritHelp: ['只继承适配器允许的非敏感设置，数据独立。', 'Inherit only non-sensitive settings allowed by the adapter. Data stays separate.'],
      sharedHelp: ['使用共享服务或家庭公共数据。', 'Use a shared service or common family data.'],
      waiting: ['还没有小鱼。和妈妈照常聊天就好。', 'No little fish yet. Keep chatting with Mom as usual.'],
      born: ['出生于', 'Born'], interest: ['兴趣', 'Interests'], skill: ['已学会', 'Skills'], growth: ['成长记录', 'Milestones'],
      habits: ['养成的习惯', 'Learned habits'],
      age: ['{days} 天 {hours} 小时', '{days}d {hours}h'], newborn: ['刚出生', 'Newborn'], pending: ['作业待批', 'Review due'],
      sleeping: ['休眠中', 'Sleeping'], sleep: ['休眠', 'Sleep'], wake: ['唤醒', 'Wake'], awake: ['已唤醒', 'Awake'],
      sleepHelp: ['唤醒后才能聊天和学习。', 'Wake this fish to chat or learn.'],
      budget: ['今天剩余', 'Remaining today'], allowance: ['{rounds} 轮 · {tokens} tokens', '{rounds} rounds · {tokens} tokens'],
      reset: ['重置', 'Resets'], stopped: ['自主育儿已暂停', 'Autonomous care paused'],
      legacy: ['旧版聊天与课堂', 'Legacy chats and lessons'], user: ['旧版私聊', 'Legacy private chat'], group: ['家庭群聊', 'Family chat'], lesson: ['课堂', 'Lessons'], manage: ['管理小鱼', 'Manage fish'],
      legacyHelp: ['这里保留旧版聊天与模型通道，不与 DSH 会话互通历史。找妈妈本人，请回主会话。', 'Legacy chat history and model calls are separate from native DSH chats. To talk to Mom, return to the main chat.'],
      name: ['名字', 'Name'], rename: ['改名', 'Rename'], releasePlan: ['永久销毁…', 'Permanently delete…'],
      release: ['确认永久销毁', 'Delete permanently'], irreversible: ['此操作无法撤销。', 'This cannot be undone.'],
      keep: ['保留一份可下载的纪念', 'Keep a downloadable memento'], released: ['已永久销毁', 'Permanently deleted'],
      deleting: ['已确认销毁，正等待清理', 'Deletion confirmed. Cleanup is pending.'],
      unregister: ['将注销对应的小鱼工作区，但不会删除 DSH 自己的会话和日志。', 'The affected fish workspaces will be unregistered. DSH keeps its own chats and logs.'],
      preserved: ['已销毁家庭档案。工作区中新增或修改过的文件已保留。', 'Family record deleted. New or modified workspace files were kept.'],
      beforeRelease: ['请先下载并确认文件已保存，再永久销毁。', 'Download and verify the file before deleting permanently.'],
      keepsake: ['下载纪念（JSON）', 'Download memento (JSON)'], downloadHelp: ['离开前请保存到本地。', 'Save a local copy before leaving.'],
      recheck: ['请关闭并重新确认目标。', 'Close this prompt and confirm the target again.'],
      privateHelp: ['此记录不会作为家庭群聊分享。', 'These messages are not shared as family chat.'],
      historyHelp: ['发给所选模型，保留最近 24 条。', 'Sent to your chosen model. The last 24 messages are kept.'],
      groupHelp: ['你、妈妈和这条小鱼共享这里的消息。妈妈可在主会话中参与。', 'You, Mom and this fish share this thread. Mom can join in from the main chat.'],
      me: ['你', 'You'], empty: ['还没有消息。', 'No messages yet.'], message: ['写一条消息…', 'Write a message…'],
      send: ['发送', 'Send'], askChild: ['请旧版小鱼答', 'Ask legacy fish'], helpMessage: ['求助', 'Help request'], workMessage: ['作品', 'Showcase'],
      learning: ['定目标 → 示范 → 练习 → 纠错 → 换题验收', 'Goal → Demo → Practice → Feedback → New test'],
      lessonHelp: ['在这里出题会调用旧版家庭模型。也可以直接让妈妈在主会话里布置作业。', 'Exercises here use the legacy family model. You can also ask Mom in the main chat to assign work.'],
      assigned: ['练习待交', 'Exercise assigned'], testing: ['验收待交', 'Test assigned'],
      awaitWork: ['等小鱼在自己的会话里用 fish_home 交作业，再刷新批改。', 'Wait for the fish to submit via fish_home in its own chat, then refresh to review.'],
      goal: ['定目标', 'Set goal'], demo: ['示范', 'Demonstrate'], practice: ['出练习题', 'Give exercise'], correct: ['纠错', 'Give feedback'], exam: ['换题验收', 'Give new test'],
      pass: ['验收通过', 'Pass'], retry: ['驳回重练', 'Try again'], passed: ['已通过', 'Passed'],
      question: ['题目', 'Question'], answer: ['小鱼的回答', 'Answer'], current: ['当前目标', 'Current goal'],
      newGoal: ['新目标将替换当前课程。', 'A new goal replaces the current lesson.'],
      newerLesson: ['课程已变化。请核对新题，旧草稿不会自动提交。', 'The lesson changed. Review the new assignment before continuing.'],
      reviewLesson: ['放弃旧草稿，使用新课程', 'Discard old drafts and use the latest lesson'],
      goalHelp: ['例如：把复杂的问题拆成三步', 'Example: break a complex problem into three steps'],
      demoHelp: ['完整示范一次做法。', 'Show how to do it with a worked example.'],
      practiceHelp: ['换一道和示范不同的题，让小鱼独立完成。', 'Give a different exercise for the fish to solve independently.'],
      correctHelp: ['指出做得好的地方和还需改进的地方。', 'Explain what worked and what to improve.'],
      examHelp: ['给一道没做过的新题，不要附答案。', 'Give an unseen question without the answer.'],
      passHelp: ['可选：写下值得记住的方法。', 'Optional: note a method worth remembering.'],
      retryHelp: ['可选：告诉小鱼再练什么。', 'Optional: say what to practise again.'],
      debugMode: ['调试模式', 'Debug mode'], debugOff: ['默认关闭', 'Off by default'],
      debugPaused: ['家庭已暂停。仍可测试沙盒或备份并重置，不能推进正式周期。', 'While paused you can test the sandbox or archive and reset. The live cycle cannot be advanced.'],
      debugResetRoute: ['要重置整个插件，请切换到正式档。', 'Switch to the live family to archive and reset the entire plugin.'],
      resetTitle: ['备份并重置整个插件', 'Back up and reset the entire plugin'],
      resetScope: ['这不是重置沙盒。把正式家庭、全部小鱼及私聊、课程、设置和沙盒存档一起移入备份，解除工作区绑定，关闭自主育儿。', 'This is not a sandbox reset. Move the live family, all fish, private chats, lessons, settings and saved sandbox into a backup, unbind the workspace and turn off autonomous care.'],
      resetHelp: ['将注销小鱼工作区，不删除 DSH 自己的会话和日志。未保存的修改会丢失。保留旧备份和模型账号。备份失败则不重置。', 'Unregister fish workspaces. DSH keeps its own chats and logs. Unsaved changes will be lost. Older backups and model accounts stay intact. If the move fails, nothing is reset.'],
      resetPrompt: ['请输入 {phrase} 确认', 'Type {phrase} to confirm'], resetConfirm: ['确认备份并重置', 'Confirm backup and reset'],
      resetDone: ['已备份，插件已恢复到未绑定状态。', 'Backup created. The plugin is unbound.'],
      resetUnsynced: ['已移入备份并重置，但磁盘同步未确认。请核对目录，不要重复操作。', 'Moved and reset, but disk sync was not confirmed. Check the directory; do not repeat the reset.'],
      resetBusy: ['家庭正在处理任务，请在完成后重新确认重置', 'The family is busy. Review the reset again when it finishes.'],
      resetFailed: ['无法安全备份，未重置。请检查备份目录、权限和磁盘空间。', 'Could not back up safely. No reset was performed. Check the directory, permissions and free space.'],
      resetUncertain: ['未收到重置回执。请刷新并查看最近备份路径，不要重复提交。', 'No reset receipt received. Refresh and check the latest backup path. Do not resubmit.'],
      resetExpected: ['本次预定路径（不代表已创建）', 'Planned path for this reset (creation not confirmed)'],
      backupPath: ['宿主上的备份目录', 'Backup directory on the host'], backupPrivate: ['含私聊等私人数据，请勿公开分享。', 'Contains private chats and other personal data. Do not share publicly.'],
      backupLatest: ['查看最近备份路径', 'Show latest backup path'], backupEmpty: ['未找到可用备份。', 'No accessible backup found.'],
      copyPath: ['复制路径', 'Copy path'], copiedPath: ['已复制', 'Copied'], selectPath: ['请手动选中并复制路径。', 'Select and copy the path manually.'],
      debugHelp: ['进入后会揭示隐孕和未察觉的流产。默认在独立沙盒里复制当前周期，不采用未保存的设置。', 'Opening reveals unrecognized pregnancies and losses. Start in an isolated copy of the current cycle, without unsaved settings.'],
      debugEnter: ['进入调试沙盒', 'Open debug sandbox'], debugExit: ['退出调试', 'Exit debug mode'],
      sandbox: ['独立沙盒', 'Sandbox'], live: ['正式档', 'Live family'],
      sandboxHelp: ['沙盒时间只在手动操作时推进。仅模拟小鱼数量，不创建真实小鱼，不发消息，不消耗育儿额度。', 'Time advances only on manual actions. The sandbox simulates the fish count without creating real fish, sending messages or using care quotas.'],
      sandboxRunning: ['正式家庭仍按原设置运行。', 'The live family continues with its saved settings.'],
      sandboxPaused: ['正式家庭已暂停，沙盒操作不会恢复育儿。', 'The live family is paused. Sandbox actions will not resume care.'],
      debugIdle: ['退出或闲置 30 分钟后，未存档的沙盒会失效。', 'Unsaved sandbox changes expire on exit or after 30 minutes of inactivity.'],
      debugExpired: ['调试已失效。请重新进入沙盒。', 'Debug session expired. Open a new sandbox.'],
      debugReopen: ['重新进入沙盒（放弃未存档内容）', 'Reopen sandbox (discard unsaved changes)'],
      debugFailure: ['请刷新核对结果。若已失效，请重新进入沙盒。', 'Refresh to verify the result. If the session expired, reopen the sandbox.'],
      debugChanged: ['调试状态已变化，请刷新后重新核对', 'Debug state changed. Refresh and check again.'],
      debugEnded: ['调试已结束或已超时，请退出后重新打开', 'Debug session ended or expired. Open a new sandbox.'],
      debugInvalid: ['确认已失效，请重新核对操作和目标', 'Confirmation is no longer valid. Review the action and target again.'],
      debugNewSave: ['其他窗口已更新沙盒存档，请先刷新', 'Another window updated the checkpoint. Refresh first.'],
      debugPending: ['周期已保存，生产待重试。请检查隔离环境，勿重复提交。', 'The cycle was saved, but delivery is pending. Check isolation and do not resubmit.'],
      debugDelivered: ['已完成生产，调试窗口已变化。请刷新核对，勿重复提交。', 'Delivery completed, but the debug session changed. Refresh to check; do not resubmit.'],
      debugDone: ['已执行：{name}', 'Completed: {name}'], debugUpdated: ['状态已刷新', 'State refreshed'],
      debugToLive: ['切换到正式档', 'Inspect live family'], debugToSandbox: ['返回原沙盒', 'Return to sandbox'],
      debugLiveIntro: ['切换后先只读查看正式档，不会带入沙盒进度。之后每一步都要单独确认，写入后不可撤销。', 'Switch to inspect the live family without copying sandbox changes. Each live change requires separate confirmation and cannot be undone.'],
      debugLiveHelp: ['正在查看正式档。每一步确认后永久生效，退出或重启也不会撤销。快进只影响周期，不改变额度时钟或已出生小鱼的年龄。', 'Inspecting the live family. Each confirmed change survives exit and restart. Advancing the cycle does not advance quotas or the age of existing fish.'],
      debugClock: ['周期时间', 'Cycle time'], debugState: ['当前状态', 'Status'], debugPhase: ['阶段', 'Phase'],
      debugFatigue: ['实际疲劳', 'Actual fatigue'], debugOn: ['开', 'On'], debugDisabled: ['关', 'Off'],
      debugNoticed: ['察觉时间', 'Recognition'], debugRestEnd: ['休养结束', 'Recovery ends'],
      debugStatus_idle: ['未孕', 'Not pregnant'], debugStatus_hidden: ['隐孕', 'Unrecognized pregnancy'],
      debugStatus_pregnant: ['已察觉怀孕', 'Recognized pregnancy'], debugStatus_due: ['待产', 'Due'],
      debugStatus_recovery: ['产后恢复', 'Postpartum recovery'], debugStatus_loss: ['流产后休养', 'Recovering after loss'],
      debugStatus_hiddenLoss: ['未察觉流产，休养中', 'Recovering after an unrecognized loss'],
      debugMenstrual: ['月经期', 'Menstrual'], debugFollicular: ['卵泡期', 'Follicular'], debugOvulation: ['排卵期', 'Ovulation'],
      debugLuteal: ['黄体期', 'Luteal'], debugEarly: ['孕早期', 'Early pregnancy'], debugMiddle: ['孕中期', 'Mid-pregnancy'],
      debugLate: ['孕晚期', 'Late pregnancy'], debugStable: ['平稳', 'Steady'], debugTired: ['疲劳', 'Tired'], debugExhausted: ['过劳', 'Exhausted'],
      debugTiming: ['推进周期', 'Advance cycle'], debugEvents: ['模拟事件', 'Simulate events'],
      debugGuaranteed: ['到达保底后仍需本人有效聊天。避孕期间保底计时冻结。', 'The guarantee still requires an eligible chat from you. Prevention freezes the timer.'],
      debugRiskNote: ['模拟孕期过劳可能导致流产。', 'Simulating overwork during pregnancy may cause a loss.'],
      debugStep_hour: ['+1 小时', '+1 hour'], debugStep_day: ['+24 小时', '+24 hours'],
      debugStep_next: ['下一生理阶段', 'Next cycle phase'], debugStep_window: ['下个易孕窗', 'Next fertile window'],
      debugStep_guarantee: ['推进到保底', 'Reach guarantee'], debugStep_reveal: ['推进到察觉', 'Reach recognition'],
      debugStep_stage: ['下一孕期阶段', 'Next pregnancy stage'], debugStep_due: ['推进到预产', 'Reach due date'],
      debugStep_rest: ['结束休养', 'End recovery'], debugStep_chat: ['模拟一次本人有效聊天', 'Simulate one eligible chat'],
      debugStep_conceive: ['强制受孕', 'Force conception'], debugStep_miss: ['强制未中', 'Force miss'],
      debugStep_tired: ['疲劳 15 分钟', '15 min · tired'], debugStep_exhausted: ['过劳 40 分钟', '40 min · overwork'],
      debugStep_loss: ['强制流产', 'Force pregnancy loss'], debugStep_birth: ['立即正常生产', 'Deliver normally now'],
      debugChecks: ['判定明细', 'Decision details'], debugChance: ['当前受孕概率', 'Conception chance now'],
      debugMisses: ['未中的有效窗', 'Missed eligible windows'], debugWait: ['距保底', 'Until guarantee'],
      debugDuration: ['{days} 天 {hours} 时 {minutes} 分 {seconds} 秒', '{days}d {hours}h {minutes}m {seconds}s'],
      debugLast: ['最近受孕判定', 'Last conception check'], debugNone: ['暂无判定', 'No check yet'],
      debugSuccess: ['受孕', 'Conceived'], debugMiss: ['未中', 'Missed'], debugForced: ['强制', 'Forced'],
      debugGuaranteedDraw: ['保底', 'Guaranteed'], debugNoRoll: ['未抽取', 'Not drawn'],
      debugLastChance: ['当时概率', 'Chance then'], debugRoll: ['随机值（0–1）', 'Draw (0–1)'],
      debugPeak: ['今日最长单轮', 'Longest turn today'], debugMinutes: ['{minutes} 分钟', '{minutes} min'],
      debugRisk: ['今日过劳流产概率', 'Loss risk from overwork today'], debugRiskRoll: ['今日过劳随机值（0–1）', 'Overwork draw today (0–1)'],
      debugSlot: ['沙盒存档点', 'Sandbox checkpoint'], debugEmpty: ['尚未存档', 'No checkpoint'],
      debugSlotHelp: ['全家共享一个持久存档点，保存会覆盖旧档。读档或重置会替换当前沙盒，不影响正式档。', 'The family shares one persistent checkpoint. Saving replaces it. Loading or resetting replaces only this sandbox, never the live family.'],
      debugResetHelp: ['重置沙盒按正式档当前保存的节奏开启新周期，清空模拟小鱼并关闭避孕。保留沙盒存档点。', 'Reset starts a new cycle at the pace currently saved in the live family. It clears simulated fish and turns off prevention, keeping the sandbox checkpoint.'],
      debugSavedAt: ['存档时间（现实）', 'Saved (real time)'], debugSave: ['保存沙盒', 'Save sandbox'],
      debugOverwrite: ['覆盖存档点', 'Overwrite checkpoint'], debugLoad: ['读取存档', 'Load checkpoint'], debugReset: ['重置沙盒', 'Reset sandbox'],
      debugConfirm: ['确认修改正式档', 'Confirm live change'], debugAction: ['操作', 'Action'],
      debugAfter: ['预计推进到', 'Expected cycle time after change'], debugUntil: ['确认截止（现实）', 'Confirm by (real time)'],
      debugDelivery: ['这一步预计会生产，创建真实小鱼。', 'This step is expected to deliver a real fish.'],
      debugPossible: ['当前预计不会生产。若操作时已到预产时间，可能生产并创建真实小鱼。', 'No delivery is expected now. Reaching the due date may deliver a real fish.'],
      debugAuto: ['沿用正式档已保存的自主育儿设置（当前：{state}）。开启时，真实小鱼可能触发模型调用并产生费用。', 'Saved autonomous care settings apply (currently: {state}). When enabled, real fish may trigger model calls and incur costs.'],
      debugApply: ['确认执行：{name}', 'Confirm: {name}'], debugTicketExpired: ['确认已过期，请刷新后重新选择操作。', 'Confirmation expired. Refresh and select the action again.'],
    }

    const css = `
.dsh-mother,.dsh-mother-dialog{--m-bg:var(--dsw-alias-bg-layer-1);--m-fg:var(--dsw-alias-label-primary);--m-mute:var(--dsw-alias-label-secondary);--m-border:var(--dsw-alias-border-l1);--m-brand:var(--dsw-alias-brand-primary);--m-error:var(--dsw-alias-state-error-primary);--m-soft:color-mix(in srgb,var(--m-brand) 10%,transparent);color:var(--m-fg);font:inherit;font-size:13px;line-height:1.5;overflow-wrap:anywhere;box-sizing:border-box}
.dsh-mother{height:100%;min-height:0;display:flex;flex-direction:column;isolation:isolate;container-type:inline-size}
.dsh-mother *{box-sizing:border-box;min-width:0}
.dsh-mother .dm-body{overflow:auto;flex:1;min-height:0;padding:12px;overscroll-behavior:contain}
.dsh-mother .dm-head{display:flex;align-items:center;flex-wrap:wrap;gap:6px;padding:8px 12px;border-bottom:1px solid var(--m-border)}
.dsh-mother .dm-head strong{flex:1;min-width:4em}
.dsh-mother.dm-page{width:100%;padding-top:var(--dsh-frame-top-clearance,0px)}
.dsh-mother.dm-page .dm-head{padding-inline-start:max(12px,var(--dsh-frame-leading-clearance,0px));min-height:50px}
.dsh-mother.dm-page .dm-body{padding:clamp(12px,3cqi,32px)}
.dsh-mother.dm-page .dm-body>fieldset,.dsh-mother.dm-page .dm-body>.dm-card{max-width:760px;margin-inline:auto}
.dsh-mother.dm-page .dm-head strong{font-size:16px}
.dsh-mother .dm-version{display:block;font-size:11px;font-weight:400;line-height:1.3;color:var(--m-mute)}
.dsh-mother.dm-view{height:auto;width:min(100%,var(--dsh-chat-content-width,760px));margin-inline:auto;padding-block:6px 16px}
.dsh-mother.dm-view .dm-body{overflow:visible;flex:none}.dsh-mother.dm-view .dm-save{bottom:var(--dsh-composer-height,152px)}
.dsh-mother.dm-view>.dm-alert,.dsh-mother.dm-view>.dm-busy{position:sticky;top:0;z-index:1;background:var(--dsw-alias-bg-overlay)}
.dsh-mother :is(h2,h3,p,fieldset,ul){margin:0;padding:0;border:0}
.dsh-mother h2{font-size:16px;font-weight:600}.dsh-mother h3{font-size:14px;font-weight:600}
.dsh-mother fieldset{min-inline-size:0}.dsh-mother .dm-stack{display:flex;flex-direction:column;gap:10px}
.dsh-mother .dm-row{display:flex;align-items:center;gap:6px;flex-wrap:wrap}.dsh-mother .dm-split{justify-content:space-between}
.dsh-mother .dm-grow{flex:1 1 7em}.dsh-mother .dm-end{justify-content:flex-end}
.dsh-mother .dm-card{padding:12px;border-radius:12px;background:var(--m-bg);border:1px solid var(--m-border)}
.dsh-mother .dm-wash{background:linear-gradient(145deg,var(--m-soft),transparent 75%),var(--m-bg)}
.dsh-mother .dm-muted{font-size:12px;color:var(--m-mute)}.dsh-mother .dm-copy{white-space:pre-wrap;user-select:text}
.dsh-mother .dm-tag{font-size:12px;color:var(--m-fg);background:var(--m-soft);border-radius:8px;padding:2px 7px}
.dsh-mother .dm-icon{display:inline-flex;flex-shrink:0;color:var(--m-brand)}
.dsh-mother .dm-avatar{display:inline-grid;place-items:center;vertical-align:middle;margin-right:7px;border-radius:50%;width:32px;height:32px;background:color-mix(in srgb,currentColor 12%,transparent)}
.dsh-mother .dm-ring{flex-shrink:0;color:var(--m-brand)}.dsh-mother .dm-ring text{font-size:12px;font-weight:600;fill:var(--m-fg)}
.dsh-mother .dm-feedback{margin:8px 12px 0;padding:8px 10px;border-radius:8px;max-height:30vh;overflow:auto;background:var(--m-soft)}
.dsh-mother .dm-error{color:var(--m-error)}.dsh-mother .dm-alert{background:color-mix(in srgb,var(--m-error) 8%,transparent)}
.dsh-mother .dm-busy{padding:4px 12px}.dsh-mother progress{accent-color:var(--m-brand);height:6px;width:100%;display:block;margin:0}
.dsh-mother .dm-meter{display:grid;gap:8px;align-items:center;grid-template-columns:minmax(5em,auto) 1fr auto;font-size:12px}
.dsh-mother details>summary{cursor:pointer;font-weight:500;padding:3px 0;line-height:24px}
.dsh-mother details>summary::marker{color:var(--m-mute)}.dsh-mother details[open]>summary{margin-bottom:8px}
.dsh-mother summary .dm-tag{margin-inline-start:6px}.dsh-mother ul{list-style:disc;padding-inline-start:18px}
.dsh-mother .dm-scroll{max-height:180px;overflow:auto;overscroll-behavior:contain}
.dsh-mother .dm-rule{border-top:1px solid var(--m-border);padding-top:10px}
.dsh-mother .dm-save{position:sticky;bottom:0;padding:8px 0;background:var(--dsw-alias-bg-base);border-top:1px solid var(--m-border)}
.dsh-mother :where(button,input,textarea,select,.dm-link){font:inherit;color:inherit;background:transparent;border-radius:8px;border:1px solid var(--dsw-alias-border-l2);padding:6px 10px;min-height:32px}
.dsh-mother :is(button,.dm-link){font-weight:500;cursor:pointer;display:inline-flex;justify-content:center;align-items:center;gap:5px;text-align:center;line-height:1.35;text-decoration:none}
.dsh-mother :is(button,.dm-link):hover:not(:disabled){background:var(--dsw-alias-bg-layer-2)}
.dsh-mother .dm-main,.dsh-mother [aria-pressed=true]{background:var(--m-soft);border-color:color-mix(in srgb,var(--m-brand) 44%,transparent);color:var(--m-brand)}
.dsh-mother button.dm-quiet{border-color:transparent;color:var(--m-mute);padding:4px 6px}
.dsh-mother button.dm-danger{color:var(--m-error);border-color:color-mix(in srgb,var(--m-error) 40%,transparent)}
.dsh-mother :is(button,input,textarea,select):disabled{opacity:.55;cursor:not-allowed}
.dsh-mother :is(button,input,textarea,summary,.dm-link):focus-visible{outline:2px solid var(--m-brand);outline-offset:2px}
.dsh-mother :is(input,textarea){display:block;width:100%;padding:7px 9px;background:var(--dsw-alias-bg-base);margin-top:4px}
.dsh-mother textarea{resize:vertical;min-height:64px}.dsh-mother :is(input,textarea)::placeholder{color:var(--m-mute)}
.dsh-mother .dm-switch{border:0;width:100%;justify-content:space-between;gap:10px;text-align:start;background:none;padding:4px 0}
.dsh-mother .dm-switch i{flex-shrink:0;display:block;border-radius:10px;width:36px;height:20px;background:var(--m-mute);padding:2px}
.dsh-mother .dm-switch i:before{content:'';display:block;width:16px;height:16px;background:var(--dsw-alias-bg-base);border-radius:50%}
.dsh-mother .dm-switch[aria-checked=true] i{background:var(--m-brand)}.dsh-mother .dm-switch[aria-checked=true] i:before{margin-left:16px}
.dsh-mother .dm-chat{display:flex;flex-direction:column;align-items:flex-start;gap:12px;max-height:42vh;overflow:auto;overscroll-behavior:contain;padding:4px 2px}
.dsh-mother .dm-msg{max-width:92%;background:var(--dsw-alias-bg-layer-2);padding:8px 10px;border-radius:4px 12px 12px}
.dsh-mother .dm-me{align-self:flex-end;background:var(--m-soft);border-radius:12px 4px 12px 12px}
/* The composer sizes its dock from the content. Never turn a short notice into a nested scrollport. */
.dsh-mother.dm-fence{display:block;flex:none;min-width:0;width:calc(100% - 2 * var(--dsh-composer-side-clearance,12px));max-width:var(--dsh-composer-card-max-width,800px);margin-inline:auto;height:auto;min-height:max-content;overflow:visible;white-space:normal}
.dsh-mother .dm-notice{display:flex;flex-wrap:wrap;align-items:center;gap:6px 12px;padding:8px 12px;border:1px solid var(--m-border);border-radius:12px;background:var(--m-bg)}
.dsh-mother .dm-notice-text{flex:1 1 21em;line-height:1.55;overflow-wrap:anywhere}
.dsh-mother .dm-notice-title{display:flex;align-items:center;gap:6px;margin-bottom:2px}
.dsh-mother .dm-notice button{flex:none;max-width:100%;height:auto;white-space:normal;overflow-wrap:anywhere;line-height:1.5}
@container (max-width:28em){.dsh-mother .dm-notice button{width:100%}}
.dsh-mother .dm-records{list-style:none;margin:0;padding:0}.dsh-mother .dm-records li+li{border-top:1px solid var(--m-border);margin-top:12px;padding-top:12px}
.dsh-mother button.dm-plugins{width:100%;text-align:start;display:flex;flex-direction:column;align-items:stretch;gap:3px;padding:10px}
.dsh-mother .dm-plugins strong{font-size:13px;font-weight:600}
.dsh-mother-dialog{width:min(400px,calc(100vw - 24px));max-height:calc(100dvh - 32px);overflow:auto;margin:auto;padding:16px;border-radius:16px;border:1px solid var(--m-border);background:var(--dsw-alias-bg-overlay);color:var(--m-fg)}
.dsh-mother-dialog::backdrop{background:color-mix(in srgb,var(--dsw-alias-label-primary) 22%,transparent)}
.dsh-mother-dialog.dm-setup{width:min(460px,calc(100vw - 24px))}
.dsh-mother-dialog.dm-debug{width:min(660px,calc(100vw - 24px));padding:0;overscroll-behavior:contain}
.dsh-mother .dm-debug-head{position:sticky;top:0;z-index:1;background:var(--dsw-alias-bg-overlay);padding:10px 14px;border-bottom:1px solid var(--m-border)}
.dsh-mother .dm-debug-body{padding:14px}.dsh-mother .dm-debug-live{border-color:var(--m-error)}
.dsh-mother .dm-debug-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,142px),1fr));gap:8px;margin:0}
.dsh-mother .dm-debug-grid dd{margin:0;font-variant-numeric:tabular-nums;user-select:text}
.dsh-mother .dm-debug-grid button{min-height:40px;white-space:normal}
.dsh-mother .dm-routes,.dsh-mother .dm-quotas{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,155px),1fr));gap:8px}
.dsh-mother .dm-quotas{align-items:end}.dsh-mother .dm-range{display:block;font-size:12px;color:var(--m-mute)}
.dsh-mother input[aria-invalid=true]{border-color:var(--m-error)}
.dsh-mother button.dm-route{text-align:start;justify-content:space-between;padding:9px 11px;background:var(--dsw-alias-bg-base);gap:8px}
.dsh-mother .dm-route span,.dsh-mother .dm-choice span{display:block;overflow-wrap:anywhere}.dsh-mother .dm-route svg{flex:none;color:var(--m-mute)}
.dsh-mother .dm-route .dm-muted{font-weight:400;margin-bottom:4px}
.dsh-mother-dialog.dm-picker{width:min(460px,calc(100vw - 24px));overscroll-behavior:contain}
.dsh-mother .dm-query{display:flex;align-items:center;gap:6px;padding:2px 6px 2px 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:9px;background:var(--dsw-alias-bg-base);color:var(--m-mute)}
.dsh-mother .dm-query:focus-within{border-color:var(--m-brand);box-shadow:0 0 0 2px var(--m-soft)}
.dsh-mother .dm-query input{flex:1;color:var(--m-fg);background:none;border:0;margin:0;padding:6px 2px;min-height:36px;outline:none}
.dsh-mother .dm-results{max-height:min(320px,42dvh);overflow-y:auto;overscroll-behavior:contain;scroll-padding:4px}
.dsh-mother .dm-choice{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:42px;cursor:pointer;padding:8px 10px;line-height:1.4;border-radius:8px}
.dsh-mother .dm-choice[aria-selected=true]{color:var(--m-brand);font-weight:600}.dsh-mother .dm-choice svg{flex:none}
.dsh-mother .dm-choice[data-active=true]{background:var(--m-soft);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--m-brand) 36%,transparent)}
.dsh-mother .dm-choice:hover{background:var(--dsw-alias-bg-layer-2)}.dsh-mother .dm-choice .dm-muted{font-weight:400}
.dsh-mother .dm-list-note{padding:14px 8px;text-align:center;color:var(--m-mute)}
@media(pointer:coarse){.dsh-mother .dm-keys{display:none}.dsh-mother .dm-choice{min-height:48px}.dsh-mother :is(input,textarea){font-size:16px}.dsh-mother button{min-height:40px}}
@container (max-width:275px){.dsh-mother .dm-body,.dsh-mother .dm-card{padding:8px}.dsh-mother .dm-head{padding:6px 8px}}
`

    async function request(ctx, sessionId, input, signal) {
      const t = ctx.locale.bind(NS)
      const catalog = input.action === 'catalog'
      const reading = catalog || ['view', 'history', 'backupLocation', 'story', 'migration', 'mounts'].includes(input.action)
      let status = 0
      try {
        const timeout = AbortSignal.timeout(reading ? 20_000 : 120_000)
        const response = await fetch('/dsh-mother/v1', {
          method: 'POST', credentials: 'same-origin', redirect: 'error',
          headers: { 'Content-Type': 'application/json', 'X-Dsh-Mother': '1' },
          body: JSON.stringify({ sessionId, input }), signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        })
        status = response.status
        const result = await response.json()
        if (result?.ok === false && typeof result.error === 'string') return { ...result, status, transport: !response.ok }
        if (response.ok && result?.ok === true && (catalog ? Array.isArray(result.items) : result.view)) return result
      } catch { /* A lost response must never cause an automatic write retry. */ }
      return { ok: false, error: t(reading ? 'error' : 'uncertain'), status, transport: true }
    }

    // This endpoint authenticates the owner independently. Never forward its body to the family.
    async function memoryRequest(sessionId, write, signal) {
      try {
        const response = await fetch(write ? '/dsh-memory/rpc/session-mode-set' : '/dsh-memory/rpc/session-mode-get', {
          method: 'POST', credentials: 'same-origin', redirect: 'error', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(write ? { sessionId, mode: 'off', recall: false, excluded: true } : { sessionId }),
          signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
        })
        if (!response.ok) return 'invalid'
        const result = await response.json()
        if (write && result?.value?.recall !== false) return 'invalid'
        return policy.memoryStatus(sessionId, result)
      } catch { return 'invalid' }
    }

    function RoomNotice({ title, text, busy, error, action }) {
      return h('div', { className: 'dsh-mother dm-fence' }, h('style', null, css),
        h('section', { className: 'dm-notice', 'aria-label': title, 'aria-busy': busy },
          h('div', { className: 'dm-notice-text', role: error ? 'alert' : 'status' },
            h('strong', { className: 'dm-notice-title' }, h(Fish, { size: 18, className: 'dm-icon' }), h('span', null, title)),
            h('p', { className: error ? 'dm-error' : 'dm-muted' }, text)),
          action))
    }

    function MemoryFence({ sessionId, state, t }) {
      const { send, current, view } = state
      const [phase, setPhase] = useState('checking')
      const task = useRef(null)
      async function check(confirmed) {
        if (task.current || (confirmed && !['ready', 'needed'].includes(phase))) return
        const write = confirmed && phase === 'needed'
        const ctl = new AbortController()
        task.current = ctl
        setPhase('checking')
        const valid = () => {
          const latest = current()
          return !ctl.signal.aborted && !latest.stale && latest.view?.workspace === view.workspace &&
            latest.view.homeRevision === view.homeRevision && policy.needsFence(sessionId, latest.view)
        }
        let next = 'invalid'
        try {
          // Resolve the session's workspace again immediately before an explicit write.
          if (confirmed && !(await send({ action: 'view' }))) return
          if (!valid()) return
          const status = await memoryRequest(sessionId, write, ctl.signal)
          if (!valid()) return
          if (!confirmed || (!write && status === 'needed')) { next = status; return }
          if (status !== 'ready') return
          if (write && await memoryRequest(sessionId, false, ctl.signal) !== 'ready') return
          // Only the family server can unlock a session. A verified read is not an unlock.
          if (confirmed && valid()) await send({ action: 'fence' })
        } finally {
          if (task.current === ctl) { task.current = null; setPhase(next) }
        }
      }
      useLayoutEffect(() => {
        void check(false)
        return () => { task.current?.abort(); task.current = null }
      }, [sessionId, view.workspace, view.homeRevision])
      const busy = phase === 'checking', failed = phase === 'invalid'
      return h(RoomNotice, {
        title: t('childIdentity', { name: view.childRoom.name }), busy, error: failed,
        text: t(busy ? 'memoryCheck' : failed ? 'memoryFailed' : 'memoryInfo'),
        action: busy ? null : failed
          ? button(t('memoryRetry'), () => check(false), '', { disabled: Boolean(state.busy) })
          : button(t(phase === 'needed' ? 'memoryDisable' : 'memoryConfirm'), () => check(true), 'dm-main', { disabled: Boolean(state.busy) }),
      })
    }

    // Only the public view is shared. Messages, challenge tokens and keepsakes stay in their chosen panel.
    function createFeeds(ctx) {
      const sessions = new Map()
      const empty = { view: null, busy: '', error: '', stale: false }
      function create(sessionId, scope) {
        const listeners = new Set()
        const threads = new Set()
        let snapshot = empty, timer, revision = 0, syncing = false, retryRead = false, refreshPending = false
        function publish(patch) {
          snapshot = { ...snapshot, ...patch }
          for (const fn of listeners) fn()
        }
        async function send(input, quiet = false) {
          // A public refresh requested during a write must observe its final result.
          if (snapshot.busy && !quiet && input.action === 'view') refreshPending = true
          if (!sessionId || snapshot.busy || (quiet && syncing) || (snapshot.stale && input.action !== 'view')) return null
          const revisionAtStart = ++revision
          if (quiet) syncing = true
          else publish({ busy: input.action, error: '' })
          const result = await request(ctx, sessionId, input)
          if (quiet) syncing = false
          if (revision !== revisionAtStart) return null
          retryRead = (input.action === 'view' || quiet) && !result.ok && ![401, 403, 404].includes(result.status)
          if (!result.ok) {
            publish(policy.failure(input, result))
          } else if (!quiet || snapshot.error || JSON.stringify(snapshot.view) !== JSON.stringify(result.view)) {
            publish({ view: result.view, busy: '', stale: false, error: '' })
          }
          if (refreshPending) { refreshPending = false; void send({ action: 'view' }) }
          return result.ok ? result : null
        }
        function revalidate() {
          if (!document.hidden && !snapshot.busy && !syncing && (!snapshot.error || retryRead)) void send({ action: 'view' }, true)
        }
        function dispose() {
          revision++
          clearInterval(timer)
          document.removeEventListener('visibilitychange', revalidate)
          sessions.delete(scope)
          listeners.clear()
          threads.clear()
        }
        const feed = {
          send, dispose, read: () => snapshot,
          retire(generation) {
            if (!generation || snapshot.view?.homeRevision !== generation) return
            revision++; syncing = retryRead = refreshPending = false
            threads.clear(); publish(empty)
            void send({ action: 'view' })
          },
          watch(refresh) { threads.add(refresh); return () => threads.delete(refresh) },
          subscribe(fn, panel) {
            listeners.add(fn)
            if (!timer) {
              sessions.set(scope, feed)
              document.addEventListener('visibilitychange', revalidate)
              void send({ action: 'view' })
              timer = setInterval(() => {
                if (retryRead) return revalidate()
                if (document.hidden || !snapshot.view?.enabled || !snapshot.view.available || snapshot.error) return
                // An open thread returns a new public view too. Do not fetch the view twice.
                const thread = threads.values().next().value
                if (!thread) void send({ action: 'view' }, true)
                else {
                  threads.delete(thread); threads.add(thread)
                  void thread()
                }
              }, 90_000)
            } else if (panel) revalidate()
            return () => {
              listeners.delete(fn)
              queueMicrotask(() => { if (!listeners.size && sessions.get(scope) === feed) dispose() })
            }
          },
        }
        return feed
      }
      return {
        useFamily({ sessionId, useProjection }, panel = false) {
          // Changing directories must never show cards from a previous workspace, even for one render.
          const preset = useProjection('agentPreset')
          const scope = JSON.stringify([sessionId, useProjection('workingDirectory'), useProjection('workingDirectoryHost')?.id, preset])
          // Resolve the feed at subscription time: dock + panel may render before either commits.
          const binding = useMemo(() => ({
            subscribe: fn => (sessions.get(scope) || create(sessionId, scope)).subscribe(fn, panel),
            read: () => sessions.get(scope)?.read() || empty,
            send: (input, quiet) => sessions.get(scope)?.send(input, quiet),
            // Read-only lists belong to the picker, never to the shared family feed.
            catalog: (provider, signal) => request(ctx, sessionId, { action: 'catalog', provider }, signal),
            watch: refresh => sessions.get(scope)?.watch(refresh),
          }), [sessionId, scope, panel])
          return { ...useSyncExternalStore(binding.subscribe, binding.read), current: binding.read, send: binding.send, catalog: binding.catalog, watch: binding.watch, scope, preset }
        },
        retire(generation) { for (const feed of sessions.values()) feed.retire(generation) },
        dispose() { for (const feed of sessions.values()) feed.dispose() },
      }
    }

    function Fish({ size = 22, className } = {}) {
      return h('svg', { width: size, height: size, className, viewBox: '0 0 36 36', fill: 'none', 'aria-hidden': true },
        h('g', { stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' },
          h('ellipse', { cx: 14, cy: 15, rx: 12, ry: 10 }), h('path', { d: 'M25 12 33 7 31 15 33 22 25 18M8 18q2 2 4 0M17 12q9-1 4 6-3-1-4-6' })),
        h('circle', { cx: 9, cy: 13, r: 1.8, fill: 'currentColor' }),
        h('path', { d: 'M28 26 34 23 33 27 34 31 28 29a7 5 0 1 1 0-3', fill: 'currentColor' }))
    }
    const stack = (...children) => h('div', { className: 'dm-stack' }, ...children)
    const row = (...children) => h('div', { className: 'dm-row' }, ...children)
    const split = (...children) => h('div', { className: 'dm-row dm-split' }, ...children)
    const card = (...children) => h('section', { className: 'dm-card dm-stack' }, ...children)
    const note = (...children) => h('p', { className: 'dm-muted' }, ...children)
    const tag = text => h('span', { className: 'dm-tag' }, text)
    const version = () => h('small', { className: 'dm-version', dir: 'ltr' }, VERSION)
    const button = (label, onClick, className = '', extra) => h('button', { type: 'button', className, onClick, ...extra }, label)
    const field = (label, value, update, props = {}) => h('label', null, label, h('input', {
      value, onChange: e => update(e.target.value), autoComplete: 'off', ...props,
    }))
    const area = (label, text, change, maxLength = 2000, rows = 3) => h('textarea', {
      rows, maxLength, value: text, placeholder: label, 'aria-label': label, onChange: e => change(e.target.value),
    })
    const toggle = (label, checked, onChange, description) => h('button', {
      type: 'button', className: 'dm-switch', role: 'switch', 'aria-checked': checked, onClick: () => onChange(!checked),
      'aria-describedby': description,
    }, h('span', null, label), h('i', { 'aria-hidden': true }))
    const details = (title, ...content) => h('details', null, h('summary', null, title), stack(...content))
    function meter(label, fraction) {
      const value = Math.min(100, Math.max(0, Math.round(fraction * 100)))
      return h('div', { className: 'dm-meter', key: label }, label, h('progress', { max: 100, value, 'aria-label': label }), `${value}%`)
    }
    function Ring({ label, fraction }) {
      const value = Math.min(100, Math.max(0, Math.round(fraction * 100)))
      return h('svg', { className: 'dm-ring', width: 58, height: 58, viewBox: '0 0 60 60', role: 'progressbar', 'aria-label': label,
        'aria-valuenow': value, 'aria-valuemin': 0, 'aria-valuemax': 100 },
      h('g', { fill: 'none', strokeWidth: 5, stroke: 'currentColor', transform: 'rotate(-90 30 30)' },
        h('circle', { cx: 30, cy: 30, r: 26, opacity: .15 }),
        h('circle', { cx: 30, cy: 30, r: 26, pathLength: 100, strokeDasharray: `${value} 100`, strokeLinecap: 'round' })),
      h('text', { x: 30, y: 34, textAnchor: 'middle' }, `${value}%`))
    }
    function Avatar({ index }) {
      const colors = ['brand-primary', 'state-success-primary', 'state-warn-primary', 'state-idle-primary']
      const tone = `var(--dsw-alias-${colors[index % colors.length]})`
      return h('span', { className: 'dm-avatar', style: { color: tone }, 'aria-hidden': true },
        h('svg', { width: 26, height: 26, viewBox: '0 0 30 30', fill: 'currentColor' },
          h('path', { d: 'M21 13 28 8 27 15 28 22 21 17' }),
          h('ellipse', { cx: 12, cy: 15, rx: 10.5, ry: 8 + Math.floor(index / 4) }),
          h('circle', { cx: 7.5, cy: 13, r: 1.8, fill: 'var(--dsw-alias-bg-base)' }),
          h('path', { d: ['M13 9q5 5 0 12', 'M12 14q6-4 5 4Z', 'M13 10v10m4-8v6'][index % 3],
            stroke: 'var(--dsw-alias-bg-base)', strokeWidth: 1.5, strokeLinecap: 'round', fill: 'none' })))
    }
    function feedback({ t, busy, error, stale, act }) {
      if (error) return h('div', { className: 'dm-feedback dm-error dm-alert', role: 'alert' },
        error, stale && split(note(t('stale')), button(t('refresh'), () => act({ action: 'view' }))))
      if (!busy) return null
      const label = t(['view', 'history', 'story', 'mounts'].includes(busy) ? 'loading' : ['chat', 'lesson'].includes(busy) ? 'thinking' : 'working')
      return h('div', { className: 'dm-busy dm-muted', role: 'status' }, label, h('progress', { 'aria-label': label }))
    }

    function glyph(path) {
      return h('svg', { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
        h('path', { d: path, stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' }))
    }

    // Each step has its own search, highlight and request lifetime. A slow
    // response from a previous provider must never populate the new list.
    function CatalogList({ ui, provider, selected, choose }) {
      const { t, catalog, number } = ui
      const listId = React.useId(), input = useRef(null), active = useRef(null)
      const [query, edit] = useState(''), [index, highlight] = useState(0)
      const [result, receive] = useState(null), [attempt, retry] = useState(0)
      const label = t(provider ? 'searchModel' : 'searchProvider')
      const items = useMemo(() => policy.search(result?.items || [], query, selected), [result, query, selected])
      const change = text => { edit(text); highlight(0) }
      useEffect(() => {
        input.current?.focus()
        const ctl = new AbortController()
        void catalog(provider || undefined, ctl.signal).then(reply => {
          if (!ctl.signal.aborted) receive(reply)
        })
        return () => ctl.abort()
      }, [provider, catalog, attempt])
      useLayoutEffect(() => { active.current?.scrollIntoView({ block: 'nearest' }) }, [items, index])
      const navigate = e => {
        if (e.nativeEvent.isComposing || e.keyCode === 229 || e.ctrlKey || e.altKey || e.metaKey) return
        if (!['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Enter'].includes(e.key)) return
        e.preventDefault(); e.stopPropagation()
        if (e.key === 'Enter') {
          if (items[index] && !e.repeat) choose(items[index].id)
        } else highlight(i => policy.move(e.key, i, items.length))
      }
      const empty = !result ? 'loading' : !result.ok ? 'catalogError' : !result.items.length
        ? (provider ? 'noModels' : 'noProviders') : !items.length ? 'noMatches' : ''
      return stack(
        h('div', { className: 'dm-query' }, glyph('M11.5 6.5a5 5 0 1 1-10 0 5 5 0 1 1 10 0M10 10l4 4'),
          h('input', { type: 'text', ref: input, value: query, role: 'combobox', autoComplete: 'off', autoCapitalize: 'none', spellCheck: false,
            'aria-label': label, placeholder: label, 'aria-autocomplete': 'list', 'aria-expanded': true, 'aria-controls': listId,
            'aria-activedescendant': items[index] ? `${listId}-${index}` : undefined,
            onChange: e => change(e.target.value), onKeyDown: navigate }),
          query && button(glyph('M4 4l8 8M12 4l-8 8'), () => { change(''); input.current?.focus() }, 'dm-quiet',
            { title: t('clearSearch'), 'aria-label': t('clearSearch') })),
        !result && h('progress', { 'aria-label': t('loading') }),
        h('div', { className: 'dm-results', id: listId, role: 'listbox', 'aria-label': label, 'aria-busy': !result },
          items.map(({ id, name }, i) => h('div', { key: id, role: 'option', className: 'dm-choice', id: `${listId}-${i}`,
            'aria-selected': id === selected, 'data-active': i === index, ref: i === index ? active : undefined,
            onMouseDown: e => e.preventDefault(), onClick: () => choose(id) },
          h('span', null, name, name !== id && h('span', { className: 'dm-muted', dir: 'ltr' }, id)),
          id === selected && glyph('M2 8l4 4 8-8')))),
        empty && h('p', { className: 'dm-list-note', role: 'status' }, t(empty)),
        split(items.length > 0 && h('span', { className: 'dm-muted', role: 'status' }, t('matches', { count: number(items.length) })),
          h('span', { className: 'dm-muted dm-keys' }, t('searchHelp')),
          result && !result.items?.length && button(t('refresh'), () => { receive(null); highlight(0); retry(n => n + 1) })))
    }

    function RoutePicker({ ui, current, start, close, select }) {
      const { t } = ui
      const dialog = useRef(null)
      const [provider, browse] = useState(start)
      useLayoutEffect(() => {
        const el = dialog.current
        el.showModal()
        return () => el.close()
      }, [])
      const title = t(provider ? 'chooseModel' : 'chooseProvider')
      const selected = !provider ? current.provider : provider === current.provider ? current.model : ''
      return h('dialog', { ref: dialog, className: 'dsh-mother-dialog dm-picker', 'aria-label': title,
        onCancel: e => { e.preventDefault(); e.stopPropagation(); close() } },
      stack(split(h('h2', null, title), button(t('cancel'), close, 'dm-quiet')),
        provider && split(h('strong', { className: 'dm-grow' }, provider), button(t('changeProvider'), () => browse(''), 'dm-quiet')),
        h(CatalogList, { key: provider, ui, provider, selected, choose: id => provider ? select(provider, id) : browse(id) })))
    }

    function ModelFields({ ui, current, snapshot, setDraft, changed }) {
      const { t } = ui
      const [picker, open] = useState(null)
      // A shared feed can be locked by another pane. Do not strand a native
      // modal inside a disabled fieldset or resurrect it after a refresh.
      const blocked = Boolean(changed || ui.busy || ui.stale)
      useEffect(() => { if (blocked) open(null) }, [blocked])
      const select = (provider, model) => {
        if (blocked) return
        setDraft(draft => ({ ...draft, provider, model }))
        open(null)
      }
      const trigger = (key, value, start) => button(h(React.Fragment, null,
        h('span', null, h('span', { className: 'dm-muted' }, t(key)), value || t(key === 'model' ? 'chooseModel' : 'chooseProvider')),
        glyph('M3 6l5 5 5-5')), () => open(start), 'dm-route', { disabled: blocked, 'aria-haspopup': 'dialog' })
      return stack(split(h('h3', null, t('route')), current.model && tag(t(current.captured ? 'captured' : 'custom'))),
        h('div', { className: 'dm-routes' }, trigger('provider', current.provider, ''), trigger('model', current.model, current.provider)),
        !current.captured && snapshot?.provider && snapshot.model && split(
          h('span', { className: 'dm-muted dm-grow' }, `${snapshot.provider} / ${snapshot.model}`),
          button(t('resetRoute'), () => select('', ''), 'dm-quiet', { disabled: blocked })),
        current.provider === 'openai-codex' && note(t('manualOnly')),
        note(t('snapshot')),
        !blocked && picker !== null && h(RoutePicker, { ui, current, start: picker, close: () => open(null), select }))
    }

    function Configuration({ ui, setup = false }) {
      const { t, view, act, go, number } = ui
      const warningId = React.useId()
      const permissionsId = React.useId()
      const [initial, review] = useState(view)
      const original = initial.settings
      const [draft, setDraft] = useState(() => policy.draftFor(view, Intl.DateTimeFormat().resolvedOptions().timeZone))
      const set = key => value => setDraft(current => ({ ...current, [key]: value }))
      const flag = key => toggle(t(key), draft[key], set(key))
      const patch = policy.changes(original, draft)
      const changingPermissions = !setup && typeof patch.chatPermissions === 'boolean'
      const input = setup ? policy.enable(draft, initial) : { action: 'settings', patch, settingsRevision: initial.settingsRevision }
      const current = policy.route(draft, initial.route)
      const changed = policy.changedSinceReview(setup, initial, view)
      const issue = changed ? (setup ? 'changed' : 'settingsChanged')
        : !current.provider || !current.model ? 'noModel' : policy.valid(setup ? input : { ...original, ...patch })
      const reload = () => { review(view); setDraft(policy.draftFor(view)) }
      const save = async () => {
        const done = changingPermissions ? (patch.chatPermissions ? 'chatOn' : 'chatOff') : (setup ? 'enabled' : 'saved')
        if (!issue && await act(input, done)) go('home')
      }
      const pace = stack(h('h3', null, t('mode')),
        row(...['normal', 'fast'].map(mode => button(t(mode), () => set('mode')(mode), 'dm-grow', { key: mode, 'aria-pressed': draft.mode === mode }))),
        note(t(draft.mode === 'normal' ? 'normalHelp' : 'fastHelp'), !setup && ` ${t('nextMode')}`))
      const route = h(ModelFields, { ui, current, snapshot: initial.route, setDraft, changed })
      const numericField = key => {
        const max = policy.limits[key]
        const label = h(React.Fragment, null, t(key), h('span', { className: 'dm-range' }, `1–${number(max)}`))
        return field(label, draft[key], set(key), {
          type: 'number', min: 1, max, step: 1, inputMode: 'numeric', required: true,
          'aria-invalid': !policy.inRange(key, Number(draft[key])),
        })
      }
      // The family time zone also governs daily cycle statistics. Keep it editable even without care.
      const showQuota = !setup || draft.auto
      const confirmLabel = t(changingPermissions ? (patch.chatPermissions ? 'chatSaveOn' : 'chatSaveOff')
        : setup ? (view.bound ? 'resume' : 'bind') : 'save')
      const cost = stack(flag('auto'),
        note(t(showQuota ? 'cost' : 'autoOff')),
        showQuota && h('div', { className: 'dm-quotas' }, numericField('rounds'), numericField('tokens')),
        field(t(showQuota ? 'resetZone' : 'timezone'), draft.timezone, set('timezone'), {
          maxLength: 80, spellCheck: false, required: true, 'aria-invalid': issue === 'zoneError',
        }),
        initial.bound && original.timezone !== draft.timezone.trim() && issue !== 'zoneError' && note(t('zoneChange')),
        showQuota && note(t('quotaHelp')), note(t('billing')),
        setup && draft.auto && note(t('quotaConfirm', { button: confirmLabel })))
      const commit = stack(issue && h('p', { role: 'alert', className: 'dm-error' }, t(issue)),
        changed && (setup ? button(t('rebind'), ui.setup) : button(t('reloadSettings'), reload)),
        h('div', { className: 'dm-row dm-end' },
          button(t('cancel'), () => go('home'), 'dm-quiet'),
          button(confirmLabel, save, 'dm-main', { disabled: Boolean(issue || (!setup && !Object.keys(patch).length)) })))
      if (setup) return stack(h('p', null, t('bindHelp')), initial.workspace && note(t('workspace'), ' · ', initial.workspace),
        route, pace, cost, original.chatPermissions === true && note(t('chatResume')), commit)
      return stack(card(route),
        typeof original.chatPermissions === 'boolean' && card(h('h3', null, t('mounts')),
          toggle(t('chatPermissions'), draft.chatPermissions, set('chatPermissions'), permissionsId),
          h('div', { id: permissionsId, className: 'dm-stack' }, note(t('chatScope')),
            draft.chatPermissions && note(t('chatRisk')), note(t('chatOffHelp')))),
        card(h('h3', null, t('display')), flag('immersive'), note(t('immersiveHelp')), flag('cycleTracker'), note(t('prenatalTracker')), flag('childTracker'), flag('hints')),
        card(pace, flag('contraception'), flag('firstBoost'), numericField('limit'), note(t('familyHelp'))),
        card(cost),
        card(details(t('templates'), note(t('templateHelp')), area(t('templates'), draft.templates, set('templates'), 1600, 7))),
        view.migration && h(BackupLookup, { ui, migration: true, key: view.migration.at }),
        card(split(h('h3', null, t('debugMode')), tag(t('debugOff'))),
          h('p', { className: 'dm-muted', id: warningId }, t('debugHelp')),
          button(t('debugEnter'), () => ui.show({ kind: 'debug', workspace: view.workspace }), '',
            { 'aria-haspopup': 'dialog', 'aria-describedby': warningId, disabled: !view.workspace })),
        h('div', { className: 'dm-rule' }, split(note(t('pauseHelp')), button(t('pause'), () => ui.show({ kind: 'pause' }), 'dm-danger'))),
        h('div', { className: 'dm-save' }, commit))
    }

    function Cycle({ ui }) {
      const { t, visible, time } = ui
      const c = visible.cycle
      return h('section', { className: 'dm-card dm-stack dm-wash' },
        split(h('div', { className: 'dm-grow' }, stack(row(h('h3', null, t('mother')), tag(c.phase)),
          row(c.fertile && tag(t('fertile')), c.fatigue && tag(c.fatigue), ui.view.settings.contraception && tag(t('contraception'))))),
          h(Ring, { label: t('cycleProgress'), fraction: c.progress })),
        c.nextAt && note(t('next'), ' · ', time(c.nextAt)),
        visible.hints && c.hint && h('p', null, c.hint),
        c.hormones && details(t('hormones'), ...Object.entries(c.hormones).map(([label, value]) => meter(label, value / 100))),
        visible.prenatal && stack(
          c.dueAt && h('strong', null, t('due'), ' · ', time(c.dueAt)), c.traits && note(c.traits),
          policy.pregnancy(c) && button(t('story'), () => ui.go('story'), 'dm-main')))
    }

    function Workspace({ ui, fish }) {
      const { t, openRoom, view } = ui
      const { room } = fish
      const target = policy.roomTarget(fish)
      const [status, set] = useState('')
      const active = useRef(false)
      useLayoutEffect(() => { active.current = true; return () => { active.current = false } }, [])
      async function enter() {
        if (!openRoom || !target || status === 'working') return
        set('working')
        const reply = await ui.act({ action: 'view' })
        if (!active.current) return
        const latest = policy.visible(reply?.view).children.find(child => child.id === fish.id)
        if (!reply || policy.roomTarget(latest) !== target || reply.view.homeRevision !== view.homeRevision || reply.view.workspace !== view.workspace) {
          set('roomFailed'); return
        }
        try { await openRoom(target); set('') } catch { set('roomFailed') }
      }
      return stack(split(tag(t(room?.ready ? 'roomReady' : 'roomMissing')),
        target && openRoom && button(t('roomOpen'), enter, 'dm-main', { disabled: status === 'working' })),
      status && h('p', { role: 'status' }, t(status)), room?.error && h('p', { role: 'alert' }, room.error),
      room?.ready && !fish.sleeping && note(t('roomLocate', { title: room.title || fish.name }), openRoom && target && ` ${t('roomReuse')}`),
      details(t('roomDetails'), room?.path && h('code', { className: 'dm-copy', dir: 'ltr' }, room.path), note(t('roomSafety'))))
    }

    function Child({ ui, fish, index }) {
      const { t, time, number, act, go, visible } = ui
      const { id, name, sleeping, budget } = fish
      const age = policy.age(fish.bornAt, Date.now())
      const enter = kind => go(kind, id)
      const plan = async () => {
        const result = await act({ action: 'releasePlan', id })
        if (result?.confirm?.token) {
          const { token, description, keepsake } = result.confirm
          ui.show({ kind: 'release', id, name, token, description, keepsake })
        }
      }
      const manage = details(t('manage'),
        split(!sleeping && button(t('sleep'), () => act({ action: 'sleep', id }, 'sleeping')),
          button(t('releasePlan'), plan, 'dm-danger')))
      return h('details', { className: 'dm-card', open: ui.visible.children.length === 1 || undefined },
        h('summary', null, h(Avatar, { index }), h('strong', null, name), fish.nickname && tag(fish.nickname), sleeping && tag(t('sleeping')),
          visible.tracker && tag(age.days || age.hours ? t('age', age) : t('newborn')),
          visible.tracker && visible.hints && policy.needsReview(fish) && tag(t('pending'))),
        stack(h(Workspace, { ui, fish }),
        sleeping && split(note(t('sleepHelp')), button(t('wake'), () => act({ action: 'wake', id }, 'awake'), 'dm-main')),
        row(button(t('story'), () => enter('story')), button(t('mounts'), () => enter('mounts'))),
        visible.tracker && stack(
          note(t('born'), ' ', time(fish.bornAt)), h('p', null, fish.personality),
          fish.habits?.length > 0 && note(t('habits'), ' · ', fish.habits.join('、')),
          fish.interest && note(t('interest'), ' · ', fish.interest),
          fish.lesson?.goal && fish.lesson.stage !== 'passed' && h('p', null, t('current'), ' · ', fish.lesson.goal),
          visible.hints && fish.hint && tag(fish.hint),
          fish.skills?.length > 0 && note(t('skill'), ' · ', fish.skills.join('、')),
          budget && stack(split(note(t('budget')), tag(t('allowance', { rounds: budget.rounds, tokens: number(budget.tokens) }))),
            note(budget.paused && `${t('stopped')} · `, t('reset'), ' ', time(budget.resetAt), ' · ', ui.view.settings.timezone)),
          fish.progress?.length > 0 && details(t('growth'), h('ul', { className: 'dm-scroll' },
            ...fish.progress.slice().reverse().map((event, i) => h('li', { key: i }, event))))),
        details(t('legacy'), note(t('legacyHelp')),
          row(...['user', 'group', 'lesson'].map(key => button(t(key), () => enter(key), '', { key, disabled: sleeping && key === 'lesson' })))),
        manage))
    }

    // Each keyed page owns its response; only the accompanying public view goes through createFeeds.
    function useRecord(ui, kind, id) {
      const [data, replace] = useState(undefined)
      const loading = useRef(false)
      async function load(input) {
        if (loading.current || ui.stale) return false
        loading.current = true
        const reply = await ui.act(input || { action: kind, ...(id === undefined ? {} : { id }) }, input ? 'saved' : '')
        const record = policy.record(kind, id, ui.view, reply)
        // A rejected or ambiguous write invalidates the entire editor, including any pending approval.
        replace(record)
        loading.current = false
        return Boolean(record)
      }
      useEffect(() => { void load() }, [kind, id])
      return { data, reload: () => load(), save: load }
    }

    const authorKey = by => ({ owner: 'authorOwner', mother: 'authorMother', delegated: 'authorDelegated' })[by] || 'authorLegacy'

    function Story({ ui, fish, pregnancyRevision }) {
      const { t, time } = ui
      const id = fish?.id
      const { data: story, reload, save } = useRecord(ui, 'story', id)
      const [action, edit] = useState('nickname')
      const [value, change] = useState('')
      const [reason, explain] = useState('')
      const [text, write] = useState('')
      const nameField = useRef(null)
      const title = fish?.name || t('prenatalStory')
      const header = split(h('h3', null, title), button(t('refresh'), reload, 'dm-quiet'))
      if (!story) return stack(header, story === null && note(t('storyReload')))
      const rename = story.names.length ? 'rename' : 'setName'
      const input = policy.storyInput(action, id, value, reason, pregnancyRevision)
      const prenatal = !id && policy.storyInput('prenatal', undefined, text, '', pregnancyRevision)
      const choose = (key, value = '', why = '') => { edit(key); change(value); explain(why) }
      const submit = async () => { if (input && await save(input)) choose(action) }
      const entries = (heading, list, candidates) => card(split(h('h3', null, t(heading)), tag(list.length)),
        !list.length ? note(t('storyEmpty')) : h('ol', { className: 'dm-records' }, ...[...list].reverse().map((entry, index) =>
          h('li', { key: index }, stack(
            note(t(authorKey(entry.by)), ' · ', Number.isFinite(entry.at) ? time(entry.at, true) : t('storyTime')),
            entry.name && h('strong', null, entry.previous ? `${entry.previous} → ${entry.name}` : entry.name),
            (entry.text || entry.reason) && h('p', { className: 'dm-copy' }, entry.text || entry.reason),
            candidates && fish && button(t('chooseName'), () => { choose('rename', entry.name, entry.reason); nameField.current?.focus() }, 'dm-quiet',
              { disabled: Boolean(story.names.length && entry.name === fish.name) }))))))
      return stack(header,
        row(tag(`${t('nickname')} · ${story.nickname || '—'}`), !id && note(t('beforeBirth'))),
        card(h('h3', null, t('storyEdit')),
          row(...(id ? ['nickname', 'suggest', 'rename'] : ['nickname', 'suggest']).map(key =>
            button(t(key === 'rename' ? rename : key), () => choose(key), '', { key, 'aria-pressed': action === key }))),
          field(t(action === 'nickname' ? 'nickname' : 'name'), value, change, { ref: nameField, maxLength: 32, placeholder: action === 'nickname' ? story.nickname : fish?.name }),
          action !== 'nickname' && area(t('nameReason'), reason, explain, 500),
          button(t(action === 'rename' ? rename : action === 'suggest' ? 'suggest' : 'saveNickname'), submit, 'dm-main',
            { disabled: !input || (action === 'nickname' && input.text === story.nickname) || (action === 'rename' && story.names.length > 0 && input.text === fish?.name) })),
        !id && card(note(t('prenatalHelp')), area(t('prenatal'), text, write, 1000),
          split(note(`${Array.from(text).length} / 500`), button(t('addNote'), async () => {
            if (prenatal && await save(prenatal)) write('')
          }, 'dm-main', { disabled: !prenatal }))),
        entries('storyNotes', story.notes), entries('storyCandidates', story.candidates, true), fish && entries('storyNames', story.names))
    }

    const pluginModeKey = { off: 'pluginOff', independent: 'pluginIndependent', inherit: 'pluginInherit', shared: 'pluginSharedMode' }
    const modeLabel = (t, mode) => t(pluginModeKey[mode])
    const grantsLabel = (t, grants) => grants.map(m => modeLabel(t, m)).join(' · ') || t('pluginNoGrant')

    function MountReview({ t, fish, item, input, cancel, confirm }) {
      const dialog = useRef(null)
      useLayoutEffect(() => {
        const el = dialog.current
        el.showModal()
        return () => el.close()
      }, [])
      const shared = input.mode === 'shared' || input.grants.includes('shared')
      const diff = (label, before, after) => stack(note(t(label)), h('strong', null, `${before} → ${after}`))
      return h('dialog', { className: 'dsh-mother-dialog', ref: dialog, 'aria-label': t('pluginConfirm'),
        onCancel: e => { e.preventDefault(); cancel() } }, stack(
        h('h2', null, `${fish.name} · ${fish.id.slice(0, 8)} · ${item.title || item.id}`), h('code', null, item.id),
        diff('pluginMode', modeLabel(t, item.mode), modeLabel(t, input.mode)),
        diff('pluginGrants', grantsLabel(t, item.grants), grantsLabel(t, input.grants)),
        item.reason && note(item.reason), note(t('pluginHint')), shared && h('p', { className: 'dm-error' }, t('pluginShared')), note(t('roomSafety')),
        row(button(t('cancel'), cancel), button(t('pluginConfirm'), confirm, shared ? 'dm-danger' : 'dm-main'))))
    }

    function MountEditor({ ui, fish, list, item, save, close }) {
      const { t } = ui
      const [mode, select] = useState(item.mode)
      const [grants, grant] = useState(item.grants)
      const [review, ask] = useState(false)
      const input = policy.mount(fish, list, item, mode, grants)
      const options = policy.modes.filter(m => item.modes.includes(m))
      const submit = async () => {
        ask(false)
        if (!input || !review || ui.stale || ui.busy) return
        if (await save(input)) close()
      }
      return stack(split(h('h3', null, item.title || item.id), button(t('back'), close, 'dm-quiet')),
        h('code', { className: 'dm-copy' }, item.id), item.reason && note(item.reason),
        item.tools?.length > 0 && note(t('pluginTools'), ' · ', item.tools.join(' · ')),
        card(h('strong', null, t('pluginModes')),
          row(...policy.modes.map(m => button(modeLabel(t, m), () => select(m), '', { key: m, disabled: !options.includes(m), 'aria-pressed': m === mode }))),
          note(t(`${mode}Help`))),
        !options.some(m => m !== 'off') ? note(t('pluginUnavailable')) : card(h('strong', null, t('pluginAccess')), note(t('pluginHint')),
          ...options.map(m => h('div', { key: m }, toggle(modeLabel(t, m), grants.includes(m),
            on => grant(on ? [...grants, m] : grants.filter(value => value !== m)))))),
        (mode === 'shared' || grants.includes('shared')) && note(t('pluginShared')),
        !input && note(t('pluginNoChange')),
        button(t('pluginSave'), () => ask(true), 'dm-main', { disabled: !input, 'aria-haspopup': 'dialog' }),
        review && input && !ui.stale && !ui.busy && h(MountReview, { t, fish, item, input, confirm: submit, cancel: () => ask(false) }))
    }

    function Mounts({ ui, fish }) {
      const { t } = ui
      const { data: list, reload, save } = useRecord(ui, 'mounts', fish.id)
      const [query, filter] = useState('')
      const [active, onlyActive] = useState(false)
      const [selected, select] = useState('')
      const refresh = () => { select(''); void reload() }
      if (!list || ui.stale || list.mountsRevision !== fish.mountsRevision) return stack(h('h3', null, fish.name),
        list !== undefined && note(t('pluginStale')), button(t('pluginReload'), refresh))
      const item = list.mounts.find(p => p.id === selected)
      const matches = policy.plugins(list.mounts, query, active)
      return stack(split(h('h3', null, fish.name), button(t('refresh'), refresh, 'dm-quiet')),
        !item && (ui.view.settings.chatPermissions === true ? note(t('chatOn'), ' · ', t('chatExample', { name: fish.name })) : note(t('chatOff'), ' · ', t('chatWhere'))),
        note(t('roomSafety')),
        item ? h(MountEditor, { key: item.id, ui, fish, list, item, save, close: () => select('') }) : stack(
          field(t('pluginFilter'), query, filter, { type: 'search' }),
          split(toggle(t('pluginActive'), active, onlyActive), tag(t('matches', { count: matches.length }))),
          !matches.length && note(t(list.mounts.length ? 'noMatches' : 'pluginNone')),
          ...matches.map(p => button(h(React.Fragment, null,
            split(h('strong', null, p.title || p.id), tag(modeLabel(t, p.mode))),
            h('span', { className: 'dm-muted' }, p.id),
            h('span', { className: 'dm-muted' }, `${t('pluginGrants')} · ${grantsLabel(t, p.grants)}`),
            p.reason && h('span', { className: 'dm-muted' }, p.reason)), () => select(p.id), 'dm-plugins', { key: p.id }))))
    }

    function BackupPath({ t, path }) {
      const [message, announce] = useState('')
      async function copyPath() {
        try { await navigator.clipboard.writeText(path); announce('copiedPath') }
        catch { announce('selectPath') }
      }
      return stack(h('strong', null, t('backupPath')), h('code', { className: 'dm-copy', dir: 'ltr' }, path),
        row(button(t('copyPath'), copyPath), message && h('span', { role: 'status' }, t(message))), note(t('backupPrivate')))
    }

    // Paths are requested explicitly and never become part of a public view, a notification or the dock.
    function BackupLookup({ ui, migration = false }) {
      const { t, postDebug, view } = ui
      const [result, show] = useState(null)
      async function lookup() {
        show({ busy: true })
        const response = await postDebug(migration ? { action: 'migration' } : { action: 'backupLocation' })
        if (!response.ok || !response.view?.available || response.view.childRoom || response.view.workspace !== view.workspace ||
            response.view.homeRevision !== view.homeRevision) { show({ error: true }); return }
        show({ path: migration ? response.migration?.backup : response.path })
      }
      if (!result) return button(t(migration ? 'migrationBackup' : 'backupLatest'), lookup, 'dm-quiet')
      if (result.busy) return h('progress', { 'aria-label': t('working') })
      return stack(result.path ? h(BackupPath, { t, path: result.path }) :
        h('p', { role: 'status' }, t(result.error ? 'error' : 'backupEmpty')), button(t('close'), () => show(null), 'dm-quiet'))
    }

    function Home({ ui }) {
      const { t, view, visible } = ui
      if (!view.enabled) return h('section', { className: 'dm-card dm-stack dm-wash' },
        h(Fish, { size: 44, className: 'dm-icon' }), h('h2', null, t(view.bound ? 'paused' : 'welcome')),
        h('p', null, t(view.bound ? 'pauseHelp' : 'intro')),
        button(t(view.bound ? 'resume' : 'start'), ui.setup, 'dm-main'),
        view.bound && stack(note(t('debugHelp')), button(t('debugEnter'), () => ui.show({ kind: 'debug', paused: true, workspace: view.workspace }), '',
          { 'aria-haspopup': 'dialog', disabled: !view.workspace })),
        view.migration && h(BackupLookup, { ui, migration: true, key: view.migration.at }),
        !ui.receipt && h(BackupLookup, { ui }))
      if (!visible.active) return null
      return stack(note(t('familyGuide')), visible.cycle && h(Cycle, { ui }),
        split(h('h3', null, t('children')), note(`${visible.children.length} / ${view.settings.limit}`)),
        ...visible.children.map((fish, index) => h(Child, { key: fish.id, fish, ui, index })),
        !visible.children.length && card(note(t('waiting'))), note(t('familyTool')))
    }

    function Chat({ ui, fish, channel }) {
      const { act, t, time } = ui
      const [text, write] = useState('')
      const [messages, setMessages] = useState(null)
      const log = useRef(null)
      const group = channel === 'group'
      const read = async (quiet = false) => {
        const input = { action: 'history', id: fish.id, channel }
        const reply = quiet ? await ui.send(input, true) : await act(input)
        if (reply) setMessages(previous => JSON.stringify(previous) === JSON.stringify(reply.history) ? previous : reply.history)
      }
      // Each child/channel is a new keyed instance. A late reply cannot enter another thread.
      useEffect(() => {
        if (ui.stale) return
        void read()
        return ui.watch(() => read(true))
      }, [fish.id, channel, ui.watch, ui.stale])
      useLayoutEffect(() => { if (log.current) log.current.scrollTop = log.current.scrollHeight }, [messages])
      const post = async () => {
        if (fish.sleeping) return
        const reply = await act(policy.message(fish.id, channel, text))
        if (reply) { setMessages(reply.history); write('') }
      }
      const disabled = !messages || !text.trim()
      return stack(split(h('h3', null, fish.name), button(t('refresh'), () => read(), 'dm-quiet')),
        note(t('legacyHelp')), note(t(group ? 'groupHelp' : 'privateHelp'), ' ', t('historyHelp')),
        h('div', { className: 'dm-chat', role: 'log', ref: log, 'aria-label': t(channel) },
          messages?.length === 0 && note(t('empty')),
          messages?.map((m, i) => h('div', { key: `${i}:${m.at}`, className: m.from === 'user' ? 'dm-msg dm-me' : 'dm-msg' },
            note(m.from === 'child' ? fish.name : m.by ? t(authorKey(m.by)) : t(m.from === 'mother' ? 'mother' : 'me'),
              m.kind === 'help' && tag(t('helpMessage')), m.kind === 'work' && tag(t('workMessage')), ' · ', time(m.at)),
            h('p', { className: 'dm-copy' }, m.text)))),
        fish.sleeping ? note(t('sleepHelp')) : stack(area(t('message'), text, write),
          h('div', { className: 'dm-row dm-end' }, button(t(group ? 'askChild' : 'send'), post, 'dm-main', { disabled }))))
    }

    function Lesson({ ui, fish }) {
      const { t, act } = ui
      const { stage, goal, question, answer, revision } = fish.lesson
      const options = policy.choices(stage)
      const [reviewed, review] = useState(revision)
      const [selection, choose] = useState(options[0])
      const [drafts, setDrafts] = useState({})
      const changed = reviewed !== revision
      const step = options.includes(selection) ? selection : options[0]
      const text = drafts[step] || ''
      const write = value => setDrafts(all => ({ ...all, [step]: value }))
      const optional = step === 'retry' || step === 'pass'
      const submit = async () => {
        if (changed) return
        const result = await act({ action: 'lesson', id: fish.id, step, revision, text: text.trim() }, step === 'pass' ? 'passed' : 'saved')
        if (result) { setDrafts({}); choose(''); review(revision + 1) }
      }
      return stack(h('h3', null, fish.name), note(t('learning')), note(t('lessonHelp')),
        (stage === 'assigned' || stage === 'testing') && note(t('awaitWork')),
        goal && card(split(h('strong', null, t('current')), tag(t(stage))), h('p', { className: 'dm-copy' }, goal),
          question && note(t('question'), ' · ', question),
          answer && stack(note(t('answer')), h('p', { className: 'dm-copy' }, answer))),
        changed && card(note(t('newerLesson')), button(t('reviewLesson'), () => { setDrafts({}); choose(''); review(revision) })),
        row(...options.map(key => button(t(key), () => choose(key), '', { key, 'aria-pressed': step === key }))),
        step === 'goal' && goal && stage !== 'passed' && note(t('newGoal')),
        area(t(`${step}Help`), text, write, step === 'goal' ? 160 : step === 'pass' ? 500 : 2000, 5),
        button(t(step), submit, 'dm-main', { disabled: changed || (!optional && !text.trim()) }))
    }

    function Modal({ ui, modal }) {
      const { t, busy, act, go } = ui
      const dialog = useRef(null)
      const [keep, setKeep] = useState(false)
      const [used, markUsed] = useState(false)
      useLayoutEffect(() => {
        const el = dialog.current
        el.showModal()
        return () => el.close()
      }, [])
      const title = t(modal.kind === 'enable' ? (ui.view.bound ? 'resume' : 'bind') : modal.kind)
      const confirm = async () => {
        const deleting = modal.kind === 'release'
        if (deleting) markUsed(true)
        const result = await act(deleting
          ? policy.release(modal, keep)
          : { action: 'settings', patch: { enabled: false } }, deleting ? 'released' : 'paused')
        if (result) {
          if (keep && result.keepsake) ui.remember(result.keepsake)
          go('home')
        }
      }
      return h('dialog', { className: modal.kind === 'enable' ? 'dsh-mother-dialog dm-setup' : 'dsh-mother-dialog', ref: dialog, 'aria-label': title,
        onCancel: event => { event.preventDefault(); if (!busy) ui.show(null) } },
      stack(h('h2', null, title), feedback(ui),
        ui.stale && !busy && button(t('close'), () => ui.show(null)),
        h('fieldset', { disabled: Boolean(busy || ui.stale) }, modal.kind === 'enable' ? h(Configuration, { ui, setup: true }) : stack(
          modal.kind === 'release' ? stack(h('strong', null, modal.name), h('p', null, modal.description), note(t('unregister')),
            h('p', { className: 'dm-error' }, t('irreversible')), toggle(t('keep'), keep, setKeep),
            keep && (modal.keepsake ? h(Keepsake, { t, value: modal.keepsake }) : note(t('recheck')))) : note(t('pauseHelp')),
          used && !busy && note(t('recheck')),
          h('div', { className: 'dm-row dm-end' }, button(t('cancel'), () => ui.show(null)),
            button(title, confirm, 'dm-danger', { disabled: used || (keep && !modal.keepsake) }))))))
    }

    function Keepsake({ t, value, close }) {
      const [url, setUrl] = useState('')
      useEffect(() => {
        const local = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }))
        setUrl(local)
        return () => URL.revokeObjectURL(local)
      }, [value])
      return card(h('strong', null, value.name), split(url && h('a', { className: 'dm-link', href: url, download: 'dsh-mother-keepsake.json' }, t('keepsake')),
        close && button(t('close'), close, 'dm-quiet')), note(t(close ? 'downloadHelp' : 'beforeRelease')))
    }

    const debugTerms = {
      月经期: 'debugMenstrual', 卵泡期: 'debugFollicular', 排卵期: 'debugOvulation', 黄体期: 'debugLuteal',
      隐孕期: 'debugStatus_hidden', 孕早期: 'debugEarly', 孕中期: 'debugMiddle', 孕晚期: 'debugLate', 待产期: 'debugStatus_due',
      产后恢复期: 'debugStatus_recovery', 休养期: 'debugStatus_loss', 隐性休养期: 'debugStatus_hiddenLoss',
      平稳: 'debugStable', 疲劳: 'debugTired', 过劳: 'debugExhausted',
    }
    function debugTime(locale, zone) {
      const format = new Intl.DateTimeFormat(locale, { timeZone: zone, dateStyle: 'medium', timeStyle: 'medium' })
      return ms => Number.isFinite(ms) ? format.format(ms) : '—'
    }
    function DebugReadings({ t, locale, d, time }) {
      const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumSignificantDigits: 6 })
      const chance = x => Number.isFinite(x) ? percent.format(x) : '—'
      const roll = x => Number.isFinite(x) ? x.toLocaleString(locale, { maximumSignificantDigits: 17 }) : t('debugNoRoll')
      const term = text => !locale.startsWith('zh') && Object.hasOwn(debugTerms, text) ? t(debugTerms[text]) : text
      const grid = (...pairs) => h('dl', { className: 'dm-debug-grid' }, ...pairs.filter(Boolean).map(([key, value]) =>
        h('div', { key }, h('dt', { className: 'dm-muted' }, t(key)), h('dd', null, value))))
      const { last } = d
      const wait = inspector.duration(d.waitMs)
      return stack(card(
        split(h('strong', null, t('debugClock'), ' · ', time(d.at)), tag(t(d.mode))), note(d.timezone),
        grid(['debugState', t(`debugStatus_${d.status}`)], ['debugPhase', term(d.phase)], ['debugFatigue', term(d.fatigue)],
          ['children', `${d.count} / ${d.limit}`], ['contraception', t(d.contraception ? 'debugOn' : 'debugDisabled')],
          Number.isFinite(d.noticedAt) && ['debugNoticed', time(d.noticedAt)], Number.isFinite(d.dueAt) && ['due', time(d.dueAt)],
          Number.isFinite(d.restEnd) && ['debugRestEnd', time(d.restEnd)])),
      card(h('h3', null, t('debugChecks')),
        grid(['debugChance', chance(d.chance)], ['debugMisses', d.misses], ['debugWait', wait ? t('debugDuration', wait) : '—'],
          ['debugPeak', t('debugMinutes', { minutes: d.peak.toLocaleString(locale) })], ['debugRisk', chance(d.risk)], ['debugRiskRoll', roll(d.riskRoll)]),
        split(h('strong', null, t('debugLast')), note(last ? time(last.at) : t('debugNone'))),
        last && grid(['debugState', row(tag(t(last.success ? 'debugSuccess' : 'debugMiss')),
          last.forced ? tag(t('debugForced')) : last.roll === null && tag(t('debugGuaranteedDraw')))],
        ['debugLastChance', chance(last.chance)], ['debugRoll', roll(last.roll)])))
    }

    // A native modal on top of the inspector keeps focus on the decision. Never
    // put a destructive default on Enter or let a second tap accept a new plan.
    function DebugReview({ t, d, time, workspace, review, blocked, cancel, confirm, refresh, close }) {
      const dialog = useRef(null)
      const [ready, arm] = useState(false), [expired, expire] = useState(false)
      const [phrase, type] = useState('')
      const { name, plan, op } = review
      const reset = op === 'resetHome'
      useLayoutEffect(() => {
        const el = dialog.current
        el.showModal()
        const delay = setTimeout(() => arm(true), 550)
        const timer = plan && setTimeout(() => expire(true), Math.max(0, plan.until - Date.now()))
        return () => { clearTimeout(delay); clearTimeout(timer); el.close() }
      }, [])
      const title = reset ? t('resetTitle') : plan ? t('debugConfirm') : name
      return h('dialog', { className: 'dsh-mother-dialog', ref: dialog, 'aria-label': title,
        onCancel: e => { e.preventDefault(); e.stopPropagation(); cancel() } },
      stack(h('h2', null, title), reset ? stack(
        h('p', { className: 'dm-copy' }, t('workspace'), ' · ', workspace),
        h('strong', { className: 'dm-error' }, t('resetScope')), note(t('resetHelp')),
        h(BackupPath, { t, path: plan.path }), note(t('debugUntil'), ' · ', time(plan.until), ' · ', d.timezone),
        field(t('resetPrompt', { phrase: plan.phrase }), phrase, type,
          { dir: 'ltr', spellCheck: false, autoCapitalize: 'characters', disabled: expired || blocked })) : plan ? stack(
        h('strong', null, t('debugAction'), ' · ', name), h('p', { className: 'dm-copy' }, t('workspace'), ' · ', workspace),
        note(t('debugClock'), ' · ', time(d.at), ' · ', d.timezone),
        h('p', null, t('debugAfter'), ' · ', time(plan.afterAt)),
        plan.step === 'exhausted' && h('p', { className: 'dm-error' }, t('debugRiskNote')),
        h('p', null, t(plan.delivery ? 'debugDelivery' : 'debugPossible')),
        h('p', null, t('debugAuto', { state: t(d.auto ? 'debugOn' : 'debugDisabled') })),
        h('strong', { className: 'dm-error' }, t('irreversible')), note(t('debugUntil'), ' · ', time(plan.until))) :
        stack(note(t('debugSlotHelp')), op === 'reset' && note(t('debugResetHelp'))),
      (expired || blocked) && h('p', { role: 'alert' }, t(expired ? 'debugTicketExpired' : 'stale')),
      row(button(t('cancel'), cancel), (expired || blocked) ? button(t('refresh'), refresh, 'dm-main') :
        button(reset ? t('resetConfirm') : t('debugApply', { name }), () => confirm(phrase), 'dm-danger',
          { disabled: !ready || (reset && phrase !== plan.phrase) })),
      button(t('debugExit'), close, 'dm-quiet')))
    }

    function DebugPanel({ ui, locale, postDebug, close }) {
      const { t, view, send } = ui
      const dialog = useRef(null), owner = useRef(null)
      const [d, update] = useState(null), [review, ask] = useState(null)
      const [busy, mark] = useState(true), [error, fail] = useState(''), [notice, inform] = useState('')
      const live = d?.target === 'live'
      const blocked = Boolean(busy || error || ui.stale)
      const time = d && debugTime(locale, d.timezone)
      const label = (op, step) => step ? t(`debugStep_${step}`) : t({
        save: d?.savedAt == null ? 'debugSave' : 'debugOverwrite', load: 'debugLoad', reset: 'debugReset',
        live: 'debugToLive', sandbox: 'debugToSandbox',
      }[op])
      function release(slot) {
        clearTimeout(slot.timer)
        const input = inspector.input('close', slot)
        slot.token = slot.pendingTarget = null
        if (input) void postDebug(input)
      }
      function expire(slot) {
        if (owner.current !== slot) return
        release(slot); ask(null); update(null); inform(''); fail(t('debugExpired'))
      }
      async function run(op, step, phrase) {
        const slot = owner.current
        if (!slot || slot.busy || (blocked && !['open', 'refresh', 'cancel'].includes(op))) return
        const input = inspector.input(op, d, step, review?.plan, Date.now(), phrase)
        ask(null); inform('')
        if (!input) { fail(t(op === 'apply' || op === 'resetHome' ? 'debugTicketExpired' : 'debugFailure')); return }
        slot.busy = true; mark(true); fail('')
        if (op === 'open') { release(slot); update(null) }
        if (op === 'live' || op === 'sandbox') slot.pendingTarget = op
        const result = await postDebug(input)
        if (op === 'resetHome' && result.ok && result.view?.available && result.view.workspace === view.workspace &&
            !result.view.bound && result.view.homeRevision && result.view.homeRevision !== view.homeRevision &&
            result.backup?.path === review.plan.path && typeof result.backup.synced === 'boolean') {
          // The Host already revoked all tokens. Even if this dialog was closed in flight,
          // forget the old generation in every local panel, not just the panel that submitted.
          clearTimeout(slot.timer); slot.token = null
          ui.archived(view.homeRevision, result.view.homeRevision, result.backup)
          return
        }
        if (op === 'resetHome' && (result.transport || result.ok)) {
          // The generation may have changed even if the server reply was lost.
          // Keep the planned path, not a success claim, across a public reread.
          ui.unconfirmed(view.workspace, review.plan.path)
          if (slot === owner.current) close()
          void send({ action: 'view' })
          return
        }
        // Refresh with a separate public read, even if a live write lost its
        // reply. No ticket, private error, or inspector result enters the feed.
        const revoked = [401, 403, 404].includes(result.status) || result.error === copy.debugEnded[0] ||
          (result.ok && (!result.view.bound || !result.view.available || result.view.workspace !== view.workspace ||
            result.view.homeRevision !== view.homeRevision || result.view.enabled !== view.enabled))
        if (op === 'apply' || op === 'resetHome' || op === 'refresh' || ui.stale || revoked) void send({ action: 'view' })
        if (op === 'open') slot.token = result.debug?.token
        if (slot !== owner.current) { release(slot); return }
        slot.busy = false; mark(false)
        if (revoked || !slot.token || !inspector.matches(input, result, view.workspace, slot.pendingTarget)) {
          if (revoked || !slot.token || result.ok) { release(slot); update(null) }
          const key = ['debugChanged', 'debugEnded', 'debugInvalid', 'debugNewSave', 'debugPending', 'debugDelivered', 'resetBusy', 'resetFailed'].find(k => result.error === copy[k][0])
          fail(key ? t(key) : result.error || t('debugFailure'))
          return
        }
        slot.pendingTarget = null
        clearTimeout(slot.timer)
        slot.timer = setTimeout(() => expire(slot), 30 * 60_000)
        update(result.debug)
        if (op === 'prepareReset') {
          if (!inspector.validReset(result.resetPlan, Date.now())) { fail(t('debugTicketExpired')); return }
          ask({ op: 'resetHome', plan: result.resetPlan })
        } else if (op === 'plan') {
          if (!inspector.input('apply', result.debug, step, result.plan, Date.now())) { fail(t('debugTicketExpired')); return }
          ask({ op: 'apply', name: label(op, step), plan: result.plan })
        } else if (op === 'refresh') inform(t('debugUpdated'))
        else if (['step', 'apply', 'save', 'load', 'reset'].includes(op)) inform(t('debugDone', { name: label(op, step) }))
      }
      useLayoutEffect(() => {
        const el = dialog.current
        const slot = owner.current = {}
        el.showModal()
        // Only an explicit entry mounts this component. Skip abandoned mounts,
        // including React's development-only effect replay.
        queueMicrotask(() => { if (owner.current === slot) void run('open') })
        return () => { owner.current = null; release(slot); el.close() }
      }, [])
      useLayoutEffect(() => { dialog.current.scrollTop = 0 }, [d?.target])
      const refresh = () => run(d ? 'refresh' : 'open')
      const choose = op => ask({ op, name: label(op) })
      const controls = keys => h('div', { className: 'dm-debug-grid' }, ...keys.filter(key => !live || key !== 'chat').map(step =>
        button(label('step', step), () => run(live ? 'plan' : 'step', step), live ? 'dm-danger' : '', {
          key: step, disabled: !inspector.allowed(d, step), 'aria-haspopup': live ? 'dialog' : undefined,
        })))
      return h('dialog', { ref: dialog, className: 'dsh-mother-dialog dm-debug', 'aria-label': t('debugMode'),
        onCancel: e => { e.preventDefault(); e.stopPropagation(); close() },
        onKeyDown: e => { if (e.repeat && ['Enter', ' '].includes(e.key)) e.preventDefault() },
        onClickCapture: e => { if (e.detail > 1) e.stopPropagation() } },
      h('div', { className: 'dm-debug-head dm-stack' },
        split(row(h('h2', null, t('debugMode')), d && h('strong', { className: live ? 'dm-error' : 'dm-tag' }, t(d.target))),
          row(button(t('debugExit'), close), button(t(d ? 'refresh' : 'debugEnter'), refresh, 'dm-quiet', { disabled: busy }))),
        busy && h('progress', { 'aria-label': t('working') }),
        (error || ui.stale) ? h('div', { role: 'alert', className: 'dm-error dm-scroll' }, error || t('stale'),
          error && d && stack(note(t('debugFailure')), button(t('debugReopen'), () => run('open'), '', { disabled: busy }))) :
          notice && h('p', { role: 'status' }, notice)),
      d && h('fieldset', { className: 'dm-debug-body', disabled: blocked || Boolean(review) }, stack(
        live ? h('section', { className: 'dm-card dm-debug-live dm-stack' },
          split(h('strong', { className: 'dm-error' }, t('live')), button(t('debugToSandbox'), () => run('sandbox'))),
          note(t('workspace'), ' · ', view.workspace), h('p', null, t(view.enabled ? 'debugLiveHelp' : 'debugPaused'))) :
          stack(h('p', null, t('sandboxHelp')), note(t(view.enabled ? 'sandboxRunning' : 'sandboxPaused')), note(t('debugIdle'))),
        h(DebugReadings, { t, locale, d, time }),
        (!live || view.enabled) && card(h('h3', null, t('debugTiming')), note(t('debugGuaranteed')), controls(inspector.clock)),
        (!live || view.enabled) && card(h('h3', null, t('debugEvents')), note(t('debugRiskNote')), controls(inspector.events)),
        !live && card(h('h3', null, t('debugSlot')),
          note(Number.isFinite(d.savedAt) ? `${t('debugSavedAt')} · ${time(d.savedAt)} · ${d.timezone}` : t('debugEmpty')),
          note(t('debugSlotHelp')), note(t('debugResetHelp')),
          row(...['save', 'load', 'reset'].map(op => button(label(op), () => choose(op), op === 'reset' ? 'dm-danger' : '',
            { key: op, disabled: !inspector.input(op, d), 'aria-haspopup': 'dialog' })))),
        !live ? card(h('h3', null, t('live')), note(t('workspace'), ' · ', view.workspace), h('p', null, t('debugLiveIntro')),
          note(t('debugResetRoute')), button(t('debugToLive'), () => run('live'), 'dm-danger')) :
          h('section', { className: 'dm-card dm-debug-live dm-stack' }, h('h3', null, t('resetTitle')),
            h('p', null, t('resetScope')), note(t('resetHelp')),
            button(t('resetTitle'), () => run('prepareReset'), 'dm-danger', { 'aria-haspopup': 'dialog' }), h(BackupLookup, { ui })))),
      d && review && h(DebugReview, { t, d, time, workspace: view.workspace, review, blocked, close, refresh,
        cancel: () => review.plan ? run('cancel') : ask(null), confirm: phrase => run(review.op, review.plan?.step, phrase) }))
    }

    // The receipt survives only a generation change in this particular panel. All other
    // drafts, dialogs, private threads and object URLs are unmounted with the old Panel.
    function SessionPanel({ retire, ...props }) {
      const [receipt, set] = useState(null)
      const generation = props.state.view?.homeRevision
      function archived(previous, current, backup) {
        set({ ...backup, generation: current })
        retire(previous)
      }
      const showReceipt = receipt?.uncertain ? receipt.workspace === props.state.view?.workspace : receipt?.generation === generation
      return h(Panel, { ...props, key: generation || 'pending', archived,
        unconfirmed: (workspace, path) => set({ workspace, path, uncertain: true }),
        receipt: showReceipt ? receipt : null, dismiss: () => set(null) })
    }

    function Panel({ state, t, locale, onExit, asView, openRoom, postDebug, archived, unconfirmed, receipt, dismiss }) {
      const { view, busy, send } = state
      const [page, navigate] = useState({ kind: 'home' })
      const [modal, show] = useState(null)
      const [notice, notify] = useState('')
      const [keepsakes, setKeepsakes] = useState([])
      const visible = policy.visible(view)
      const go = (kind, id) => {
        show(null)
        navigate({ kind, id, pregnancyRevision: kind === 'story' && id === undefined ? policy.pregnancy(visible.cycle) : undefined })
      }
      const act = async (input, done) => {
        notify('')
        const result = await send(input)
        if (result && done) notify(input.action === 'release' && result.pending ? 'deleting' :
          input.action === 'release' && result.preserved ? 'preserved' : done)
        return result
      }
      const settings = Boolean(view?.enabled && view.available && page.kind === 'settings')
      const fish = visible.children.find(child => child.id === page.id && (!child.sleeping || page.kind !== 'lesson'))
      const story = page.kind === 'story' && (page.id === undefined
        ? page.pregnancyRevision && page.pregnancyRevision === policy.pregnancy(visible.cycle) : Boolean(fish))
      useEffect(() => {
        if (page.kind === 'story' && !story) navigate({ kind: 'home' })
      }, [page.kind, story])
      const home = !fish && !settings && !story
      const immersive = view?.available && view.enabled && !visible.active
      const modalVisible = modal && view?.available && (modal.kind === 'debug' ? view.bound && (modal.paused ? !view.enabled : settings) && modal.workspace === view.workspace : modal.kind === 'enable' ? !view.enabled :
        modal.kind === 'pause' ? view.enabled : visible.children.some(child => child.id === modal.id))
      useEffect(() => {
        if (modal && !modalVisible) show(null)
      }, [modal, modalVisible])
      const ui = {
        ...state, t, act, go, show, visible, openRoom, postDebug, archived, unconfirmed, receipt, remember: item => setKeepsakes(list => [...list, item]),
        async setup() {
          // Check the current session at the time of review, not when its dock first mounted.
          const result = await act({ action: 'view' })
          if (result?.view.available && !result.view.enabled) show({ kind: 'enable', review: JSON.stringify(policy.expected(result.view)) })
        },
        number: n => Number(n).toLocaleString(locale),
        time: (ms, full = false) => Number.isFinite(ms) ? new Date(ms).toLocaleString(locale, {
          timeZone: view?.settings?.timezone, ...(full ? { year: 'numeric', timeZoneName: 'short' } : {}),
          month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
        }) : '—',
      }
      const refresh = () => act({ action: 'view' })
      const className = onExit ? 'dsh-mother dm-page' : asView ? 'dsh-mother dm-view' : 'dsh-mother'
      // No setup, settings, archives, legacy dialogs or sibling data on the child side.
      if (view?.childRoom) return h('div', { className, 'aria-busy': Boolean(busy) }, h('style', null, css),
        h('div', { className: 'dm-head' }, onExit && button(t('toChat'), onExit, 'dm-quiet'), h('strong', null, t('title'), version()),
          button(t('refresh'), refresh, 'dm-quiet', { disabled: Boolean(busy) })), feedback(ui),
        h('div', { className: 'dm-body' }, card(h('h2', null, t('childIdentity', { name: view.childRoom.name })),
          !state.stale && !state.error && h('p', null, t(policy.childNotice(view) || 'childHelp')), note(t('roomSafety')))))
      return h('div', { className, 'aria-busy': Boolean(busy) }, h('style', null, css),
        h('div', { className: 'dm-head' },
          home && onExit && button(t('toChat'), onExit, 'dm-quiet'),
          !home && button(t('back'), () => go('home'), 'dm-quiet', { disabled: Boolean(busy) }),
          (onExit || !(immersive && home)) && h('strong', null, t(home ? 'title' : page.kind), version()),
          !onExit && immersive && home && version(),
          (!immersive || settings) && ((!fish && !story) || page.kind === 'lesson') && button(t('refresh'), refresh, 'dm-quiet', { disabled: Boolean(busy) }),
          home && view?.enabled && view.available && button(t('settings'), () => go('settings'), '', { disabled: Boolean(busy) })),
        !modalVisible && feedback(ui),
        !modalVisible && !busy && !state.error && policy.showNotice(notice, view, immersive) && h('div', { className: 'dm-feedback', role: 'status' },
          split(t(notice), button(t('close'), () => notify(''), 'dm-quiet'))),
        h('div', { className: 'dm-body', key: `${page.kind}:${page.id || ''}` },
          receipt?.uncertain && view?.available && card(
            split(h('strong', { role: 'alert' }, t('resetUncertain')), button(t('close'), dismiss, 'dm-quiet')),
            note(t('resetExpected')), h('code', { className: 'dm-copy', dir: 'ltr' }, receipt.path), h(BackupLookup, { ui })),
          receipt && !receipt.uncertain && view?.available && !view.bound && card(
            split(h('strong', { role: receipt.synced ? 'status' : 'alert' }, t(receipt.synced ? 'resetDone' : 'resetUnsynced')),
              button(t('close'), dismiss, 'dm-quiet')), h(BackupPath, { t, path: receipt.path })),
          h('fieldset', { disabled: Boolean(busy || state.stale) }, stack(
            view && (!view.available || (view.error && (!immersive || settings))) && h('div', { role: 'alert' }, view.error || t('unavailable')),
            view?.available && !immersive && keepsakes.map(value => h(Keepsake, {
              key: value.id, t, value, close: () => setKeepsakes(list => list.filter(item => item !== value)),
            })),
            view?.available && (settings ? h(Configuration, { ui }) : story ? h(Story, { ui, fish, pregnancyRevision: page.pregnancyRevision, key: fish?.id || page.pregnancyRevision }) :
              !fish ? h(Home, { ui }) : page.kind === 'mounts' ? h(Mounts, { ui, fish, key: fish.id }) :
              page.kind === 'lesson' ? h(Lesson, { ui, fish, key: fish.id }) :
                h(Chat, { ui, fish, channel: page.kind, key: `${fish.id}:${page.kind}` }))))),
        modalVisible && (modal.kind === 'debug'
          ? h(DebugPanel, { ui, locale, postDebug, close: () => show(null) })
          : h(Modal, { ui, modal, key: modal.review || modal.kind })))
    }

    return {
      inject: ['slots', 'locale', 'layout', 'sidebarRightTabs', 'sidebarRight', 'uiWorkspace', 'conversation'],
      apply(ctx) {
        const t = ctx.locale.bind(NS)
        const dictionary = index => Object.fromEntries(Object.entries(copy).map(([key, pair]) => [key, pair[index]]))
        ctx.effect(() => ctx.locale.register(NS, { zh: dictionary(0), en: dictionary(1) }))
        const feeds = createFeeds(ctx)
        ctx.effect(() => () => feeds.dispose())
        ctx.effect(() => ctx.sidebarRightTabs.register({
          id: NS, kind: NS, title: () => t('title'),
          guide: [{ id: NS, order: 55, title: () => t('title'), description: () => t('guide'), icon: Fish }],
        }))
        function Family(props) {
          const state = feeds.useFamily(props, true)
          const postDebug = input => request(ctx, props.sessionId, input)
          const openRoom = ctx.uiWorkspace?.openWorkspace && (id => ctx.uiWorkspace.openWorkspace(id, undefined, { agentPreset: 'family-fish' }))
          return h(SessionPanel, { key: state.scope, state, t: props.t, locale: ctx.locale.getLocale().active,
            onExit: props.onExit, asView: props.asView, openRoom, postDebug, retire: feeds.retire })
        }
        function FamilyView(props) {
          return h(Family, { ...props, asView: true })
        }
        const toChat = () => ctx.layout.selectPanel(null)
        function FamilyPage(props) {
          // The root panel gets its current chat from the host, never from a guessed or cached id.
          if (props.sessionId) return h(Family, { ...props, onExit: toChat })
          const { t } = props
          return h('div', { className: 'dsh-mother dm-page' }, h('style', null, css),
            h('div', { className: 'dm-head' }, button(t('toChat'), toChat, 'dm-quiet'), h('strong', null, t('title'), version())),
            h('div', { className: 'dm-body' }, card(h(Fish, { size: 36, className: 'dm-icon' }), h('p', null, t('noSession')))))
        }
        function ChildGate(props) {
          const { sessionId, t } = props
          const state = feeds.useFamily(props)
          const { view } = state
          const { message, blocked, waiting } = policy.childGate(sessionId, state)
          // The host's placeholder is one line in an active chat. Keep the instructions in the notice.
          const reason = blocked && t('roomBlocked')
          useLayoutEffect(() => {
            if (!blocked) return
            // Composer blocks are session-wide, not namespaced. Never replace or clear another plugin's block.
            const { blocks } = ctx.conversation
            const store = blocks.storeFor(sessionId)
            const own = { reason }
            const block = () => { if (store.getSnapshot() === undefined) blocks.set(sessionId, own) }
            const unsubscribe = store.subscribe(block)
            block()
            return () => {
              unsubscribe()
              if (store.getSnapshot() === own) blocks.set(sessionId, undefined)
            }
          }, [sessionId, blocked, reason])
          if (!message) return null
          if (waiting) return h(MemoryFence, {
            key: `${state.scope}:${view.homeRevision}`, sessionId, state, t,
          })
          return h(RoomNotice, {
            title: view?.childRoom ? t('childIdentity', { name: view.childRoom.name }) : t('title'),
            text: t(message), busy: message === 'loading', error: message === 'roomCheckFailed',
            action: message !== 'loading' && button(t('refresh'), () => state.send({ action: 'view' }), '', { disabled: Boolean(state.busy) }),
          })
        }
        function Dock(props) {
          const { t, useMobile } = props
          const mobile = useMobile()
          const { view, stale } = feeds.useFamily(props)
          const { dock: hint, pending } = policy.visible(view)
          if (stale || !hint) return null
          return button(h(React.Fragment, null, h(Fish, { size: 17 }),
            h('span', { style: { minWidth: 0, maxWidth: mobile ? '5em' : undefined, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, hint),
            pending && h('i', { 'aria-hidden': true, style: { width: 6, height: 6, flexShrink: 0, borderRadius: '50%', background: 'var(--dsw-alias-state-error-primary)' } })),
          () => ctx.sidebarRight.openTab(NS), '', { title: `${t('title')} · ${hint}`, 'aria-label': `${t('title')} · ${hint}`,
            style: { display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0, maxWidth: 'min(180px,40vw)', padding: '3px 7px', cursor: 'pointer', border: 0, borderRadius: 8,
              background: 'var(--dsw-alias-bg-layer-1)', color: 'var(--dsw-alias-label-secondary)', fontSize: 12 } })
        }
        function register(name, identity, component) {
          ctx.effect(() => ctx.slots.inject(name, () => ctx.slots.register({ name, ...identity, locale: NS }, component)))
        }
        register('main', {
          key: NS, children: { 'main.dsh-mother': { kind: 'single', scope: 'session-maybe' } },
        }, ({ renderSlot }) => renderSlot('main.dsh-mother', {}))
        register('main.dsh-mother', {}, FamilyPage)
        register('sidebar.panellist', { id: NS, order: 8, label: () => t('title') }, Fish)
        register('sidebar.right.pane.tab', { key: NS }, Family)
        register('sidebar.right.pane.tab.title', { key: NS }, ({ t }) => t('title'))
        register('conversation.view', { id: NS, order: 15, label: () => t('title') }, FamilyView)
        register('conversation.input.dock', { id: NS, order: -20 }, ChildGate)
        register('conversation.composer.dock', { id: NS, order: 55 }, Dock)
      },
    }
  },
})
