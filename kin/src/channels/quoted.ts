/**
 * A WeChat message that arrives as a quote carries only the quoted message's shell: its platform id and times,
 * no text of its own. The words are found again here: an arrival is kept in her mind's sources under its
 * platform id, and something she sent is kept in the deliveries of the last week.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

/** How much of the quoted message a prefix shows. */
const CHARS = 200
const LABELS: Record<string, string> = { image: '图片', voice: '语音', video: '视频', file: '文件' }

export interface QuoteRoots {
  /** Her mind's database directory: `memory.sqlite3` beside `blobs/`. */
  root: string
  /** Her data directory, where `deliveries.json` lives. */
  dataDir: string
}

/**
 * A quoted message's own words, short and without the local file a media message was saved to — an image is
 * just 「图片」. The bracketed label and its path are what a saved media message reads as (`[图片] /…/1.jpg`).
 */
function summarize(text: string): string | undefined {
  const line = text.trim().replace(/\[(图片|语音|视频|文件)(?:[:：][^\]]*)?\]\s+[~/]\S+/g, '$1').replace(/\s+/g, ' ')
  return line ? Array.from(line).slice(0, CHARS).join('') : undefined
}

interface Delivery {
  parts?: ({ text?: string; kind?: string })[]
  sent?: { platformId?: string }[]
}

/** The text of a quoted WeChat message, looked up by its platform id; undefined when it is no longer kept. */
export function quoteFinder(where: QuoteRoots): (id: string) => string | undefined {
  return (id) => {
    // Only iLink's own numeric ids are stored; a `v1:` local item id names nothing we keep.
    if (!/^\d+$/.test(id)) return undefined
    return arrival(where.root, id) ?? sent(where.dataDir, id)
  }
}

/** What somebody said to her: her mind keeps it under `wechat:<message id>` as the owner's input. */
function arrival(root: string, id: string): string | undefined {
  let db: DatabaseSync | undefined
  try {
    db = new DatabaseSync(join(root, 'memory.sqlite3'), { readOnly: true, timeout: 250 })
    const row = db.prepare(
      "SELECT blob FROM sources WHERE source_key = ? AND namespace = 'kin-owner-input' AND deleted = 0 AND blob IS NOT NULL ORDER BY received_at DESC LIMIT 1",
    ).get(`wechat:${id}`) as { blob?: string } | undefined
    return row?.blob ? summarize(readFileSync(join(root, 'blobs', row.blob), 'utf8')) : undefined
  } catch {
    // No database yet, or one being written right now: a quote is not worth failing an arrival over.
    return undefined
  } finally {
    try { db?.close() } catch { /* already closed */ }
  }
}

/** What she said: deliveries keep each part beside the platform id it was sent under, for a week. */
function sent(dataDir: string, id: string): string | undefined {
  try {
    const all = JSON.parse(readFileSync(join(dataDir, 'deliveries.json'), 'utf8')) as Record<string, Delivery>
    for (const delivery of Object.values(all)) {
      const index = delivery.sent?.findIndex((one) => one.platformId === id) ?? -1
      const part = index >= 0 ? delivery.parts?.[index] : undefined
      if (!part) continue
      if (part.text !== undefined) return summarize(part.text)
      return LABELS[part.kind ?? ''] || undefined
    }
    return undefined
  } catch {
    return undefined
  }
}
