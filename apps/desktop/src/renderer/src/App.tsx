import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type {
  ClaudeConfig,
  ClaudeStatus,
  Language,
  MarketSummary,
  SessionEvent,
  SessionRecord,
  TurnError
} from '@whale/contracts'
import { api, bridge, WhaleError } from './api'
import { applyLanguage, resolveLanguage, t } from './i18n'
import { SafeMarkdown } from './markdown'
import { itemReducer, type Decision, type Item } from './model'
import { Markets } from './Markets'
import { Positions } from './Positions'
import { Onboarding } from './Onboarding'
import { Sessions } from './Sessions'
import { isNearBottom } from './scroll'
import { approvalBody, displayToolName } from './labels'
import { singleLine } from './format'

type Turn = 'idle' | 'running' | 'unknown'
type View = 'chat' | 'markets' | 'positions'
type CoreState = 'starting' | 'ready' | 'stopped'
type Claude = ClaudeStatus | null

const MAX_MESSAGE_LENGTH = 8000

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
  // The Polymarket wallet whose holdings the Positions view reads; null while none is watched.
  const [watchAddress, setWatchAddress] = useState<string | null>(null)
  const [language, setLanguage] = useState<Language>('system')
  const [text, setText] = useState('')
  const [notice, setNotice] = useState<string | null>(null)
  const [pinned, setPinned] = useState(true)
  const [view, setView] = useState<View>('chat')
  // Which conversation is on screen; core refuses to change it while a turn is running.
  const [currentId, setCurrentId] = useState<string | null>(null)
  const thread = useRef<HTMLElement>(null)
  const composer = useRef<HTMLTextAreaElement>(null)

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
      setWatchAddress(settings.watchAddress)
      setLanguage(settings.language)
      // The language last shown may differ from what was saved meanwhile; core is right.
      applyLanguage(resolveLanguage(settings.language, navigator.languages))
    } catch {
      // Keep the default; the status bar already shows when core is unavailable.
    }
    try {
      // The journal is the transcript's source of truth; the live events only add to it.
      const restored = await api.call('session.current', {})
      dispatch({ type: 'restore', events: restored.events })
      setCurrentId(restored.session?.id ?? null)
    } catch {
      // Leave the conversation as it is; core may still be starting.
    }
  }, [])

  // refreshStatus is stable (it only uses state setters), so this subscription is made once.
  useEffect(
    () => bindBridge({ dispatch, setTurn, setNotice, setCoreState, setClaude, refreshStatus }),
    [refreshStatus]
  )

  const follow = useCallback(() => {
    const el = thread.current
    if (el) {
      el.scrollTop = el.scrollHeight
    }
  }, [])

  // The transcript follows the newest line only while the reader is already at the bottom.
  useEffect(() => {
    if (pinned) {
      follow()
    }
  }, [items, pinned, follow])

  // A window that changes size moves the bottom edge, so whether the reader is at it is asked again.
  useEffect(() => {
    const el = thread.current
    if (!el || typeof ResizeObserver === 'undefined') {
      return
    }
    // While another view is in front the thread has no size, and says nothing.
    const observer = new ResizeObserver(() => {
      if (el.clientWidth > 0) {
        setPinned(isNearBottom(el))
      }
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // The composer grows with what is typed, up to the limit set in CSS.
  useLayoutEffect(() => {
    const el = composer.current
    if (el) {
      el.style.height = 'auto'
      el.style.height = `${el.scrollHeight}px`
    }
  }, [text])

  const busy = turn === 'running'
  const ready = coreState === 'ready' && claude?.state === 'found'

  const send = async (value: string) => {
    const trimmed = value.trim()
    // Enter and the Send button follow the same rule: nothing goes out until Claude Code is there.
    if (!trimmed || trimmed.length > MAX_MESSAGE_LENGTH || busy || !ready) {
      return
    }
    setText('')
    setNotice(null)
    setPinned(true)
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

  // Watching another wallet, or none. The reader sees the change at once; if core refuses
  // it, the old one comes back and the view says so.
  const watch = async (next: string | null) => {
    const previous = watchAddress
    setWatchAddress(next)
    try {
      setWatchAddress((await api.call('settings.update', { watchAddress: next })).watchAddress)
    } catch (error) {
      setWatchAddress(previous)
      throw error
    }
  }

  // Another conversation, or a new one, is now the one on screen.
  const show = (record: SessionRecord) => {
    dispatch({ type: 'restore', events: record.events })
    setCurrentId(record.session?.id ?? null)
    setNotice(null)
    setPinned(true)
    setView('chat')
  }

  // From the Markets view: a question about one market, already named, for the reader to finish.
  const ask = (market: MarketSummary) => {
    setText(
      translate('markets.askDraft', {
        question: singleLine(market.question),
        conditionId: market.conditionId
      })
    )
    setView('chat')
    requestAnimationFrame(() => {
      const el = composer.current
      if (el) {
        el.focus()
        el.setSelectionRange(el.value.length, el.value.length)
      }
    })
  }

  const claudeLabel =
    claude?.state === 'found'
      ? claude.version
        ? translate('app.claude.found', { version: claude.version })
        : translate('app.claude.foundNoVersion')
      : claude?.state === 'missing'
        ? translate('app.claude.missing')
        : translate('app.claude.detecting')
  const changeLanguage = async (next: Language) => {
    const previous = language
    setLanguage(next)
    applyLanguage(resolveLanguage(next, navigator.languages))
    try {
      const settings = await api.call('settings.update', { language: next })
      setLanguage(settings.language)
      applyLanguage(resolveLanguage(settings.language, navigator.languages))
    } catch (error) {
      setLanguage(previous)
      applyLanguage(resolveLanguage(previous, navigator.languages))
      setNotice(message(error))
    }
  }

  // Core's own state matters only while it is not ready; otherwise the bar names Claude Code.
  const statusLabel =
    coreState === 'starting'
      ? translate('app.core.starting')
      : coreState === 'stopped'
        ? translate('app.core.stopped')
        : claudeLabel
  // Amber means "needs attention": a turn in progress, or Claude Code not found.
  const statusState =
    coreState === 'stopped' ? 'bad' : busy ? 'busy' : claude?.state === 'missing' ? 'warn' : 'idle'
  const suggestions = [translate('app.suggestion.one'), translate('app.suggestion.two')]
  const jumpVisible = !pinned && items.length > 0

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="wordmark">{translate('app.name')}</span>
          <span className="tagline">{translate('app.tagline')}</span>
        </div>
        <nav className="switch" aria-label={translate('app.view.label')}>
          <button
            type="button"
            aria-current={view === 'chat' ? 'page' : undefined}
            onClick={() => setView('chat')}
          >
            {translate('app.view.chat')}
          </button>
          <button
            type="button"
            aria-current={view === 'markets' ? 'page' : undefined}
            onClick={() => setView('markets')}
          >
            {translate('app.view.markets')}
          </button>
          <button
            type="button"
            aria-current={view === 'positions' ? 'page' : undefined}
            onClick={() => setView('positions')}
          >
            {translate('app.view.positions')}
          </button>
        </nav>
        <Sessions currentId={currentId} blocked={busy || turn === 'unknown'} onShow={show} />
        <div className="config">
          <select
            className="language"
            aria-label={translate('app.language.label')}
            title={translate('app.language.label')}
            value={language}
            disabled={coreState !== 'ready'}
            onChange={(event) => void changeLanguage(event.target.value as Language)}
          >
            <option value="system">{translate('app.language.system')}</option>
            <option value="en">{translate('app.language.en')}</option>
            <option value="zh">{translate('app.language.zh')}</option>
          </select>
          <label title={translate(`app.settings.${claudeConfig}Hint`)}>
            <span>{translate('app.settings.label')}</span>
            <select
              value={claudeConfig}
              disabled={busy || coreState !== 'ready'}
              onChange={(event) => void changeClaudeConfig(event.target.value as ClaudeConfig)}
            >
              <option value="harness">{translate('app.settings.harness')}</option>
              <option value="isolated">{translate('app.settings.isolated')}</option>
            </select>
          </label>
        </div>
        <span className="status" role="status" data-state={statusState} title={statusLabel}>
          <span className="beacon" />
          <span className="label">{statusLabel}</span>
        </span>
      </header>
      <div className="view" hidden={view !== 'chat'}>
        <main
          className="thread"
          ref={thread}
          onScroll={() => setPinned(thread.current !== null && isNearBottom(thread.current))}
        >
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
              <h1>{translate('app.emptyTitle')}</h1>
              <p>{translate('app.emptyHint')}</p>
              <div className="suggestions">
                {suggestions.map((suggestion) => (
                  <button
                    key={suggestion}
                    type="button"
                    onClick={() => void send(suggestion)}
                    disabled={busy || !ready}
                  >
                    {suggestion}
                  </button>
                ))}
              </div>
            </section>
          )}
          {items.map((item) => (
            <ItemView
              key={itemKey(item)}
              item={item}
              running={busy}
              onDecide={decide}
              onOpen={open}
            />
          ))}
          {busy && (
            <p className="working" data-state="busy">
              <span className="beacon" />
              {translate('chat.working')}
            </p>
          )}
          {notice && (
            <p className="notice" role="alert">
              {notice}
            </p>
          )}
        </main>
        {jumpVisible && view === 'chat' && (
          <button
            type="button"
            className="jump"
            onClick={() => {
              setPinned(true)
              follow()
            }}
          >
            {translate('app.jumpToLatest')}
          </button>
        )}
        <div className="dock">
          <form
            className="composer"
            onSubmit={(event) => {
              event.preventDefault()
              void send(text)
            }}
          >
            <textarea
              ref={composer}
              value={text}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => {
                // Enter sends, Shift+Enter starts a new line. An input method that is composing
                // (for example choosing a Chinese word) keeps its own Enter.
                if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault()
                  void send(text)
                }
              }}
              placeholder={translate('app.placeholder')}
              aria-label={translate('app.placeholder')}
              rows={1}
              maxLength={MAX_MESSAGE_LENGTH}
              spellCheck={false}
              disabled={turn === 'unknown' || coreState === 'stopped'}
            />
            {busy ? (
              <button
                type="button"
                className="primary"
                onClick={() => void api.call('chat.interrupt', {}).catch(() => undefined)}
              >
                {translate('app.stop')}
              </button>
            ) : (
              <button type="submit" className="primary" disabled={!ready || text.trim() === ''}>
                {translate('app.send')}
              </button>
            )}
          </form>
          <p className="footnote">{translate('app.footnote')}</p>
        </div>
      </div>
      <Markets onAsk={ask} hidden={view !== 'markets'} />
      <Positions address={watchAddress} active={view === 'positions'} onAddress={watch} />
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
  running,
  onDecide,
  onOpen
}: {
  item: Item
  running: boolean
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
      return <ToolCard item={item} running={running} />
    case 'link':
      return (
        <article className="item link">
          <div className="text">
            <span className="overline">{translate('chat.polymarket')}</span>
            <p className="title">{item.title}</p>
          </div>
          <button type="button" onClick={() => onOpen(item.linkId)}>
            {translate('chat.openPolymarket')}
          </button>
        </article>
      )
    case 'approval':
      return <ApprovalCard item={item} onDecide={onDecide} />
  }
}

