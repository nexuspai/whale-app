import {
  RPC_METHODS,
  isRpcMethod,
  rpcRequestSchema,
  type RpcCallerScope,
  type CoreFrame,
  type RpcErrorCode,
  type RpcMethodName,
  type RpcArgs,
  type RpcResult
} from '@whale/contracts'
import { log } from '../log'

export interface RpcCaller {
  scope: RpcCallerScope
}

/** A handler-side failure with a code that is safe to show to the caller. */
export class RpcFailure extends Error {
  constructor(
    readonly code: RpcErrorCode,
    message: string
  ) {
    super(message)
    this.name = 'RpcFailure'
  }
}

export type RpcHandlers = {
  [M in RpcMethodName]: (
    args: RpcArgs<M>,
    caller: RpcCaller
  ) => Promise<RpcResult<M>> | RpcResult<M>
}

type AnyHandler = (params: unknown, caller: RpcCaller) => Promise<unknown> | unknown

export interface Dispatcher {
  /** Runs one request. Never throws: every outcome is a response frame. */
  dispatch(caller: RpcCaller | null, raw: unknown): Promise<CoreFrame>
}

const MAX_DETAIL_LENGTH = 500

/**
 * Creates the single entry point for requests. Nothing is allowed unless it is declared:
 * an unstamped caller, an unknown method, a caller outside a method's list, and unexpected
 * params are all refused before any handler runs.
 */
export function createDispatcher(handlers: RpcHandlers): Dispatcher {
  const table = RPC_METHODS
  return {
    async dispatch(caller, raw) {
      let id = ''
      const refuse = (code: RpcErrorCode, message: string): CoreFrame => ({
        kind: 'response',
        id,
        ok: false,
        error: { code, message }
      })

      if (typeof raw === 'object' && raw !== null && 'id' in raw && typeof raw.id === 'string') {
        id = raw.id
      }
      const request = rpcRequestSchema.safeParse(raw)
      if (!request.success) {
        return refuse('invalid_request', 'malformed request')
      }
      id = request.data.id

      if (caller === null) {
        return refuse('forbidden', 'caller has no scope')
      }
      if (!isRpcMethod(request.data.method)) {
        return refuse('method_not_found', `unknown method: ${request.data.method}`)
      }
      const method = request.data.method
      const spec = table[method]
      if (!(spec.callers as readonly RpcCallerScope[]).includes(caller.scope)) {
        return refuse('forbidden', `method ${method} is not available to ${caller.scope}`)
      }
      const params = spec.params.safeParse(request.data.params)
      if (!params.success) {
        const detail = params.error.issues
          .map((issue) => `${issue.path.join('.') || 'params'}: ${issue.message}`)
          .join('; ')
          .slice(0, MAX_DETAIL_LENGTH)
        return refuse('invalid_params', detail)
      }

      try {
        const result = await (handlers[method] as AnyHandler)(params.data, caller)
        return { kind: 'response', id, ok: true, result }
      } catch (error) {
        if (error instanceof RpcFailure) {
          return refuse(error.code, error.message)
        }
        // Internal details stay in the log; the caller only learns that it failed.
        log.error('rpc', 'handler failed', { method, error: describe(error) })
        return refuse('internal', 'internal error')
      }
    }
  }
}

export function describe(error: unknown): string {
  if (error instanceof Error) {
    return `${error.name}: ${error.message}`
  }
  return String(error)
}
