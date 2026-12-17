import { ipcMain, type IpcMainInvokeEvent, type WebContents } from 'electron'
import type { IpcResult } from '@whale/contracts'
import {
  createOpenLinkHandler,
  createRpcHandler,
  ipcFailure,
  type CoreRequester
} from './ipc-handlers'

export type TrustedSender = (event: {
  sender: WebContents
  senderFrame: { isDestroyed(): boolean } | null
}) => boolean

/**
 * The renderer's three IPC channels: RPC, "open this link by id", and the current core state.
 * Each call is checked for a trusted sender before the handler sees it.
 */
export function registerIpc(deps: {
  core: CoreRequester
  isTrustedSender: TrustedSender
  openExternal: (url: string) => Promise<void>
  resolveLink: (linkId: string) => Promise<unknown>
  coreState: () => 'starting' | 'ready' | 'stopped'
}): void {
  const rpc = createRpcHandler(deps.core)
  const openLink = createOpenLinkHandler(deps)

  ipcMain.handle('whale:rpc', (event, raw): Promise<IpcResult> =>
    deps.isTrustedSender(event)
      ? rpc(raw)
      : Promise.resolve(ipcFailure('forbidden', 'untrusted sender'))
  )

  ipcMain.handle('whale:openLink', (event, raw): Promise<IpcResult> =>
    deps.isTrustedSender(event)
      ? openLink(raw)
      : Promise.resolve(ipcFailure('forbidden', 'untrusted sender'))
  )

  // The window asks for the state on mount, so it never depends on catching an earlier push.
  ipcMain.handle('whale:coreState', (event) =>
    deps.isTrustedSender(event) ? deps.coreState() : ipcFailure('forbidden', 'untrusted sender')
  )
}

export type { IpcMainInvokeEvent }
