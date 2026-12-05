/**
 * What her model calls spent: calls and tokens by local day, lane and route.
 *
 * Every call KIN makes goes through `KinModel` (`kin/chat` for her replies, `kin/task` for helpers,
 * reviews and compaction), so one ledger there sees the whole bill — including Core's own calls,
 * which come back through the bridge on the task lane.
 *
 * Tokens, not money: a route's price is configured in DSH, not here. What this is for is the shape
 * of the spend — which lane grew, whether the cache is being hit, and whether a day's context
 * ballooned — before the provider's invoice says so.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { TokenUsage } from '@deepseek-ai/dsh-llm'

export interface Totals {
  calls: number
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

export interface Spend extends Totals {
  models: Record<string, Totals>
}

/** lane -> spend. */
export type Day = Record<string, Spend>

const DAYS_KEPT = 60
const FLUSH_AFTER_MS = 5_000

const empty = (): Totals => ({ calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 })

function add(into: Totals, usage: TokenUsage): void {
  into.calls += 1
  into.input += usage.inputTokens || 0
  into.output += usage.outputTokens || 0
  into.cacheRead += usage.cacheReadTokens || 0
  into.cacheWrite += usage.cacheWriteTokens || 0
}

/** Counters read from disk are untrusted: a missing or non-finite one starts at zero, not NaN. */
function repair(value: Totals): void {
  for (const field of ['calls', 'input', 'output', 'cacheRead', 'cacheWrite'] as const) {
    if (typeof value[field] !== 'number' || !Number.isFinite(value[field])) value[field] = 0
  }
}

function dayKey(at: Date): string {
  const month = String(at.getMonth() + 1).padStart(2, '0')
  const day = String(at.getDate()).padStart(2, '0')
  return `${at.getFullYear()}-${month}-${day}`
}

const totalOf = (spend: Spend | undefined): Totals => {
  const num = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : 0
  if (!spend || typeof spend !== 'object') return empty()
  return { calls: num(spend.calls), input: num(spend.input), output: num(spend.output),
    cacheRead: num(spend.cacheRead), cacheWrite: num(spend.cacheWrite) }
}

/** What one day actually moved through the model: uncached input, cached input, and output. */
const spent = (total: Totals) => total.input + total.output + total.cacheRead + total.cacheWrite

/** A daily token ceiling and what the last crossing did. `limit` 0 means off. */
export interface Budget {
  limit: number
  degradedOn?: string
  capacityBefore?: number
}

export interface UsageSummary {
  /** The last `days` days, oldest first, including days with no call. */
  days: { date: string; total: Totals }[]
  today: Totals
  window: Totals
  lanes: Record<string, Totals>
  models: { route: string; total: Totals }[]
  /** Share of prompt tokens that came from the cache rather than being written or paid in full. */
  cacheHit: number
  budget: Budget & { over: boolean }
}

export class UsageLedger {
  private days: Record<string, Day> = {}
  private budget: Budget = { limit: 0 }
  private timer?: NodeJS.Timeout
  private dirty = false
  private closed = false

  constructor(private readonly file: string, private readonly log: (message: string) => void = () => {}) {
    try {
      if (existsSync(file)) {
        const saved = JSON.parse(readFileSync(file, 'utf8')) as { days?: Record<string, Day>; budget?: Budget }
        if (saved?.days && typeof saved.days === 'object') this.days = saved.days
        if (saved?.budget && typeof saved.budget === 'object') {
          const limit = Number(saved.budget.limit)
          this.budget = { limit: Number.isFinite(limit) && limit > 0 ? limit : 0,
            ...(typeof saved.budget.degradedOn === 'string' ? { degradedOn: saved.budget.degradedOn } : {}),
            ...(Number.isFinite(Number(saved.budget.capacityBefore)) ? { capacityBefore: Number(saved.budget.capacityBefore) } : {}) }
        }
      }
    } catch (error) {
      // Telemetry that cannot be read is started over, never allowed to break a turn.
      this.log('usage ledger unreadable: ' + (error as Error).message)
      this.days = {}
    }
  }

  /** The owner's daily ceiling, in tokens; 0 turns it off. The governor restores capacity if it was lowered. */
  setBudget(limit: number): void {
    this.budget = { ...this.budget, limit: Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 0 }
    this.dirty = true
    this.flush()
  }

