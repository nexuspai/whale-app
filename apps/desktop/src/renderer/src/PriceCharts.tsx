import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { PriceHistory, PricePoint, PriceRange } from '@whale/contracts'
import { cents, moment, shortDay } from './format'
import { FRAME, chartGeometry, nearestIndex, priceDomain, summarize, timeline } from './priceChart'

const RANGES: readonly PriceRange[] = ['1d', '1w', '1m', 'all']

/**
 * The prices of a market over a range, one small chart per outcome on a shared time axis.
 *
 * A chart shows what matters without being touched: the latest price at the end of the line,
 * and the high and the low of the range beside it. Pointer or arrow keys move a crosshair
 * along the time axis and every outcome is read at that moment, in one line above the charts.
 */
export function PriceCharts({
  history,
  loading,
  failed,
  range,
  onRange,
  onRetry
}: {
  history: PriceHistory | null
  /** A new range is being read; what was drawn stays, faded, until it arrives. */
  loading: boolean
  failed: boolean
  range: PriceRange
  onRange: (range: PriceRange) => void
  onRetry: () => void
}) {
  const { t: translate } = useTranslation()
  const [at, setAt] = useState<number | null>(null)
  const series = history?.outcomes ?? []
  const steps = useMemo(
    () => timeline((history?.outcomes ?? []).map((one) => one.points)),
    [history]
  )
  const times = useMemo(() => {
    const first = steps[0]
    const last = steps[steps.length - 1]
    return first === undefined ? { start: 0, end: 1 } : { start: first, end: last ?? first }
  }, [steps])
  // Nothing hovered: the charts are read at the latest moment there is a price for.
  const shownAt = at ?? times.end
  const empty = history !== null && series.every((one) => one.points.length === 0)

  const step = (direction: 1 | -1) => {
    const from = at ?? times.end
    const next =
      direction > 0
        ? steps.find((time) => time > from)
        : [...steps].reverse().find((time) => time < from)
    setAt(next ?? from)
  }

  return (
    <div className="price-charts">
      <div className="chart-controls">
        <div className="switch" role="group" aria-label={translate('markets.range.label')}>
          {RANGES.map((one) => (
            <button
              key={one}
              type="button"
              aria-pressed={one === range}
              onClick={() => onRange(one)}
            >
              {translate(`markets.range.${one}`)}
            </button>
          ))}
        </div>
        {!empty && history && series.some((one) => one.points.length > 0) && (
          <p className="chart-readout" role="status">
            <time dateTime={new Date(shownAt).toISOString()}>{moment(shownAt)}</time>
            {series.map((one) => {
              const index = nearestIndex(one.points, shownAt)
              return index === null ? null : (
                <span key={one.name} className="chart-value">
                  <span className="chart-name">{one.name}</span> {cents(one.points[index]!.p)}
                </span>
              )
            })}
          </p>
        )}
      </div>

      {history === null && loading && (
        <p className="market-state" role="status">
          {translate('markets.history.loading')}
        </p>
      )}
      {history === null && failed && (
        <p className="market-state" role="alert">
          {translate('markets.history.failed')}{' '}
          <button type="button" className="quiet" onClick={onRetry}>
            {translate('markets.retry')}
          </button>
        </p>
      )}
      {empty && !loading && <p className="market-state">{translate('markets.history.empty')}</p>}
      {failed && history !== null && (
        <p className="market-state" role="alert">
          {translate('markets.history.failed')}{' '}
          <button type="button" className="quiet" onClick={onRetry}>
            {translate('markets.retry')}
          </button>
        </p>
      )}

      {series.length > 0 && !empty && (
        <div
          className="charts"
          data-loading={loading}
          aria-busy={loading}
          tabIndex={steps.length > 0 ? 0 : undefined}
          role="group"
          aria-label={translate('markets.range.label')}
          onKeyDown={(event) => {
            if (event.key === 'ArrowLeft') {
              event.preventDefault()
              step(-1)
            } else if (event.key === 'ArrowRight') {
              event.preventDefault()
              step(1)
            } else if (event.key === 'Home' && steps.length > 0) {
              event.preventDefault()
              setAt(steps[0]!)
            } else if (event.key === 'End' && steps.length > 0) {
              event.preventDefault()
              setAt(steps[steps.length - 1]!)
            } else if (event.key === 'Escape') {
              setAt(null)
            }
          }}
          onBlur={() => setAt(null)}
        >
          {series.map((one) => (
            <Chart
              key={one.name}
              name={one.name}
              points={one.points}
              times={times}
              at={at}
              onHover={setAt}
            />
          ))}
        </div>
      )}
    </div>
  )
}

