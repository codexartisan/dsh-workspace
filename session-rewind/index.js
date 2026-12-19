/**
 * Host half of @local/session-rewind.
 *
 * Registers the `/session-rewind` human command. The handler rewinds one
 * conversation to before a selected user message: it forks the source
 * session's event log at that message's boundary into a new child session
 * carrying `origin: "rewind"` and `parentSession: <source>` — the semantics
 * `@deepseek-ai/dsh-session` documents for rewind children ("a child that
 * takes its source's place after a retracted message") — and then archives
 * the source so the child takes its place.
 *
 * The operation mirrors `sessionController.fork()` in
 * `@deepseek-ai/dsh-api-session-controller` (observeSession → data.fork at a
 * boundary → createFromData → workspace.attachSession) but bypasses that
 * Remote facade's `origin === 'side'` whitelist, which is why it lives in a
 * Host plugin. The source archive deliberately happens on the Client AFTER it
 * has switched to the child: the workspace browser clears the main view as
 * soon as the current session enters the archive set, so archiving while the
 * source is still displayed would flash a blank intermediate state.
 * The Agent composition helpers below mirror `ApiSessionAgentController`'s
 * private `presetForObservation`/`composeAgent`/`agentOptions` using plain
 * context services: that controller is constructed inline by the session
 * controller (not registered as a service), so `ctx.agents` — the AgentRegistry
 * that owns `createFromData` — exposes none of them.
 */
import { randomUUID } from 'node:crypto'

/** Host services this plugin resolves on the context. */
export const inject = ['commands', 'sessionQuery', 'agents', 'agentDefaultModel', 'agentPresets', 'workspaceRegistry']

const CHILD_ID_PATTERN = /^session-[0-9a-f-]{8,64}$/i

function errorResult(text) {
  return { kind: 'error', text }
}

function disposeObservation(observation) {
  if (observation === undefined || observation === null) return
  try {
    observation[Symbol.dispose]?.()
    return
  } catch {
    // Fall through to a plain dispose method, if any.
  }
  try {
    observation.dispose?.()
  } catch {
    // Already released; retention cleanup is best effort here.
  }
}

function parseRequest(rawInput) {
  const trimmed = rawInput.trim()
  if (trimmed === '') return {}
  let parsed
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return undefined
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined
  return parsed
}

/**
 * Mirror of `ApiSessionAgentController.presetForObservation`: the source
 * session's recorded Agent preset lives in its projection snapshot.
 * @param {SessionObservation} observation - all-projections observation.
 * @returns {string | undefined} the source session's preset, if any.
 */
function presetForObservation(observation) {
  return observation.projections?.values?.agentPreset ?? undefined
}

/**
 * Mirror of `ApiSessionAgentController.composeAgent`: resolve the preset
 * against the deployed roster and mount it in the child's setup scope. The one
 * omitted piece is dsh-agent's `installModelSelection` listener, which is not
 * reachable from a workspace-linked plugin without a bare-package import; it
 * only injects "[model changed]" context notices, while the child's model
 * route still follows the live default selection below.
 * @param {Context} ctx - Host context.
 * @param {string | undefined} presetId - requested preset id.
 * @returns {Promise<object>} { agentPreset?, setup? } composition.
 */
async function composeAgent(ctx, presetId) {
  const presets = ctx.get('agentPresets')
  if (presets === undefined || typeof presets.resolve !== 'function' || typeof presets.mount !== 'function') return {}
  const resolvedId = (await presets.resolve(presetId)).id
  return {
    agentPreset: resolvedId,
    setup: async (agentCtx) => {
      await presets.mount(agentCtx, resolvedId)
    },
  }
}

/**
 * Mirror of `ApiSessionAgentController.agentOptions`: live accessors so the
 * child follows later default-model changes until it records its own route.
 * @param {Context} ctx - Host context.
 * @returns {object | undefined} AgentOptions with getter routes.
 */
function agentOptions(ctx) {
  const defaults = ctx.get('agentDefaultModel')
  if (defaults === undefined) return undefined
  return {
    get provider() { return defaults.currentSelection().provider },
    get model() { return defaults.currentSelection().model },
    get reasoningEffort() { return defaults.currentSelection().reasoningEffort },
  }
}

/**
 * Mirror of `sessionController.forkWorkspace`: the rewind child joins the
 * workspace whose member ledger lists the source, walking the parentSession
 * lineage when the source itself is unattached. Without this the child is a
 * stray session and the sidebar files it under 未分组 (Ungrouped).
 * @param {Context} ctx - Host context.
 * @param {SessionHeader} header - source session header.
 * @returns {Promise<object | undefined>} the workspace to attach the child to.
 */
async function rewindWorkspace(ctx, header) {
  const registry = ctx.get('workspaceRegistry')
  if (registry === undefined) return undefined
  const workspaces = registry.list()
  const direct = workspaces.find((workspace) => workspace.sessionIds.includes(header.id))
  if (direct !== undefined || header.parentSession === undefined) return direct
  try {
    const lineage = await ctx.get('sessionQuery')?.traceSession?.(header.id)
    for (const ancestor of lineage?.ancestors ?? []) {
      const workspace = workspaces.find((candidate) => candidate.sessionIds.includes(ancestor.header.id))
      if (workspace !== undefined) return workspace
    }
  } catch {
    // Lineage tracing is best effort; an untraced child stays in Ungrouped.
  }
  return undefined
}

