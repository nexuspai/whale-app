import { useCallback, useEffect, useReducer, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ClaudeConfig, ClaudeStatus, SessionEvent, TurnError } from '@whale/contracts'
import { api, bridge, WhaleError } from './api'
import { t } from './i18n'
import { SafeMarkdown } from './markdown'
import { itemReducer, type Decision, type Item } from './model'
import { Onboarding } from './Onboarding'

type Turn = 'idle' | 'running' | 'unknown'
type CoreState = 'starting' | 'ready' | 'stopped'
type Claude = ClaudeStatus | null

const message = (error: unknown): string =>
  error instanceof WhaleError ? error.message : t('chat.requestFailed')

export default function App() {
  const { t: translate } = useTranslation()
  const [items, dispatch] = useReducer(itemReducer, [])
  const [turn, setTurn] = useState<Turn>('unknown')
  const [coreState, setCoreState] = useState<CoreState>('starting')
  const [claude, setClaude] = useState<Claude>(null)
  const [claudeConfig, setClaudeConfig] = useState<ClaudeConfig>('harness')
  const [claudePath, setClaudePath] = useState<string | null>(null)
  const [text, setText] = useState('')
  const [notice, setNotice] = useState<string | null>(null)
  const bottom = useRef<HTMLDivElement>(null)

  const refreshStatus = useCallback(async () => {
    try {
      const status = await api.call('app.getStatus', {})
      setClaude(status.claude)
      // No live event says "idle" when the window starts or reloads, so core is asked.
      setTurn(status.turn)
    } catch {
      setClaude(null)
    }
    try {
      const settings = await api.call('settings.get', {})
      setClaudeConfig(settings.claudeConfig)
      setClaudePath(settings.claudePath)
    } catch {
      // Keep the default; the status bar already shows when core is unavailable.
    }
    try {
      // The journal is the transcript's source of truth; the live events only add to it.
      const restored = await api.call('session.current', {})
      dispatch({ type: 'restore', events: restored.events })
    } catch {
      // Leave the conversation as it is; core may still be starting.
    }
  }, [])

  // refreshStatus is stable (it only uses state setters), so this subscription is made once.
  useEffect(
    () => bindBridge({ dispatch, setTurn, setNotice, setCoreState, setClaude, refreshStatus }),
    [refreshStatus]
  )
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'end' })
  }, [items])

  const send = async (value: string) => {
    const trimmed = value.trim()
    if (!trimmed || turn === 'running') {
      return
    }
    setText('')
    setNotice(null)
    try {
      await api.call('chat.send', { text: trimmed })
    } catch (error) {
      setNotice(message(error))
      setTurn('idle')
    }
  }

  const decide = async (approvalId: string, decision: Decision) => {
    try {
      await api.call('approval.respond', { approvalId, decision })
    } catch (error) {
      setNotice(message(error))
    }
  }

  const open = async (linkId: string) => {
    try {
      await api.openLink(linkId)
    } catch {
      setNotice(t('chat.requestFailed'))
    }
  }

  const changeClaudeConfig = async (next: ClaudeConfig) => {
    const previous = claudeConfig
    setClaudeConfig(next)
    try {
      setClaudeConfig((await api.call('settings.update', { claudeConfig: next })).claudeConfig)
    } catch (error) {
      setClaudeConfig(previous)
      setNotice(message(error))
    }
  }

  const claudeLabel =
    claude?.state === 'found'
      ? claude.version
        ? translate('app.claude.found', { version: claude.version })
        : translate('app.claude.foundNoVersion')
      : claude?.state === 'missing'
        ? translate('app.claude.missing')
        : translate('app.claude.detecting')
  const coreLabel = translate(`app.core.${coreState}`)
  const suggestions = [translate('app.suggestion.one'), translate('app.suggestion.two')]

  return (
    <div className="app">
      <header className="topbar">
        <span className="brand">{translate('app.tagline')}</span>
        <label className="config" title={translate(`app.settings.${claudeConfig}Hint`)}>
          <span>{translate('app.settings.label')}</span>
          <select
            value={claudeConfig}
            disabled={turn === 'running' || coreState !== 'ready'}
            onChange={(event) => void changeClaudeConfig(event.target.value as ClaudeConfig)}
          >
            <option value="harness">{translate('app.settings.harness')}</option>
            <option value="isolated">{translate('app.settings.isolated')}</option>
          </select>
        </label>
        <span
          className="status"
          data-core={coreState}
          data-claude={claude?.path ? 'found' : 'missing'}
        >
          {coreLabel} · {claudeLabel}
        </span>
      </header>
      <main className="thread">
        {claude?.state === 'missing' && (
          <Onboarding
            claude={claude}
            chosenPath={claudePath}
            onStatus={(status, chosen) => {
              setClaude(status)
              setClaudePath(chosen)
            }}
          />
        )}
        {items.length === 0 && claude?.state !== 'missing' && (
          <section className="empty">
            <p>{translate('app.emptyHint')}</p>
            <div className="suggestions">
              {suggestions.map((suggestion) => (
                <button
                  key={suggestion}
                  type="button"
                  onClick={() => void send(suggestion)}
                  disabled={
                    turn === 'running' || coreState !== 'ready' || claude?.state !== 'found'
                  }
                >
                  {suggestion}
                </button>
              ))}
            </div>
          </section>
        )}
        {items.map((item) => (
          <ItemView key={itemKey(item)} item={item} onDecide={decide} onOpen={open} />
        ))}
        {notice && <p className="notice">{notice}</p>}
        <div ref={bottom} />
      </main>
      <form
        className="composer"
        onSubmit={(event) => {
          event.preventDefault()
          void send(text)
        }}
      >
        <input
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder={translate('app.placeholder')}
          disabled={turn === 'running'}
        />
        {turn === 'running' ? (
          <button
            type="button"
            onClick={() => void api.call('chat.interrupt', {}).catch(() => undefined)}
          >
            {translate('app.stop')}
          </button>
        ) : (
          <button
            type="submit"
            disabled={turn !== 'idle' || coreState !== 'ready' || claude?.state !== 'found'}
          >
            {translate('app.send')}
          </button>
        )}
      </form>
    </div>
  )
}

