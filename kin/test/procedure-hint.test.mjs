import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtempSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const kinRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const tempRoot = mkdtempSync(join(kinRoot, '.test-procedure-'))
const outDir = join(tempRoot, 'dist')
let mod

before(async () => {
  await build({
    entryPoints: [join(kinRoot, 'src/steward/procedures.ts')],
    outdir: outDir,
    format: 'esm',
    platform: 'node',
    bundle: true,
    packages: 'external',
  })
  mod = await import(pathToFileURL(join(outDir, 'procedures.js')).href)
})

after(() => {
  rmSync(tempRoot, { recursive: true, force: true })
})

const method = (over = {}) => ({
  id: 'procedure_1',
  status: 'active', executable: true, title: '整理资料先核对目录和命名',
  applicable_when: '要把一批文件归档时', steps: ['先看目录结构', '再按日期命名', '最后核对数量'],
  ...over,
})

describe('what a worker is told about her learned methods', () => {
  it('offers an active method whose words overlap the task', () => {
    const hint = mod.procedureHint([method()], '帮我把这批 PDF 文件整理归档')
    assert.match(hint, /整理资料先核对目录和命名/)
    assert.match(hint, /1\. 先看目录结构/)
    assert.match(hint, /先核对这次的前提/)
    assert.deepEqual(mod.procedureIds([method()], '帮我把这批 PDF 文件整理归档'), ['procedure_1'])
    assert.deepEqual(mod.procedureIds([method({ status: 'candidate' })], '帮我把这批 PDF 文件整理归档'), [])
  })

  it('never offers an unverified or gated method', () => {
    assert.equal(mod.procedureHint([method({ status: 'candidate' })], '帮我把这批 PDF 文件整理归档'), '')
    assert.equal(mod.procedureHint([method({ executable: false })], '帮我把这批 PDF 文件整理归档'), '')
  })

  it('stays quiet when the method is about something else', () => {
    assert.equal(mod.procedureHint([method()], '查一下明天会不会下雨'), '')
  })

  it('caps steps and the whole hint', () => {
    const many = method({ steps: Array.from({ length: 12 }, (_, index) => `第${index + 1}步整理文件并核对` ) })
    const hint = mod.procedureHint([many], '整理文件归档')
    assert.doesNotMatch(hint, /6\./)
    assert.ok(hint.length <= 1500)
  })

  it('offers one candidate as an explicit experiment, never as proven practice', () => {
    const offer = mod.candidateOffer([method({ status: 'candidate', executable: false, offerable: true })], '帮我把这批 PDF 文件整理归档')
    assert.equal(offer.id, 'procedure_1')
    assert.match(offer.hint, /还没转正/)
    assert.match(offer.hint, /id: procedure_1/)
    assert.equal(mod.candidateOffer([method({ status: 'candidate', executable: false })], '帮我把这批 PDF 文件整理归档').id, undefined)
    assert.equal(mod.candidateOffer([method()], '帮我把这批 PDF 文件整理归档').id, undefined)
    const stale = method({ id: 'procedure_stale', status: 'candidate', offerable: false,
      title: '整理这批 PDF 文件归档先核对目录结构再按日期命名最后核对数量' })
    const fresh = method({ id: 'procedure_fresh', status: 'candidate', offerable: true, title: '整理归档文件' })
    assert.equal(mod.candidateOffer([stale, fresh], '帮我把这批 PDF 文件整理归档').id, 'procedure_fresh')
  })

  it('ignores a task too short to judge', () => {
    assert.equal(mod.matchable('嗯'), false)
    assert.equal(mod.matchable('帮我把这批 PDF 文件整理归档'), true)
    assert.equal(mod.procedureHint([method()], '嗯'), '')
  })

  it('survives malformed stored fields instead of failing the hand-off', () => {
    const broken = [
      null,
      { status: 'active', executable: true, title: 42, applicable_when: {}, steps: '不是数组', counterexamples: 7 },
      method({ steps: [null, 3, '先看目录结构'] }),
    ]
    assert.doesNotThrow(() => mod.procedureHint(broken, '帮我把这批 PDF 文件整理归档'))
    assert.match(mod.procedureHint([broken[2]], '帮我把这批 PDF 文件整理归档'), /先看目录结构/)
  })
})