/**
 * Rewind one session to before the user message named by the request.
 * @param {object} invocation - command invocation (agent + rawInput).
 * @param {Context} ctx - Host context the plugin mounted on.
 * @returns {Promise<object>} command result.
 */
async function rewind(invocation, ctx) {
  const sessionId = invocation.agent.session.id
  const request = parseRequest(invocation.rawInput)
  if (request === undefined) {
    return errorResult('session-rewind: 输入必须是 JSON,例如 {"messageId":"<消息id>","childId":"session-..."}')
  }
  const messageId = request.messageId
  if (typeof messageId !== 'string' || messageId.length === 0) {
    return errorResult('session-rewind: 缺少必填字段 "messageId"(要回退到的用户消息 id)')
  }

  const query = ctx.get('sessionQuery')
  if (query === undefined) {
    return errorResult('session-rewind: 当前部署未挂载 sessionQuery 服务,无法读取会话历史')
  }
  const observation = await query.observeSession(sessionId)
  try {
    if (observation.header?.origin === 'subagent') {
      return errorResult('session-rewind: 子代理会话不支持回退')
    }
    const event = observation.events.find(
      (candidate) => candidate.type === 'user/message' && candidate.data?.id === messageId,
    )
    if (event === undefined) {
      return errorResult('session-rewind: 这条消息不存在于当前会话')
    }
    if (event.data?.source?.kind !== 'user') {
      return errorResult('session-rewind: 只能回退到用户直接发送的消息')
    }
    // Inclusive cut: the child keeps every event before the selected message.
    const boundary = event.seq - 1
    if (boundary < 0) {
      return errorResult('session-rewind: 这条消息之前没有历史,无需回退')
    }
    if (observation.events[boundary]?.seq !== boundary) {
      return errorResult(`session-rewind: 无法在会话日志中定位回退边界(事件 ${String(boundary)} 不存在)`)
    }

    let childId = typeof request.childId === 'string' ? request.childId : ''
    if (!CHILD_ID_PATTERN.test(childId)) childId = `session-${randomUUID()}`

    const agents = ctx.agents
    if (agents === undefined) {
      return errorResult('session-rewind: 当前部署未挂载 agents 服务,无法创建回退子会话')
    }
    const composition = await composeAgent(ctx, presetForObservation(observation))
    const meta = { origin: 'rewind', parentSession: sessionId }
    if (composition?.agentPreset !== undefined) meta.agentPreset = composition.agentPreset
    const child = await observation.data.fork(childId, { at: boundary, meta })
    try {
      const options = agentOptions(ctx)
      await agents.createFromData(child, {
        mode: 'create',
        ...(options === undefined ? {} : { agentOptions: options }),
        ...(composition?.setup !== undefined ? { setup: composition.setup } : {}),
      })
    } catch (error) {
      // Roll the half-created child back where possible so a retry never
      // accumulates orphan sessions (review finding M2).
      let rollbackNote
      try {
        await ctx.get('workspaceRegistry')?.archiveSession(childId, { stopActivity: true })
        rollbackNote = '失败的子会话已归档回收,可直接重试。'
      } catch {
        rollbackNote = `失败的子会话 ${childId} 仍保留在会话列表中(已归档分区内),可手动查看或忽略。`
      }
      return errorResult(
        `session-rewind: 回退子会话已创建,但启动其 Agent 失败:${error instanceof Error ? error.message : String(error)}。${rollbackNote}`,
      )
    }

    let workspaceNote
    try {
      const workspace = await rewindWorkspace(ctx, observation.header)
      if (workspace !== undefined) {
        await workspace.attachSession(childId)
        workspaceNote = undefined
      } else {
        workspaceNote = '源会话不属于任何工作区,回退子会话显示在「未分组」下。'
      }
    } catch (error) {
      workspaceNote = `回退子会话挂入工作区失败(仍显示在「未分组」下,可手动移动):${error instanceof Error ? error.message : String(error)}`
    }
    return {
      kind: 'success',
      text: `已回退:子会话 ${childId} 继承这条消息之前的全部历史;该消息及其后的内容不会进入回退子会话。${workspaceNote ?? ''}`,
    }
  } finally {
    disposeObservation(observation)
  }
}

/**
 * @param {Context} ctx - Host context.
 */
export function apply(ctx) {
  ctx.effect(
    () => ctx.commands.register({
      name: 'session-rewind',
      description:
        'Rewind this conversation to before one earlier user message: fork the retained prefix '
        + 'into an origin:"rewind" child session and archive this one. '
        + 'Input: JSON {"messageId","childId?"}.',
      handler: (invocation) => rewind(invocation, ctx),
    }),
    'session-rewind: command',
  )
}
