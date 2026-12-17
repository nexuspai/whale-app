// Bundles the core runtime into one CommonJS file that the main process starts as a
// utility process. It is built separately because electron-vite only builds the main and
// preload entries. Node built-ins and the agent SDK stay external.
import { resolve } from 'node:path'
import { build } from 'vite'

await build({
  configFile: false,
  logLevel: 'warn',
  build: {
    outDir: 'out/core',
    emptyOutDir: true,
    target: 'node24',
    lib: {
      entry: resolve(import.meta.dirname, '../../../packages/core/src/index.ts'),
      formats: ['cjs'],
      fileName: () => 'index.js'
    },
    rollupOptions: {
      external: [/^node:/, '@anthropic-ai/claude-agent-sdk', 'electron']
    }
  }
})
