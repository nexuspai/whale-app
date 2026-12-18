/** How far the reader has scrolled, in the terms every scroll container reports. */
export interface ScrollMetrics {
  scrollTop: number
  scrollHeight: number
  clientHeight: number
}

/**
 * Whether new content at the end should pull the view along. A reader who has scrolled up to
 * re-read something must not be yanked back down by every streamed token.
 */
export function isNearBottom(metrics: ScrollMetrics, slack = 48): boolean {
  return metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight <= slack
}
