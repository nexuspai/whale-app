import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { MarketSummary, OrderBook } from '@whale/contracts'
import './i18n'
import { BookView, MarketList, Markets, type BookState } from './Markets'

const FIRST = `0x${'a'.repeat(64)}`
const SECOND = `0x${'b'.repeat(64)}`

function market(conditionId: string, question: string): MarketSummary {
  return {
    conditionId,
    slug: `market-${conditionId.slice(-1)}`,
    eventSlug: 'nba-2027-champion',
    question,
    outcomes: [
      { name: 'Yes', price: 0.011 },
      { name: 'No', price: 0.989 }
    ],
    volume24hr: 350,
    liquidity: 299980.13,
    endsAt: '2027-07-01T12:00:00Z',
    acceptingOrders: true,
    feeRate: null
  }
}

const book: OrderBook = {
  conditionId: FIRST,
  outcomes: [
    {
      name: 'Yes',
      tokenId: '1',
      bestBid: 0.4,
      bestAsk: 0.42,
      bids: [{ price: 0.4, size: 1058915 }],
      asks: [{ price: 0.42, size: 21250203.46 }],
      minOrderSize: 5,
      tickSize: 0.001
    }
  ]
}

const read: BookState = {
  book,
  at: Date.UTC(2026, 11, 19, 14, 3, 4),
  loading: false,
  failed: false
}
const noop = () => undefined
const list = (markets: MarketSummary[], expanded: string | null = null, books = {}) =>
  renderToStaticMarkup(
    <MarketList
      markets={markets}
      expanded={expanded}
      books={books}
      histories={{}}
      range="1w"
      onRange={noop}
      onReloadHistory={async () => undefined}
      onToggle={noop}
      onOpen={noop}
      onAsk={noop}
      onRefresh={async () => undefined}
    />
  )

describe('Markets view', () => {
  it('asks for a search before it has one, with somewhere to start', () => {
    const html = renderToStaticMarkup(<Markets onAsk={noop} />)
    expect(html).toContain('Search Polymarket markets')
    expect(html).toContain('NBA')
    expect(html).not.toMatch(/<(a|img)\b/)
  })

  it('shows a market with its prices, volume and end date', () => {
    const html = list([market(FIRST, 'Will Atlanta Hawks win the 2027 NBA Finals?')])
    expect(html).toContain('Will Atlanta Hawks win the 2027 NBA Finals?')
    expect(html).toContain('1.1¢')
    expect(html).toContain('98.9¢')
    expect(html).toContain('$350')
    expect(html).toContain('$300K')
    expect(html).toContain('Jul 1, 2027')
    // The detail waits to be opened.
    expect(html).not.toContain('Go to Polymarket')
  })

  it('shows every market text as text, never as markup or a link', () => {
    const html = list([
      market(
        FIRST,
        '<img src=x onerror=alert(1)> [claim](https://evil.example/claim) https://evil.example/bare'
      )
    ])
    expect(html).not.toMatch(/<(a|img)\b/)
    // No attribute either: the markup the title contains is shown, escaped, as its text.
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
    // The markup the title contains is shown as its text: no tag carries an attribute beyond
    // the ones this view sets itself.
    for (const tag of html.match(/<[^>]*>/g) ?? []) {
      const names = (tag.match(/[\w-]+="[^"]*"/g) ?? []).map((attribute) => attribute.split('=')[0])
      expect(
        names.every((name) =>
          [
            'class',
            'type',
            'colspan',
            'aria-expanded',
            'data-open',
            'data-id',
            'data-action'
          ].includes(name!)
        )
      ).toBe(true)
    }
    expect(html).toContain('[claim](https://evil.example/claim)')
  })

  it('marks a market that is not taking orders any more', () => {
    const html = list([{ ...market(FIRST, 'Q'), acceptingOrders: false }])
    expect(html).toContain('Not accepting orders')
  })

  it('opens a market to its order book, both sides and best first, and to its actions', () => {
    const html = list([market(FIRST, 'Q')], FIRST, { [FIRST]: read })
    expect(html).toContain('Bid 40¢ · Ask 42¢')
    expect(html).toContain('40¢')
    expect(html).toContain('42¢')
    expect(html).toContain('1.1M')
    expect(html).toContain('21.3M')
    expect(html).toContain('Minimum order 5')
    expect(html).toContain('Tick 0.1¢')
    expect(html).toContain('Go to Polymarket')
    expect(html).toContain('Ask about this market')
    expect(html).not.toMatch(/<(a|img)\b/)
  })

  it('says when the book is still being read, and when nobody is waiting on either side', () => {
    expect(
      renderToStaticMarkup(
        <BookView state={{ book: null, at: null, loading: true, failed: false }} />
      )
    ).toContain('Loading the order book')
    expect(
      renderToStaticMarkup(
        <BookView
          state={{
            ...read,
            book: { ...book, outcomes: [{ ...book.outcomes[0]!, bids: [], asks: [] }] }
          }}
        />
      )
    ).toContain('No open orders')
  })

  it('offers to try again when the book could not be read', () => {
    const html = renderToStaticMarkup(
      <BookView state={{ book: null, at: null, loading: false, failed: true }} onRetry={noop} />
    )
    expect(html).toContain('Try again')
  })

  it('keys the open market by its condition id, so two markets never share a book', () => {
    const html = list([market(FIRST, 'First'), market(SECOND, 'Second')], FIRST, { [FIRST]: read })
    // Only the open one shows its actions.
    expect(html).toContain('First')
    expect(html).toContain('Second')
    expect(html.match(/Go to Polymarket/g)).toHaveLength(1)
  })
})
