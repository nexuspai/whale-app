import { z } from 'zod'
import {
  approvalDecisionSchema,
  claudeStatusSchema,
  linkCardSchema,
  sessionRecordSchema,
  sessionSummarySchema
} from './events'
import { marketLinkSchema } from './link'
import {
  conditionIdSchema,
  marketSummarySchema,
  orderBookSchema,
  positionsSchema,
  priceHistorySchema,
  priceRangeSchema
} from './market'
import { settingsPatchSchema, settingsSchema } from './settings'

/**
 * Who is calling core. `ui` is the renderer, always through the Electron main process.
 * `main` is that main process itself. Only `main` may deal with link URLs: the renderer
 * never receives one, so there is no URL in the renderer for anything to open.
 */
export const RPC_CALLER_SCOPES = ['ui', 'main'] as const
export type RpcCallerScope = (typeof RPC_CALLER_SCOPES)[number]

export const rpcErrorCodeSchema = z.enum([
  'invalid_request',
  'method_not_found',
  'forbidden',
  'invalid_params',
  'not_found',
  'unavailable',
  'internal'
])
export type RpcErrorCode = z.infer<typeof rpcErrorCodeSchema>

export const rpcRequestSchema = z
  .object({ id: z.string().min(1).max(64), method: z.string().min(1).max(64), params: z.unknown() })
  .strict()

export const rpcErrorBodySchema = z
  .object({ code: rpcErrorCodeSchema, message: z.string() })
  .strict()
export type RpcErrorBody = z.infer<typeof rpcErrorBodySchema>

// A plain union rather than a discriminated one: "response" has to cover both outcomes.
export const coreFrameSchema = z.union([
  z
    .object({
      kind: z.literal('request'),
      id: z.string(),
      method: z.string(),
      params: z.unknown(),
      // Stamped by the sender that holds the port. A request without one is refused.
      scope: z.enum(RPC_CALLER_SCOPES).optional()
    })
    .strict(),
  z
    .object({
      kind: z.literal('response'),
      id: z.string(),
      ok: z.literal(true),
      result: z.unknown()
    })
    .strict(),
  z
    .object({
      kind: z.literal('response'),
      id: z.string(),
      ok: z.literal(false),
      error: rpcErrorBodySchema
    })
    .strict(),
  z.object({ kind: z.literal('event'), event: z.string(), payload: z.unknown() }).strict()
])
export type CoreFrame = z.infer<typeof coreFrameSchema>

/** Same shape as the schema below, with the result typed for callers. */
export type IpcResult<T = unknown> = { ok: true; result: T } | { ok: false; error: RpcErrorBody }

/** What the preload script hands back to the renderer for one IPC call. */
export const ipcResultSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), result: z.unknown() }),
  z.object({ ok: z.literal(false), error: rpcErrorBodySchema })
])

/** What the renderer sends over IPC. It has no request id (the main process assigns one) and no scope. */
export const ipcRpcRequestSchema = z
  .object({ method: z.string().min(1).max(64), params: z.unknown() })
  .strict()

/** The renderer asks for a link by id. It never sends a URL. */
export const openLinkRequestSchema = z.object({ linkId: z.string().min(1).max(64) }).strict()

export const appStatusSchema = z
  .object({
    coreVersion: z.string(),
    claude: claudeStatusSchema,
    // A window that starts while a turn is running (or restored a journal) has no live
    // `session.status` to go by, so it asks for this.
    turn: z.enum(['idle', 'running'])
  })
  .strict()

function method<
  const C extends readonly RpcCallerScope[],
  P extends z.ZodType,
  R extends z.ZodType
>(callers: C, params: P, result: R) {
  return { callers, params, result }
}

/**
 * The complete list of what core will do on request. A method that is not here does not
 * exist, and a caller whose scope is not listed is refused.
 */
