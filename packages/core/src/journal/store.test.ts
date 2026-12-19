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
    // The only ways in: append an event, say which Claude Code session a conversation uses,
    // and start, list and reopen conversations. None of them changes an event.
    expect(Object.keys(journal).sort()).toEqual([
      'append',
      'close',
      'current',
      'ensureSession',
      'list',
      'open',
      'setCliSessionId',
      'start'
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

describe('more than one conversation', () => {
  const question: Extract<JournalEvent, { type: 'user.message' }> = {
    type: 'user.message',
    blockId: 'u1',
    text: 'Any NBA markets?'
  }
  const answer: JournalEvent = { type: 'message.text', blockId: 't1:1', text: 'Here is one.' }

  function twoConversations(file: string) {
    const journal = openJournal(file)
    journal.ensureSession('s1')
    journal.append('s1', question)
    const second = journal.start()!.session.id
    journal.ensureSession(second)
    journal.append(second, { ...question, blockId: 'u2', text: 'Second question' })
    return { journal, second }
  }

  it('starts a second conversation, empty, and makes it the current one', () => {
    const journal = openJournal(journalFile())
    journal.ensureSession('s1')
    journal.append('s1', question)
    const started = journal.start()
    expect(started).toEqual({ session: { id: expect.any(String), cliSessionId: null }, events: [] })
    expect(started?.session.id).not.toBe('s1')
    expect(journal.current()?.session.id).toBe(started?.session.id)
    // What was said before is still there, untouched.
    expect(journal.open('s1')?.events).toEqual([question])
  })

  it('starts nothing when there is no conversation yet', () => {
    const journal = openJournal(journalFile())
    expect(journal.start()).toBeNull()
    expect(journal.list()).toEqual([])
  })

  it('reuses the conversation that is still empty instead of adding another empty one', () => {
    const journal = openJournal(journalFile())
    journal.ensureSession('s1')
    journal.append('s1', question)
    const second = journal.start()!.session.id
    expect(journal.start()?.session.id).toBe(second)
    // Even after the reader went back to the first one and left the second empty again.
    journal.open('s1')
    expect(journal.start()?.session.id).toBe(second)
    expect(journal.list()).toHaveLength(2)
  })

  it('lists conversations, the most recently used first, each named after its first message', () => {
    const file = journalFile()
    const { journal, second } = twoConversations(file)
    expect(journal.list()).toEqual([
      { id: second, title: 'Second question', updatedAt: expect.any(Number) },
      { id: 's1', title: 'Any NBA markets?', updatedAt: expect.any(Number) }
    ])
    journal.close()
    // The same list after a restart, with the second one still the current conversation.
    const restarted = openJournal(file)
    expect(restarted.list().map((row) => row.title)).toEqual([
      'Second question',
      'Any NBA markets?'
    ])
    expect(restarted.current()?.session.id).toBe(second)
    restarted.close()
  })

  it('opens an earlier conversation again with everything that was said in it', () => {
    const file = journalFile()
    const { journal } = twoConversations(file)
    journal.append('s1', answer)
    journal.setCliSessionId('s1', 'cli-first')
    const reopened = journal.open('s1')
    expect(reopened?.session).toEqual({ id: 's1', cliSessionId: 'cli-first' })
    expect(reopened?.events).toEqual([question, answer])
    expect(journal.current()?.session.id).toBe('s1')
    expect(journal.list().map((row) => row.title)).toEqual(['Any NBA markets?', 'Second question'])
  })

  it('returns null for a conversation that does not exist, and changes nothing', () => {
    const { journal } = twoConversations(journalFile())
    const current = journal.current()?.session.id
    expect(journal.open('nope')).toBeNull()
    expect(journal.open(`' OR 1=1 --`)).toBeNull()
    expect(journal.current()?.session.id).toBe(current)
  })

  it('keeps the most recently used conversation current when the clock goes backwards', () => {
    const file = journalFile()
    let now = 1_000_000
    const journal = openJournal(file, { now: () => now })
    journal.ensureSession('s1')
    journal.append('s1', question)
    const second = journal.start()!.session.id
    // The system clock is corrected to an hour before the first conversation was used.
    now = 1_000_000 - 3_600_000
    journal.append(second, { ...question, blockId: 'u2', text: 'Second question' })
    expect(journal.current()?.session.id).toBe(second)
    expect(journal.list().map((row) => row.title)).toEqual(['Second question', 'Any NBA markets?'])
  })

  it('limits the list to the conversations used most recently', () => {
    const journal = openJournal(journalFile())
    const ask = (id: string, index: number) =>
      journal.append(id, { ...question, blockId: `u${index}`, text: `Question ${index}` })
    ask(journal.ensureSession('s0').id, 0)
    for (let index = 1; index <= 60; index += 1) {
      ask(journal.start()!.session.id, index)
    }
    const list = journal.list()
    expect(list).toHaveLength(50)
    expect(list[0]?.title).toBe('Question 60')
    expect(list.at(-1)?.title).toBe('Question 11')
  })
})
