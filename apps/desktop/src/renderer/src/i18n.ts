import i18next from 'i18next'
import { initReactI18next } from 'react-i18next'
import type { Language } from '@whale/contracts'
import en from './locales/en.json'
import zh from './locales/zh.json'

export const resources = { en: { translation: en }, zh: { translation: zh } } as const

/** A language the interface can be shown in. */
export type UiLanguage = keyof typeof resources

/** Where the language last shown is remembered, so the window opens in it without a flash. */
const REMEMBERED = 'whale.language'

/**
 * The language to show for a setting. `system` means the language of macOS, when Whale has a
 * Chinese translation for it; English for everything else.
 */
export function resolveLanguage(setting: Language, system: readonly string[]): UiLanguage {
  if (setting !== 'system') {
    return setting
  }
  // macOS lists the reader's languages by preference. The first one Whale has wins.
  for (const code of system) {
    const lower = code.toLowerCase()
    if (lower.startsWith('zh')) {
      return 'zh'
    }
    if (lower.startsWith('en')) {
      return 'en'
    }
  }
  return 'en'
}

function remembered(): UiLanguage | null {
  try {
    const value = globalThis.localStorage?.getItem(REMEMBERED)
    return value === 'en' || value === 'zh' ? value : null
  } catch {
    return null
  }
}

// The window opens in the language it was last shown in. Until core has said otherwise that
// is the system's language, which is what the default setting asks for.
const first = remembered() ?? resolveLanguage('system', globalThis.navigator?.languages ?? [])

void i18next.use(initReactI18next).init({
  resources,
  lng: first,
  fallbackLng: 'en',
  interpolation: { escapeValue: false },
  returnNull: false
})

/**
 * Shows the interface in a language from now on, and remembers it for the next start.
 * Also tells the page which language it is in: that picks the right Chinese typeface and is
 * what screen readers rely on.
 */
export function applyLanguage(language: UiLanguage): void {
  document.documentElement.lang = language === 'zh' ? 'zh-CN' : 'en'
  try {
    localStorage.setItem(REMEMBERED, language)
  } catch {
    // The choice still applies for this run.
  }
  if (i18next.language !== language) {
    void i18next.changeLanguage(language)
  }
}

/** For code outside React components (event handlers registered once, helper functions). */
export const t = i18next.t.bind(i18next)

export default i18next
