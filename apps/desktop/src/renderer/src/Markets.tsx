import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { MarketSummary, OrderBook, PriceHistory, PriceRange } from '@whale/contracts'
import { api } from './api'
import { cents, clock, createLatest, day, failureKind, ladder, shares, usd } from './format'
import { PriceCharts } from './PriceCharts'

const SEARCH_DELAY_MS = 350
const RESULT_LIMIT = 12

/** What is known about one market's order book. */
export interface BookState {
  book: OrderBook | null
  /** When the book was read, in milliseconds since the epoch. Null until it has been. */
  at: number | null
  loading: boolean
  failed: boolean
}

/** What is known about the prices of one market over the range that is selected. */
export interface HistoryState {
  history: PriceHistory | null
  /** The range `history` was read for, which may be the one before the selected one while it loads. */
  forRange: PriceRange | null
  loading: boolean
  failed: boolean
}

type SearchState = 'idle' | 'loading' | 'ready' | 'empty' | 'unreachable' | 'failed'
type Notice = 'unreachable' | 'gone' | 'open'

const PRESETS = ['one', 'two', 'three', 'four', 'five'] as const

/**
 * Read-only view of Polymarket's public markets: search, prices and the order book, with two
 * ways out: a link card that Whale builds for the market, and a question about it.
 *
 * Everything shown here is text from the internet. It is rendered as text and nothing else:
 * this view has no link and no image, and the one button that leaves the app goes through the
 * same link card as the conversation does.
 */
