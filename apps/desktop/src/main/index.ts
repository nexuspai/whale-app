import { app, BrowserWindow, session } from 'electron'
import { join } from 'node:path'
import type { SessionEvent } from '@whale/contracts'
import { CoreClient, type CoreState } from './core-client'
import { registerIpc, type TrustedSender } from './ipc'
import { systemProxyEnv } from './system-proxy'
import {
  contentSecurityPolicy,
  createMainWindow,
  openInBrowser,
  preloadPath,
  rendererIndexPath
} from './window'
import { runSmoke } from './smoke'

const SMOKE = process.argv.includes('--smoke')
const MAX_RESTARTS = 5
const RESTART_DELAY_MS = 1_000
// A core that has been up this long clears the crash budget, so five quick crashes in a row
// are needed before Whale stops trying.
const HEALTHY_AFTER_MS = 60_000

if (!app.requestSingleInstanceLock()) {
  app.quit()
}

interface Runtime {
  core: CoreClient
}

let runtimePromise: Promise<Runtime> | null = null
let mainWindow: BrowserWindow | null = null
let coreState: CoreState = 'starting'
let restarts = 0
let healthyTimer: NodeJS.Timeout | null = null

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function broadcast(channel: 'whale:event', name: string, payload: SessionEvent): void
function broadcast(channel: 'whale:core', state: CoreState): void
function broadcast(
  channel: 'whale:event' | 'whale:core',
  second: string | CoreState,
  payload?: SessionEvent
): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      if (channel === 'whale:event') {
        window.webContents.send(channel, second, payload)
      } else {
        window.webContents.send(channel, { state: second })
      }
    }
  }
}

function setCoreState(state: CoreState): void {
  coreState = state
  broadcast('whale:core', state)
  if (healthyTimer) {
    clearTimeout(healthyTimer)
    healthyTimer = null
  }
  if (state === 'ready') {
    healthyTimer = setTimeout(() => {
      restarts = 0
    }, HEALTHY_AFTER_MS)
  }
}

/** Only the main frame of our own window may call IPC. */
const isTrustedSender: TrustedSender = (event) => {
  const { sender, senderFrame } = event
  if (!mainWindow || mainWindow.isDestroyed() || sender !== mainWindow.webContents) {
    return false
  }
  return senderFrame !== null && !senderFrame.isDestroyed() && senderFrame === sender.mainFrame
}

function launchCore(core: CoreClient): void {
  void core.start().catch((error: unknown) => {
    // The client has already reported the state; this only keeps the failure visible.
    console.error('[whale] core did not start', describe(error))
  })
}

function scheduleRestart(): void {
  if (SMOKE || runtimePromise === null || restarts >= MAX_RESTARTS) {
    return
  }
  restarts += 1
  setTimeout(() => {
    void runtimePromise?.then((runtime) => {
      if (!runtime.core.running) {
        launchCore(runtime.core)
      }
    })
  }, RESTART_DELAY_MS)
}

/** Everything that must happen exactly once, however often windows come and go. */
async function createRuntime(): Promise<Runtime> {
  const development = !app.isPackaged
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [contentSecurityPolicy(development)]
      }
    })
  })

  // Whale has no proxy setting: it follows the operating system's network configuration.
  const proxyEnv = await systemProxyEnv((url) => session.defaultSession.resolveProxy(url))
  const core = new CoreClient({
    entry: join(__dirname, '../core/index.js'),
    dataDir: app.getPath('userData'),
    env: { ...process.env, ...proxyEnv },
    onEvent: (name, payload) => broadcast('whale:event', name, payload),
    onState: setCoreState,
    onExit: scheduleRestart
  })

  registerIpc({
    core,
    isTrustedSender,
    openExternal: openInBrowser,
    resolveLink: (linkId) => core.request('market.resolveLink', { linkId }, 'main'),
    coreState: () => coreState
  })

  launchCore(core)
  return { core }
}

function ensureRuntime(): Promise<Runtime> {
  runtimePromise ??= createRuntime().catch((error: unknown) => {
    runtimePromise = null
    throw error
  })
  return runtimePromise
}

/** Creates the window, or returns the one that already exists. Safe to call on every activate. */
function createWindow(): BrowserWindow {
  if (mainWindow && !mainWindow.isDestroyed()) {
    return mainWindow
  }
  // A packaged app never loads a remote page: that URL only exists in development.
  const rendererUrl = app.isPackaged ? null : (process.env['ELECTRON_RENDERER_URL'] ?? null)
  const window = createMainWindow({
    preload: preloadPath(),
    rendererUrl,
    indexHtml: rendererIndexPath()
  })
  mainWindow = window
  window.on('closed', () => {
    mainWindow = null
  })
  window.webContents.on('did-finish-load', () => broadcast('whale:core', coreState))
  window.on('ready-to-show', () => {
    if (!SMOKE) {
      window.show()
    }
  })
  return window
}

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    void ensureRuntime()
      .then(createWindow)
      .catch((error: unknown) =>
        console.error('[whale] could not reopen the window', describe(error))
      )
  }
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

app.on('will-quit', () => {
  session.defaultSession.webRequest.onHeadersReceived(null)
  if (healthyTimer) {
    clearTimeout(healthyTimer)
  }
  void runtimePromise?.then((runtime) => runtime.core.stop())
})

app
  .whenReady()
  .then(async () => {
    const runtime = await ensureRuntime()
    const window = createWindow()
    if (SMOKE) {
      await runtime.core.start()
      await runSmoke({
        core: runtime.core,
        window,
        report: (report) => process.stdout.write(`${JSON.stringify(report, null, 2)}\n`),
        finish: (code) => app.exit(code)
      })
    }
  })
  .catch((error: unknown) => {
    console.error('[whale] failed to start', describe(error))
    app.exit(1)
  })
