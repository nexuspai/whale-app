import { describe, expect, it } from 'vitest'
import { createLoginShellPathReader, type ShellEnvPorts } from './env'

function ports(
  stdout: string,
  overrides: Partial<ShellEnvPorts> = {}
): ShellEnvPorts & { calls: unknown[][] } {
  const calls: unknown[][] = []
  return {
    calls,
    env: () => ({ SHELL: '/bin/zsh' }),
    platform: () => 'darwin',
    run: async (...args: [string, string[], number]) => {
      calls.push(args)
      return stdout
    },
    ...overrides
  }
}

describe('createLoginShellPathReader', () => {
  it('takes only what follows the marker, ignoring anything the profile prints', async () => {
    const reader = createLoginShellPathReader(
      ports(`welcome!\n${'banner text'}\n__WHALE_PATH__/a:/b\ntrailing`)
    )
    expect(await reader()).toEqual(['/a', '/b'])
  })

  it('reads the login shell once and caches the result', async () => {
    const p = ports('__WHALE_PATH__/only')
    const reader = createLoginShellPathReader(p)
    await reader()
    await reader()
    expect(p.calls).toEqual([
      ['/bin/zsh', ['-ilc', `/bin/sh -c 'printf "__WHALE_PATH__%s\\n" "$PATH"'`], 8_000]
    ])
  })

  it('gives up quietly when there is no marker or the shell fails', async () => {
    expect(await createLoginShellPathReader(ports('no marker here'))()).toEqual([])
    const failing = ports('', {
      run: async () => {
        throw new Error('timed out')
      }
    })
    expect(await createLoginShellPathReader(failing)()).toEqual([])
  })

  it('does nothing on an unsupported platform or without a login shell', async () => {
    expect(await createLoginShellPathReader(ports('x', { platform: () => 'win32' }))()).toEqual([])
    expect(
      await createLoginShellPathReader(ports('x', { env: () => ({ SHELL: 'zsh' }) }))()
    ).toEqual([])
    const never = ports('__WHALE_PATH__/x')
    expect(await createLoginShellPathReader(never)()).toEqual(['/x'])
  })
})
