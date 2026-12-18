import { describe, expect, it } from 'vitest'
import { RestartPolicy } from './restart-policy'

function policy() {
  let now = 0
  const subject = new RestartPolicy(
    { maxRestarts: 3, delayMs: 1000, healthyAfterMs: 60_000 },
    () => now
  )
  return { subject, advance: (ms: number) => (now += ms) }
}

describe('RestartPolicy', () => {
  it('restarts a few times in a row, then gives up', () => {
    const { subject } = policy()
    expect([subject.exited(), subject.exited(), subject.exited(), subject.exited()]).toEqual([
      1000,
      1000,
      1000,
      null
    ])
  })

  it('counts a core that crashes right after starting as a failure', () => {
    const { subject, advance } = policy()
    for (let i = 0; i < 3; i += 1) {
      subject.ready()
      advance(5_000)
      expect(subject.exited()).toBe(1000)
    }
    subject.ready()
    advance(5_000)
    expect(subject.exited()).toBeNull()
  })

  it('gives the budget back to a core that stayed up long enough', () => {
    const { subject, advance } = policy()
    subject.exited()
    subject.exited()
    subject.exited()
    subject.ready()
    advance(60_000)
    expect(subject.exited()).toBe(1000)
  })

  it('starts over after an explicit reset', () => {
    const { subject } = policy()
    subject.exited()
    subject.exited()
    subject.exited()
    expect(subject.exited()).toBeNull()
    subject.reset()
    expect(subject.exited()).toBe(1000)
  })
})
