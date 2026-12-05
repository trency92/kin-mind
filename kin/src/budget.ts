/**
 * The day's token budget, and which lanes pay for it.
 *
 * When the owner sets a ceiling and the day crosses it, the background model capacity drops to one
 * before anything else: reviews, diary, dreams and memory work wait their turn; her chat lane is
 * untouched. Restored when the day turns over or the day's spend falls back under 80% (the owner
 * raised the ceiling). With no ceiling set, nothing here runs.
 */
import type { Mind } from './mind.js'
import type { UsageLedger } from './usage.js'

const MINUTE = 60_000
const CHECK_EVERY = 10 * MINUTE
const FIRST_CHECK = MINUTE
const RESTORE_BELOW = 0.8

export type BudgetAction = 'none' | 'held' | 'degraded' | 'restored' | 'unavailable'

const dayKey = (at: Date) => `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`

export class SpendGovernor {
  private timer?: NodeJS.Timeout
  private first?: NodeJS.Timeout
  private closed = false
  private running = false

  constructor(
    private readonly mind: Mind,
    private readonly usage: UsageLedger,
    private readonly baseCapacity: number,
    private readonly log: (message: string) => void,
    private readonly pace = 1,
  ) {}

  start(): void {
    this.first = setTimeout(() => void this.check(), FIRST_CHECK * this.pace)
    this.first.unref()
    this.timer = setInterval(() => void this.check(), CHECK_EVERY * this.pace)
    this.timer.unref()
  }

  close(): void {
    this.closed = true
    clearTimeout(this.first)
    clearInterval(this.timer)
  }

  /** One look: degrade when today crossed the ceiling, restore when the reason is gone. */
  async check(now = new Date()): Promise<BudgetAction> {
    if (this.closed || this.running) return 'held'
    this.running = true
    try {
      const summary = this.usage.summary(1, now)
      const { limit, degradedOn, capacityBefore } = summary.budget
      const used = summary.today.input + summary.today.output + summary.today.cacheRead + summary.today.cacheWrite
      const today = dayKey(now)
      if (!limit) {
        if (degradedOn) return await this.restore(capacityBefore, 'budget turned off')
        return 'none'
      }
      if (used >= limit) {
        // Re-assert every look, not only on the day's first crossing: a restart's `recover` and the
        // memory-pressure governor both restore the configured capacity behind this one's back.
        const before = capacityBefore ?? this.baseCapacity
        const first = degradedOn !== today
        // Mark before lowering: a crash between the two must not leave capacity at 1 with no
        // record of why, and the next look re-asserts in either order.
        if (first) this.usage.setBudgetState({ degradedOn: today, capacityBefore: before })
        try {
          await this.mind.call('configure-model-capacity', { limit: 1 }, 10_000)
        } catch (error) {
          this.log('daily token budget reached, but background capacity could not be lowered: ' + (error as Error).message)
          return 'unavailable'
        }
        if (first) {
          this.log(`daily token budget reached (${used}/${limit}): background model capacity lowered to 1 until tomorrow`)
          return 'degraded'
        }
        return 'held'
      }
      if (degradedOn && (degradedOn !== today || used < limit * RESTORE_BELOW)) {
        return await this.restore(capacityBefore, degradedOn !== today ? 'a new day' : 'spend fell back under 80%')
      }
      return 'held'
    } finally {
      this.running = false
    }
  }

  private async restore(capacityBefore: number | undefined, why: string): Promise<BudgetAction> {
    const before = Math.max(1, capacityBefore ?? this.baseCapacity)
    try {
      await this.mind.call('configure-model-capacity', { limit: before }, 10_000)
    } catch (error) {
      // Keep the mark: the next look retries the restore rather than leaving capacity at 1 forever.
      this.log('background capacity could not be restored: ' + (error as Error).message)
      return 'unavailable'
    }
    this.usage.setBudgetState({ degradedOn: undefined, capacityBefore: undefined })
    this.log(`background model capacity restored to ${before} (${why})`)
    return 'restored'
  }
}
