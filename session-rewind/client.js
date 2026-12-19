/**
 * Client half of @local/session-rewind.
 *
 * Adds a localized "回退/Rewind" action to every durable user message through
 * the `conversation.chat.user-actions` list slot. The action is a two-step
 * inline confirmation; the second click runs the Host `/session-rewind`
 * command through `ctx.remote.commands.execute`, opens the created rewind
 * child via `ctx.uiWorkspace.openSession`, restores the retracted prompt into
 * the child's composer draft (Codex-style edit and resend), and surfaces the
 * Host's success/warning note on the child session's composer.
 */
window.__ModuleLoader__.load({
  id: '@local/session-rewind',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const NS = 'session-rewind'
    const DICTIONARIES = {
      zh: {
        action: '回退',
        confirm: '确认回退',
        busy: '回退中…',
        title: '回退到此消息之前:之后的内容移入新的回退子会话,源会话归档;文件改动不受影响',
        confirmHint: '再次点击即回退到这条消息之前;之后的轮次移入新的回退子会话,源会话归档',
        noText: '已回退:未能取回原消息文本,输入框未自动填充。',
        archiveHint: '源会话已归档,可在侧栏归档分区找回。',
        archiveFailed: '源会话归档失败,它仍保留在会话列表中,可稍后手动归档。',
        missingCommand: 'session-rewind 命令不存在(插件未生效或已被卸载)',
      },
      en: {
        action: 'Rewind',
        confirm: 'Confirm rewind',
        busy: 'Rewinding…',
        title: 'Rewind to before this message: later content moves to a rewind child session, the source is archived; file changes are untouched',
        confirmHint: 'Click again to rewind to before this message; later turns move to a new session and the source is archived',
        noText: 'Rewound: the original message text was unavailable, the composer was not prefilled.',
        archiveHint: 'The source session was archived; find it under the sidebar archive section.',
        archiveFailed: 'Archiving the source session failed; it is still listed and can be archived manually later.',
        missingCommand: 'The session-rewind command is missing (plugin inactive or removed)',
      },
    }
    const CONFIRM_RESET_MS = 4000

    /** Shared in-flight flag: while one rewind runs, every entry is disabled (M4). */
    const inflight = { count: 0, listeners: new Set() }
    function changeInflight(delta) {
      inflight.count += delta
      for (const listener of inflight.listeners) listener()
    }
    function useInflightCount() {
      const [count, setCount] = React.useState(inflight.count)
      React.useEffect(() => {
        const listener = () => setCount(inflight.count)
        inflight.listeners.add(listener)
        listener()
        return () => inflight.listeners.delete(listener)
      }, [])
      return count
    }

    /** One retry keeps the same child id, so a failed attempt never orphans duplicates (M2). */
    const attemptedChildIds = new Map()

    function textOfContent(content) {
      if (!Array.isArray(content)) return ''
      return content
        .filter((block) => block?.type === 'text')
        .map((block) => block.text ?? '')
        .join('\n')
    }

    function RewindAction(props) {
      const { messageId, sessionId, useChat, useAccess, t, host } = props
      const [busy, setBusy] = React.useState(false)
      const [confirming, setConfirming] = React.useState(false)
      const mountedRef = React.useRef(true)
      React.useEffect(() => {
        mountedRef.current = true
        return () => {
          mountedRef.current = false
        }
      }, [])
      const confirmTimerRef = React.useRef(null)
      React.useEffect(() => () => {
        if (confirmTimerRef.current !== null) clearTimeout(confirmTimerRef.current)
      }, [])
      const inflightCount = useInflightCount()
      const disabled = busy || inflightCount > 0
      const allowed = typeof useAccess === 'function' ? useAccess('session/fork') : true
      const target = typeof useChat === 'function'
        ? useChat((snapshot) => {
          const nodes = snapshot?.nodes?.values?.() ?? []
          for (const node of nodes) {
            if (node?.kind === 'user' && node.data?.messageId === messageId) return node
          }
          return null
        })
        : null
      const text = textOfContent(target?.data?.content ?? target?.content)
      const textAvailable = text.trim() !== ''

      const run = React.useCallback(() => {
        setBusy(true)
        changeInflight(+1)
        let childId = attemptedChildIds.get(messageId)
        if (childId === undefined) {
          childId = `session-${crypto.randomUUID()}`
          attemptedChildIds.set(messageId, childId)
        }
        void (async () => {
          try {
            if (!textAvailable) host.notify(sessionId, 'info', t('noText'))
            const outcome = await host.execute(
              sessionId,
              `/session-rewind ${JSON.stringify({ messageId, childId })}`,
              [],
            )
            if (!outcome.ok) throw new Error(outcome.error?.message ?? `${t('action')} 调用失败`)
            const execution = outcome.value
            if (execution === undefined) throw new Error(t('missingCommand'))
            if (execution.result?.kind === 'error') throw new Error(execution.result.text)
            await host.open(childId)
            if (textAvailable) host.restoreDraft(childId, text)
            // Archive the source only after the view has switched: the
            // workspace browser blanks the main view as soon as the current
            // session enters the archive set, so archiving earlier would
            // flash a blank intermediate state.
            let archived = true
            try {
              await host.archiveSource(sessionId)
            } catch {
              archived = false
            }
            // The view switching IS the success feedback (Codex-style, A1);
            // only warnings (archive/attach failures) surface a note (M2),
            // plus a one-time archive hint for first-time users (A4).
            const note = execution.result?.text
            if (typeof note === 'string' && /失败|未分组/.test(note)) {
              host.notify(childId, 'info', note)
            } else if (!archived) {
              host.notify(childId, 'info', t('archiveFailed'))
            } else {
              try {
                if (localStorage.getItem('session-rewind.archiveHint') !== 'done') {
                  localStorage.setItem('session-rewind.archiveHint', 'done')
                  host.notify(childId, 'info', t('archiveHint'))
                }
              } catch {
                // localStorage unavailable: stay silent, matching Codex.
              }
            }
            attemptedChildIds.delete(messageId)
          } catch (error) {
            host.notify(sessionId, 'error', error instanceof Error ? error.message : String(error))
          } finally {
            if (mountedRef.current) setBusy(false)
            changeInflight(-1)
          }
        })()
      }, [host, messageId, sessionId, t, text, textAvailable])

      const onClick = React.useCallback(() => {
        if (disabled) return
        if (!confirming) {
          setConfirming(true)
          if (confirmTimerRef.current !== null) clearTimeout(confirmTimerRef.current)
          confirmTimerRef.current = setTimeout(() => {
            if (mountedRef.current) setConfirming(false)
            confirmTimerRef.current = null
          }, CONFIRM_RESET_MS)
          return
        }
        if (confirmTimerRef.current !== null) {
          clearTimeout(confirmTimerRef.current)
          confirmTimerRef.current = null
        }
        run()
      }, [confirming, disabled, run])

      if (!allowed) return null
      return h('button', {
        type: 'button',
        className: 'session-rewind-action',
        title: confirming ? t('confirmHint') : t('title'),
        'aria-label': confirming ? t('confirmHint') : t('title'),
        disabled: busy,
        onClick,
        style: {
          border: confirming ? '1px solid currentColor' : 'none',
          borderRadius: 4,
          background: 'none',
          color: 'inherit',
          font: 'inherit',
          fontWeight: confirming ? 600 : 'inherit',
          opacity: busy ? 0.8 : 0.6,
          cursor: busy ? 'wait' : 'pointer',
          padding: '0 6px',
          margin: 0,
          fontSize: '0.85em',
          minWidth: '4em',
          whiteSpace: 'nowrap',
        },
      }, busy ? t('busy') : confirming ? t('confirm') : t('action'))
    }

    return {
      inject: ['slots', 'sessions', 'remote', 'remote.commands', 'uiWorkspace', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, DICTIONARIES), 'session-rewind: dictionaries')
        ctx.effect(() => {
          const style = document.createElement('style')
          style.textContent = '.session-rewind-action:hover:not(:disabled){opacity:1 !important}'
          document.head.appendChild(style)
          return () => style.remove()
        }, 'session-rewind: hover emphasis')
        const t = ctx.locale.bind(NS)
        const host = {
          execute: (sessionId, line, attachments) => ctx.remote.commands.execute(sessionId, line, attachments),
          open: (childId) => {
            ctx.uiWorkspace.openSession(childId)
          },
          archiveSource: (sourceId) => ctx.uiWorkspace.archiveSession(sourceId, { stopActivity: true }),
          restoreDraft: (childId, text) => {
            if (typeof text !== 'string' || text.trim() === '') return
            // Retention and composer mount of the freshly opened child may
            // still be in flight; retry a bounded number of times (M3).
            const attempt = (remaining, delay) => {
              setTimeout(() => {
                try {
                  const actx = ctx.sessions.scope(childId)
                  const input = actx?.get('conversation')?.input.for(actx)
                  if (input === undefined || input === null) {
                    if (remaining > 0) attempt(remaining - 1, 500)
                    return
                  }
                  input.setDraft(text)
                } catch {
                  if (remaining > 0) attempt(remaining - 1, 500)
                }
              }, delay)
            }
            attempt(4, 0)
          },
          notify: (sessionId, level, text) => {
            try {
              const actx = ctx.sessions.scope(sessionId)
              actx?.get('conversation')?.input.for(actx)?.notify(level, text)
            } catch {
              // Notifications are best effort.
            }
          },
        }
        ctx.slots.inject('conversation.chat.user-actions', () => ctx.slots.register({
          name: 'conversation.chat.user-actions',
          id: 'session-rewind',
          order: 100,
          locale: NS,
        }, (props) => h(RewindAction, { ...props, t, host })))
      },
    }
  },
})
