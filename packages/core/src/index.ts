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

const core = createCore({
  cwd: workspaceDir,
  settingsFile: join(dataDir, 'settings.json'),
  journalFile: join(dataDir, 'sessions.db'),
  linksFile: join(dataDir, 'links.json'),
  // Set by the desktop app for its unpackaged smoke run only.
  scriptedAgent: process.env.WHALE_SCRIPTED_AGENT === '1',
  scriptedApprovals: scriptedSteps(),
  detectCli: (chosenPath) =>
    createCliDetector({ env: () => process.env, shellPath, override: () => chosenPath })()
})
core.attach(port)
log.info('core', 'started', { pid: process.pid, node: process.version, dataDir })

void core.detectCli()

/** Requested tool calls the scripted stand-in waits for approval on, from WHALE_SCRIPTED_APPROVALS. */
function scriptedSteps(): { toolName: string; input: Record<string, unknown> }[] {
  const raw = process.env.WHALE_SCRIPTED_APPROVALS
  if (!raw) {
    return []
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      return []
    }
    return parsed.flatMap((item) => {
      const step = item as { toolName?: unknown; input?: unknown }
      return typeof step.toolName === 'string' &&
        typeof step.input === 'object' &&
        step.input !== null
        ? [{ toolName: step.toolName, input: step.input as Record<string, unknown> }]
        : []
    })
  } catch {
    log.warn('core', 'ignoring WHALE_SCRIPTED_APPROVALS that is not JSON')
    return []
  }
}
