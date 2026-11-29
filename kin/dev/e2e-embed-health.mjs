// The health rule for vectorisation: a queue that waits is not stalled while jobs still complete;
// jobs parked on missing configuration/dependencies are; and once a job completes the finding
// clears. Calls the real rule the host uses, so a change to its thresholds fails here.
// Usage: node dev/e2e-embed-health.mjs        (bundles the rule itself, no build needed)
import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const kinDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
mkdirSync(join(kinDir, '.dev'), { recursive: true })
const bundle = join(kinDir, '.dev', 'embed-health-checks.mjs')
execFileSync(join(kinDir, 'node_modules/.bin/esbuild'),
  ['src/health/checks.ts', '--bundle', '--format=esm', '--platform=node', '--outfile=' + bundle], { cwd: kinDir, stdio: 'inherit' })
const { liveness } = await import(pathToFileURL(bundle).href + '?t=' + Date.now())

const facts = (embeddings) => ({ embeddings })
const stalled = (found) => found.find((finding) => finding.key === 'embeddings-stalled')
const checks = {}

const backlog = { failed_24h: 0, last_failure: null, waiting: 7, oldest_waiting_hours: 14, waiting_config: 0, oldest_waiting_config_hours: null, hours_since_last_complete: 3 }
const stalledFinding = stalled(liveness(facts(backlog), false))
checks['a backlog with no recent success is an error, and says both sides'] = stalledFinding?.level === 'error'
  && stalledFinding.detail.includes('7 条在等') && stalledFinding.detail.includes('最近一次成功在 3 小时前')

checks['a backlog that is still completing is not stalled'] =
  stalled(liveness(facts({ ...backlog, hours_since_last_complete: 0.2 }), false)) === undefined

const parked = stalled(liveness(facts({ failed_24h: 0, last_failure: null, waiting: 0, oldest_waiting_hours: null, waiting_config: 386, oldest_waiting_config_hours: 20, hours_since_last_complete: 26 }), false))
checks['jobs parked on missing configuration are stalled even while other jobs complete'] = parked?.level === 'error'
  && parked.detail.includes('386 条因缺配置') && parked.detail.includes('24 小时失败') === false

checks['after a job completes and the backlog clears, health is ok'] =
  stalled(liveness(facts({ failed_24h: 0, last_failure: null, waiting: 0, oldest_waiting_hours: null, waiting_config: 0, oldest_waiting_config_hours: null, hours_since_last_complete: 0 }), false)) === undefined

checks['a frozen mind does not report its deliberately resting queue'] =
  stalled(liveness(facts(backlog), true)) === undefined

const failures = stalled(liveness(facts({ ...backlog, failed_24h: 2, last_failure: { error: 'HTTP 400' } }), false))
checks['the failure count is part of the detail'] = failures?.detail.includes('24 小时失败 2 次')

for (const [name, ok] of Object.entries(checks)) console.log(`${ok ? '✓' : '✗'} ${name}`)
process.exit(Object.values(checks).every(Boolean) ? 0 : 1)
