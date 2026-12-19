import { WhaleError } from './api'

/** Prices and amounts are shown the way Polymarket shows them: in cents, and short. */
const LOCALE = 'en-US'

const usdFormat = new Intl.NumberFormat(LOCALE, {
  style: 'currency',
  currency: 'USD',
  notation: 'compact',
  maximumFractionDigits: 1
})

const countFormat = new Intl.NumberFormat(LOCALE, {
  notation: 'compact',
  maximumFractionDigits: 1
})

const dayFormat = new Intl.DateTimeFormat(LOCALE, {
  month: 'short',
  day: 'numeric',
  year: 'numeric'
})

const clockFormat = new Intl.DateTimeFormat(LOCALE, {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit'
})

/** A probability between 0 and 1 as a price in cents, to a tenth of a cent. */
export function cents(price: number): string {
  const tenths = Math.round(price * 1000)
  return `${tenths % 10 === 0 ? tenths / 10 : (tenths / 10).toFixed(1)}¢`
}

export function usd(amount: number): string {
  return usdFormat.format(amount)
}

/** A number of shares, kept short. */
export function shares(amount: number): string {
  return countFormat.format(amount)
}

/** The day of an ISO date or a timestamp, or an empty string when there is none or it cannot be read. */
export function day(iso: string | number | null): string {
  if (iso === null) {
    return ''
  }
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? '' : dayFormat.format(date)
}

export function clock(milliseconds: number): string {
  return clockFormat.format(new Date(milliseconds))
}

/** A title on one line, whatever line breaks and runs of spaces it contains. */
export function singleLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/**
 * Tickets for requests whose answers may arrive out of order. Only the latest request may
 * deliver its result, so a slow earlier search can never overwrite a newer one.
 */
export function createLatest() {
  let current = 0
  return {
    next: () => ++current,
    isCurrent: (ticket: number) => ticket === current,
    reset: () => {
      current += 1
    }
  }
}

/** What a failure means for the reader. The interface owns the wording for each. */
export function failureKind(error: unknown): 'unreachable' | 'gone' | 'failed' {
  if (error instanceof WhaleError) {
    if (error.code === 'unavailable') {
      return 'unreachable'
    }
    if (error.code === 'not_found') {
      return 'gone'
    }
  }
  return 'failed'
}

/** Why changing conversations did not work, for the reader. */
export function failureOf(error: unknown): 'busy' | 'gone' | 'failed' {
  if (error instanceof WhaleError) {
    if (error.code === 'unavailable') {
      return 'busy'
    }
    if (error.code === 'not_found') {
      return 'gone'
    }
  }
  return 'failed'
}

const LADDER_LEVELS = 10

export interface LadderRow {
  bid: { price: number; size: number } | null
  ask: { price: number; size: number } | null
}

/** The levels of one outcome's book as rows: the best bid and the best ask on the first row. */
export function ladder(outcome: {
  bids: { price: number; size: number }[]
  asks: { price: number; size: number }[]
}): LadderRow[] {
  const depth = Math.min(LADDER_LEVELS, Math.max(outcome.bids.length, outcome.asks.length))
  return Array.from({ length: depth }, (_, index) => ({
    bid: outcome.bids[index] ?? null,
    ask: outcome.asks[index] ?? null
  }))
}
