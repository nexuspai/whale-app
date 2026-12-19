import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createSettingsStore } from './store'

const dirs: string[] = []
function filePath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'whale-settings-'))
  dirs.push(dir)
  return join(dir, 'nested', 'settings.json')
}
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('createSettingsStore', () => {
  it('starts from the defaults when there is no file', () => {
    expect(createSettingsStore(filePath()).get()).toEqual({
      claudeConfig: 'harness',
      claudePath: null,
      language: 'system'
    })
  })

  it('keeps the defaults with an invalid or unreadable file', () => {
    const file = filePath()
    const store = createSettingsStore(file)
    store.update({ claudeConfig: 'isolated', claudePath: null })
    expect(createSettingsStore(file).get()).toEqual({
      claudeConfig: 'isolated',
      claudePath: null,
      language: 'system'
    })
    writeFileSync(file, '{not json')
    expect(createSettingsStore(file).get()).toEqual({
      claudeConfig: 'harness',
      claudePath: null,
      language: 'system'
    })
    writeFileSync(file, JSON.stringify({ claudeConfig: 'isolated', extra: true }))
    expect(createSettingsStore(file).get()).toEqual({
      claudeConfig: 'harness',
      claudePath: null,
      language: 'system'
    })
  })

  it('writes a private file and reads the change back on the next start', () => {
    const file = filePath()
    const store = createSettingsStore(file)
    expect(store.update({ claudeConfig: 'isolated' })).toEqual({
      claudeConfig: 'isolated',
      claudePath: null,
      language: 'system'
    })
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      claudeConfig: 'isolated',
      claudePath: null,
      language: 'system'
    })
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(createSettingsStore(file).get()).toEqual({
      claudeConfig: 'isolated',
      claudePath: null,
      language: 'system'
    })
  })

  it('returns copies, so a caller cannot change the stored value', () => {
    const store = createSettingsStore(filePath())
    const copy = store.get()
    copy.claudeConfig = 'isolated'
    expect(store.get().claudeConfig).toBe('harness')
  })

  it('works without a file (tests and in-memory use)', () => {
    const store = createSettingsStore(null)
    expect(store.update({ claudeConfig: 'isolated' })).toEqual({
      claudeConfig: 'isolated',
      claudePath: null,
      language: 'system'
    })
    expect(store.get()).toEqual({ claudeConfig: 'isolated', claudePath: null, language: 'system' })
  })
})

describe('settings patches', () => {
  it('keeps the fields a patch leaves out', () => {
    const file = filePath()
    const store = createSettingsStore(file)
    store.update({ claudePath: '/opt/claude' })
    expect(store.update({ claudeConfig: 'isolated' })).toEqual({
      claudeConfig: 'isolated',
      claudePath: '/opt/claude',
      language: 'system'
    })
    expect(store.update({ claudePath: null })).toEqual({
      claudeConfig: 'isolated',
      claudePath: null,
      language: 'system'
    })
  })

  it('changes only the language when only the language is chosen, and keeps it', () => {
    const file = filePath()
    const store = createSettingsStore(file)
    store.update({ claudeConfig: 'isolated', claudePath: '/opt/claude' })
    expect(store.update({ language: 'zh' })).toEqual({
      claudeConfig: 'isolated',
      claudePath: '/opt/claude',
      language: 'zh'
    })
    expect(createSettingsStore(file).get()).toEqual({
      claudeConfig: 'isolated',
      claudePath: '/opt/claude',
      language: 'zh'
    })
  })

  it('refuses a relative path', () => {
    const store = createSettingsStore(filePath())
    expect(() => store.update({ claudePath: 'bin/claude' })).toThrow()
    expect(store.get().claudePath).toBeNull()
  })
})
