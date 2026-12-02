/**
 * One walk over the session logs, so a search reaches what compaction has already shadowed.
 *
 * The log is the source of truth and this is only a cache: the walk reads every session of hers once, then records
 * that it has run. A file that cannot be read is skipped and said out loud — one damaged log must not stop the rest
 * of her history from being searchable.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'
import type { SearchIndex } from './index.js'

type Block = { type?: string; text?: string; name?: string; arguments?: string }
type Blocks = Block[] | undefined

interface Event {
  type?: string
  id?: string
  seq?: number
  time?: number
  agentPreset?: string
  data?: { content?: Blocks; message?: { content?: Blocks }; source?: { kind?: string } }
}

export function sessionsRoot(): string {
  return join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'sessions')
}

function textOf(blocks: Blocks): string {
  return (blocks ?? [])
    .filter((block): block is Block & { text: string } => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text).join(' ')
}

/** Her public words may live in `kin_reply`'s bubbles rather than in text blocks. */
function bubblesOf(blocks: Blocks): string {
  for (const block of blocks ?? []) {
    if (block?.type !== 'tool-call' || block.name !== 'kin_reply' || typeof block.arguments !== 'string') continue
    try {
      const parsed = JSON.parse(block.arguments) as { bubbles?: { text?: string }[] }
      const words = (parsed.bubbles ?? []).map(bubble => bubble.text).filter((text): text is string => Boolean(text))
      if (words.length) return words.join(' ')
    } catch { /* a half-written tool call carries no words */ }
  }
  return ''
}

export async function backfill(index: SearchIndex, root = sessionsRoot(), log?: (message: string) => void): Promise<number> {
  let workspaces: string[]
  try {
    workspaces = readdirSync(root)
  } catch {
    return 0
  }
  let added = 0
  let seen = 0
  // The sessions directory holds one folder per working directory, and each of those holds one folder per session.
  for (const workspace of workspaces) {
    let entries: string[]
    try {
      entries = readdirSync(join(root, workspace))
    } catch {
      continue
    }
    for (const entry of entries) {
      const file = join(root, workspace, entry, 'session.v4.jsonl.zstd')
      if (!existsSync(file)) continue
      try {
        const body = zstdDecompressSync(readFileSync(file)).toString('utf8')
        let id: string | undefined
        let hers = false
        for (const line of body.split('\n')) {
          if (!line.trim()) continue
          let event: Event
          try {
            event = JSON.parse(line) as Event
          } catch {
            continue
          }
          if (event.type === 'session') {
            id = event.id
            hers = event.agentPreset === 'kin'
            continue
          }
          if (!hers || !id || typeof event.seq !== 'number') continue
          const at = event.time === undefined ? '' : new Date(event.time).toISOString()
          if (event.type === 'user/message' && event.data?.source?.kind === 'user') {
            // A review run's "user" turn is a prompt a plugin wrote, not the owner speaking: what she concluded there
            // is hers, the prompt is not.
            if (/^(?:mnemon-review|kin-review)/.test(id)) continue
            const text = textOf(event.data.content)
            if (text) { index.add(id, event.seq, at, 'user', text); added += 1 }
          } else if (event.type === 'assistant/message') {
            const text = bubblesOf(event.data?.message?.content) || textOf(event.data?.message?.content)
            if (text) { index.add(id, event.seq, at, 'assistant', text); added += 1 }
          }
        }
      } catch (error) {
        log?.(`search backfill skipped ${entry}: ${(error as Error).message}`)
      }
      // A long history must not hold the boot: give the loop back between files.
      if (++seen % 8 === 0) await new Promise((resolve) => setImmediate(resolve))
    }
  }
  return added
}
