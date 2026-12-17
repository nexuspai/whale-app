import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import en from './locales/en.json'

const SRC = join(import.meta.dirname)
// Static keys: t('a.b') or translate('a.b'). Template keys: translate(`a.b.${x}Suffix`).
const STATIC_KEY = /\b(?:t|translate)\(\s*'([a-zA-Z0-9_.]+)'/g
const TEMPLATE_KEY = /\b(?:t|translate)\(\s*`([a-zA-Z0-9_.]+)\$\{[a-zA-Z0-9_]+\}([a-zA-Z0-9_]*)`/g

function lookUp(path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (node, part) =>
        node && typeof node === 'object' ? (node as Record<string, unknown>)[part] : undefined,
      en
    )
}

function flatten(node: unknown, prefix = ''): string[] {
  if (typeof node === 'string') {
    return [prefix]
  }
  if (!node || typeof node !== 'object') {
    return []
  }
  return Object.entries(node).flatMap(([key, value]) =>
    flatten(value, prefix ? `${prefix}.${key}` : key)
  )
}

interface Scan {
  staticKeys: string[]
  templatePrefixes: { prefix: string; suffix: string; file: string }[]
}

function scan(file: string): Scan {
  const source = readFileSync(file, 'utf8')
  return {
    staticKeys: [...source.matchAll(STATIC_KEY)].map((match) => match[1]!),
    templatePrefixes: [...source.matchAll(TEMPLATE_KEY)].map((match) => ({
      prefix: match[1]!,
      suffix: match[2]!,
      file
    }))
  }
}

function coveredByTemplate(key: string, templates: Scan['templatePrefixes']): boolean {
  return templates.some(({ prefix, suffix }) => key.startsWith(prefix) && key.endsWith(suffix))
}

describe('translations', () => {
  const files = readdirSync(SRC).filter(
    (name) => (name.endsWith('.ts') || name.endsWith('.tsx')) && !name.includes('.test.')
  )
  const scans = files.map((name) => scan(join(SRC, name)))
  const staticKeys = scans.flatMap((item) => item.staticKeys)
  const templates = scans.flatMap((item) => item.templatePrefixes)
  const allKeys = flatten(en)

  it('finds translation calls in the interface code', () => {
    expect(staticKeys.length).toBeGreaterThan(10)
    expect(templates.length).toBeGreaterThan(0)
  })

  it('defines every key the interface uses', () => {
    const missing = staticKeys.filter((key) => lookUp(key) === undefined)
    // Every template must cover at least one real key; otherwise the pattern in the code is wrong.
    const emptyTemplates = templates.filter(
      (item) => !allKeys.some((key) => coveredByTemplate(key, [item]))
    )
    expect(missing).toEqual([])
    expect(emptyTemplates).toEqual([])
  })

  it('has no unused keys', () => {
    const used = (key: string) => staticKeys.includes(key) || coveredByTemplate(key, templates)
    expect(allKeys.filter((key) => !used(key))).toEqual([])
  })
})
