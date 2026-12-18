import { execFile } from 'node:child_process'
import { accessSync, constants, statSync } from 'node:fs'
import { delimiter, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const VERSION_TIMEOUT_MS = 5_000

export interface DetectedCli {
  path: string | null
  /** Version reported by the CLI, or null when it could not be read. */
  version: string | null
}

/**
 * Finds an executable on a PATH value. A command that contains a slash is only accepted as
 * an absolute path, so a relative path can never be resolved against the working directory.
 */
export function commandPath(command: string, pathValue: string | undefined): string | undefined {
  if (command.includes('/')) {
    return isAbsolute(command) && isExecutableFile(command) ? command : undefined
  }
  for (const directory of (pathValue ?? '').split(delimiter)) {
    if (!directory) {
      continue
    }
    const candidate = join(directory, command)
    if (isExecutableFile(candidate)) {
      return candidate
    }
  }
  return undefined
}

function isExecutableFile(path: string): boolean {
  try {
    if (!statSync(path).isFile()) {
      return false
    }
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

export async function readCliVersion(path: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync(path, ['--version'], { timeout: VERSION_TIMEOUT_MS })
    return /\d+\.\d+\.\d+/.exec(stdout)?.[0] ?? null
  } catch {
    return null
  }
}

/** Locates the user's own Claude Code. Whale never bundles or downloads a CLI. */
export function createCliDetector(deps: {
  env: () => NodeJS.ProcessEnv
  shellPath: () => Promise<string[]>
  /** A path the user chose in settings. When set, it is the only place Whale looks. */
  override?: () => string | null
}) {
  return async (): Promise<DetectedCli> => {
    const chosen = deps.override?.() ?? null
    if (chosen) {
      const path = commandPath(chosen, undefined)
      return { path: path ?? null, version: path ? await readCliVersion(path) : null }
    }
    const env = deps.env()
    const extra = await deps.shellPath()
    const searchPath = [env.PATH ?? '', ...extra].filter(Boolean).join(delimiter)
    const path = commandPath(env.WHALE_CLAUDE_PATH ?? 'claude', searchPath)
    return { path: path ?? null, version: path ? await readCliVersion(path) : null }
  }
}
