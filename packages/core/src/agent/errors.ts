import type { TurnError } from '@whale/contracts'

/** What the agent SDK says about a failed turn. */
export interface FailureReport {
  subtype?: string | null
  startupFailureReason?: string | null
  text?: string | null
}

/** A failure that Whale handles itself instead of showing it. */
export type FailureClass = TurnError | 'resume_missing'

const AUTH_REASONS = new Set([
  'gateway_signin_required',
  'org_signin_ended',
  'consumer_terms_review_in_terminal',
  'consumer_terms_accept_on_web',
  'org_verify_failed'
])
const AUTH_TEXT =
  /\/login|log ?in|sign ?in|authenticat|api key|unauthori[sz]ed|\b401\b|oauth|credential/i
const NETWORK_TEXT =
  /ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|fetch failed|network|socket hang up|overloaded|\b529\b|\b503\b/i

/** Maps a failure to something the user can act on. Pure, so it is tested with plain strings. */
export function classifyFailure(report: FailureReport): FailureClass {
  const reason = report.startupFailureReason ?? ''
  if (reason === 'resume_target_not_found') {
    return 'resume_missing'
  }
  if (reason === 'cli_version_too_old') {
    return 'cli_version'
  }
  if (AUTH_REASONS.has(reason)) {
    return 'auth'
  }
  if (report.subtype === 'error_max_turns') {
    return 'max_turns'
  }
  const text = report.text ?? ''
  if (AUTH_TEXT.test(text)) {
    return 'auth'
  }
  if (NETWORK_TEXT.test(text)) {
    return 'network'
  }
  return 'unknown'
}
