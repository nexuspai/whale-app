import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, settingsPatchSchema, settingsSchema } from './settings'

describe('settings', () => {
  it('follows the language of the system unless the reader chooses one', () => {
    expect(settingsSchema.parse({ claudeConfig: 'isolated', claudePath: null })).toEqual({
      claudeConfig: 'isolated',
      claudePath: null,
      language: 'system',
      watchAddress: null
    })
    expect(DEFAULT_SETTINGS.language).toBe('system')
  })

  it('lets the reader choose the language, and only a language Whale has', () => {
    expect(settingsPatchSchema.parse({ language: 'zh' })).toEqual({ language: 'zh' })
    expect(settingsPatchSchema.parse({ language: 'en' })).toEqual({ language: 'en' })
    expect(settingsPatchSchema.parse({ language: 'system' })).toEqual({ language: 'system' })
    for (const bad of [{ language: 'fr' }, { language: 'zh-CN' }, { languages: ['zh'] }]) {
      expect(settingsPatchSchema.safeParse(bad).success).toBe(false)
    }
  })

  it('reads settings saved before there was a language setting', () => {
    expect(settingsSchema.parse({ claudeConfig: 'harness', claudePath: null }).language).toBe(
      'system'
    )
    expect(
      settingsSchema.safeParse({ claudeConfig: 'harness', claudePath: null, language: 'xx' })
        .success
    ).toBe(false)
  })
})
