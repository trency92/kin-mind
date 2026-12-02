/**
 * Everything she sends, kept in her data directory before it goes out: a reply in a conversation, a
 * message she decided to send on her own, a relay, a reminder, a system notice. Each delivery has one id
 * for good and each of its parts the id `<delivery>:<n>`, so a restart or a retry never sends anything
 * under a new name (PARITY "搬的时候最容易出事" 1):
 * - an unknown part is checked after a minute, then retried under its own id at most three times;
 *   confirmed parts never repeat, and only exhausted retries ask the owner to look;
 * - a delivery that began is finished: the parts after it go once the earlier ones are settled;
 * - one that never got a part out is cancelled after a few refused tries; one cut short half way needs review;
 * - a reply on a platform goes out paragraph by paragraph as she writes it: one delivery for the step she is
 *   writing, each finished paragraph its next part (`extend`), and the finished message finds it by that step.
 * - parts on a platform go out one after another with a breath between (700 ms, shared out so the whole
 *   message spends at most 3 s of waiting), so a message split into bubbles reaches the other person as
 *   several messages rather than one burst of rings; the rhythm survives the separate runs that send a
 *   message paragraph by paragraph, and her own page is not paced — it reads them in one window.
 */
import type { Address, Part, Sent, Transport } from '../channels/transport.js'
import type { Host } from '../index.js'

export type State = 'pending' | 'accepted' | 'unknown' | 'cancelled' | 'needs-review'
export type Kind = 'reply' | 'contact' | 'chime' | 'relay' | 'reminder' | 'notice'

export interface Delivery {
  id: string
  kind: Kind
  /** The conversation it goes to, and whose it is. */
  key: string
  recipient: string
  /** A platform, or `app` for her desktop chat. */
  transport: string
  to: Address
  parts: Part[]
  /** What became of each part tried so far, in order. */
  sent: Sent[]
  state: State
  at: string
  /** When the platform first confirmed a part; settlement retries keep this timestamp. */
  acceptedAt?: string
  /** Waits until then: quiet hours. */
  notBefore?: string
  /** An unknown outcome is asked about again then. */
  checkAt?: string
  checks?: number
  /** Retries of the current uncertain part, persisted before each attempt. */
  retries?: number
  /** Refusals of the next part so far. */
  tries?: number
  reason?: string
  /** Settled with Core (a contact attempt) or in her memory (what she sent). */
  remembered?: boolean
  /** Delivery succeeded or stopped, but recording its result still needs a retry. */
  settlementError?: string
  /** Its first words, for her page. */
  excerpt?: string
  /**
   * The step of her turn it was written in, when it went out as she wrote it: how the finished message finds it.
   * `known` once its words are in a message of hers, or were told to her as said.
   */
  written?: { session: string; turn: number; step: number; known?: true }
  /** Taken back (her message was written again, or never finished): nothing of it that has not gone goes now. */
  withdrawn?: true
}

const MINUTE = 60_000
/** A file part in words: what it is. */
export const PART_WORDS = { image: '图片', voice: '语音', video: '视频', file: '文件' }
const TRIES = 3
const PERMANENT_FAILURE = /ENOENT|no such file|微信上只发|还没在微信上找过|不支持/
const KEEP_MS = 7 * 24 * 60 * MINUTE
const FILE = 'deliveries.json'
/** The quiet between her bubbles: typed one after another, a message arrives as several. */
const BUBBLE_GAP_MS = 700
/** However many bubbles she writes, the last of them is on its way within this long. */
const BUBBLE_SPREAD_MS = 3_000

/** Her bubble rhythm for one delivery, kept across the runs that send it. */
interface Rhythm {
  /** When her last text part actually went out (0 before any). */
  at: number
  /** Waiting already spent between her bubbles. */
  spent: number
}

export const partId = (delivery: Delivery, index: number) => `${delivery.id}:${index}`

export class Deliveries {
  private readonly all: Record<string, Delivery>
  private readonly busy = new Map<string, Promise<Delivery>>()
  /** The rhythm each delivery's bubbles keep, by delivery id (memory only: a restart starts a fresh message). */
  private readonly rhythms = new Map<string, Rhythm>()
  private readonly remembering = new Map<string, Promise<void>>()
  /** Opened, with something to settle before it may go (Core's record of the attempt): the minute leaves these alone. */
  private readonly preparing = new Set<string>()

