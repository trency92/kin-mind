import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtempSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const kinRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const tempRoot = mkdtempSync(join(kinRoot, '.test-closing-'))
const outDir = join(tempRoot, 'dist')
let mod

before(async () => {
  await build({ entryPoints: [join(kinRoot, 'src/steward/closing.ts')], outdir: outDir, format: 'esm', platform: 'node', bundle: true, packages: 'external' })
  mod = await import(pathToFileURL(join(outDir, 'closing.js')).href)
})

after(() => {
  rmSync(tempRoot, { recursive: true, force: true })
})

const contract = (over = {}) => JSON.stringify({
  summary: '整理好了', artifacts: ['out/a.txt'], verification: ['核对过文件数'], remaining: [], ...over,
})

describe('the delegated closing contract', () => {
  it('reads the last contract after its marker and keeps the words before it', () => {
    const text = `做完了。\nKIN_RESULT ${contract()}`
    assert.deepEqual(mod.closingResult(text), {
      summary: '整理好了', artifacts: ['out/a.txt'], verification: ['核对过文件数'], remaining: [], method: '',
    })
    assert.equal(mod.stripClosing(text), '做完了。')
  })

  it('ignores an unmarked or malformed object', () => {
    assert.equal(mod.closingResult('{"summary":"没有标记"}'), undefined)
    assert.equal(mod.closingResult('KIN_RESULT {broken'), undefined)
    assert.equal(mod.closingResult('KIN_RESULT {"summary":42}'), undefined)
    assert.equal(mod.closingResult('KIN_RESULT {"summary":"x","artifacts":[],"verification":["a"],"remaining":"还有"}'), undefined)
  })

  it('keeps ordinary words that merely mention the marker', () => {
    const text = '我在文档里写了 KIN_RESULT 这个标记，剩下的照旧。'
    assert.equal(mod.closingResult(text), undefined)
    assert.equal(mod.stripClosing(text), text)
  })

  it('counts only real artifacts, named checks and no remaining work', () => {
    const closing = mod.closingResult('KIN_RESULT ' + contract())
    assert.equal(mod.verifiedClosing(closing, () => true), true)
    assert.equal(mod.verifiedClosing(closing, () => false), false)
    const unfinished = mod.closingResult('KIN_RESULT ' + contract({ remaining: ['还没测'] }))
    assert.equal(mod.verifiedClosing(unfinished, () => true), false)
    const unchecked = mod.closingResult('KIN_RESULT ' + contract({ verification: [] }))
    assert.equal(mod.verifiedClosing(unchecked, () => true), false)
  })

  it('takes the last marker, so an example earlier in the message does not win', () => {
    const text = `模板是 KIN_RESULT ${contract({ summary: '示例' })}\n实际：KIN_RESULT ${contract()}`
    assert.equal(mod.closingResult(text).summary, '整理好了')
  })

  it('carries the one method id the worker says it followed', () => {
    assert.equal(mod.closingResult('KIN_RESULT ' + contract({ method: 'procedure_9' })).method, 'procedure_9')
    assert.equal(mod.closingResult('KIN_RESULT ' + contract({ method: 9 })), undefined)
  })
})
