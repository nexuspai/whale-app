import { useCallback, useEffect, useState } from 'react'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import type { Position } from '@whale/contracts'
import { api } from './api'
import { cents, clock, createLatest, failureKind, money, shares } from './format'
import { openMarket } from './openMarket'

/** Exactly what core accepts: 0x and forty hexadecimal characters. */
const ADDRESS = /^0x[0-9a-fA-F]{40}$/

export function isWalletAddress(value: string): boolean {
  return ADDRESS.test(value.trim())
}

/** What a wallet's holdings add up to. */
export function summarizePositions(positions: readonly Position[]): {
  value: number
  pnl: number
} {
  return positions.reduce(
    (sum, position) => ({ value: sum.value + position.value, pnl: sum.pnl + position.pnl }),
    { value: 0, pnl: 0 }
  )
}

/** What was last read from core, for the address it names. `positions` is null when they could not be read. */
interface Reading {
  address: string
  positions: Position[] | null
  at: number
}

/**
 * What the watched wallet holds on Polymarket: read-only. The reader gives an address, core
 * reads the holdings, and this view shows them as numbers. Nothing here can move a share: the
 * only button that leaves the app opens the market's page, the way every link card does.
 */
export function Positions({
  address,
  active,
  onAddress
}: {
  /** The wallet being watched, or null while none is. */
  address: string | null
  /** True while this view is the one in front. */
  active: boolean
  /** Sets the wallet to watch, or stops watching when null. Rejects when the address was refused. */
  onAddress: (address: string | null) => Promise<void>
}) {
  const { t: translate } = useTranslation()
  const [reading, setReading] = useState<Reading | null>(null)
  const [updating, setUpdating] = useState(false)
  const [draft, setDraft] = useState('')
  const [invalid, setInvalid] = useState(false)
  const [notice, setNotice] = useState<'notSaved' | 'failed' | 'gone' | 'open' | null>(null)
  const [latest] = useState(createLatest)

  // Asks core what the wallet holds. The answer is put into state when it has arrived, never
  // before, so starting a read is not a second render in itself.
  const read = useCallback(() => {
    const ticket = latest.next()
    return api
      .call('positions.list', {})
      .then((found) => {
        if (latest.isCurrent(ticket)) {
          setReading({ address: found.address ?? '', positions: found.positions, at: Date.now() })
        }
        return true
      })
      .catch(() => {
        if (latest.isCurrent(ticket)) {
          setReading({ address: address ?? '', positions: null, at: Date.now() })
        }
        return false
      })
  }, [latest, address])

  // Nothing is asked until there is a wallet, and then only while the view is in front.
  useEffect(() => {
    if (active && address && reading?.address !== address) {
      void read()
    }
  }, [active, address, reading, read])

  // Nothing in flight may land after the view is gone.
  useEffect(() => () => latest.reset(), [latest])

  // The holdings shown belong to the address on screen; anything else is still being read.
  const mine = reading !== null && reading.address === address ? reading : null
  const positions = mine?.positions ?? null
  const total = summarizePositions(positions ?? [])

  const watch = async (value: string) => {
    setNotice(null)
    if (!isWalletAddress(value)) {
      setInvalid(true)
      return
    }
    setInvalid(false)
    try {
      await onAddress(value.trim())
      setDraft('')
    } catch {
      setNotice('notSaved')
    }
  }

  const refresh = async () => {
    setUpdating(true)
    await read()
    setUpdating(false)
  }

  const open = async (position: Position) => {
    setNotice(null)
    try {
      await openMarket(position.conditionId)
    } catch (error) {
      const kind = failureKind(error)
      setNotice(kind === 'failed' ? 'open' : kind === 'gone' ? 'gone' : 'open')
    }
  }

  // Which of the view's faces is showing: asked for by the smoke run, and handy to read.
  const state =
    address === null
      ? 'intro'
      : !mine
        ? 'loading'
        : positions === null
          ? 'failed'
          : positions.length === 0
            ? 'empty'
            : 'ready'

  return (
    <section
      className="markets positions"
      aria-label={translate('app.view.positions')}
      data-state={state}
      hidden={!active}
    >
      <h1 className="positions-title">{translate('positions.title')}</h1>

      {address === null ? (
        <div className="market-start">
          <p>{translate('positions.intro')}</p>
          <form
            className="market-search positions-form"
            onSubmit={(event) => {
              event.preventDefault()
              void watch(draft)
            }}
          >
            <input
              value={draft}
              onChange={(event) => {
                setDraft(event.target.value)
                setInvalid(false)
              }}
              placeholder={translate('positions.addressPlaceholder')}
              aria-label={translate('positions.addressLabel')}
              aria-invalid={invalid || undefined}
              spellCheck={false}
              autoComplete="off"
            />
            <button type="submit" className="primary" disabled={draft.trim() === ''}>
              {translate('positions.watch')}
            </button>
          </form>
          {invalid && (
            <p className="notice" role="alert">
              {translate('positions.invalid')}
            </p>
          )}
        </div>
      ) : (
        <>
          <div className="positions-bar">
            <code className="positions-address">{address}</code>
            <button type="button" className="quiet" onClick={() => void onAddress(null)}>
              {translate('positions.stop')}
            </button>
          </div>

          {notice && (
            <p className="notice" role="alert">
              {translate(`positions.${notice}`)}
            </p>
          )}

          {positions === null && !mine && (
            <p className="market-state" role="status">
              {translate('positions.loading')}
            </p>
          )}
          {mine && positions === null && (
            <p className="market-state" role="alert">
              {translate('positions.failed')}{' '}
              <button type="button" className="quiet" onClick={() => void refresh()}>
                {translate('markets.retry')}
              </button>
            </p>
          )}
          {positions && positions.length === 0 && (
            <p className="market-state">{translate('positions.empty')}</p>
          )}
          {positions && positions.length > 0 && (
            <>
              <p className="positions-total" role="status">
                <strong>{translate('positions.totalValue', { value: money(total.value) })}</strong>
                <span data-direction={total.pnl > 0 ? 'up' : total.pnl < 0 ? 'down' : 'flat'}>
                  {translate('positions.totalPnl', { amount: signed(total.pnl, translate) })}
                </span>
                {updating && <span>{translate('positions.updating')}</span>}
              </p>
              <PositionTable positions={positions} onOpen={open} />
              <div className="positions-foot">
                <p className="market-state">
                  {translate('positions.limit')}{' '}
                  {translate('positions.readAt', { time: clock(mine?.at ?? 0) })}
                </p>
                <button type="button" onClick={() => void refresh()} disabled={updating}>
                  {translate('positions.refresh')}
                </button>
              </div>
            </>
          )}
        </>
      )}
    </section>
  )
}

