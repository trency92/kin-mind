// Offline check of a message from someone the directory does not know: she does not answer it (deliberate), but
// it must not vanish in silence — it is kept as a JSON line in <dataDir>/strangers/<day>.jsonl (directory 0700,
// file 0600), counted for her page and health, and noted in the deployment's file log. Synthetic data only.
// Usage: node dev/e2e-strangers.mjs
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { kinDir, repo } from './env.mjs'

const out = join(repo, '.dev', 'e2e-strangers')
rmSync(out, { recursive: true, force: true })
const dataDir = join(out, 'kin-data')
const logPath = join(out, 'kin.log')
mkdirSync(dataDir, { recursive: true })
// The deployment log this check writes to; decided before the bundled modules are loaded.
process.env.KIN_LOG_FILE = logPath

const bundle = join(kinDir, '.strangers-check')
for (const [entry, name] of [['src/contact/conversations.ts', 'conversations'], ['src/contact/strangers.ts', 'strangers'], ['src/log.ts', 'log']]) {
  await build({ entryPoints: [join(kinDir, entry)], outfile: join(bundle, name + '.mjs'), bundle: true, platform: 'node', format: 'esm', packages: 'external' })
}
try {
  const { Conversations } = await import(join(bundle, 'conversations.mjs'))
  const { strangersToday } = await import(join(bundle, 'strangers.mjs'))
  const { fileLogExporter } = await import(join(bundle, 'log.mjs'))

  const saved = {}
  let conversed = 0
  const owner = { id: 'person:person_a', name: '小光', proactive: true, accounts: { wechat: 'wx-owner' } }
  const host = {
    ctx: { get: () => undefined },
    config: { dataDir },
    ready: Promise.resolve(),
    load: (name, empty) => structuredClone(saved[name] ?? empty),
    save: (name, value) => { saved[name] = structuredClone(value) },
    file: (name) => join(dataDir, name),
    log: () => {},
    ms: (duration) => duration,
    conversation: async () => { conversed++; return { sessionId: 'synthetic-session' } },
    mind: { call: async () => ({}) },
  }
  const conversations = new Conversations(host, () => ({ people: [owner], groups: [] }), () => ({}),
    () => undefined, () => {}, () => ({ kind: 'reply' }))

  const at = '2026-11-28T09:36:16.452Z'
  const text = 'synthetic message from someone she does not know'
  conversations.receive({ transport: 'wechat', id: 'stranger-1', chat: 'wx-stranger', sender: 'wx-stranger', senderName: 'Synthetic Stranger', kind: 'direct', text, at })
  await Promise.all(conversations.arrivals.values())

  // Not answered: no conversation opened, nothing queued, no delivery made — only kept.
  assert.equal(conversed, 0, 'a stranger must not open a conversation')
  assert.equal(conversations.pending, false, 'a stranger must not put anything in the send queue')
  assert.equal(conversations.strangers.length, 1, 'the drop is on her page')
  assert.equal(conversations.strangers[0].sender, 'wx-stranger')
  assert.equal(conversations.strangers[0].length, text.length)
  assert.equal(saved['inbox.json'].strangers[0].at, at)
  console.log('✓ a stranger’s message is not answered and opens no conversation')

  // Kept on disk, one JSON line per drop, in a directory only her owner can read.
  const dir = join(dataDir, 'strangers')
  const files = readdirSync(dir)
  assert.equal(files.length, 1)
  assert.match(files[0], /^\d{4}-\d{2}-\d{2}\.jsonl$/)
  assert.equal(statSync(dir).mode & 0o777, 0o700)
  assert.equal(statSync(join(dir, files[0])).mode & 0o777, 0o600)
  const kept = JSON.parse(readFileSync(join(dir, files[0]), 'utf8').trim())
  assert.equal(kept.from, 'wx-stranger')
  assert.equal(kept.transport, 'wechat')
  assert.equal(kept.chat, 'wx-stranger')
  assert.equal(kept.at, at)
  assert.equal(kept.length, text.length)
  assert.equal(kept.files, 0)
  assert.equal(kept.name, 'Synthetic Stranger')
  assert.equal(kept.text, text)
  console.log('✓ the drop is kept in strangers/<day>.jsonl (0700/0600) with who, where, when and how long')

  // What her page and her health read: today's count and the latest drop.
  const today = strangersToday(dir)
  assert.equal(today.count, 1)
  assert.equal(today.last.from, 'wx-stranger')
  console.log('✓ today’s count and the latest drop are readable for her page and health')

  // A second one counts, and a long message keeps only its first words beside its full length.
  const long = 'synthetic '.repeat(50).trim()
  conversations.receive({ transport: 'wechat', id: 'stranger-2', chat: 'wx-stranger', sender: 'wx-stranger', kind: 'direct', text: long, at: '2026-11-28T09:40:00.000Z' })
  await Promise.all(conversations.arrivals.values())
  assert.equal(strangersToday(dir).count, 2)
  assert.equal(strangersToday(dir).last.length, long.length)
  assert.equal([...strangersToday(dir).last.text].length, 200)
  assert.equal(conversations.strangers.length, 1, 'the page keeps one entry per stranger, the newest')
  assert.equal(conversations.strangers[0].length, long.length)
  console.log('✓ every later drop counts too; the kept words stop at 200 characters, the length is the whole message')

  // The deployment's file log: the drop line, and kin’s own logger routed into the same file.
  const logged = readFileSync(logPath, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  const drop = logged.filter((line) => line.event === 'stranger-dropped').at(-1)
  assert.ok(drop, 'the drop is in the file log')
  assert.equal(drop.from, 'wx-stranger')
  assert.equal(drop.transport, 'wechat')
  assert.equal(drop.length, long.length)
  let exporter
  fileLogExporter({ logger: { exporter: (value) => { exporter = value } } }, dataDir)
  exporter.export({ name: 'kin', type: 'info', args: ['synthetic %s line', 'log'] })
  exporter.export({ name: 'not-kin', type: 'info', args: ['not ours'] })
  const lines = readFileSync(logPath, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  assert.equal(lines.at(-1).event, 'log')
  assert.equal(lines.at(-1).message, 'synthetic log line')
  assert.equal(lines.filter((line) => line.message === 'not ours').length, 0)
  console.log('✓ the file log gets a stranger-dropped line, and ctx.logger(‘kin’) is routed into it')
} finally {
  rmSync(bundle, { recursive: true, force: true })
}