export function Markets({
  onAsk,
  hidden = false
}: {
  onAsk: (market: MarketSummary) => void
  /** True while the conversation is in front. What was searched for is kept for next time. */
  hidden?: boolean
}) {
  const { t: translate } = useTranslation()
  const [input, setInput] = useState('')
  // The query the results on screen belong to.
  const [query, setQuery] = useState('')
  const [markets, setMarkets] = useState<MarketSummary[]>([])
  const [search, setSearch] = useState<SearchState>('idle')
  const [expanded, setExpanded] = useState<string | null>(null)
  const [books, setBooks] = useState<Record<string, BookState>>({})
  const [histories, setHistories] = useState<Record<string, HistoryState>>({})
  // One time range for the whole view: every chart on screen is read over the same span.
  const [range, setRange] = useState<PriceRange>('1w')
  const [notice, setNotice] = useState<Notice | null>(null)
  const [latest] = useState(createLatest)
  // The query last searched for, and a search still waiting to run.
  const searched = useRef('')
  const waiting = useRef<ReturnType<typeof setTimeout> | null>(null)
  const tickets = useRef<Record<string, number>>({})
  const historyTickets = useRef<Record<string, number>>({})

  const searchFor = useCallback(
    async (value: string) => {
      const text = value.trim()
      searched.current = text
      if (waiting.current) {
        clearTimeout(waiting.current)
        waiting.current = null
      }
      setNotice(null)
      if (!text) {
        latest.reset()
        setQuery('')
        setMarkets([])
        setExpanded(null)
        setSearch('idle')
        return
      }
      const ticket = latest.next()
      setSearch('loading')
      try {
        const found = await api.call('market.search', { query: text, limit: RESULT_LIMIT })
        if (!latest.isCurrent(ticket)) {
          return
        }
        setQuery(text)
        setMarkets(found.markets)
        setExpanded(null)
        setSearch(found.markets.length === 0 ? 'empty' : 'ready')
      } catch (error) {
        if (!latest.isCurrent(ticket)) {
          return
        }
        setQuery(text)
        setMarkets([])
        setExpanded(null)
        setSearch(failureKind(error) === 'unreachable' ? 'unreachable' : 'failed')
      }
    },
    [latest]
  )

  // Search as the reader types, after a short pause.
  useEffect(() => {
    const text = input.trim()
    if (text === '' || text === searched.current) {
      return
    }
    const timer = setTimeout(() => void searchFor(text), SEARCH_DELAY_MS)
    waiting.current = timer
    return () => {
      clearTimeout(timer)
      if (waiting.current === timer) {
        waiting.current = null
      }
    }
  }, [input, searchFor])

  // Nothing in flight may land after the view is gone.
  useEffect(() => () => latest.reset(), [latest])

  const readBook = useCallback(async (conditionId: string) => {
    const ticket = (tickets.current[conditionId] ?? 0) + 1
    tickets.current[conditionId] = ticket
    setBooks((all) => ({
      ...all,
      [conditionId]: {
        book: all[conditionId]?.book ?? null,
        at: all[conditionId]?.at ?? null,
        loading: true,
        failed: false
      }
    }))
    try {
      const book = await api.call('market.orderbook', { conditionId })
      if (tickets.current[conditionId] !== ticket) {
        return
      }
      setBooks((all) => ({
        ...all,
        [conditionId]: { book, at: Date.now(), loading: false, failed: false }
      }))
    } catch {
      if (tickets.current[conditionId] !== ticket) {
        return
      }
      setBooks((all) => ({
        ...all,
        [conditionId]: {
          book: all[conditionId]?.book ?? null,
          at: all[conditionId]?.at ?? null,
          loading: false,
          failed: true
        }
      }))
    }
  }, [])

  const readHistory = useCallback(async (conditionId: string, forRange: PriceRange) => {
    const ticket = (historyTickets.current[conditionId] ?? 0) + 1
    historyTickets.current[conditionId] = ticket
    setHistories((all) => {
      const previous = all[conditionId]
      // What was drawn stays, only faded, until the new range has arrived.
      return {
        ...all,
        [conditionId]: {
          history: previous?.history ?? null,
          forRange: previous?.forRange ?? null,
          loading: true,
          failed: false
        }
      }
    })
    try {
      const history = await api.call('market.history', { conditionId, range: forRange })
      if (historyTickets.current[conditionId] !== ticket) {
        return
      }
      setHistories((all) => ({
        ...all,
        [conditionId]: { history, forRange, loading: false, failed: false }
      }))
    } catch {
      if (historyTickets.current[conditionId] !== ticket) {
        return
      }
      setHistories((all) => {
        const previous = all[conditionId]
        return {
          ...all,
          [conditionId]: {
            // A chart of another range is not kept under this range's name.
            history: previous?.forRange === forRange ? previous.history : null,
            forRange: previous?.forRange === forRange ? forRange : null,
            loading: false,
            failed: true
          }
        }
      })
    }
  }, [])

  // Another range reads the market that is open; the rest are read when they open.
  const changeRange = (next: PriceRange) => {
    setRange(next)
    if (expanded) {
      void readHistory(expanded, next)
    }
  }

  // Opening a market reads its book; closing it keeps what was read for next time.
  const toggle = (conditionId: string) => {
    if (expanded === conditionId) {
      setExpanded(null)
      return
    }
    setExpanded(conditionId)
    void readBook(conditionId)
    void readHistory(conditionId, range)
  }

  const open = async (market: MarketSummary) => {
    setNotice(null)
    try {
      // Core issues the card and puts it in the journal; the main process then opens it by
      // id. The URL is built inside core and never reaches the renderer.
      const { link } = await api.call('market.showLink', { conditionId: market.conditionId })
      await api.openLink(link.linkId)
    } catch (error) {
      const kind = failureKind(error)
      setNotice(kind === 'failed' ? 'open' : kind)
    }
  }

  const searchError = search === 'unreachable' ? 'unreachable' : 'search'

  return (
    <section className="markets" aria-label={translate('app.view.markets')} hidden={hidden}>
      <form
        className="market-search"
        onSubmit={(event) => {
          event.preventDefault()
          void searchFor(input)
        }}
      >
        <input
          type="search"
          value={input}
          onChange={(event) => setInput(event.target.value)}
          placeholder={translate('markets.searchPlaceholder')}
          aria-label={translate('markets.searchPlaceholder')}
          spellCheck={false}
        />
        <button type="submit" className="primary" disabled={search === 'loading'}>
          {translate('markets.search')}
        </button>
      </form>

      {notice && (
        <p className="notice" role="alert">
          {translate(`markets.error.${notice}`)}
        </p>
      )}

      {search === 'idle' && (
        <div className="market-start">
          <h1>{translate('markets.startTitle')}</h1>
          <p>{translate('markets.startHint')}</p>
          <div className="chips">
            {PRESETS.map((key) => {
              const preset = translate(`markets.preset.${key}`)
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => {
                    setInput(preset)
                    void searchFor(preset)
                  }}
                >
                  {preset}
                </button>
              )
            })}
          </div>
        </div>
      )}

      {search === 'loading' && (
        <p className="market-state" role="status">
          {translate('markets.searching')}
        </p>
      )}
      {(search === 'unreachable' || search === 'failed') && (
        <p className="market-state" role="alert">
          {translate(`markets.error.${searchError}`)}
        </p>
      )}
      {search === 'empty' && (
        <p className="market-state">{translate('markets.noResults', { query })}</p>
      )}

      {search === 'ready' && (
        <>
          <p className="market-state">{translate('markets.results', { query })}</p>
          <MarketList
            markets={markets}
            expanded={expanded}
            books={books}
            histories={histories}
            range={range}
            onRange={changeRange}
            onReloadHistory={readHistory}
            onToggle={toggle}
            onOpen={open}
            onAsk={onAsk}
            onRefresh={readBook}
          />
        </>
      )}
    </section>
  )
}

