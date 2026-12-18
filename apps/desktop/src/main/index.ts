import { app, BrowserWindow, powerSaveBlocker, session } from 'electron'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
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
import { RestartPolicy } from './restart-policy'
import { runSmoke } from './smoke'

const SMOKE = process.argv.includes('--smoke')
// The scripted agent and the recording opener exist only for smoke runs of an unpackaged build.
const SCRIPTED_SMOKE = SMOKE && !app.isPackaged && process.env['WHALE_SMOKE_SCRIPTED'] === '1'
/** URLs the scripted smoke run would have opened. Nothing is opened in that mode. */
export const smokeOpened: string[] = []

if (SMOKE) {
  // Keep smoke runs away from the user's own data: a fresh profile every time.
  app.setPath('userData', mkdtempSync(join(tmpdir(), 'whale-smoke-')))
  // The smoke window is never shown, so AppKit would treat the app as idle and terminate it
  // after a few seconds while the run waits for something. Keep it alive for the run.
  powerSaveBlocker.start('prevent-app-suspension')
}
// Five quick crashes in a row and Whale stops trying; a core that stays up a minute resets that.
const restartPolicy = new RestartPolicy({ maxRestarts: 5, delayMs: 1_000, healthyAfterMs: 60_000 })

if (!app.requestSingleInstanceLock()) {
  app.quit()
}

interface Runtime {
  core: CoreClient
}

let runtimePromise: Promise<Runtime> | null = null
let mainWindow: BrowserWindow | null = null
let coreState: CoreState = 'starting'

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
  if (state === 'ready') {
    restartPolicy.ready()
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
  const delay = runtimePromise === null ? null : restartPolicy.exited()
  if (delay === null) {
    return
  }
  setTimeout(() => {
    void runtimePromise?.then((runtime) => {
      if (!runtime.core.running) {
        launchCore(runtime.core)
      }
    })
  }, delay)
}

function coreEnv(proxyEnv: Record<string, string>): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env, ...proxyEnv }
  delete env['WHALE_SCRIPTED_AGENT']
  if (SCRIPTED_SMOKE) {
    env['WHALE_SCRIPTED_AGENT'] = '1'
    // Two calls the real window has to approve in order; the first is denied, the second allowed.
    env['WHALE_SCRIPTED_APPROVALS'] = JSON.stringify([
      { toolName: 'Bash', input: { command: 'rm -rf ./build', cwd: '/tmp/project' } },
      { toolName: 'WebFetch', input: { url: 'https://example.com/chart', prompt: 'summarise' } }
    ])
  }
  return env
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
    env: coreEnv(proxyEnv),
    onEvent: (name, payload) => broadcast('whale:event', name, payload),
    onState: setCoreState,
    onExit: scheduleRestart
  })

  registerIpc({
    core,
    isTrustedSender,
    openExternal: SCRIPTED_SMOKE
      ? async (url) => {
          smokeOpened.push(url)
        }
      : openInBrowser,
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
        scripted: SCRIPTED_SMOKE ? { opened: smokeOpened } : null,
        report: (report) => process.stdout.write(`${JSON.stringify(report, null, 2)}\n`),
        finish: (code) => app.exit(code)
      })
    }
  })
  .catch((error: unknown) => {
    console.error('[whale] failed to start', describe(error))
    app.exit(1)
  })
