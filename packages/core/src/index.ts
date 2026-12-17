import { execFile } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { createCliDetector } from './agent/detect'
import { createLoginShellPathReader } from './env'
import { log } from './log'
import { createCore, type Port } from './runtime'

// Entry point of the core process. The desktop app starts it as a utility process and talks
// to it over the channel that utilityProcess provides; nothing here imports Electron.

const execFileAsync = promisify(execFile)

function parentPort(): Port | null {
  const candidate = (process as unknown as { parentPort?: Partial<Port> }).parentPort
  return candidate && typeof candidate.postMessage === 'function' ? (candidate as Port) : null
}

const port = parentPort()
const dataDir = process.env.WHALE_DATA_DIR
if (!port || !dataDir) {
  process.stderr.write('whale-core must be started by the Whale desktop app\n')
  process.exit(2)
}

const workspaceDir = join(dataDir, 'workspace')
mkdirSync(workspaceDir, { recursive: true })

process.on('unhandledRejection', (reason) => {
  log.error('core', 'unhandled rejection', { error: String(reason) })
})

const shellPath = createLoginShellPathReader({
  env: () => process.env,
  platform: () => process.platform,
  run: async (file, args, timeoutMs) =>
    (await execFileAsync(file, args, { timeout: timeoutMs })).stdout
})
const detect = createCliDetector({ env: () => process.env, shellPath })

const core = createCore({
  cwd: workspaceDir,
  settingsFile: join(dataDir, 'settings.json'),
  journalFile: join(dataDir, 'sessions.db')
})
core.attach(port)
log.info('core', 'started', { pid: process.pid, node: process.version, dataDir })

detect()
  .then((cli) => core.setCli(cli))
  .catch((error: unknown) => {
    log.error('core', 'Claude Code detection failed', { error: String(error) })
    core.setCli({ path: null, version: null })
  })