  /** What the governor changed when the day's ceiling was crossed. */
  setBudgetState(state: { degradedOn?: string; capacityBefore?: number }): void {
    this.budget = { ...this.budget, ...state }
    if (!state.degradedOn) delete this.budget.degradedOn
    if (state.capacityBefore === undefined) delete this.budget.capacityBefore
    this.dirty = true
    this.flush()
  }

  record(lane: string, provider: string, model: string, usage: TokenUsage, at = new Date()): void {
    if (this.closed) return
    try {
      const key = dayKey(at)
      const day = this.days[key] && typeof this.days[key] === 'object' && !Array.isArray(this.days[key])
        ? this.days[key] : (this.days[key] = {})
      let spend = day[lane]
      if (!spend || typeof spend !== 'object' || Array.isArray(spend)) spend = day[lane] = { ...empty(), models: {} }
      if (!spend.models || typeof spend.models !== 'object' || Array.isArray(spend.models)) spend.models = {}
      repair(spend)
      add(spend, usage)
      const route = `${provider}/${model}`
      let perRoute = spend.models[route]
      if (!perRoute || typeof perRoute !== 'object') perRoute = spend.models[route] = empty()
      repair(perRoute)
      add(perRoute, usage)
      this.dirty = true
      this.timer ??= setTimeout(() => { this.timer = undefined; this.flush() }, FLUSH_AFTER_MS)
      this.timer.unref()
    } catch (error) {
      // A malformed ledger is telemetry's problem, never the turn's.
      this.log('usage ledger ignored a malformed entry: ' + (error as Error).message)
    }
  }

  summary(days = 7, at = new Date()): UsageSummary {
    const series: { date: string; total: Totals }[] = []
    const window = empty()
    const lanes: Record<string, Totals> = {}
    const models = new Map<string, Totals>()
    for (let back = days - 1; back >= 0; back--) {
      const when = new Date(at.getFullYear(), at.getMonth(), at.getDate() - back)
      const key = dayKey(when)
      const saved = this.days[key]
      const day = saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {}
      const total = empty()
      for (const [lane, spend] of Object.entries(day)) {
        if (!spend || typeof spend !== 'object' || Array.isArray(spend)) continue
        const part = totalOf(spend)
        for (const field of Object.keys(total) as (keyof Totals)[]) {
          total[field] += part[field]
          window[field] += part[field]
        }
        const laneTotal = (lanes[lane] ??= empty())
        for (const field of Object.keys(laneTotal) as (keyof Totals)[]) laneTotal[field] += part[field]
        for (const [route, routeSpend] of Object.entries(spend.models ?? {})) {
          if (!routeSpend || typeof routeSpend !== 'object' || Array.isArray(routeSpend)) continue
          const routeTotal = models.get(route) ?? empty()
          const per = totalOf(routeSpend as Spend)
          for (const field of Object.keys(routeTotal) as (keyof Totals)[]) routeTotal[field] += per[field]
          models.set(route, routeTotal)
        }
      }
      series.push({ date: key, total })
    }
    const prompt = window.input + window.cacheRead + window.cacheWrite
    const today = series.at(-1)?.total ?? empty()
    return {
      days: series,
      today,
      window,
      lanes,
      models: [...models.entries()]
        .map(([route, total]) => ({ route, total }))
        .sort((left, right) => (right.total.input + right.total.output) - (left.total.input + left.total.output)),
      cacheHit: prompt ? window.cacheRead / prompt : 0,
      budget: { ...this.budget, over: this.budget.limit > 0 && spent(today) >= this.budget.limit },
    }
  }

  flush(): void {
    if (this.closed || !this.dirty) return
    this.dirty = false
    const cutoff = new Date()
    cutoff.setDate(cutoff.getDate() - DAYS_KEPT)
    const floor = dayKey(cutoff)
    for (const key of Object.keys(this.days)) if (key < floor) delete this.days[key]
    try {
      mkdirSync(dirname(this.file), { recursive: true })
      const tmp = this.file + '.tmp'
      writeFileSync(tmp, JSON.stringify({ version: 1, days: this.days, budget: this.budget }) + '\n', { mode: 0o600 })
      renameSync(tmp, this.file)
    } catch (error) {
      this.dirty = true
      this.log('usage ledger could not be written: ' + (error as Error).message)
    }
  }

  close(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    this.flush()
    this.closed = true
  }
}
