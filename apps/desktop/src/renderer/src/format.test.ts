import { afterEach, describe, expect, it } from 'vitest'
import type { OrderBook } from '@whale/contracts'
import { WhaleError } from './api'
import i18next from './i18n'
import {
  cents,
  clock,
  createLatest,
  day,
  failureKind,
  failureOf,
  ladder,
  moment,
  shares,
  shortDay,
  singleLine,
  usd
} from './format'

describe('cents', () => {
  it.each([
    [0.42, '42¢'],
    [0.011, '1.1¢'],
    [0.989, '98.9¢'],
    [0.1, '10¢'],
    [1, '100¢'],
    [0, '0¢'],
    [0.9995, '100¢']
  ])('shows %s as Polymarket does, in cents', (price, text) => {
    expect(cents(price)).toBe(text)
  })
})

describe('usd', () => {
  it.each([
    [350, '$350'],
    [1200, '$1.2K'],
    [299980.13, '$300K'],
    [1234567, '$1.2M'],
    [0, '$0']
  ])('keeps %s short', (amount, text) => {
    expect(usd(amount)).toBe(text)
  })
})

describe('shares', () => {
  it.each([
    [1058915, '1.1M'],
    [4096000, '4.1M'],
    [999, '999'],
    [0.5, '0.5']
  ])('keeps %s short', (amount, text) => {
    expect(shares(amount)).toBe(text)
  })
})

describe('day and clock', () => {
  it('names the day a market ends, wherever in the world the reader is', () => {
    expect(day('2027-07-01T12:00:00Z')).toBe('Jul 1, 2027')
    expect(day(null)).toBe('')
  })

  it('ignores a date that is not a date', () => {
    expect(day('not a date')).toBe('')
  })

  it('names the day of a timestamp too', () => {
    expect(day(Date.UTC(2027, 6, 1, 12))).toBe('Jul 1, 2027')
  })

  it('names a moment and a short day', () => {
    expect(moment(new Date(2026, 11, 15, 8, 5).getTime())).toBe('Dec 15, 08:05')
    expect(shortDay(new Date(2026, 11, 15, 8, 5).getTime())).toBe('Dec 15')
  })

  it('shows the time a book was read', () => {
    expect(clock(Date.UTC(2026, 11, 19, 14, 3, 4))).toMatch(/^\d{2}:\d{2}:\d{2} (AM|PM)$/)
  })
})

describe('singleLine', () => {
  it('collapses whatever whitespace a title contains', () => {
    expect(singleLine('  Will X\n\nwin?\t Yes ')).toBe('Will X win? Yes')
  })

  it('leaves ordinary text alone', () => {
    expect(singleLine('Will Atlanta Hawks win?')).toBe('Will Atlanta Hawks win?')
  })
})

describe('createLatest', () => {
  it('lets only the latest request deliver its result', () => {
    const latest = createLatest()
    const first = latest.next()
    const second = latest.next()
    expect(latest.isCurrent(first)).toBe(false)
    expect(latest.isCurrent(second)).toBe(true)
  })

  it('makes every request that was in flight stale on reset', () => {
    const latest = createLatest()
    const ticket = latest.next()
    latest.reset()
    expect(latest.isCurrent(ticket)).toBe(false)
  })
})

describe('failureKind', () => {
  it('sorts a failure into what the reader can do about it', () => {
    expect(failureKind(new WhaleError('unavailable', 'Polymarket is unreachable'))).toBe(
      'unreachable'
    )
    expect(failureKind(new WhaleError('not_found', 'market not found'))).toBe('gone')
    expect(failureKind(new WhaleError('internal', 'internal error'))).toBe('failed')
    expect(failureKind(new TypeError('boom'))).toBe('failed')
  })
})

describe('failureOf', () => {
  it('sees a refusal while a turn runs, a conversation that is gone, and everything else', () => {
    expect(failureOf(new WhaleError('unavailable', 'a turn is already running'))).toBe('busy')
    expect(failureOf(new WhaleError('not_found', 'no such conversation'))).toBe('gone')
    expect(failureOf(new WhaleError('internal', 'internal error'))).toBe('failed')
    expect(failureOf(new TypeError('boom'))).toBe('failed')
  })
})

describe('in Chinese', () => {
  afterEach(async () => {
    await i18next.changeLanguage('en')
  })

  it('writes the date, the amounts and the sizes the Chinese way', async () => {
    await i18next.changeLanguage('zh')
    expect(day('2027-07-01T12:00:00Z')).toBe('2027年7月1日')
    expect(usd(1234567)).toBe('US$123.5万')
    expect(usd(25000000000)).toBe('US$250亿')
    expect(shares(1058915)).toBe('105.9万')
    expect(moment(new Date(2026, 11, 15, 8, 5).getTime())).toBe('12月15日 08:05')
    expect(shortDay(new Date(2026, 11, 15, 8, 5).getTime())).toBe('12月15日')
  })

  it('keeps a price in cents, because that is how Polymarket shows it', async () => {
    await i18next.changeLanguage('zh')
    expect(cents(0.42)).toBe('42¢')
  })
})

describe('ladder', () => {
  const outcome = (bids: number[], asks: number[]) =>
    ({
      name: 'Yes',
      tokenId: '1',
      bestBid: null,
      bestAsk: null,
      bids: bids.map((price) => ({ price, size: 1 })),
      asks: asks.map((price) => ({ price, size: 2 })),
      minOrderSize: null,
      tickSize: null
    }) as OrderBook['outcomes'][number]

  it('pairs the levels of both sides of the book, best first', () => {
    expect(ladder(outcome([0.4, 0.39], [0.42]))).toEqual([
      { bid: { price: 0.4, size: 1 }, ask: { price: 0.42, size: 2 } },
      { bid: { price: 0.39, size: 1 }, ask: null }
    ])
  })

  it('shows at most ten levels', () => {
    const many = Array.from({ length: 20 }, (_, index) => index / 100)
    expect(ladder(outcome(many, many))).toHaveLength(10)
  })

  it('is empty when nobody is waiting on either side', () => {
    expect(ladder(outcome([], []))).toEqual([])
  })
})