  constructor(
    private readonly host: Host,
    private readonly transportOf: (id: string) => Transport | undefined,
    /** Told once a delivery reaches a state that is not `pending`: accepted, unknown, cancelled, needs review. */
    private readonly settled: (delivery: Delivery) => Promise<void>,
  ) {
    this.all = host.load<Record<string, Delivery>>(FILE, {})
  }

  get sending() {
    return this.busy.size > 0
  }

  get(id: string): Delivery | undefined {
    return this.all[id]
  }

  list(): Delivery[] {
    return Object.values(this.all).sort((a, b) => b.at.localeCompare(a.at))
  }

  /** A delivery under its own id: made once, and the same one when asked again. Its words change only while none has gone out. */
  open(given: Pick<Delivery, 'id' | 'kind' | 'key' | 'recipient' | 'transport' | 'to' | 'parts'> & Pick<Delivery, 'notBefore' | 'written'>): Delivery {
    const known = this.all[given.id]
    if (known && (known.sent.length || known.state !== 'pending')) return known
    const parts = this.collapse(given.parts, given.transport)
    const excerpt = parts.map((part) => ('text' in part ? part.text : `[${PART_WORDS[part.kind]}]`)).join(' ').slice(0, 80)
    this.all[given.id] = { ...given, parts, sent: [], state: 'pending', at: known?.at ?? new Date().toISOString(), excerpt }
    this.save()
    return this.all[given.id]!
  }

  /**
   * Her bubbles as one message where the platform counts replies per message rather than per bubble (QQ: four
   * an hour per message that came in). Only what is written in one batch is joined: a part already sent stays
   * as it was sent.
   */
  private collapse(parts: Part[], transport: string): Part[] {
    if (!this.transportOf(transport)?.combine) return parts
    const out: Part[] = []
    for (const part of parts) {
      const last = out[out.length - 1]
      if ('text' in part && last && 'text' in last) last.text += '\n' + part.text
      else out.push('text' in part ? { text: part.text } : { ...part })
    }
    return out
  }

  /** What must be settled between opening a delivery and sending it, kept from the minute's own sending meanwhile. */
  async prepare<T>(id: string, work: () => Promise<T>): Promise<T> {
    this.preparing.add(id)
    try {
      return await work()
    } finally {
      this.preparing.delete(id)
    }
  }

  /** The delivery of what she wrote in one step of a turn, when it went out as she wrote it. */
  written(session: string, turn: number, step: number): Delivery | undefined {
    return Object.values(this.all).findLast(({ written }) => written?.session === session && written.turn === turn && written.step === step)
  }

  /**
   * More of a message she is still writing: its next parts join the delivery, which goes on from where it was.
   * One whose earlier part is uncertain goes on once that is confirmed; one that was stopped stays stopped.
   */
  extend(id: string, parts: Part[]): Delivery {
    const delivery = this.all[id]!
    if (!parts.length || delivery.withdrawn) return delivery
    delivery.parts.push(...this.collapse(parts, delivery.transport))
    if (delivery.state === 'accepted') delivery.state = 'pending'
    this.save()
    return delivery
  }

  /**
   * Takes back what has not gone to a platform: her message was written again, or never finished. A part on its
   * way right now lands or not; one of unknown outcome is asked about, never sent again.
   */
  withdraw(id: string) {
    const delivery = this.all[id]!
    delivery.withdrawn = true
    if (delivery.state === 'unknown') delivery.retries = TRIES
    this.save()
    if (delivery.state === 'pending') void this.send(id)
  }

  /** Sends what is left of it, part by part; `may` is asked before each part (her conversation's rules). One run per delivery at a time. */
  send(id: string, may: () => boolean = () => true): Promise<Delivery> {
    const running = this.busy.get(id)
    if (running) return running
    const run = this.run(this.all[id]!, may).finally(() => this.busy.delete(id))
    this.busy.set(id, run)
    return run
  }

  /**
   * What is due: unknown outcomes asked about again, and what waited (quiet hours, a channel that was down, a
   * refusal) tried again. `line` takes each in its conversation's turn, behind what is already waiting to go there.
   */
  async tick(may: (delivery: Delivery) => boolean, line: (key: string, work: () => Promise<unknown>) => Promise<unknown> = (_key, work) => work()) {
    const now = new Date().toISOString()
    for (const delivery of Object.values(this.all)) {
      if (this.preparing.has(delivery.id)) continue
      if (delivery.state === 'unknown' && delivery.checkAt! <= now) {
        await line(delivery.key, async () => { if (delivery.state === 'unknown') await this.check(delivery, () => may(delivery)) })
      } else if (delivery.state === 'pending' && !this.busy.has(delivery.id)) await line(delivery.key, () => this.send(delivery.id, () => may(delivery)))
      else if (delivery.state !== 'pending' && !delivery.remembered) await this.remember(delivery)
    }
  }