function Chart({
  name,
  points,
  times,
  at,
  onHover
}: {
  name: string
  points: PricePoint[]
  times: { start: number; end: number }
  /** The moment the charts are being read at, or null for none. */
  at: number | null
  onHover: (time: number | null) => void
}) {
  const { t: translate } = useTranslation()
  const domain = useMemo(() => priceDomain(points), [points])
  const chart = useMemo(() => chartGeometry(points, times, domain), [points, times, domain])
  const hovered = at === null ? null : nearestIndex(points, at)
  const point = hovered === null ? null : points[hovered]
  const latest = points[points.length - 1]
  const summary = summarize(points)
  return (
    <section className="price-chart">
      <header className="chart-head">
        <h3>{name}</h3>
        {summary && (
          <span>
            {translate('markets.history.high', { price: cents(summary.high) })} ·{' '}
            {translate('markets.history.low', { price: cents(summary.low) })}
          </span>
        )}
      </header>
      <svg
        className="chart"
        viewBox={`0 0 ${FRAME.width} ${FRAME.height}`}
        role="img"
        aria-label={translate('markets.history.chart', {
          name,
          from: shortDay(times.start),
          to: shortDay(times.end)
        })}
        onPointerMove={(event) => {
          const box = event.currentTarget.getBoundingClientRect()
          const unit = ((event.clientX - box.left) / box.width) * FRAME.width
          const time =
            times.start + ((unit - chart.plot.x) / chart.plot.width) * (times.end - times.start)
          onHover(Math.min(times.end, Math.max(times.start, time)))
        }}
        onPointerLeave={() => onHover(null)}
      >
        {chart.ticks.map((tick) => (
          <g key={tick.p}>
            <line
              className="grid"
              x1={chart.plot.x}
              x2={chart.plot.x + chart.plot.width}
              y1={tick.y}
              y2={tick.y}
            />
            <text className="tick" x={chart.plot.x - 6} y={tick.y + 3} textAnchor="end">
              {cents(tick.p)}
            </text>
          </g>
        ))}
        {chart.area !== '' && <path className="area" d={chart.area} />}
        {chart.line !== '' && <path className="line" d={chart.line} />}
        {point && (
          <g>
            <line
              className="crosshair"
              x1={chart.x(point.t)}
              x2={chart.x(point.t)}
              y1={chart.plot.y}
              y2={chart.plot.y + chart.plot.height}
            />
            <circle className="dot" cx={chart.x(point.t)} cy={chart.y(point.p)} r={4} />
          </g>
        )}
        {chart.last && latest && (
          <>
            <circle className="end" cx={chart.last.x} cy={chart.last.y} r={4} />
            <text className="value" x={chart.plot.x + chart.plot.width + 7} y={chart.last.y + 3.5}>
              {cents(latest.p)}
            </text>
          </>
        )}
        <text className="tick" x={chart.plot.x} y={FRAME.height - 4}>
          {shortDay(times.start)}
        </text>
        <text
          className="tick"
          x={chart.plot.x + chart.plot.width}
          y={FRAME.height - 4}
          textAnchor="end"
        >
          {shortDay(times.end)}
        </text>
      </svg>
    </section>
  )
}