type ToolState = 'running' | 'done' | 'failed' | 'unanswered'

/** A call without a result is running only while its turn is; afterwards it simply never answered. */
function toolState(item: Extract<Item, { kind: 'tool' }>, running: boolean): ToolState {
  if (item.result === null) {
    return running ? 'running' : 'unanswered'
  }
  return item.isError ? 'failed' : 'done'
}

function ToolCard({ item, running }: { item: Extract<Item, { kind: 'tool' }>; running: boolean }) {
  const { t: translate } = useTranslation()
  const state = toolState(item, running)
  const open = item.result !== null
  return (
    <details className="item tool" data-state={state}>
      <summary>
        <span className="beacon" />
        <span className="name">{displayToolName(item.name)}</span>
        <span>{translate(`chat.tool.${state}`)}</span>
      </summary>
      <div className="detail">
        <h4>{translate('chat.toolInput')}</h4>
        <pre>{item.inputSummary}</pre>
        {open && (
          <>
            <h4>{translate('chat.toolResult')}</h4>
            <pre>{item.result}</pre>
          </>
        )}
      </div>
    </details>
  )
}

/** A call that cannot proceed until the reader answers it. */
function ApprovalCard({
  item,
  onDecide
}: {
  item: Extract<Item, { kind: 'approval' }>
  onDecide: (approvalId: string, decision: Decision) => void
}) {
  const { t: translate } = useTranslation()
  const card = useRef<HTMLElement>(null)
  const answered = useRef(item.decision !== null)
  useEffect(() => {
    // Put the reader back on the card they just answered; restored transcripts do not move focus.
    if (!answered.current && item.decision !== null) {
      card.current?.focus()
    }
    answered.current = item.decision !== null
  }, [item.decision])
  return (
    <article
      ref={card}
      className="item approval"
      data-decision={item.decision ?? 'pending'}
      tabIndex={-1}
      role="group"
      aria-label={translate('chat.approvalTitle', { tool: displayToolName(item.toolName) })}
    >
      {item.decision === null ? (
        <>
          <h3>{translate('chat.approvalTitle', { tool: displayToolName(item.toolName) })}</h3>
          <pre>{approvalBody(item.toolName, item.summary)}</pre>
          <div className="actions">
            <button type="button" onClick={() => onDecide(item.approvalId, 'allow')}>
              {translate('chat.approve')}
            </button>
            <button type="button" onClick={() => onDecide(item.approvalId, 'deny')}>
              {translate('chat.deny')}
            </button>
          </div>
        </>
      ) : (
        <>
          <h3>{displayToolName(item.toolName)}</h3>
          <pre>{approvalBody(item.toolName, item.summary)}</pre>
          <p className="decision">
            {item.decision === 'allow' ? translate('chat.approved') : translate('chat.denied')}
          </p>
        </>
      )}
    </article>
  )
}
