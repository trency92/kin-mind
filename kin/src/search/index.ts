/**
 * Her own words, searchable.
 *
 * The session log keeps every event it ever wrote — compaction only shadows a range — so this index is a cache over
 * that log, never a second source of truth: it can be rebuilt from the sessions at any time, and losing it costs
 * nothing. That is what lets compaction be aggressive: what it drops from the surface is still one search away.
 *
 * Lexical only, on purpose. Her memories are recalled and injected on every turn (the preset's `memory-context`
 * carries the bge-m3 vectors and the reranker), so the semantic half of "what did we say about that" is already
 * covered; what the transcript index adds is the exact words, and for those two-character tokens beat an embedding
 * call. A vector channel here would repeat the recall path and put a remote call on every message and every query.
 *
 * Chinese has no spaces, and SQLite's trigram tokenizer cannot match a two-character word (most of her words), so
 * each message is also stored as two-character tokens for FTS5 to match; a one-character query falls back to a
 * bounded scan of the text itself.
 */
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'

const FILE = 'search.sqlite'

/** Two-character tokens over letters and digits; single characters keep their own token. */
export function grams(text: string): string {
  const cleaned = text.replace(/[^\p{L}\p{N}]+/gu, ' ')
  const out: string[] = []
  for (const run of cleaned.split(' ')) {
    if (!run) continue
    const characters = [...run]
    if (characters.length === 1) {
      out.push(characters[0]!)
      continue
    }
    for (let index = 0; index + 1 < characters.length; index++) {
      out.push(characters[index]! + characters[index + 1]!)
    }
  }
  return out.join(' ')
}

export interface Hit {
  session: string
  seq: number
  at: string
  role: 'user' | 'assistant'
  text: string
}

const SCHEMA = `
create table if not exists messages (
  id integer primary key,
  session text not null,
  seq integer not null,
  at text not null,
  role text not null,
  text text not null,
  grams text not null,
  unique (session, seq)
);
create virtual table if not exists messages_fts using fts5(grams, content='messages', content_rowid='id');
create trigger if not exists messages_ai after insert on messages begin
  insert into messages_fts (rowid, grams) values (new.id, new.grams);
end;
create trigger if not exists messages_ad after delete on messages begin
  insert into messages_fts (messages_fts, rowid, grams) values ('delete', old.id, old.grams);
end;
create trigger if not exists messages_au after update on messages begin
  insert into messages_fts (messages_fts, rowid, grams) values ('delete', old.id, old.grams);
  insert into messages_fts (rowid, grams) values (new.id, new.grams);
end;
create table if not exists meta (key text primary key, value text not null);
`

export class SearchIndex {
  private readonly db: DatabaseSync

  constructor(dataDir: string) {
    const path = dataDir === ':memory:' ? ':memory:' : join(dataDir, FILE)
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
    this.db = new DatabaseSync(path)
    this.db.exec(SCHEMA)
  }

  /** One message as the log has it. The same (session, seq) is rewritten, never duplicated. */
  add(session: string, seq: number, at: string, role: 'user' | 'assistant', text: string): void {
    const body = text.replace(/\s+/g, ' ').trim()
    if (!body) return
    this.db.prepare(`insert into messages (session, seq, at, role, text, grams) values (?, ?, ?, ?, ?, ?)
      on conflict (session, seq) do update set at = excluded.at, role = excluded.role,
        text = excluded.text, grams = excluded.grams`)
      .run(session, seq, at, role, body, grams(body))
  }

  /** What she (or he) said, newest first; a one-character query scans the text instead of the tokens. */
  search(query: string, options: { session?: string; limit?: number } = {}): Hit[] {
    const text = query.trim()
    if (!text) return []
    const limit = Math.min(Math.max(options.limit ?? 20, 1), 200)
    const tokens = grams(text)
    // A one-character query has no pair to match — a lone character is a token only when it stands alone in the
    // text — so it scans the text itself, bounded by the limit.
    if (tokens && [...text].length > 1) {
      const sql = `select m.session as session, m.seq as seq, m.at as at, m.role as role, m.text as text
        from messages_fts f join messages m on m.id = f.rowid
        where messages_fts match ?${options.session ? ' and m.session = ?' : ''}
        order by f.rank limit ?`
      return this.db.prepare(sql)
        .all(...(options.session ? [tokens, options.session, limit] : [tokens, limit])) as unknown as Hit[]
    }
    const sql = `select session, seq, at, role, text from messages
      where text like ?${options.session ? ' and session = ?' : ''}
      order by seq desc limit ?`
    return this.db.prepare(sql)
      .all(...(options.session ? [`%${text}%`, options.session, limit] : [`%${text}%`, limit])) as unknown as Hit[]
  }

  /** How many messages are indexed, per session or in all. */
  size(session?: string): number {
    const row = (session
      ? this.db.prepare('select count(*) as n from messages where session = ?').get(session)
      : this.db.prepare('select count(*) as n from messages').get()) as { n: number }
    return Number(row.n)
  }

  /** Whether a one-time backfill over the session logs has already run. */
  get backfilled(): boolean {
    const row = this.db.prepare("select value from meta where key = 'backfilled'").get() as { value?: string } | undefined
    return row?.value === '1'
  }

  markBackfilled(): void {
    this.db.prepare("insert into meta (key, value) values ('backfilled', '1') on conflict (key) do update set value = '1'").run()
  }

  close(): void {
    this.db.close()
  }
}
