import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtempSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const kinRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const tempRoot = mkdtempSync(join(kinRoot, '.test-speech-'))
const outDir = join(tempRoot, 'dist')
let mod

before(async () => {
  await build({ entryPoints: [join(kinRoot, 'src/client/speech.ts')], outdir: outDir, format: 'esm', platform: 'node', bundle: true, packages: 'external' })
  mod = await import(pathToFileURL(join(outDir, 'speech.js')).href)
})

after(() => {
  rmSync(tempRoot, { recursive: true, force: true })
})

describe('cutting a reply into spoken pieces', () => {
  it('keeps whole sentences and starts on the first one', () => {
    const chunks = mod.speechChunks('先别急。我这就看看，等我一下。好了，找到了。', 12)
    assert.deepEqual(chunks, ['先别急。', '我这就看看，等我一下。', '好了，找到了。'])
  })

  it('packs short sentences up to the limit instead of one request per sentence', () => {
    const chunks = mod.speechChunks('一。二。三。四。', 6)
    assert.deepEqual(chunks, ['一。二。三。', '四。'])
  })

  it('splits a sentence that is longer than the limit', () => {
    const long = '嗯'.repeat(25)
    const chunks = mod.speechChunks(long, 10)
    assert.deepEqual(chunks.map((chunk) => chunk.length), [10, 10, 5])
    assert.equal(chunks.join(''), long)
  })

  it('splits English sentences but keeps decimals whole', () => {
    assert.deepEqual(mod.speechChunks('First sentence. Second sentence.', 20), ['First sentence.', 'Second sentence.'])
    assert.deepEqual(mod.speechChunks('pi is 3.14159 exactly.', 100), ['pi is 3.14159 exactly.'])
  })

  it('has nothing to say for blank text', () => {
    assert.deepEqual(mod.speechChunks('  \n '), [])
  })
})
