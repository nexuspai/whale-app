import { describe, expect, it } from 'vitest'
import { buildLaunchOptions, childEnv, settingSourcesFor } from './claude'

describe('settingSourcesFor', () => {
  it('uses the user’s own Claude Code settings by default', () => {
    expect(settingSourcesFor('harness')).toEqual(['user'])
  })

  it('loads no filesystem settings in a clean session', () => {
    expect(settingSourcesFor('isolated')).toEqual([])
  })

  it('never loads project or local settings: the working directory is Whale’s own', () => {
    expect(settingSourcesFor('harness')).not.toContain('project')
    expect(settingSourcesFor('harness')).not.toContain('local')
  })
})

describe('buildLaunchOptions', () => {
  const base = {
    cliPath: '/opt/bin/claude',
    cwd: '/data/workspace',
    resumeSessionId: null,
    claudeConfig: 'harness' as const,
    env: { PATH: '/usr/bin', HOME: '/Users/x', HTTPS_PROXY: 'http://127.0.0.1:1' }
  }

  it('pins the executable, working directory and permission mode', () => {
    const options = buildLaunchOptions(base)
    expect(options.pathToClaudeCodeExecutable).toBe('/opt/bin/claude')
    expect(options.cwd).toBe('/data/workspace')
    expect(options.permissionMode).toBe('default')
    expect(options.settingSources).toEqual(['user'])
    expect(options.resume).toBeUndefined()
  })

  it('sets exactly the fields Whale owns and nothing else', () => {
    expect(Object.keys(buildLaunchOptions(base)).sort()).toEqual([
      'cwd',
      'env',
      'includePartialMessages',
      'maxTurns',
      'pathToClaudeCodeExecutable',
      'permissionMode',
      'resume',
      'settingSources',
      'systemPrompt'
    ])
  })

  it('resumes the given session and follows the configuration setting', () => {
    const options = buildLaunchOptions({
      ...base,
      resumeSessionId: 'cli-1',
      claudeConfig: 'isolated'
    })
    expect(options.resume).toBe('cli-1')
    expect(options.settingSources).toEqual([])
  })

  it('keeps the user environment but drops what would change how Node starts', () => {
    const env = childEnv({
      ...base.env,
      NODE_OPTIONS: '--require /tmp/evil.js',
      ELECTRON_RUN_AS_NODE: '1',
      WHALE_DATA_DIR: '/data',
      UNSET: undefined
    })
    expect(env).toEqual(base.env)
  })
})
