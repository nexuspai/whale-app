import { MarketDataError } from '../types'

export const GAMMA_API = 'https://gamma-api.polymarket.com'
export const CLOB_API = 'https://clob.polymarket.com'
/** Where Polymarket keeps price history. The CLOB's own prices-history endpoint was retired. */
export const DATA_API = 'https://data-api.polymarket.com'

export type FetchLike = typeof fetch

const DEFAULT_TIMEOUT_MS = 8_000
const DEFAULT_MAX_BYTES = 4 * 1024 * 1024

interface GetJsonOptions {
  fetch: FetchLike
  timeoutMs?: number
  maxBytes?: number
}

/** GET a JSON document with a hard timeout and a hard size cap. */
export async function getJson(url: string, options: GetJsonOptions): Promise<unknown> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES
  let response: Response
  try {
    response = await options.fetch(url, {
      method: 'GET',
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'error'
    })
  } catch (error) {
    throw new MarketDataError(
      `could not reach Polymarket (${error instanceof Error ? error.name : 'network error'})`
    )
  }
  if (!response.ok) {
    throw new MarketDataError(`Polymarket responded with ${response.status}`)
  }
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new MarketDataError('Polymarket response is too large')
  }
  let text: string
  try {
    text = await response.text()
  } catch {
    throw new MarketDataError('the connection to Polymarket dropped')
  }
  if (text.length > maxBytes) {
    throw new MarketDataError('Polymarket response is too large')
  }
  try {
    return JSON.parse(text)
  } catch {
    throw new MarketDataError('Polymarket returned something that is not JSON')
  }
}
