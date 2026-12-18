import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { LinkRegistry } from './registry'
import { createLinkStore } from './store'

const dirs: string[] = []
function filePath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'whale-links-'))
  dirs.push(dir)
  return join(dir, 'nested', 'links.json')
}
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

const first = {
  conditionId: `0x${'a'.repeat(64)}`,
  eventSlug: 'nba-2027-champion',
  title: 'NBA: 2027 Champion'
}
const second = {
  conditionId: `0x${'b'.repeat(64)}`,
  eventSlug: 'fed-decision-in-december',
  title: 'Fed decision in December'
}

/** A registry that saves what it issues to a file, the way core wires it. */
function registry(file: string | null) {
  const store = createLinkStore(file)
  const links = new LinkRegistry((issued) => store.save(issued))
  links.restore(store.load())
  return links
}

describe('links across a restart', () => {
  it('resolves a link issued by the previous process', () => {
    const file = filePath()
    const issued = registry(file).remember(first)
    expect(registry(file).get(issued.linkId)).toEqual(issued)
  })

  it('keeps every link that was issued, not only the last one', () => {
    const file = filePath()
    const before = registry(file)
    const one = before.remember(first)
    const two = before.remember(second)
    const after = registry(file)
    expect(after.get(one.linkId)?.url).toBe('https://polymarket.com/event/nba-2027-champion')
    expect(after.get(two.linkId)?.url).toBe('https://polymarket.com/event/fed-decision-in-december')
  })

  it('rebuilds the URL itself: the file holds a slug, never a URL', () => {
    const file = filePath()
    registry(file).remember(first)
    const stored = readFileSync(file, 'utf8')
    expect(stored).not.toContain('http')
    expect(JSON.parse(stored)).toEqual({ links: [first] })
    expect(statSync(file).mode & 0o777).toBe(0o600)
  })

  it('keeps only well-formed entries from a file that was tampered with', () => {
    const file = filePath()
    createLinkStore(file).save(first)
    writeFileSync(
      file,
      JSON.stringify({
        links: [
          { conditionId: first.conditionId, eventSlug: 'evil.example', title: 'x' },
          { conditionId: 'not-a-condition-id', eventSlug: 'nba-2027-champion', title: 'x' },
          { eventSlug: 'nba-2027-champion' },
          null,
          { conditionId: second.conditionId, eventSlug: 'nba-2027-champion', title: 'kept' }
        ]
      })
    )
    expect(createLinkStore(file).load()).toEqual([
      { conditionId: second.conditionId, eventSlug: 'nba-2027-champion', title: 'kept' }
    ])
  })

  it('starts empty when the file is missing, unreadable or not a list of links', () => {
    const file = filePath()
    expect(createLinkStore(file).load()).toEqual([])
    createLinkStore(file).save(first)
    for (const content of ['{not json', '{"links":"everything"}', '{"links":[1,2]}', '[]']) {
      writeFileSync(file, content)
      expect(createLinkStore(file).load()).toEqual([])
    }
  })

  it('never issues a link from a restored entry that cannot be built', () => {
    const file = filePath()
    const issued = registry(file).remember(first)
    const links = registry(file)
    expect(links.get(issued.linkId)?.url).toBe('https://polymarket.com/event/nba-2027-champion')
    // The registry builds every URL again from the slug; a stored one is never trusted.
    expect(registry(file).remember(first)).toEqual(issued)
  })

  it('does not fail a link because it could not be saved', () => {
    const file = filePath()
    // A directory where the file should be: saving cannot work, and must not throw.
    mkdirSync(file, { recursive: true })
    const issued = registry(file).remember(first)
    expect(issued.url).toBe('https://polymarket.com/event/nba-2027-champion')
  })

  it('keeps working without a file at all', () => {
    const links = registry(null)
    const issued = links.remember(first)
    expect(registry(null).get(issued.linkId)).toBeUndefined()
  })
})
