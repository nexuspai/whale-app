import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type { IpcResult, RpcMethodName, RpcParams, RpcResult, SessionEvent } from '@whale/contracts'

export interface WhaleBridge {
  /** Calls one core method through the main process. */
  rpc<M extends RpcMethodName>(method: M, params: RpcParams<M>): Promise<IpcResult<RpcResult<M>>>
  /** Subscribes to core events. Returns a function that unsubscribes. */
  onEvent(listener: (name: SessionEvent['type'], event: SessionEvent) => void): () => void
  /** Asks for the core state right now, for the moment the window first loads. */
  coreState(): Promise<'starting' | 'ready' | 'stopped'>
  onCoreState(listener: (state: 'starting' | 'ready' | 'stopped') => void): () => void
  /** Opens a link Whale issued earlier. Takes the link id, never a URL. */
  openLink(linkId: string): Promise<IpcResult<{ opened: boolean }>>
}

const bridge: WhaleBridge = {
  rpc: (method, params) =>
    ipcRenderer.invoke('whale:rpc', { method, params }) as Promise<
      IpcResult<RpcResult<typeof method>>
    >,
  onEvent(listener) {
    const handler = (_event: IpcRendererEvent, name: SessionEvent['type'], payload: SessionEvent) =>
      listener(name, payload)
    ipcRenderer.on('whale:event', handler)
    return () => ipcRenderer.removeListener('whale:event', handler)
  },
  coreState: () =>
    ipcRenderer.invoke('whale:coreState') as Promise<'starting' | 'ready' | 'stopped'>,
  onCoreState(listener) {
    const handler = (_event: IpcRendererEvent, state: 'starting' | 'ready' | 'stopped') =>
      listener(state)
    ipcRenderer.on('whale:core', handler)
    return () => ipcRenderer.removeListener('whale:core', handler)
  },
  openLink: (linkId) =>
    ipcRenderer.invoke('whale:openLink', { linkId }) as Promise<IpcResult<{ opened: boolean }>>
}

contextBridge.exposeInMainWorld('whale', bridge)
