import { describe, expect, it } from 'vitest'
import { classifyFailure } from './errors'

describe('classifyFailure', () => {
  it.each([
    [{ startupFailureReason: 'resume_target_not_found' }, 'resume_missing'],
    [{ startupFailureReason: 'cli_version_too_old' }, 'cli_version'],
    [{ startupFailureReason: 'gateway_signin_required' }, 'auth'],
    [{ startupFailureReason: 'org_signin_ended' }, 'auth'],
    [{ subtype: 'error_max_turns' }, 'max_turns'],
    [{ text: 'Invalid API key · Please run /login' }, 'auth'],
    [{ text: 'OAuth token has expired' }, 'auth'],
    [{ text: 'TypeError: fetch failed' }, 'network'],
    [{ text: 'getaddrinfo ENOTFOUND api.anthropic.com' }, 'network'],
    [{ text: 'API Error: 529 Overloaded' }, 'network'],
    [{ subtype: 'error_during_execution', text: 'something odd' }, 'unknown'],
    [{}, 'unknown']
  ])('%j -> %s', (report, expected) => {
    expect(classifyFailure(report)).toBe(expected)
  })

  it('trusts the structured reason over the text', () => {
    expect(
      classifyFailure({ startupFailureReason: 'cli_version_too_old', text: 'please run /login' })
    ).toBe('cli_version')
  })
})