const dash = (price: number | null): string => (price === null ? '—' : cents(price))

export function MarketList({
  markets,
  expanded,
  books,
  histories,
  range,
  onRange,
  onReloadHistory,
  onToggle,
  onOpen,
  onAsk,
  onRefresh
}: {
  markets: MarketSummary[]
  /** The condition id of the market whose detail is open, if any. */
  expanded: string | null
  books: Record<string, BookState>
  histories: Record<string, HistoryState>
  range: PriceRange
  onRange: (range: PriceRange) => void
  onReloadHistory: (conditionId: string, range: PriceRange) => Promise<void>
  onToggle: (conditionId: string) => void
  onOpen: (market: MarketSummary) => void
  onAsk: (market: MarketSummary) => void
  onRefresh: (conditionId: string) => Promise<void>
}) {
  const { t: translate } = useTranslation()
  return (
    <ul className="market-list">
      {markets.map((market) => {
        const open = expanded === market.conditionId
        return (
          <li
            key={market.conditionId}
            className="market"
            data-open={open}
            data-id={market.conditionId}
          >
            <button
              type="button"
              className="market-row"
              aria-expanded={open}
              onClick={() => onToggle(market.conditionId)}
            >
              <span className="what">
                <span className="question">{market.question}</span>
                <span className="meta">
                  <span>{translate('markets.volume', { volume: usd(market.volume24hr) })}</span>
                  <span>
                    {translate('markets.liquidity', { liquidity: usd(market.liquidity) })}
                  </span>
                  <span>
                    {market.endsAt
                      ? translate('markets.ends', { date: day(market.endsAt) })
                      : translate('markets.noEndDate')}
                  </span>
                  {!market.acceptingOrders && (
                    <span className="stopped">{translate('markets.notAccepting')}</span>
                  )}
                </span>
              </span>
              <span className="prices">
                {market.outcomes.slice(0, 2).map((outcome) => (
                  <span key={outcome.name} className="price">
                    <span className="outcome">{outcome.name}</span>
                    <span className="value">{cents(outcome.price)}</span>
                  </span>
                ))}
              </span>
            </button>
            {open && (
              <MarketDetail
                market={market}
                state={books[market.conditionId]}
                onOpen={onOpen}
                onAsk={onAsk}
                onRefresh={onRefresh}
                history={histories[market.conditionId]}
                range={range}
                onRange={onRange}
                onReloadHistory={onReloadHistory}
              />
            )}
          </li>
        )
      })}
    </ul>
  )
}

