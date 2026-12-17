import { delimiter } from 'node:path'
import { log } from './log'

const MARKER = '__WHALE_PATH__'
const SHELL_TIMEOUT_MS = 8_000
// Printed through /bin/sh: in fish, "$PATH" expands to one word per directory, which would
// leave only the last one. Single quotes keep both the login shell and fish from expanding it.
const PRINT_PATH = `/bin/sh -c 'printf "${MARKER}%s\\n" "$PATH"'`

export interface ShellEnvPorts {
  env: () => NodeJS.ProcessEnv
  platform: () => string
  run(file: string, args: string[], timeoutMs: number): Promise<string>
}

/**
 * When the app is launched from Finder its PATH is the bare system default, which usually
 * does not include the user's CLI tools. Reads PATH from the login shell, once, with a hard
 * timeout; on any problem Whale just carries on with what it has.
 */
export function createLoginShellPathReader(ports: ShellEnvPorts): () => Promise<string[]> {
  let cached: Promise<string[]> | null = null
  return () => {
    cached ??= read().catch(() => [])
    return cached
  }

  async function read(): Promise<string[]> {
    if (ports.platform() !== 'darwin' && ports.platform() !== 'linux') {
      return []
    }
    const shell = ports.env().SHELL
    if (!shell || !shell.startsWith('/')) {
      return []
    }
    try {
      const stdout = await ports.run(shell, ['-ilc', PRINT_PATH], SHELL_TIMEOUT_MS)
      const start = stdout.lastIndexOf(MARKER)
      if (start === -1) {
        return []
      }
      return stdout
        .slice(start + MARKER.length)
        .split('\n')[0]!
        .split(delimiter)
        .filter(Boolean)
    } catch (error) {
      log.warn('env', 'could not read PATH from the login shell', { error: String(error) })
      return []
    }
  }
}