/** The holdings as rows of numbers. Titles and outcome names are Polymarket's text, shown as text. */
export function PositionTable({
  positions,
  onOpen
}: {
  positions: readonly Position[]
  onOpen: (position: Position) => void
}) {
  const { t: translate } = useTranslation()
  return (
    <table className="positions-table">
      <thead>
        <tr>
          <th>{translate('positions.market')}</th>
          <th>{translate('positions.outcome')}</th>
          <th>{translate('positions.shares')}</th>
          <th>{translate('positions.boughtAt')}</th>
          <th>{translate('positions.now')}</th>
          <th>{translate('positions.value')}</th>
          <th>{translate('positions.pnl')}</th>
          <th></th>
        </tr>
      </thead>
      <tbody>
        {positions.map((position) => (
          <tr key={`${position.conditionId}:${position.outcome}`}>
            <td className="positions-market">
              <span>{position.marketTitle}</span>
              {position.redeemable && (
                <span className="stopped">{translate('positions.redeemable')}</span>
              )}
            </td>
            <td>{position.outcome}</td>
            <td className="num">{shares(position.size)}</td>
            <td className="num">
              {position.avgPrice === null
                ? translate('positions.notBought')
                : cents(position.avgPrice)}
            </td>
            <td className="num">{cents(position.currentPrice)}</td>
            <td className="num">{money(position.value)}</td>
            <td
              className="num positions-pnl"
              data-direction={position.pnl > 0 ? 'up' : position.pnl < 0 ? 'down' : 'flat'}
            >
              {signed(position.pnl, translate)}
              {position.percentPnl !== null && (
                <span className="positions-percent">
                  {' '}
                  {position.percentPnl > 0 ? '+' : position.percentPnl < 0 ? '−' : ''}
                  {Math.abs(position.percentPnl * 100).toFixed(1)}%
                </span>
              )}
            </td>
            <td className="positions-go">
              {position.redeemable ? null : (
                <button type="button" data-action="open" onClick={() => onOpen(position)}>
                  {translate('chat.openPolymarket')}
                </button>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

type Translate = TFunction<'translation'>

/** A gain with a plus, a loss with a minus, in words when it is neither. */
function signed(amount: number, translate: Translate): string {
  return amount > 0
    ? translate('positions.gain', { amount: money(amount) })
    : amount < 0
      ? translate('positions.loss', { amount: money(-amount) })
      : translate('positions.flat')
}