function MarketDetail({
  market,
  state,
  history,
  range,
  onRange,
  onReloadHistory,
  onOpen,
  onAsk,
  onRefresh
}: {
  market: MarketSummary
  state: BookState | undefined
  history: HistoryState | undefined
  range: PriceRange
  onRange: (range: PriceRange) => void
  onReloadHistory: (conditionId: string, range: PriceRange) => Promise<void>
  onOpen: (market: MarketSummary) => void
  onAsk: (market: MarketSummary) => void
  onRefresh: (conditionId: string) => Promise<void>
}) {
  const { t: translate } = useTranslation()
  return (
    <div className="market-detail">
      <div className="outcomes">
        {market.outcomes.map((outcome) => {
          const side = state?.book?.outcomes.find((entry) => entry.name === outcome.name)
          return (
            <span key={outcome.name} className="outcome">
              <span className="outcome-name">{outcome.name}</span>
              <span className="outcome-price">{cents(outcome.price)}</span>
              {side && (side.bestBid !== null || side.bestAsk !== null) && (
                <span className="outcome-quote">
                  {translate('markets.quote', { bid: dash(side.bestBid), ask: dash(side.bestAsk) })}
                </span>
              )}
            </span>
          )
        })}
      </div>
      <div className="market-actions">
        <button
          type="button"
          className="primary"
          data-action="open"
          onClick={() => void onOpen(market)}
        >
          {translate('chat.openPolymarket')}
        </button>
        <button type="button" data-action="ask" onClick={() => onAsk(market)}>
          {translate('markets.ask')}
        </button>
      </div>
      <PriceCharts
        history={history?.history ?? null}
        loading={history?.loading ?? false}
        failed={history?.failed ?? false}
        range={range}
        onRange={onRange}
        onRetry={() => void onReloadHistory(market.conditionId, range)}
      />
      <BookView state={state} onRetry={() => void onRefresh(market.conditionId)} />
    </div>
  )
}

/** The order book of the open market: each outcome's two sides, best prices on the first row. */
export function BookView({
  state,
  onRetry = () => undefined
}: {
  state: BookState | undefined
  onRetry?: () => void
}) {
  const { t: translate } = useTranslation()
  if (!state || (state.loading && !state.book)) {
    return (
      <p className="market-state" role="status">
        {translate('markets.loadingBook')}
      </p>
    )
  }
  if (!state.book) {
    return (
      <p className="market-state" role="alert">
        {translate('markets.error.search')}{' '}
        <button type="button" className="quiet" onClick={onRetry}>
          {translate('markets.retry')}
        </button>
      </p>
    )
  }
  const head = (
    <>
      {state.at !== null && <span>{translate('markets.updated', { time: clock(state.at) })}</span>}
      {state.loading && <span role="status">{translate('markets.updating')}</span>}
      {state.failed && (
        <span role="alert">
          {translate('markets.error.search')}{' '}
          <button type="button" className="quiet" onClick={onRetry}>
            {translate('markets.retry')}
          </button>
        </span>
      )}
    </>
  )
  if (state.book.outcomes.length === 0) {
    return (
      <>
        <p className="market-state">{translate('markets.emptyBook')}</p>
        <p className="market-state book-meta">{head}</p>
      </>
    )
  }
  return (
    <>
      <div className="books">
        {state.book.outcomes.map((side) => {
          const rows = ladder(side)
          return (
            <section key={side.name} className="book">
              <header className="book-head">
                <h3>{side.name}</h3>
              </header>
              {rows.length === 0 ? (
                <p className="market-state">{translate('markets.emptyBook')}</p>
              ) : (
                <table className="ladder">
                  <thead>
                    <tr>
                      <th colSpan={2}>{translate('markets.bids')}</th>
                      <th colSpan={2}>{translate('markets.asks')}</th>
                    </tr>
                    <tr>
                      <th>{translate('markets.price')}</th>
                      <th>{translate('markets.size')}</th>
                      <th>{translate('markets.price')}</th>
                      <th>{translate('markets.size')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row, index) => (
                      <tr key={index}>
                        <td className="bid">{row.bid ? cents(row.bid.price) : ''}</td>
                        <td className="num">{row.bid ? shares(row.bid.size) : ''}</td>
                        <td className="ask">{row.ask ? cents(row.ask.price) : ''}</td>
                        <td className="num">{row.ask ? shares(row.ask.size) : ''}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              <p className="book-meta">
                {side.minOrderSize !== null && (
                  <span>{translate('markets.minOrder', { size: shares(side.minOrderSize) })}</span>
                )}
                {side.tickSize !== null && (
                  <span>{translate('markets.tick', { tick: cents(side.tickSize) })}</span>
                )}
              </p>
            </section>
          )
        })}
      </div>
      {head && <p className="market-state book-meta">{head}</p>}
    </>
  )
}
