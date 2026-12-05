/**
 * The closing contract a delegated worker leaves: a small JSON object after a `KIN_RESULT` marker.
 *
 * A worker is a normal DSH session, not a subagent activation, so it cannot be handed an output
 * schema. The contract is therefore asked for in the task and parsed from its closing words. It is
 * a self-report, so `verifiedClosing` only counts it when every artifact actually exists and nothing
 * is left unresolved; that is the same bar the owner can see, not a claim of independent proof.
 */
export interface Closing {
  summary: string
  artifacts: string[]
  verification: string[]
  remaining: string[]
  /** The offered method id the worker actually followed, if any. */
  method: string
}

const MARK = 'KIN_RESULT'

const strings = (value: unknown): string[] | undefined =>
  Array.isArray(value) && value.every((item) => typeof item === 'string' && item.trim().length > 0)
    ? value as string[] : undefined

/** The last complete `{...}` after the marker, or undefined when the worker did not leave one. */
function objectAfter(text: string): string | undefined {
  const at = text.lastIndexOf(MARK)
  if (at < 0) return undefined
  const from = text.indexOf('{', at + MARK.length)
  if (from < 0) return undefined
  let depth = 0
  let quoted = false
  let escaped = false
  for (let index = from; index < text.length; index++) {
    const char = text[index]
    if (quoted) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') quoted = false
      continue
    }
    if (char === '"') quoted = true
    else if (char === '{') depth++
    else if (char === '}' && --depth === 0) return text.slice(from, index + 1)
  }
  return undefined
}

export function closingResult(text: string | undefined): Closing | undefined {
  if (!text) return undefined
  const raw = objectAfter(text)
  if (!raw) return undefined
  let value: unknown
  try { value = JSON.parse(raw) } catch { return undefined }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  if (typeof record.summary !== 'string' || !record.summary.trim()) return undefined
  const artifacts = strings(record.artifacts)
  const verification = strings(record.verification)
  const remaining = strings(record.remaining)
  if (!artifacts || !verification || !remaining) return undefined
  if (record.method !== undefined && typeof record.method !== 'string') return undefined
  return { summary: record.summary, artifacts, verification, remaining, method: (record.method ?? '').trim() }
}

/** What the worker said before a real contract; without one, every word it said is kept. */
export function stripClosing(text: string | undefined): string {
  if (!text) return ''
  if (!closingResult(text)) return text
  const at = text.lastIndexOf(MARK)
  return (at < 0 ? text : text.slice(0, at)).trim()
}

/** The conservative bar: real files, at least one check, nothing left unresolved. */
export function verifiedClosing(closing: Closing, exists: (path: string) => boolean): boolean {
  return closing.remaining.length === 0
    && closing.verification.length > 0
    && closing.artifacts.length > 0
    && closing.artifacts.every(exists)
}
