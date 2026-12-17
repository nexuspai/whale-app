import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import type { JournalEvent } from '@whale/contracts'
import { openJournal } from './store'

const dirs: string[] = []
function journalFile(): string {
  const dir = mkdtempSync(join(tmpdir(), 'whale-journal-'))
  dirs.push(dir)
  return join(dir, 'nested', 'sessions.db')
}
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

const turn: JournalEvent[] = [
  { type: 'user.message', blockId: 'u1', text: 'Any NBA markets?' },
  { type: 'message.text', blockId: 't1:1', text: 'Here is one.' },
  {
    type: 'tool.call',
    blockId: 't1:2',
    toolUseId: 'tu1',
    name: 'mcp__whale__search_markets',
    inputSummary: '{}'
  },
  { type: 'tool.result', toolUseId: 'tu1', summary: '[]', isError: false },
  { type: 'link.ready', link: { linkId: 'lnk_1', title: 'NBA' } },
  { type: 'turn.completed', costUsd: 0.01, isError: false }
]

describe('openJournal', () => {
  it('starts empty', () => {
    expect(openJournal(journalFile()).current()).toBeNull()
  })

  it('reads back every event in order after reopening the file', () => {
    const file = journalFile()
    const first = openJournal(file)
    first.ensureSession('s1')
    for (const event of turn) {
      first.append('s1', event)
    }
    first.close()

    const second = openJournal(file)
    expect(second.current()).toEqual({ session: { id: 's1', cliSessionId: null }, events: turn })
    second.close()
  })

  it('keeps events in the order they were appended even within one millisecond', () => {
    const journal = openJournal(journalFile())
    journal.ensureSession('s1')
    for (let i = 0; i < 50; i += 1) {
      journal.append('s1', { type: 'message.text', blockId: `b${i}`, text: `m${i}` })
    }
    expect(
      journal.current()?.events.map((event) => (event as { blockId: string }).blockId)
    ).toEqual(Array.from({ length: 50 }, (_, i) => `b${i}`))
  })

  it('has no way to change or remove an event, and the database refuses it too', () => {
    const file = journalFile()
    const journal = openJournal(file)
    journal.ensureSession('s1')
    journal.append('s1', { type: 'message.text', blockId: 'b1', text: 'first' })
    expect(Object.keys(journal).sort()).toEqual([
      'append',
      'close',
      'current',
      'ensureSession',
      'setCliSessionId'
    ])

    const raw = new DatabaseSync(file)
    expect(() => raw.exec("UPDATE events SET event = '{}'")).toThrow(/append-only/)
    expect(() => raw.exec('DELETE FROM events')).toThrow(/append-only/)
    raw.close()
    expect(journal.current()?.events).toHaveLength(1)
    journal.close()
  })

  it('remembers the Claude Code session id and survives a reopen', () => {
    const file = journalFile()
    const journal = openJournal(file)
    journal.ensureSession('s1')
    journal.setCliSessionId('s1', 'cli-abc')
    journal.close()
    expect(openJournal(file).current()?.session).toEqual({ id: 's1', cliSessionId: 'cli-abc' })
  })

  it('creates the current session only once', () => {
    const journal = openJournal(journalFile())
    const first = journal.ensureSession('s1')
    journal.append('s1', { type: 'user.message', blockId: 'u1', text: 'one' })
    expect(journal.ensureSession('s2')).toEqual(first)
    expect(journal.current()?.session.id).toBe('s1')
  })

  it('refuses an event that is not a journal event', () => {
    const journal = openJournal(journalFile())
    journal.ensureSession('s1')
    expect(() =>
      journal.append('s1', { type: 'message.text-delta', blockId: 'b', text: 'x' } as never)
    ).toThrow()
    expect(journal.current()?.events).toEqual([])
  })
})
