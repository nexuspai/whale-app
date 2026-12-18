import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ClaudeStatus } from '@whale/contracts'
import { api, WhaleError } from './api'

/**
 * Shown while Claude Code cannot be found. Nothing here is a link: Whale only ever opens
 * Polymarket pages, so the install address is plain text the user can type.
 */
export function Onboarding({
  claude,
  chosenPath,
  onStatus
}: {
  claude: ClaudeStatus
  chosenPath: string | null
  onStatus: (status: ClaudeStatus, chosenPath: string | null) => void
}) {
  const { t: translate } = useTranslation()
  const [path, setPath] = useState(chosenPath ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const run = async (action: () => Promise<{ status: ClaudeStatus; chosen: string | null }>) => {
    setBusy(true)
    setError(null)
    try {
      const { status, chosen } = await action()
      onStatus(status, chosen)
      if (status.state === 'missing' && chosen) {
        setError(translate('onboarding.pathMissing'))
      }
    } catch (failure) {
      setError(failure instanceof WhaleError ? failure.message : translate('chat.error.unknown'))
    } finally {
      setBusy(false)
    }
  }

  const retry = () =>
    run(async () => ({ status: await api.call('claude.detect', {}), chosen: chosenPath }))

  const usePath = () =>
    run(async () => {
      const settings = await api.call('settings.update', { claudePath: path.trim() })
      return { status: (await api.call('app.getStatus', {})).claude, chosen: settings.claudePath }
    })

  const searchAgain = () =>
    run(async () => {
      await api.call('settings.update', { claudePath: null })
      return { status: (await api.call('app.getStatus', {})).claude, chosen: null }
    })

  return (
    <section className="onboarding" data-state={claude.state}>
      <h2>{translate('onboarding.title')}</h2>
      <p>{translate('onboarding.body')}</p>
      <ol>
        <li>{translate('onboarding.stepInstall')}</li>
        <li>{translate('onboarding.stepLogin')}</li>
        <li>{translate('onboarding.stepRetry')}</li>
      </ol>
      <div className="actions">
        <button type="button" onClick={() => void retry()} disabled={busy}>
          {translate('onboarding.retry')}
        </button>
      </div>
      <form
        className="path"
        onSubmit={(event) => {
          event.preventDefault()
          if (path.trim().startsWith('/')) {
            void usePath()
          }
        }}
      >
        <label htmlFor="claude-path">{translate('onboarding.pathLabel')}</label>
        <input
          id="claude-path"
          value={path}
          onChange={(event) => setPath(event.target.value)}
          placeholder={translate('onboarding.pathPlaceholder')}
          spellCheck={false}
          disabled={busy}
        />
        <button type="submit" disabled={busy || !path.trim().startsWith('/')}>
          {translate('onboarding.usePath')}
        </button>
        {chosenPath && (
          <button type="button" onClick={() => void searchAgain()} disabled={busy}>
            {translate('onboarding.searchAgain')}
          </button>
        )}
      </form>
      {error && <p className="notice">{error}</p>}
    </section>
  )
}