export const RPC_METHODS = {
  'app.ping': method(['ui', 'main'], z.object({}).strict(), z.object({ pong: z.literal(true) })),
  'app.getStatus': method(['ui', 'main'], z.object({}).strict(), appStatusSchema),
  // Looks for Claude Code again, e.g. after the user installed it.
  'claude.detect': method(['ui'], z.object({}).strict(), claudeStatusSchema),
  'chat.send': method(
    ['ui'],
    z.object({ text: z.string().trim().min(1).max(8000) }).strict(),
    z.object({ sessionId: z.string() }).strict()
  ),
  'chat.interrupt': method(['ui'], z.object({}).strict(), z.object({}).strict()),
  'approval.respond': method(
    ['ui'],
    z.object({ approvalId: z.string().min(1), decision: approvalDecisionSchema }).strict(),
    z.object({}).strict()
  ),
  'market.search': method(
    ['ui'],
    z
      .object({
        query: z.string().trim().min(1).max(200),
        limit: z.number().int().min(1).max(20).default(10)
      })
      .strict(),
    z.object({ markets: z.array(marketSummarySchema) }).strict()
  ),
  'market.orderbook': method(
    ['ui'],
    z.object({ conditionId: conditionIdSchema }).strict(),
    orderBookSchema
  ),
  // Prices over a range, for the chart in the Markets view.
  'market.history': method(
    ['ui'],
    z.object({ conditionId: conditionIdSchema, range: priceRangeSchema.default('1w') }).strict(),
    priceHistorySchema
  ),
  // A card for a market the reader picked in the Markets view. Core issues it exactly as the
  // agent's tool does (the URL is built from the slug Polymarket returned and stays inside
  // core) and returns it without a URL.
  'market.showLink': method(
    ['ui'],
    z.object({ conditionId: conditionIdSchema }).strict(),
    z.object({ link: linkCardSchema }).strict()
  ),
  // What the wallet being watched holds. Reads the address from the settings; the window
  // never passes one, so it cannot look at a wallet the reader did not choose to watch.
  'positions.list': method(['ui'], z.object({}).strict(), positionsSchema),
  // The transcript to restore on start: the current conversation and its journal, in order.
  'session.current': method(['ui'], z.object({}).strict(), sessionRecordSchema),
  // Conversations. Starting or switching one is refused while a turn is running, because the
  // events of a running turn are recorded in whichever conversation is current.
  'session.start': method(['ui'], z.object({}).strict(), sessionRecordSchema),
  'session.list': method(
    ['ui'],
    z.object({}).strict(),
    z.object({ sessions: z.array(sessionSummarySchema) }).strict()
  ),
  'session.open': method(
    ['ui'],
    z.object({ id: z.string().min(1).max(64) }).strict(),
    sessionRecordSchema
  ),
  'settings.get': method(['ui', 'main'], z.object({}).strict(), settingsSchema),
  'settings.update': method(['ui'], settingsPatchSchema, settingsSchema),
  // Main only: these deal with link URLs, which the renderer never sees.
  'market.link': method(
    ['main'],
    z.object({ conditionId: conditionIdSchema }).strict(),
    marketLinkSchema
  ),
  'market.resolveLink': method(
    ['main'],
    z.object({ linkId: z.string().min(1) }).strict(),
    marketLinkSchema
  )
} as const

export type RpcMethodName = keyof typeof RPC_METHODS
/** What a caller sends. May still be unnormalised (defaults not yet applied). */
export type RpcParams<M extends RpcMethodName> = z.input<(typeof RPC_METHODS)[M]['params']>
/** What a handler receives, after validation. */
export type RpcArgs<M extends RpcMethodName> = z.output<(typeof RPC_METHODS)[M]['params']>
export type RpcResult<M extends RpcMethodName> = z.output<(typeof RPC_METHODS)[M]['result']>

export function isRpcMethod(method: string): method is RpcMethodName {
  return Object.hasOwn(RPC_METHODS, method)
}

/** The methods the renderer may call through IPC. Anything else is refused before it reaches core. */
export const UI_RPC_METHODS = [
  'app.ping',
  'app.getStatus',
  'claude.detect',
  'chat.send',
  'chat.interrupt',
  'approval.respond',
  'market.search',
  'market.orderbook',
  'market.history',
  'market.showLink',
  'positions.list',
  'session.current',
  'session.start',
  'session.list',
  'session.open',
  'settings.get',
  'settings.update'
] as const satisfies readonly RpcMethodName[]

export function isUiRpcMethod(method: string): method is (typeof UI_RPC_METHODS)[number] {
  return (UI_RPC_METHODS as readonly string[]).includes(method)
}
