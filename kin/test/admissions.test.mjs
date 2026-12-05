import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtempSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const kinRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const tempRoot = mkdtempSync(join(kinRoot, '.test-admissions-'))
const outDir = join(tempRoot, 'dist')
let mod

before(async () => {
  await build({ entryPoints: [join(kinRoot, 'src/contact/admissions.ts')], outdir: outDir, format: 'esm', platform: 'node', bundle: true, packages: 'external' })
  mod = await import(pathToFileURL(join(outDir, 'admissions.js')).href)
})

after(() => {
  rmSync(tempRoot, { recursive: true, force: true })
})

describe('group admission records', () => {
  it('says why a message became or did not become a turn', () => {
    assert.equal(mod.admissionNote({ at: '', kind: 'mention', sender: '小林' }), '小林 @ 了她，接进这一轮')
    assert.equal(mod.admissionNote({ at: '', kind: 'backlog', sender: '小林', pending: 3 }), '小林 没 @，先听着（3 条等 @）')
    assert.equal(mod.admissionNote({ at: '', kind: 'chime' }), '她插了一句')
    assert.equal(mod.admissionNote({ at: '', kind: 'stopped' }), '主人叫停')
  })

  it('keeps only the latest few per conversation', () => {
    let map = {}
    for (const kind of ['mention', 'backlog', 'chime', 'stopped', 'mention', 'backlog', 'chime']) {
      map = mod.appendAdmission(map, 'feishu:chat1', { at: String(Date.now()), kind }, 3)
    }
    assert.deepEqual(map['feishu:chat1'].map((entry) => entry.kind), ['mention', 'backlog', 'chime'])
    assert.deepEqual(map['feishu:other'], undefined)
  })
})
