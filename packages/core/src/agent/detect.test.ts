import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { commandPath, createCliDetector } from './detect'

let dirs: string[] = []
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-detect-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('commandPath', () => {
  it('finds an executable on the PATH', () => {
    const dir = temp()
    const file = join(dir, 'claude')
    writeFileSync(file, '#!/bin/sh\n')
    chmodSync(file, 0o755)
    expect(commandPath('claude', `/usr/bin:${dir}`)).toBe(file)
  })

  it('skips files that are not executable and directories', () => {
    const dir = temp()
    writeFileSync(join(dir, 'plain'), '')
    chmodSync(join(dir, 'plain'), 0o644)
    mkdirSync(join(dir, 'folder'))
    expect(commandPath('plain', dir)).toBeUndefined()
    expect(commandPath('folder', dir)).toBeUndefined()
  })

  it('returns the first match in PATH order', () => {
    const a = temp()
    const b = temp()
    for (const dir of [a, b]) {
      writeFileSync(join(dir, 'tool'), '')
      chmodSync(join(dir, 'tool'), 0o755)
    }
    expect(commandPath('tool', `${b}:${a}`)).toBe(join(b, 'tool'))
  })

  it('follows a symlink to the executable', () => {
    const dir = temp()
    const link = join(dir, 'linker')
    symlinkSync('/bin/ls', link)
    expect(commandPath('linker', dir)).toBe(link)
  })

  it('accepts a slash in the command only as an absolute path', () => {
    expect(commandPath('./claude', '/usr/bin')).toBeUndefined()
    expect(commandPath('/bin/ls', undefined)).toBe('/bin/ls')
    expect(commandPath('/no/such/file', undefined)).toBeUndefined()
  })

  it('handles an empty or missing PATH', () => {
    expect(commandPath('ls', '')).toBeUndefined()
    expect(commandPath('ls', undefined)).toBeUndefined()
  })
})

describe('createCliDetector', () => {
  it('reports not found when nothing is on the PATH', async () => {
    const detect = createCliDetector({ env: () => ({}), shellPath: async () => [] })
    expect(await detect()).toEqual({ path: null, version: null })
  })

  it('finds the CLI through the extra path and reads its version', async () => {
    const dir = temp()
    const file = join(dir, 'claude')
    writeFileSync(file, '#!/bin/sh\nprintf "2.1.347 (Claude Code)\\n"\n')
    chmodSync(file, 0o755)
    const detect = createCliDetector({
      env: () => ({ PATH: '/usr/bin' }),
      shellPath: async () => [dir]
    })
    expect(await detect()).toEqual({ path: file, version: '2.1.347' })
  })

  it('lets an absolute path in WHALE_CLAUDE_PATH win', async () => {
    const env = { PATH: '', WHALE_CLAUDE_PATH: '/bin/ls' }
    const detect = createCliDetector({ env: () => env, shellPath: async () => [] })
    expect((await detect()).path).toBe('/bin/ls')
  })

  it('ignores a relative WHALE_CLAUDE_PATH', async () => {
    const detect = createCliDetector({
      env: () => ({ WHALE_CLAUDE_PATH: './claude' }),
      shellPath: async () => []
    })
    expect((await detect()).path).toBeNull()
  })
})

describe('createCliDetector with a path chosen in settings', () => {
  it('uses only that path', async () => {
    const dir = temp()
    const file = join(dir, 'my-claude')
    writeFileSync(file, '#!/bin/sh\nprintf "2.2.0 (Claude Code)\\n"\n')
    chmodSync(file, 0o755)
    const detect = createCliDetector({
      env: () => ({ PATH: '/bin' }),
      shellPath: async () => [],
      override: () => file
    })
    expect(await detect()).toEqual({ path: file, version: '2.2.0' })
  })

  it('reports not found instead of falling back when that path is wrong', async () => {
    const dir = temp()
    writeFileSync(join(dir, 'claude'), '')
    chmodSync(join(dir, 'claude'), 0o755)
    const detect = createCliDetector({
      env: () => ({ PATH: dir }),
      shellPath: async () => [],
      override: () => '/no/such/claude'
    })
    expect(await detect()).toEqual({ path: null, version: null })
  })
})
