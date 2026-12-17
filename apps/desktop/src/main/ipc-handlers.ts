import {
  ipcRpcRequestSchema,
  isPolymarketEventUrl,
  isUiRpcMethod,
  marketLinkSchema,
  openLinkRequestSchema,
  resolveLinkTarget,
  type IpcResult,
  type RpcErrorCode,
  type RpcMethodName,
  type RpcParams
} from '@whale/contracts'

/** The narrow surface the handlers need from core. */
export interface CoreRequester {
  request<M extends RpcMethodName>(
    method: M,
    params: RpcParams<M>,
    scope: 'ui' | 'main'
  ): Promise<unknown>
}

type IpcFailureCode = Extract<RpcErrorCode, 'invalid_request' | 'forbidden' | 'unavailable'>

const MAX_REQUEST_BYTES = 64 * 1024

export function ipcFailure(code: IpcFailureCode, message: string): IpcResult {
  return { ok: false, error: { code, message } }
}

/** Core's own refusals keep their message; anything unexpected is hidden from the renderer. */
function describe(error: unknown): string {
  const code = (error as { code?: unknown })?.code
  if (typeof code === 'string' && code !== 'internal') {
    return error instanceof Error ? error.message : String(error)
  }
  return 'Whale hit an internal error. Please try again.'
}

/**
 * The renderer's RPC channel. Only methods on the UI list get through, and they are stamped
 * `ui` here: the renderer cannot choose a scope, and can never ask for a link URL.
 */
export function createRpcHandler(core: CoreRequester) {
  return async (raw: unknown): Promise<IpcResult> => {
    if (typeof raw !== 'object' || raw === null || JSON.stringify(raw).length > MAX_REQUEST_BYTES) {
      return ipcFailure('invalid_request', 'malformed request')
    }
    // Strict: a window that tries to add a scope, or any other key, is refused outright.
    const request = ipcRpcRequestSchema.safeParse(raw)
    if (!request.success) {
      return ipcFailure('invalid_request', 'malformed request')
    }
    const { method, params } = request.data
    if (!isUiRpcMethod(method)) {
      return ipcFailure('forbidden', 'method is not available to the window')
    }
    try {
      return {
        ok: true,
        result: await core.request(method, params as RpcParams<typeof method>, 'ui')
      }
    } catch (error) {
      return ipcFailure('unavailable', describe(error))
    }
  }
}

/**
 * "Open this link in the browser". Takes an id, asks core for the link, rebuilds the URL
 * from the slug, checks it twice, and only then calls the one function that opens a browser.
 */
export function createOpenLinkHandler(deps: {
  resolveLink: (linkId: string) => Promise<unknown>
  openExternal: (url: string) => Promise<void>
}) {
  return async (raw: unknown): Promise<IpcResult> => {
    const request = openLinkRequestSchema.safeParse(raw)
    if (!request.success) {
      return ipcFailure('invalid_request', 'malformed request')
    }
    try {
      const parsed = marketLinkSchema.safeParse(await deps.resolveLink(request.data.linkId))
      const url = parsed.success ? resolveLinkTarget(parsed.data) : null
      if (!url || !isPolymarketEventUrl(url)) {
        return ipcFailure('forbidden', 'Whale only opens its own Polymarket event links')
      }
      await deps.openExternal(url)
      return { ok: true, result: { opened: true } }
    } catch (error) {
      return ipcFailure('unavailable', describe(error))
    }
  }
}