interface BridgeDeps {
  dispatch: (action: { type: 'event'; event: SessionEvent }) => void
  setTurn: (turn: Turn) => void
  setNotice: (notice: string | null) => void
  setCoreState: (state: CoreState) => void
  setClaude: (claude: Claude) => void
  refreshStatus: () => Promise<void>
}

/** Subscribes to core events. Lives outside the component so the effect only starts and stops a subscription. */
function bindBridge(deps: BridgeDeps): () => void {
  const unsubscribeEvents = api.onEvent((event) => {
    deps.dispatch({ type: 'event', event })
    if (event.type === 'session.status') {
      deps.setTurn(event.status === 'running' ? 'running' : 'idle')
    }
    if (event.type === 'turn.completed') {
      deps.setTurn('idle')
      if (event.isError) {
        deps.setNotice(errorText(event.error))
      }
    }
    if (event.type === 'claude.status') {
      deps.setClaude(event.claude)
    }
  })
  const unsubscribeCore = api.onCoreState((state) => {
    deps.setCoreState(state)
    if (state === 'ready') {
      void deps.refreshStatus()
    }
  })
  // Ask for the current state too: a push sent before this subscription existed would be missed.
  void bridge()
    .coreState()
    .then(deps.setCoreState)
    .then(deps.refreshStatus)
    .catch(() => undefined)
  return () => {
    unsubscribeEvents()
    unsubscribeCore()
  }
}

function errorText(error: TurnError | undefined): string {
  switch (error) {
    case 'auth':
      return t('chat.error.auth')
    case 'cli_version':
      return t('chat.error.cli_version')
    case 'network':
      return t('chat.error.network')
    case 'max_turns':
      return t('chat.error.max_turns')
    default:
      return t('chat.error.unknown')
  }
}

function itemKey(item: Item): string {
  return item.kind === 'tool' ? `${item.id}:${item.toolUseId}` : item.id
}

// Assistant text is Markdown rendered by SafeMarkdown: links become text, images their alt text,
// raw HTML is dropped. The only clickable thing in a conversation is a link card from Whale.
function ItemView({
  item,
  onDecide,
  onOpen
}: {
  item: Item
  onDecide: (approvalId: string, decision: Decision) => void
  onOpen: (linkId: string) => void
}) {
  const { t: translate } = useTranslation()
  switch (item.kind) {
    case 'user':
      return (
        <article className="item user">
          <p>{item.text}</p>
        </article>
      )
    case 'text':
      return (
        <article className={`item assistant${item.streaming ? ' streaming' : ''}`}>
          <SafeMarkdown text={item.text} />
        </article>
      )
    case 'tool':
      return (
        <article className={`item tool${item.isError ? ' error' : ''}`}>
          <details>
            <summary>{item.name}</summary>
            <pre>{item.inputSummary}</pre>
            {item.result !== null && (
              <>
                <h4>{translate('chat.toolResult')}</h4>
                <pre>{item.result}</pre>
              </>
            )}
          </details>
        </article>
      )
    case 'link':
      return (
        <article className="item link">
          <p>{item.title}</p>
          <button type="button" onClick={() => onOpen(item.linkId)}>
            {translate('chat.openPolymarket')}
          </button>
        </article>
      )
    case 'approval':
      return (
        <article className="item approval" data-decision={item.decision ?? 'pending'}>
          <p>{item.toolName}</p>
          <pre>{item.summary}</pre>
          {item.decision === null ? (
            <div className="actions">
              <button type="button" onClick={() => onDecide(item.approvalId, 'allow')}>
                {translate('chat.approve')}
              </button>
              <button type="button" onClick={() => onDecide(item.approvalId, 'deny')}>
                {translate('chat.deny')}
              </button>
            </div>
          ) : (
            <p className="decision">
              {item.decision === 'allow' ? translate('chat.approved') : translate('chat.denied')}
            </p>
          )}
        </article>
      )
  }
}
