import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const clientDir = resolve(dirname(fileURLToPath(import.meta.url)), '../src/client')

// index.tsx joins every sheet into one <style> in a fixed order. A single unbalanced brace therefore does not
// hurt one rule: it nests every sheet after it, so the browser silently drops chat.css, calendar.css and the
// rest — buttons fall back to native ones and nothing throws. Keep each sheet parseable on its own.
const sheets = () => readdirSync(clientDir).filter((f) => f.endsWith('.css')).sort()

function scan(text) {
  const out = { open: 0, close: 0, comments: 0, firstUnbalanced: undefined }
  let comment = false
  for (let i = 0; i < text.length - 1; i += 1) {
    const pair = text.slice(i, i + 2)
    if (!comment && pair === '/*') { comment = true; i += 1; continue }
    if (comment && pair === '*/') { comment = false; i += 1; continue }
    if (comment) continue
    const ch = text[i]
    if (ch === '{') out.open += 1
    if (ch === '}') {
      out.close += 1
      if (out.close > out.open && out.firstUnbalanced === undefined) out.firstUnbalanced = i
    }
  }
  if (comment) out.comments += 1
  return out
}

describe('her stylesheets', () => {
  it('every sheet balances its braces, so joining them cannot swallow the ones after it', () => {
    for (const sheet of sheets()) {
      const report = scan(readFileSync(join(clientDir, sheet), 'utf8'))
      assert.equal(report.comments, 0, `${sheet} leaves a comment open`)
      assert.equal(report.open, report.close, `${sheet} has ${report.open} '{' and ${report.close} '}'`)
      assert.equal(report.firstUnbalanced, undefined, `${sheet} closes a block it never opened`)
    }
  })

  it('no sheet opens a block and starts the next selector on the line right after', () => {
    // `.sel {` followed by another rule line is what a lost declaration body looks like; declarations never do that.
    for (const sheet of sheets()) {
      const lines = readFileSync(join(clientDir, sheet), 'utf8').split('\n')
      for (let i = 0; i < lines.length - 1; i += 1) {
        const line = lines[i].trim()
        const next = lines[i + 1].trim()
        if (!line.endsWith('{') || line.startsWith('@')) continue
        if (!next || next.startsWith(('/*', '*', '--'))) continue
        if (next.endsWith('{') || next.endsWith(',')) {
          assert.fail(`${sheet}:${i + 2} · "${line}" has no body before "${next}"`)
        }
      }
    }
  })

  it('the sheets index.tsx joins are the ones on disk', () => {
    const index = readFileSync(join(clientDir, 'index.tsx'), 'utf8')
    const joined = new Set([...index.matchAll(/import \w+ from '\.\/([\w-]+\.css)'/g)].map((m) => m[1]))
    const others = new Set(sheets())
    assert.deepEqual([...joined].sort(), [...others].sort())
  })
})
