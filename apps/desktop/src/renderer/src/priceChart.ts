import type { PricePoint } from '@whale/contracts'

/**
 * The geometry of one price chart, as pure functions: the renderer only draws what they say.
 * A chart is drawn in its own square of units (280 by 120) and scales to fit its place.
 */

/** How far a chart looks, in these units. Room on the left for the scale, on the right for the latest price. */
export const FRAME = { width: 280, height: 120 } as const

const PAD = { top: 6, right: 44, bottom: 18, left: 36 } as const

/** However narrow the prices, the scale is at least this wide: a wrinkle of a fifth of a cent is not a mountain. */
const MIN_SPAN = 0.1

/** Steps a scale is cut into, so that its ticks are clean numbers of cents. */
const STEPS = [0.01, 0.02, 0.05, 0.1, 0.25] as const

const MAX_INTERVALS = 4

const round = (value: number) => Math.round(value * 1e6) / 1e6

export interface Domain {
  /** Prices, from 0 to 1, that the chart is drawn against. */
  from: number
  to: number
  /** Clean prices to draw gridlines at, from `from` to `to`. */
  ticks: number[]
}

/**
 * The prices one chart is drawn against: close to where its prices are, with room to breathe,
 * never narrower than ten cents and never outside 0 and 1. The ticks say where it starts and
 * ends, so a close view never passes itself off as the whole scale.
 */
export function priceDomain(points: readonly PricePoint[]): Domain {
  const prices = points.map((point) => point.p)
  if (prices.length === 0) {
    return { from: 0, to: 1, ticks: [0, 0.25, 0.5, 0.75, 1] }
  }
  const low = Math.min(...prices)
  const high = Math.max(...prices)
  // Narrow it is widened around its middle, so a flat line sits in the middle, not on an edge.
  const span = Math.max(high - low, MIN_SPAN)
  const middle = (low + high) / 2
  let from = middle - span / 2 - span * 0.1
  let to = middle + span / 2 + span * 0.1
  from = Math.max(0, from)
  to = Math.min(1, to)
  if (to - from < MIN_SPAN) {
    // Pushed against an end of the scale: widen towards the other side.
    if (from === 0) {
      to = MIN_SPAN
    } else {
      from = 1 - MIN_SPAN
    }
  }
  const step =
    STEPS.find(
      (candidate) => Math.ceil(to / candidate) - Math.floor(from / candidate) <= MAX_INTERVALS
    ) ?? 0.25
  const start = Math.max(0, Math.floor(from / step) * step)
  const end = Math.min(1, Math.ceil(to / step) * step)
  const count = Math.round((end - start) / step)
  return {
    from: round(start),
    to: round(end),
    ticks: Array.from({ length: count + 1 }, (_, index) => round(start + index * step))
  }
}

export interface ChartGeometry {
  /** Where the line is drawn, inside the frame. */
  plot: { x: number; y: number; width: number; height: number }
  from: number
  to: number
  x: (t: number) => number
  y: (p: number) => number
  /** The line through every point, or an empty string when there is less than a line to draw. */
  line: string
  /** The same line, closed along the bottom of the plot. */
  area: string
  first: { x: number; y: number } | null
  last: { x: number; y: number } | null
  ticks: { p: number; y: number }[]
}

/** Where every point of one outcome goes in its chart, over a time span shared by the market's charts. */
export function chartGeometry(
  points: readonly PricePoint[],
  time: { start: number; end: number },
  domain: Domain,
  frame: { width: number; height: number } = FRAME
): ChartGeometry {
  const plot = {
    x: PAD.left,
    y: PAD.top,
    width: frame.width - PAD.left - PAD.right,
    height: frame.height - PAD.top - PAD.bottom
  }
  // A span that is a single moment has no direction: its points sit in the middle.
  const single = time.end === time.start
  const x = (t: number) =>
    plot.x + (single ? 0.5 : (t - time.start) / (time.end - time.start)) * plot.width
  const y = (p: number) =>
    plot.y + plot.height * (1 - (p - domain.from) / (domain.to - domain.from))
  const placed = points.map((point) => ({ x: x(point.t), y: y(point.p) }))
  const path = placed
    .map((point, index) => `${index === 0 ? 'M' : 'L'}${point.x},${point.y}`)
    .join('')
  const bottom = plot.y + plot.height
  const first = placed[0] ?? null
  const last = placed[placed.length - 1] ?? null
  // One point is a place, not a line.
  const drawable = placed.length > 1
  return {
    plot,
    from: domain.from,
    to: domain.to,
    x,
    y,
    line: drawable ? path : '',
    area: drawable
      ? // From the bottom, up to the first point, along every point, and back down.
        `M${first!.x},${bottom}` +
        placed.map((point) => `L${point.x},${point.y}`).join('') +
        `L${last!.x},${bottom}Z`
      : '',
    first,
    last,
    ticks: domain.ticks.map((p) => ({ p, y: y(p) }))
  }
}

/** The point closest in time to a moment, or null when there is none. */
export function nearestIndex(points: readonly PricePoint[], t: number): number | null {
  if (points.length === 0) {
    return null
  }
  let low = 0
  let high = points.length - 1
  while (low < high) {
    const middle = Math.floor((low + high) / 2)
    if (points[middle]!.t < t) {
      low = middle + 1
    } else {
      high = middle
    }
  }
  // `low` is the first point at or after the moment; the one before it may be nearer.
  if (low > 0 && t - points[low - 1]!.t <= points[low]!.t - t) {
    return low - 1
  }
  return low
}

/** Every moment at which any outcome has a price, once each, in order: the steps a keyboard takes. */
export function timeline(series: readonly (readonly PricePoint[])[]): number[] {
  return [...new Set(series.flatMap((points) => points.map((point) => point.t)))].sort(
    (a, b) => a - b
  )
}

/** What a reader wants to know at a glance about a range of prices. */
export function summarize(points: readonly PricePoint[]): {
  first: number
  last: number
  high: number
  low: number
} | null {
  if (points.length === 0) {
    return null
  }
  const prices = points.map((point) => point.p)
  return {
    first: prices[0]!,
    last: prices[prices.length - 1]!,
    high: Math.max(...prices),
    low: Math.min(...prices)
  }
}
