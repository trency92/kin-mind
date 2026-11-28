/**
 * Someone the directory does not know. She does not answer them — that is deliberate — but a message must not
 * disappear in silence: each drop is a JSON line in `<dataDir>/strangers/<day>.jsonl` (the directory 0700, the
 * file 0600), so who, where, when and how much stays readable, her page and health count today's drops, and the
 * deployment log gets one line beside it.
 */
import { appendFileSync, chmodSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Inbound } from '../channels/transport.js'
import { appendLog } from '../log.js'

/** Characters of the message kept beside the count: enough to recognise a real stranger, not a whole conversation. */
const KEEP_CHARS = 200

export interface Dropped {
  /** When it arrived, as the platform stamped it. */
  at: string
  from: string
  transport: string
  chat: string
  kind: string
  /** How many characters were said (the files are counted apart). */
  length: number
  files: number
  name?: string
  /** The first words only (at most 200 characters); absent for an empty message. */
  text?: string
}

const pad = (value: number) => String(value).padStart(2, '0')
/** The day a drop belongs to, in this machine's time zone (the owner's day, not UTC's). */
export const dayOf = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`

export class Strangers {
  constructor(private readonly dir: string, private readonly log: string) {}

  /** Keep one dropped message and return the entry kept; never throws. */
  keep(message: Inbound, now = new Date()): Dropped {
    const text = message.text ?? ''
    const dropped: Dropped = {
      at: message.at,
      from: message.sender,
      transport: message.transport,
      chat: message.chat,
      kind: message.kind,
      length: [...text].length,
      files: message.files?.length ?? 0,
      ...(message.senderName ? { name: message.senderName } : {}),
      ...(text ? { text: [...text].slice(0, KEEP_CHARS).join('') } : {}),
    }
    try {
      mkdirSync(this.dir, { recursive: true, mode: 0o700 })
      chmodSync(this.dir, 0o700)
      appendFileSync(join(this.dir, `${dayOf(now)}.jsonl`), JSON.stringify(dropped) + '\n', { mode: 0o600 })
    } catch { /* the log line below still says it happened */ }
    appendLog(this.log, 'stranger-dropped', {
      from: dropped.from, transport: dropped.transport, chat: dropped.chat, kind: dropped.kind,
      length: dropped.length, files: dropped.files, at: dropped.at,
    })
    return dropped
  }
}

/** Today's drops, for her page and health: how many, and what the latest one was. */
export function strangersToday(dir: string, now = new Date()): { count: number; last?: Dropped } {
  try {
    const lines = readFileSync(join(dir, `${dayOf(now)}.jsonl`), 'utf8').split('\n').filter(Boolean)
    if (!lines.length) return { count: 0 }
    return { count: lines.length, last: JSON.parse(lines.at(-1)!) as Dropped }
  } catch {
    return { count: 0 }
  }
}
