import {
  sessionEventSchema,
  type IpcResult,
  type RpcErrorCode,
  type RpcMethodName,
  type RpcParams,
  type RpcResult,
  type SessionEvent
} from '@whale/contracts'

export class WhaleError extends Error {
  constructor(
    readonly code: RpcErrorCode | 'bridge',
    message: string
  ) {
    super(message)
    this.name = 'WhaleError'
  }
}

function unwrap<T>(result: IpcResult): T {
  if (result.ok) {
    return result.result as T
  }
  throw new WhaleError(result.error.code, result.error.message)
}

export function bridge() {
  if (!window.whale) {
    throw new WhaleError('bridge', 'Whale bridge is unavailable')
  }
  return window.whale
}

export const api = {
  async call<M extends RpcMethodName>(method: M, params: RpcParams<M>): Promise<RpcResult<M>> {
    return unwrap<RpcResult<M>>(await bridge().rpc(method, params))
  },

  async openLink(linkId: string): Promise<void> {
    unwrap(await bridge().openLink(linkId))
  },

  /** Delivers only events that match the contract. */
  onEvent(listener: (event: SessionEvent) => void): () => void {
    return bridge().onEvent((_name, payload) => {
      const parsed = sessionEventSchema.safeParse(payload)
      if (parsed.success) {
        listener(parsed.data)
      }
    })
  },

  coreState(): Promise<'starting' | 'ready' | 'stopped'> {
    return bridge().coreState()
  },

  onCoreState(listener: (state: 'starting' | 'ready' | 'stopped') => void): () => void {
    return bridge().onCoreState(listener)
  }
}
