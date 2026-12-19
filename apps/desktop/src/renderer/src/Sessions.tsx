import { useRef, useState, type ToggleEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { SessionRecord, SessionSummary } from '@whale/contracts'
import { api } from './api'
import { day, failureOf } from './format'

type Failure = ReturnType<typeof failureOf> | null

/**
 * The list of conversations, in a menu under its button: start a new one, or come back to an
 * earlier one. The menu is the browser's own popover, so it closes on a click outside or on
 * Escape, and returns focus to the button.
 */
export function Sessions({
  currentId,
  blocked,
  onShow
}: {
  currentId: string | null
  /** True while a turn is running: core refuses to change conversations then. */
  blocked: boolean
  onShow: (record: SessionRecord) => void
}) {
  const { t: translate } = useTranslation()
  const menu = useRef<HTMLDivElement>(null)
  const [sessions, setSessions] = useState<SessionSummary[] | null>(null)
  const [failure, setFailure] = useState<Failure>(null)
  const [isOpen, setOpen] = useState(false)

  // The popover is placed by the page, just under the button, aligned to its right edge.
  const place = () => {
    const popover = menu.current
    const anchor = popover?.previousElementSibling
    if (!popover || !anchor) {
      return
    }
    const rect = anchor.getBoundingClientRect()
    popover.style.top = `${rect.bottom + 6}px`
    popover.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - popover.offsetWidth - 8))}px`
  }

  const opened = (event: ToggleEvent<HTMLDivElement>) => {
    setOpen(event.newState === 'open')
    if (event.newState === 'open') {
      place()
      void load()
    }
  }

  const load = async () => {
    setFailure(null)
    try {
      setSessions((await api.call('session.list', {})).sessions)
    } catch (error) {
      setSessions(null)
      setFailure(failureOf(error))
    }
  }

  const run = async (action: () => Promise<SessionRecord>) => {
    setFailure(null)
    try {
      onShow(await action())
      menu.current?.hidePopover()
    } catch (error) {
      setFailure(failureOf(error))
    }
  }

  return (
    <>
      <button
        type="button"
        className="sessions"
        data-open={isOpen}
        popoverTarget="sessions-menu"
        aria-disabled={blocked || undefined}
        title={translate('chat.conversations')}
      >
        <svg className="icon" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
          <path
            d="M2 4h12M2 8h12M2 12h8"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            fill="none"
          />
        </svg>
        <span className="label">{translate('chat.conversations')}</span>
      </button>
      <div
        id="sessions-menu"
        ref={menu}
        popover="auto"
        className="menu"
        aria-label={translate('chat.conversations')}
        onToggle={opened}
      >
        <button
          type="button"
          className="menu-new"
          data-action="new"
          disabled={blocked}
          onClick={() => void run(() => api.call('session.start', {}))}
        >
          {translate('chat.newConversation')}
        </button>
        {failure && (
          <p className="notice" role="alert">
            {translate(`chat.sessions.${failure}`)}
          </p>
        )}
        {sessions === null && !failure && <p className="menu-state">{translate('chat.loading')}</p>}
        {sessions && sessions.length === 0 && (
          <p className="menu-state">{translate('chat.noConversations')}</p>
        )}
        {sessions && (
          <SessionEntries
            sessions={sessions}
            currentId={currentId}
            blocked={blocked}
            onPick={(id) => void run(() => api.call('session.open', { id }))}
            onClose={() => menu.current?.hidePopover()}
          />
        )}
      </div>
    </>
  )
}

/** The conversations, the current one marked. Titles are the reader's own words, shown as text. */
export function SessionEntries({
  sessions,
  currentId,
  blocked,
  onPick,
  onClose
}: {
  sessions: SessionSummary[]
  currentId: string | null
  blocked: boolean
  onPick: (id: string) => void
  onClose: () => void
}) {
  const { t: translate } = useTranslation()
  return (
    <ul className="menu-list">
      {sessions.map((conversation) => {
        const current = conversation.id === currentId
        return (
          <li key={conversation.id}>
            <button
              type="button"
              className="entry"
              data-current={current}
              aria-current={current ? 'true' : undefined}
              disabled={blocked && !current}
              onClick={() => (current ? onClose() : onPick(conversation.id))}
            >
              <span className="title">
                {conversation.title ?? translate('chat.emptyConversation')}
              </span>
              <span className="when">{day(conversation.updatedAt)}</span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}
