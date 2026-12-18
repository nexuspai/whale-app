import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import {
  DEFAULT_SETTINGS,
  settingsSchema,
  type Settings,
  type SettingsPatch
} from '@whale/contracts'
import { log } from '../log'

export interface SettingsStore {
  get(): Settings
  /** Applies a patch; fields that are left out keep their value. */
  update(patch: SettingsPatch): Settings
}

/**
 * Settings live in one small JSON file next to core's other data. A missing, unreadable or
 * invalid file means defaults; a write goes to a temporary file first and is then renamed
 * over the old one, so a crash never leaves half a file behind.
 */
export function createSettingsStore(file: string | null): SettingsStore {
  let current = load()
  return {
    get: () => ({ ...current }),
    update(patch) {
      current = settingsSchema.parse({ ...current, ...patch })
      if (file) {
        try {
          mkdirSync(dirname(file), { recursive: true })
          const temporary = `${file}.${process.pid}.tmp`
          writeFileSync(temporary, `${JSON.stringify(current, null, 2)}\n`, { mode: 0o600 })
          renameSync(temporary, file)
        } catch (error) {
          log.error('settings', 'could not save settings', { error: String(error) })
        }
      }
      return { ...current }
    }
  }

  function load(): Settings {
    if (!file) {
      return { ...DEFAULT_SETTINGS }
    }
    try {
      const parsed = settingsSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')))
      if (parsed.success) {
        return parsed.data
      }
      log.warn('settings', 'ignoring a settings file that does not match the schema')
    } catch (error) {
      const missing = (error as NodeJS.ErrnoException).code === 'ENOENT'
      if (!missing) {
        log.warn('settings', 'ignoring an unreadable settings file', { error: String(error) })
      }
    }
    return { ...DEFAULT_SETTINGS }
  }
}
