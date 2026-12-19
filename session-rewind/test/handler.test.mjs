import { createRequire } from 'node:module'

const require_ = createRequire(import.meta.url)
const plugin = await import('../index.js')

/** Captured command definition from apply(). */
let captured
const services = new Map()

function makeCtx() {
  const ctx = {
    effect(fn) {
      const disposer = typeof fn === 'function' ? fn() : fn
      return disposer
    },
    commands: {
      register(definition) {
        captured = definition
        return () => {}
      },
    },
    get(key) {
      return services.get(key)
    },
  }
  // The real Host context exposes declared inject services as properties.
  Object.defineProperty(ctx, 'agents', { get: () => services.get('agents') })
  return ctx
}

// Install stub services.
const events = [
  { type: 'turn/start', seq: 0, data: { turn: 0 } },
  { type: 'system/message', seq: 1, data: { turn: 0, step: 0, message: { id: 'sys1', content: [], source: { kind: 'system-prompt' } } } },
  { type: 'user/message', seq: 2, data: { id: 'm-first', role: 'user', content: [{ type: 'text', text: '第一条' }], source: { kind: 'user' } } },
  { type: 'assistant/message', seq: 3, data: { turn: 0, step: 0, message: { id: 'a1', content: [], source: { kind: 'model', provider: 'p', model: 'm' } }, stream: [] } },
  { type: 'user/message', seq: 4, data: { id: 'm-second', role: 'user', content: [{ type: 'text', text: '第二条' }], source: { kind: 'user' } } },
  { type: 'user/message', seq: 5, data: { id: 'm-ctx', role: 'user', content: [], source: { kind: 'skill' } } },
]

const calls = { fork: [], createFromData: [], archive: [], mounted: [], attached: [] }
const childData = {
  fork(childId, options) {
    calls.fork.push({ childId, options })
    return { id: childId, ...options }
  },
}
services.set('sessionQuery', {
  async observeSession(sessionId) {
    calls.observed = sessionId
    return {
      header: { id: sessionId },
      events,
      projections: { values: { agentPreset: 'preset-src' } },
      data: childData,
      [Symbol.dispose]() {
        calls.disposed = true
      },
    }
  },
})
services.set('agents', {
  async createFromData(child, options) {
    calls.createFromData.push({ child, options })
  },
})
services.set('agentPresets', {
  async resolve(presetId) {
    calls.resolved = presetId
    return { id: presetId ?? 'preset-default' }
  },
  async mount(agentCtx, presetId) {
    calls.mounted.push(presetId)
  },
})
services.set('agentDefaultModel', {
  currentSelection() {
    return { provider: 'prov', model: 'mod', reasoningEffort: 'low' }
  },
})
services.set('workspaceRegistry', {
  list() {
    return services.get('__workspaces') ?? []
  },
  async archiveSession(sessionId, options) {
    calls.archive.push({ sessionId, options })
  },
})
services.set('__workspaces', [
  {
    id: 'ws-1',
    sessionIds: ['session-test'],
    async attachSession(sessionId) {
      calls.attached.push(sessionId)
    },
  },
])

const ctx = makeCtx()
plugin.apply(ctx)
if (captured === undefined) throw new Error('command was not registered')
if (captured.name !== 'session-rewind') throw new Error(`wrong command name: ${captured.name}`)

const invocation = (rawInput) => ({ agent: { session: { id: 'session-test' } }, rawInput })

function check(label, condition) {
  if (!condition) throw new Error(`FAILED: ${label}`)
  console.log(`ok - ${label}`)
}

// 1. Happy path with client-minted childId.
let result = await captured.handler(invocation(JSON.stringify({ messageId: 'm-second', childId: 'session-aaaa-bbbb-cccc-dddd' })))
check('happy path returns success', result.kind === 'success')
check('fork cut is the boundary before the message', calls.fork.at(-1)?.options?.at === 3)
check('fork child id passes through', calls.fork.at(-1)?.childId === 'session-aaaa-bbbb-cccc-dddd')
check('fork meta carries rewind origin', calls.fork.at(-1)?.options?.meta?.origin === 'rewind')
check('fork meta carries parentSession', calls.fork.at(-1)?.options?.meta?.parentSession === 'session-test')
check('source preset read from projections', calls.resolved === 'preset-src')
check('fork meta carries the resolved preset', calls.fork.at(-1)?.options?.meta?.agentPreset === 'preset-src')
const created = calls.createFromData.at(-1)
check('child agent created from data', created?.child.id === 'session-aaaa-bbbb-cccc-dddd')
check('createFromData runs in create mode', created?.options?.mode === 'create')
check('setup mounts the preset in the child scope', typeof created?.options?.setup === 'function')
await created?.options?.setup?.({})
check('preset mounted exactly once per create', calls.mounted.at(-1) === 'preset-src')
check('agentOptions exposes live provider getter', created?.options?.agentOptions?.provider === 'prov')
check('agentOptions exposes live model getter', created?.options?.agentOptions?.model === 'mod')
check('agentOptions exposes live effort getter', created?.options?.agentOptions?.reasoningEffort === 'low')
check('source archive deferred to the client', calls.archive.length === 0)
check('child attached to the source workspace', calls.attached.at(-1) === 'session-aaaa-bbbb-cccc-dddd')
check('success text names no workspace warning', !/未分组/.test(result.text ?? ''))
check('observation disposed', calls.disposed === true)

