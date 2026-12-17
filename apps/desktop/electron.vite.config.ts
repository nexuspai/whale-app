import { resolve } from 'node:path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import type { Plugin } from 'vite'

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()]
  },
  preload: {
    plugins: [externalizeDepsPlugin()]
  },
  renderer: {
    resolve: {
      alias: { '@renderer': resolve(__dirname, 'src/renderer/src') }
    },
    plugins: [react(), rendererCsp()]
  }
})

const CSP_META = /\s*<meta\s+http-equiv="Content-Security-Policy"[^>]*>/

/**
 * The packaged app loads from file://, where response headers do not apply, so its content
 * security policy lives in the HTML. In development that tag is removed: the dev server
 * needs a websocket and inline styles, and the main process sends the policy as a header.
 */
function rendererCsp(): Plugin {
  return {
    name: 'whale:renderer-csp',
    transformIndexHtml: {
      order: 'pre',
      handler(html, context) {
        return context.server ? html.replace(CSP_META, '') : html
      }
    }
  }
}
