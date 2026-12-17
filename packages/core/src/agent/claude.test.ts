import { describe, expect, it } from 'vitest'
import { settingSourcesFor } from './claude'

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
