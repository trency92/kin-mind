import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtempSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const kinRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const tempRoot = mkdtempSync(join(kinRoot, '.test-timeline-'))
const outDir = join(tempRoot, 'dist')
let mod

before(async () => {
  await build({ entryPoints: [join(kinRoot, 'src/timeline.ts')], outdir: outDir, format: 'esm', platform: 'node', bundle: true, packages: 'external' })
  mod = await import(pathToFileURL(join(outDir, 'timeline.js')).href)
})

after(() => {
  rmSync(tempRoot, { recursive: true, force: true })
})

describe('the reply timeline', () => {
  it('records which route answered and which ones it fell back from', () => {
    const timeline = new mod.Timeline()
    timeline.begin('s1', 'app')
    timeline.mark('s1', 'spoke')
    timeline.route('s1', 'opencode-go/deepseek', [
      { route: 'ssll/grok', reason: '401 令牌无效' },
      { route: 'ssll/grok', reason: '重复的一次' },
    ])
    timeline.rest('s1', false)
    const [reply] = timeline.list()
    assert.equal(reply.route, 'opencode-go/deepseek')
    assert.deepEqual(reply.failed, [{ route: 'ssll/grok', reason: '401 令牌无效' }])
  })

  it('does not list the answering route as a fallback', () => {
    const timeline = new mod.Timeline()
    timeline.begin('s2', 'wechat:c1')
    timeline.mark('s2', 'spoke')
    timeline.failed('s2', [{ route: 'a/b', reason: 'timeout' }])
    timeline.route('s2', 'a/b', [{ route: 'a/b', reason: 'timeout' }])
    timeline.rest('s2', true)
    timeline.landed('s2')
    const [reply] = timeline.list()
    assert.equal(reply.route, 'a/b')
    assert.equal(reply.failed, undefined)
  })

  it('starts a new reply once the last one was spoken', () => {
    const timeline = new mod.Timeline()
    timeline.begin('s3', 'app')
    timeline.mark('s3', 'spoke')
    timeline.rest('s3', false)
    timeline.begin('s3', 'app')
    timeline.rest('s3', false)
    assert.equal(timeline.list().length, 2)
  })
})
