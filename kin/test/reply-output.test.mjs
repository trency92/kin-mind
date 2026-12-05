import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtempSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const kinRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const tempRoot = mkdtempSync(join(kinRoot, '.test-reply-'))
const outDir = join(tempRoot, 'dist')
let reply

const envelope = { private_note: '嗯', action: 'send', bubbles: [{ text: '我在' }] }

before(async () => {
  await build({
    entryPoints: [join(kinRoot, 'src/reply-output.ts')],
    outdir: outDir,
    format: 'esm',
    platform: 'node',
    bundle: true,
    packages: 'external',
  })
  reply = await import(pathToFileURL(join(outDir, 'reply-output.js')).href)
})

after(() => {
  rmSync(tempRoot, { recursive: true, force: true })
})

function refused(text, contains) {
  assert.throws(() => reply.parseReply(text), (error) => {
    assert.equal(error.code, 'INVALID_REPLY_ENVELOPE')
    if (contains) assert.match(error.message, new RegExp(contains))
    return true
  })
}

describe('reply envelope: packaging faults are repaired, meaning is not', () => {
  it('accepts the exact contract', () => {
    assert.deepEqual(reply.parseReply(JSON.stringify(envelope)), envelope)
  })

  it('accepts a fenced block', () => {
    assert.deepEqual(reply.parseReply('```json\n' + JSON.stringify(envelope) + '\n```'), envelope)
  })

  it('accepts words before and after the object', () => {
    assert.deepEqual(reply.parseReply('好，这就说：\n' + JSON.stringify(envelope) + '\n就这样。'), envelope)
  })

  it('accepts a trailing comma before } and ]', () => {
    const text = '{"private_note":"嗯","action":"send","bubbles":[{"text":"我在"},],}'
    assert.deepEqual(reply.parseReply(text), envelope)
  })

  it('accepts a fenced block with a trailing comma', () => {
    const text = '```json\n{"private_note":"嗯","action":"send","bubbles":[{"text":"我在"},],}\n```'
    assert.deepEqual(reply.parseReply(text), envelope)
  })

  it('does not let braces inside words end the object', () => {
    // The words before the object force the balance scan; plain JSON.parse would never run it.
    const text = '嗯：\n' + '{"private_note":"她说}就走了","action":"send","bubbles":[{"text":"{不是括号}"}]}'
    assert.deepEqual(reply.parseReply(text), { private_note: '她说}就走了', action: 'send', bubbles: [{ text: '{不是括号}' }] })
  })

  it('keeps commas inside strings while removing a real trailing comma', () => {
    const text = '好：\n' + '{"private_note":"","action":"send","bubbles":[{"text":"一,}二"},],}'
    assert.deepEqual(reply.parseReply(text), { private_note: '', action: 'send', bubbles: [{ text: '一,}二' }] })
  })

  it('still refuses a truncated object', () => {
    refused('{"private_note":"嗯","action":"send","bubbles":[{"text":"我', '必须是完整 JSON')
  })

  it('still refuses a parsed object that breaks the contract', () => {
    refused('{"private_note":"嗯","action":"send","bubbles":[]}', 'send 须有气泡')
    refused('{"private_note":"嗯","action":"send","bubbles":[{"text":"我在"}],"extra":1}', '字段不匹配')
  })

  it('still refuses text with no object at all', () => {
    refused('我在呢', '必须是完整 JSON')
  })

  it('accepts silence only with no bubbles', () => {
    const silent = { private_note: '', action: 'silent', bubbles: [] }
    assert.deepEqual(reply.parseReply(JSON.stringify(silent)), silent)
    refused('{"private_note":"","action":"silent","bubbles":[{"text":"在"}]}', 'silent 须为空数组')
  })
})
