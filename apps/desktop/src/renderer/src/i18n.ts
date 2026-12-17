import i18next from 'i18next'
import { initReactI18next } from 'react-i18next'
import en from './locales/en.json'

export const resources = { en: { translation: en } } as const

void i18next.use(initReactI18next).init({
  resources,
  lng: 'en',
  fallbackLng: 'en',
  interpolation: { escapeValue: false },
  returnNull: false
})

/** For code outside React components (event handlers registered once, helper functions). */
export const t = i18next.t.bind(i18next)

export default i18next