  /** Notes what became of a delivery outside its sending (settled with Core, cancelled before it went). */
  mark(id: string, changes: Partial<Delivery>) {
    Object.assign(this.all[id]!, changes)
    this.save()
  }

  private async run(delivery: Delivery, may: () => boolean): Promise<Delivery> {
    if (delivery.state !== 'pending') return delivery
    if (delivery.withdrawn) return this.close(delivery)
    if (delivery.notBefore && delivery.notBefore > new Date().toISOString()) return delivery
    const transport = this.transportOf(delivery.transport)
    // Its channel is not up: nothing went out, and it waits.
    if (!transport) return delivery
    // Bubbles written together are sent one after another, not in one burst: a person typing them takes
    // a breath between, and a phone that rings four times at once is not that. The rhythm belongs to the
    // delivery, not to one run — a paragraph extended and sent on its own is still the same message — and
    // it is measured from when her last words actually went out, so a paragraph that already took the
    // writing a while needs no wait. Only what goes to a platform is paced: her own page reads the
    // bubbles in one window.
    const paced = delivery.transport !== 'app'
    let rhythm: Rhythm | undefined
    for (let index = delivery.sent.length; index < delivery.parts.length; index++) {
      if (delivery.withdrawn) return this.close(delivery)
      if (!may()) return delivery
      const part = delivery.parts[index]!
      const prior = index > 0 ? delivery.parts[index - 1] : undefined
      if (paced && prior && 'text' in prior && 'text' in part) {
        rhythm ??= this.rhythm(delivery.id)
        const wait = this.breath(rhythm, delivery.parts.length, index)
        if (wait > 0) {
          // A breath that cannot be taken is not an error in her conversation: this round stops here and
          // what is left waits for the next minute, as any other unsettled part does.
          const held = await this.hold(wait, delivery, may).catch((error: Error) => {
            this.host.log(`contact: ${delivery.id} paused between bubbles: ${error.message}`)
            return false
          })
          if (!held) return delivery.withdrawn ? this.close(delivery) : delivery
          rhythm.spent += wait
        }
      }
      const sent: Sent = await transport.send(delivery.to, part, partId(delivery, index))
        .catch((error: Error) => ({ state: 'unknown', reason: error.message }))
      if (sent.state === 'failed') {
        if (delivery.withdrawn) return this.close(delivery)
        delivery.tries = sent.reason && PERMANENT_FAILURE.test(sent.reason) ? TRIES : (delivery.tries ?? 0) + 1
        delivery.reason = sent.reason
        if (delivery.tries < TRIES) return this.save(), delivery
        return this.finish(delivery, delivery.sent.length ? 'needs-review' : 'cancelled')
      }
      delivery.sent.push(sent)
      if (sent.state === 'accepted') delivery.acceptedAt ??= new Date().toISOString()
      delivery.tries = 0
      if (sent.state === 'unknown') {
        delivery.checks = 0
        delivery.checkAt = new Date(Date.now() + this.host.ms(MINUTE)).toISOString()
        delivery.reason = sent.reason
        if (delivery.withdrawn) delivery.retries = TRIES
        return this.finish(delivery, 'unknown')
      }
      this.save()
      if (paced && 'text' in part) (rhythm ??= this.rhythm(delivery.id)).at = Date.now()
    }
    return this.finish(delivery, 'accepted')
  }

  /** The rhythm her bubbles keep, by delivery: one message may be sent by several runs. */
  private rhythm(id: string): Rhythm {
    const known = this.rhythms.get(id)
    if (known) return known
    const fresh: Rhythm = { at: 0, spent: 0 }
    this.rhythms.set(id, fresh)
    return fresh
  }

  /**
   * How long this bubble waits: one breath, shared out once the delivery has spent its budget so a long
   * message keeps an even rhythm instead of bursting at the end, minus the time the writing itself took.
   */
  private breath(rhythm: Rhythm, parts: number, index: number): number {
    const share = Math.min(BUBBLE_GAP_MS, (BUBBLE_SPREAD_MS - rhythm.spent) / Math.max(1, parts - index))
    return Math.max(0, Math.round(share - (Date.now() - rhythm.at)))
  }

