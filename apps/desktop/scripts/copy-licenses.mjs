// Copies the licence texts of everything bundled into the app into out/licenses, so they
// travel with a packaged build. The fonts are compiled into the renderer by Vite; without
// this their licence would not be in the app at all.
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const destination = join(root, 'out', 'licenses')
mkdirSync(destination, { recursive: true })

const packages = [
  ['@fontsource-variable/newsreader', 'LICENSE', 'Newsreader-OFL.txt'],
  ['@fontsource/ibm-plex-sans', 'LICENSE', 'IBM-Plex-Sans-OFL.txt'],
  ['@fontsource/ibm-plex-mono', 'LICENSE', 'IBM-Plex-Mono-OFL.txt'],
  ['@anthropic-ai/claude-agent-sdk', 'LICENSE.md', 'claude-agent-sdk-LICENSE.txt']
]

for (const [name, file, target] of packages) {
  const source = join(root, 'node_modules', name, file)
  try {
    // A licence file may be a full text or a short notice that points to the terms, as the
    // agent SDK's is. Either way it is what applies, so it travels with the app as it is.
    const text = readFileSync(source, 'utf8')
    if (text.trim().length < 40) {
      throw new Error('is too short to be a licence')
    }
    copyFileSync(source, join(destination, target))
  } catch (error) {
    console.error(`[whale] could not copy the licence of ${name}: ${error.message}`)
    process.exitCode = 1
  }
}
