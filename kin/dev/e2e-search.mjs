// Offline check of her own-words index: two-character Chinese words have to be findable (SQLite's trigram
// tokenizer cannot match them), a session filter has to narrow, the same (session, seq) must be rewritten rather than
// duplicated, and a backfill over the raw session logs must pick up her sessions only.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { build } from 'esbuild'

const kin = new URL('..', import.meta.url).pathname
const out = mkdtempSync(join(kin, '.search-'))
const root = mkdtempSync(join(kin, '.search-sessions-'))
const checks = []
const check = (name, run) => {
  try { run(); checks.push([name, true]) } catch (error) { checks.push([name, error]) }
}

try {
  await build({ entryPoints: [join(kin, 'src/search/index.ts')], outfile: join(out, 'index.mjs'), format: 'esm', platform: 'node', bundle: true, packages: 'external' })
  await build({ entryPoints: [join(kin, 'src/search/backfill.ts')], outfile: join(out, 'backfill.mjs'), format: 'esm', platform: 'node', bundle: true, packages: 'external' })
  const { SearchIndex, grams } = await import(join(out, 'index.mjs'))
  const { backfill } = await import(join(out, 'backfill.mjs'))

  const index = new SearchIndex(':memory:')
  index.add('app', 1, '2026-11-30T13:00:00Z', 'user', '今天加班有点累，想早点睡')
  index.add('app', 2, '2026-11-30T13:01:00Z', 'assistant', '辛苦你了，今晚早点睡，明天我提醒你带笔记本')
  index.add('wechat:c1', 3, '2026-11-20T10:00:00Z', 'user', '周五要把蓝色笔记本带上')
  index.add('app', 4, '2026-11-30T21:00:00Z', 'assistant', 'The quarterly review covers latency and cost.')

  check('a two-character Chinese word is found', () => {
    const hits = index.search('早点')
    assert.equal(hits.length, 2, JSON.stringify(hits))
    assert.ok(hits.every((hit) => hit.text.includes('早点')))
  })
  check('a three-character word narrows to its own message', () => {
    const hits = index.search('笔记本')
    assert.equal(hits.length, 2)
    assert.ok(hits.some((hit) => hit.session === 'wechat:c1'))
  })
  check('English words are found', () => {
    assert.equal(index.search('latency').length, 1)
  })
  check('a single character falls back to a bounded scan', () => {
    const hits = index.search('累')
    assert.ok(hits.length >= 1)
    assert.ok(hits.every((hit) => hit.text.includes('累')))
  })
  check('a session filter narrows', () => {
    const hits = index.search('笔记本', { session: 'wechat:c1' })
    assert.equal(hits.length, 1)
    assert.equal(hits[0].session, 'wechat:c1')
  })
  check('the same (session, seq) is rewritten, not duplicated', () => {
    const before = index.size()
    index.add('app', 1, '2026-12-01T00:00:00Z', 'user', '今天加班不算太累，想早点睡')
    assert.equal(index.size(), before)
    assert.equal(index.search('不算').length, 1)
    assert.equal(index.search('有点累').length, 0)
  })
  check('grams keep two-character pairs and single characters', () => {
    const tokens = grams('早点睡 ok')
    assert.deepEqual(tokens.split(' '), ['早点', '点睡', 'ok'])
  })
  check('an empty query returns nothing', () => {
    assert.deepEqual(index.search('   '), [])
  })

  // A backfill reads only her sessions, and both of her own words and the ones a reply tool carried.
  const write = (workspace, preset, id, events) => {
    const dir = join(root, workspace, id)
    mkdirSync(dir, { recursive: true })
    const body = [{ type: 'session', version: 4, id, agentPreset: preset }, ...events].map((event) => JSON.stringify(event)).join('\n') + '\n'
    writeFileSync(join(dir, 'body.jsonl'), body)
    execFileSync('zstd', ['-q', '-f', join(dir, 'body.jsonl'), '-o', join(dir, 'session.v4.jsonl.zstd')])
  }
  write('workspace-kin', 'kin', 'session-a', [
    { type: 'user/message', seq: 1, time: 1_790_000_000_000, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '记得周五带蓝色笔记本' }] } },
    { type: 'assistant/message', seq: 2, time: 1_790_000_001_000, data: { message: { content: [{ type: 'tool-call', name: 'kin_reply', arguments: JSON.stringify({ private_note: '记下了', action: 'send', bubbles: [{ text: '好，我记着周五的笔记本' }] }) }] } } },
  ])
  write('workspace-standard', 'standard', 'session-b', [
    { type: 'user/message', seq: 1, time: 1_790_000_000_000, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '这是一段不属于她的编码会话' }] } },
  ])
  const backfillIndex = new SearchIndex(':memory:')
  const added = await backfill(backfillIndex, root)
  check('a backfill indexes her session and skips a coding one', () => {
    assert.equal(added, 2, `added=${added}`)
    assert.equal(backfillIndex.search('笔记本').length, 2)
    assert.equal(backfillIndex.search('编码会话').length, 0)
  })
  check('the words a reply tool carried are searchable too', () => {
    const hits = backfillIndex.search('我记着周五')
    assert.equal(hits.length, 1)
    assert.equal(hits[0].role, 'assistant')
  })

  for (const [name, ok] of checks) console.log(`${ok === true && !(ok instanceof Error) ? '✓' : '✗'} ${name}${ok instanceof Error ? `\n${ok.stack}` : ''}`)
  process.exit(checks.every(([, ok]) => ok === true) ? 0 : 1)
} finally {
  rmSync(out, { recursive: true, force: true })
  rmSync(root, { recursive: true, force: true })
}
