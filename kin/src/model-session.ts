/**
 * The session id an OpenCode relay needs on every request. Its adapter builds `x-opencode-session` from DSH's
 * session id; a settings probe, Core's task relay and a contact draft are not conversations and carry none, so
 * they get a stable synthetic id per provider instead of `MissingSessionID`.
 *
 * It lives apart from models.ts so both the lane adapter and the request builder can use it without a cycle.
 */
import { randomUUID } from 'node:crypto'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'

const OPENCODE_ROUTE = /^opencode(?:-go)?$/i
const fallback = new Map<string, ReturnType<typeof SessionId>>()

export function opencodeSession(provider: string, sessionId?: GenerateOptions['sessionId']): GenerateOptions['sessionId'] | undefined {
  if (!OPENCODE_ROUTE.test(provider)) return sessionId
  if (sessionId) return sessionId
  let id = fallback.get(provider)
  if (!id) {
    id = SessionId('ses_' + randomUUID().replaceAll('-', ''))
    fallback.set(provider, id)
  }
  return id
}
