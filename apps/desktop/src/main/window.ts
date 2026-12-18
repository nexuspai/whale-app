import { BrowserWindow, nativeTheme, shell } from 'electron'
import { isPolymarketEventUrl } from '@whale/contracts'
import { resolve } from 'node:path'

/** Production CSP. The renderer only talks to the preload bridge; it loads nothing from the network. */
const CSP_PRODUCTION = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-src 'none'"
].join('; ')

/** Development adds what Vite's dev server needs: the HMR websocket and injected inline styles. */
const CSP_DEVELOPMENT = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self' ws://localhost:* ws://127.0.0.1:*",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-src 'none'"
].join('; ')

export function contentSecurityPolicy(development: boolean): string {
  return development ? CSP_DEVELOPMENT : CSP_PRODUCTION
}

/**
 * The one application window. It is sandboxed, has no Node integration, cannot open new
 * windows, cannot navigate away, and shows nothing until the renderer is ready.
 */
export function createMainWindow(deps: {
  preload: string
  rendererUrl: string | null
  indexHtml: string
}): BrowserWindow {
  const window = new BrowserWindow({
    width: 1040,
    height: 760,
    minWidth: 720,
    minHeight: 480,
    show: false,
    autoHideMenuBar: true,
    title: 'Whale',
    // The page paints the window; this only avoids a flash of the wrong colour before it does.
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#091119' : '#f9f6f1',
    webPreferences: {
      preload: deps.preload,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      spellcheck: false
    }
  })

  // The renderer never opens windows or navigates; links leave the app only through `openLink`.
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event) => event.preventDefault())
  window.webContents.on('will-attach-webview', (event) => event.preventDefault())

  if (deps.rendererUrl) {
    void window.loadURL(deps.rendererUrl)
  } else {
    void window.loadFile(deps.indexHtml)
  }
  return window
}

/** The only place in the code base that opens a URL in the user's browser. */
export function openInBrowser(url: string): Promise<void> {
  // Last line of defence: nothing reaches the browser unless it is a Whale-built Polymarket link.
  if (!isPolymarketEventUrl(url)) {
    return Promise.reject(new Error('refused to open a URL that is not a Whale Polymarket link'))
  }
  return shell.openExternal(url)
}

export function preloadPath(): string {
  return resolve(__dirname, '../preload/index.js')
}

export function rendererIndexPath(): string {
  return resolve(__dirname, '../renderer/index.html')
}