  /**
   * The breath between two bubbles, at the host's pace. False when the delivery was taken back or its
   * conversation said stop while waiting: what is left then does not go.
   */
  private async hold(ms: number, delivery: Delivery, may: () => boolean): Promise<boolean> {
    const until = Date.now() + this.pace(ms)
    while (Date.now() < until) {
      if (delivery.withdrawn || !may()) return false
      await new Promise((resume) => setTimeout(resume, Math.min(50, until - Date.now())))
    }
    return !delivery.withdrawn && may()
  }

  /** The host's waits are its own (dev pace compresses them); a host without one waits in real milliseconds. */
  private pace(ms: number): number {
    return Math.max(0, this.host.ms?.(ms) ?? ms)
  }

  /**
   * A withdrawn delivery ends with what went. Nothing did: a reply is as if it never was, and no one is told it
   * stopped; anything else is settled as cancelled (Core's attempt behind a contact must end).
   */
  private async close(delivery: Delivery) {
    delivery.parts.length = delivery.sent.length
    if (delivery.sent.length) return this.finish(delivery, 'accepted')
    if (delivery.kind !== 'reply' && delivery.kind !== 'reminder') return this.finish(delivery, 'cancelled')
    delivery.state = 'cancelled'
    delivery.remembered = true
    this.save()
    return delivery
  }

  /** Check an uncertain part before a bounded retry under the same id; only confirmed parts let the rest go. */
  private async check(delivery: Delivery, may: () => boolean) {
    const index = delivery.sent.length - 1
    const transport = this.transportOf(delivery.transport)
    let answer: Sent = transport?.check
      ? await transport.check(delivery.to, partId(delivery, index)).catch(() => ({ state: 'unknown' as const }))
      : { state: 'unknown' }
    if (answer.state === 'unknown' && transport && may() && (delivery.retries ?? 0) < TRIES) {
      delivery.retries = (delivery.retries ?? 0) + 1
      this.save()
      const retried = await transport.send(delivery.to, delivery.parts[index]!, partId(delivery, index), true)
        .catch((error: Error): Sent => ({ state: 'unknown', reason: error.message }))
      // A refused retry cannot prove the original uncertain attempt never arrived.
      if (retried.state === 'accepted') answer = retried
      else if (retried.reason) delivery.reason = retried.reason
    }
    if (answer.state === 'unknown') {
      delivery.checks = (delivery.checks ?? 0) + 1
      if ((delivery.retries ?? 0) >= TRIES) return void await this.finish(delivery, 'needs-review')
      delivery.checkAt = new Date(Date.now() + this.host.ms(MINUTE)).toISOString()
      return this.save()
    }
    delete delivery.retries
    if (answer.state === 'accepted') {
      delivery.sent[index] = answer
      delivery.acceptedAt ??= new Date().toISOString()
    }
    else delivery.sent.pop()
    delivery.state = 'pending'
    delivery.remembered = false
    delete delivery.checkAt
    await this.send(delivery.id, may)
  }

  private async finish(delivery: Delivery, state: State) {
    delivery.state = state
    delivery.remembered = false
    if (state === 'accepted' || state === 'cancelled' || state === 'needs-review') delete delivery.checkAt
    this.save()
    await this.remember(delivery)
    return delivery
  }

  /** A missing conversation must not block other deliveries or turn an accepted send into a retry. */
  private remember(delivery: Delivery): Promise<void> {
    const running = this.remembering.get(delivery.id)
    if (running) return running
    const run = Promise.resolve().then(() => this.settled(delivery)).then(() => {
      if (delivery.settlementError && this.all[delivery.id]) this.mark(delivery.id, { settlementError: undefined })
    }, (error: Error) => {
      const reason = error.message || String(error)
      if (delivery.settlementError !== reason) this.host.log(`contact: recording ${delivery.id}: ${reason}`)
      this.mark(delivery.id, { settlementError: reason })
    }).finally(() => this.remembering.delete(delivery.id))
    this.remembering.set(delivery.id, run)
    return run
  }

  private save() {
    const old = new Date(Date.now() - KEEP_MS).toISOString()
    for (const [id, delivery] of Object.entries(this.all)) {
      if ((delivery.state === 'accepted' || delivery.state === 'cancelled') && delivery.remembered && delivery.at < old) delete this.all[id]
    }
    // A rhythm outlives the run that sent its bubbles (the message may still be extended), not the delivery.
    for (const id of this.rhythms.keys()) if (!this.all[id]) this.rhythms.delete(id)
    this.host.save(FILE, this.all)
  }
}