// 2. Host-minted child id when none supplied.
result = await captured.handler(invocation(JSON.stringify({ messageId: 'm-second' })))
check('minted child id used', /^session-[0-9a-f-]+$/.test(calls.fork.at(-1)?.childId ?? ''))

// 3. First user message: the child keeps the pre-turn prefix (boundary 1).
result = await captured.handler(invocation(JSON.stringify({ messageId: 'm-first' })))
check('rewind before the first message succeeds', result.kind === 'success')
check('first-message boundary keeps the opening prefix', calls.fork.at(-1)?.options?.at === 1)

// 4. Unknown message id.
result = await captured.handler(invocation(JSON.stringify({ messageId: 'nope' })))
check('unknown messageId errors', result.kind === 'error' && /不存在/.test(result.text))

// 5. Injected context message is not a rewind target.
result = await captured.handler(invocation(JSON.stringify({ messageId: 'm-ctx' })))
check('injected context rejected', result.kind === 'error' && /用户直接发送/.test(result.text))

// 6. Invalid JSON.
result = await captured.handler(invocation('not json'))
check('invalid JSON errors', result.kind === 'error' && /JSON/.test(result.text))

// 7. Missing messageId.
result = await captured.handler(invocation('{}'))
check('missing messageId errors', result.kind === 'error' && /messageId/.test(result.text))

// 8. Subagent source rejected.
const realObserve = services.get('sessionQuery').observeSession
services.get('sessionQuery').observeSession = async () => ({
  header: { id: 'session-test', origin: 'subagent' },
  events,
  projections: { values: {} },
  data: childData,
  [Symbol.dispose]() {},
})
result = await captured.handler(invocation(JSON.stringify({ messageId: 'm-second' })))
check('subagent session rejected', result.kind === 'error' && /子代理/.test(result.text))

// 9. Deployment without an agent preset roster composes no preset.
services.get('sessionQuery').observeSession = realObserve
services.delete('agentPresets')
result = await captured.handler(invocation(JSON.stringify({ messageId: 'm-second' })))
check('no roster: rewind still succeeds', result.kind === 'success')
check('no roster: meta names no preset', calls.fork.at(-1)?.options?.meta?.agentPreset === undefined)
check('no roster: createFromData carries no setup', calls.createFromData.at(-1)?.options?.setup === undefined)

// 10. createFromData failure archives the half-created child (M2 rollback).
services.set('agentPresets', { async resolve(presetId) { return { id: presetId ?? 'preset-default' } }, async mount() {} })
services.get('agents').createFromData = async () => {
  throw new Error('loop exploded')
}
result = await captured.handler(invocation(JSON.stringify({ messageId: 'm-second' })))
check('createFromData failure returns error', result.kind === 'error' && /启动其 Agent 失败/.test(result.text))
check('failed child rolled back to archive', calls.archive.at(-1)?.sessionId === calls.fork.at(-1)?.childId)
services.get('agents').createFromData = async () => {}

// 11. Unattached source: the workspace is found through the parentSession lineage.
services.get('sessionQuery').observeSession = async () => ({
  header: { id: 'session-stray', parentSession: 'session-root' },
  events,
  projections: { values: { agentPreset: 'preset-src' } },
  data: childData,
  [Symbol.dispose]() {},
})
services.get('sessionQuery').traceSession = async () => ({ ancestors: [{ header: { id: 'session-root' } }] })
services.set('__workspaces', [
  {
    id: 'ws-root',
    sessionIds: ['session-root'],
    async attachSession(sessionId) {
      calls.attached.push(sessionId)
    },
  },
])
result = await captured.handler(invocation(JSON.stringify({ messageId: 'm-second' })))
check('lineage fallback returns success', result.kind === 'success')
check('child attached to the ancestor workspace', calls.attached.at(-1) === calls.fork.at(-1)?.childId)

// 12. Source outside every workspace: the child stays in Ungrouped, noted in the text.
services.set('__workspaces', [])
result = await captured.handler(invocation(JSON.stringify({ messageId: 'm-second' })))
check('no workspace: rewind still succeeds', result.kind === 'success')
check('no workspace: text names the Ungrouped bucket', /未分组/.test(result.text))

console.log('ALL HANDLER CHECKS PASSED')
