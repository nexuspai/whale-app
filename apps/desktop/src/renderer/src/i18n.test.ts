import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import i18next, { resolveLanguage, resources } from './i18n'

const SRC = import.meta.dirname
const LOCALES = readdirSync(join(SRC, 'locales')).filter((name) => name.endsWith('.json'))

// Static keys: t('a.b') or translate('a.b'). Template keys: translate(`a.b.${x}Suffix`).
const STATIC_KEY = /\b(?:t|translate)\(\s*'([a-zA-Z0-9_.]+)'/g
const TEMPLATE_KEY = /\b(?:t|translate)\(\s*`([a-zA-Z0-9_.]+)\$\{[a-zA-Z0-9_]+\}([a-zA-Z0-9_]*)`/g

/** Values a string waits for, such as the {{version}} in "Claude Code {{version}}". */
const PLACEHOLDERS = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g

function flatten(node: unknown, prefix = ''): Record<string, string> {
  if (typeof node === 'string') {
    return { [prefix]: node }
  }
  if (!node || typeof node !== 'object') {
    return {}
  }
  return Object.entries(node).reduce<Record<string, string>>(
    (all, [key, value]) => ({ ...all, ...flatten(value, prefix ? `${prefix}.${key}` : key) }),
    {}
  )
}

function lookUp(messages: Record<string, string>, path: string): string | undefined {
  return messages[path]
}

interface Scan {
  staticKeys: string[]
  templatePrefixes: { prefix: string; suffix: string }[]
}

function scan(file: string): Scan {
  const source = readFileSync(file, 'utf8')
  return {
    staticKeys: [...source.matchAll(STATIC_KEY)].map((match) => match[1]!),
    templatePrefixes: [...source.matchAll(TEMPLATE_KEY)].map((match) => ({
      prefix: match[1]!,
      suffix: match[2]!
    }))
  }
}

function coveredByTemplate(key: string, templates: Scan['templatePrefixes']): boolean {
  return templates.some(({ prefix, suffix }) => key.startsWith(prefix) && key.endsWith(suffix))
}

const files = readdirSync(SRC).filter(
  (name) => (name.endsWith('.ts') || name.endsWith('.tsx')) && !name.includes('.test.')
)
const scans = files.map((name) => scan(join(SRC, name)))
const staticKeys = scans.flatMap((item) => item.staticKeys)
const templates = scans.flatMap((item) => item.templatePrefixes)

const messages: Record<string, Record<string, string>> = Object.fromEntries(
  LOCALES.map((name) => [
    name.replace('.json', ''),
    flatten(JSON.parse(readFileSync(join(SRC, 'locales', name), 'utf8')))
  ])
)

describe('the interface code', () => {
  it('asks for translations', () => {
    expect(staticKeys.length).toBeGreaterThan(80)
    expect(templates.length).toBeGreaterThan(3)
  })

  it('offers more than one language', () => {
    expect(Object.keys(messages).sort()).toEqual(['en', 'zh'])
  })
})

describe.each(Object.entries(messages))('%s', (locale, strings) => {
  const keys = Object.keys(strings)

  it('defines exactly what English defines', () => {
    expect([...keys].sort()).toEqual([...Object.keys(messages['en']!)].sort())
  })

  it('waits for the same values in every string', () => {
    for (const [key, text] of Object.entries(strings)) {
      expect([...text.matchAll(PLACEHOLDERS)].map((match) => match[1]).sort()).toEqual(
        [...(messages['en']![key] ?? '').matchAll(PLACEHOLDERS)].map((match) => match[1]).sort()
      )
    }
  })

  it('defines every key the interface uses', () => {
    const missing = staticKeys.filter((key) => lookUp(strings, key) === undefined)
    // Every template must cover at least one real key; otherwise the pattern in the code is wrong.
    const emptyTemplates = templates.filter(
      (item) => !keys.some((key) => coveredByTemplate(key, [item]))
    )
    expect(missing).toEqual([])
    expect(emptyTemplates).toEqual([])
  })

  it('has no unused keys', () => {
    const used = (key: string) => staticKeys.includes(key) || coveredByTemplate(key, templates)
    expect(keys.filter((key) => !used(key))).toEqual([])
  })
})

// What is deliberately the same in every language: names, and the words sent to Polymarket's
// search engine, which only understands English.
const SAME_EVERYWHERE = new Set([
  'app.name',
  'app.claude.found',
  'app.claude.foundNoVersion',
  'app.language.en',
  'app.language.zh',
  'chat.polymarket',
  'markets.preset.one',
  'markets.preset.two',
  'markets.preset.three',
  'markets.preset.four',
  'markets.preset.five',
  'onboarding.pathPlaceholder',
  'positions.addressPlaceholder',
  'positions.gain',
  'positions.loss'
])

describe('Chinese', () => {
  it('translates every string that is words rather than a name or a search term', () => {
    const copied = Object.entries(messages['zh']!)
      .filter(([key, text]) => text === messages['en']![key])
      .map(([key]) => key)
      .filter((key) => !SAME_EVERYWHERE.has(key))
    expect(copied).toEqual([])
  })

  it('keeps the search terms in English, because Polymarket searches in English', () => {
    for (const key of ['one', 'two', 'three', 'four', 'five']) {
      expect(messages['zh']![`markets.preset.${key}`]).toBe(
        messages['en']![`markets.preset.${key}`]
      )
    }
  })
})

describe('resolveLanguage', () => {
  it.each([
    ['system', ['zh-CN'], 'zh'],
    ['system', ['zh-Hant-TW', 'en'], 'zh'],
    ['system', ['zh_CN'], 'zh'],
    // Languages are listed by preference: English first means English.
    ['system', ['en-US', 'zh-CN'], 'en'],
    // A language Whale does not have is skipped for the next one it does.
    ['system', ['fr-FR', 'zh-CN', 'en-GB', 'de'], 'zh'],
    ['system', ['fr-FR'], 'en'],
    ['system', [], 'en'],
    ['en', ['zh-CN'], 'en'],
    ['zh', ['en-US'], 'zh']
  ])('setting %s on a system that speaks %j shows %s', (setting, system, expected) => {
    expect(resolveLanguage(setting as 'system', system)).toBe(expected)
  })

  it('resolves to the same thing the translations are kept under', () => {
    for (const system of [['zh-CN'], ['en-US']]) {
      expect(Object.keys(resources)).toContain(resolveLanguage('system', system))
    }
  })
})

describe('translations resolve', () => {
  it('gives the Chinese string for a key once the language is Chinese', async () => {
    await i18next.changeLanguage('zh')
    expect(i18next.t('app.view.markets')).toBe('市场')
    expect(i18next.t('chat.approvalTitle', { tool: 'Bash' })).toBe('Claude Code 想使用 Bash')
    await i18next.changeLanguage('en')
    expect(i18next.t('app.view.markets')).toBe('Markets')
  })
})
