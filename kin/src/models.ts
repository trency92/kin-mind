/**
 * KIN's models: two virtual routes over the model routes DSH already has, each an ordered list.
 * - `kin/chat`: her replies in conversation, where feeling matters.
 * - `kin/task`: everything else she does — helpers, exploration, reviews and background work.
 * A call tries its lane's routes in order and moves on while a route has not started answering:
 * an error, or no first token (including thinking) within a minute, unless the route has a longer
 * configured wait for large inputs. Once a route answers it keeps the turn. A route that just failed is tried
 * after the others for a few minutes, so a route that is down does not cost every reply its wait.
 * An empty lane speaks with DSH's default model. Credentials stay in DSH.
 */
import { randomUUID } from 'node:crypto'
import { CONTEXT_WINDOW, HEADROOM_TOKENS, OUTPUT_BUDGET, RETAIN_TOKENS, declaredWindow, estimateRequestTokens, physicalCeiling } from './model-budget.js'
import { answerText, modelOutput } from './model-output.js'
import { KIN_REPLY_TOOL, replyWithCorrection, type ReplyTarget } from './reply-output.js'
import type {} from './index.js'
import { modelRequest, rememberRoute } from './model-history.js'
import { noteDegradation } from './health/degradations.js'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { Context } from '@deepseek-ai/cordis'
import {
  LlmAdapter, LlmError, ReasoningEffortId, type GenerateOptions, type LlmFailure, type LlmResolvedModelInfo, type StreamChunk,
} from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import type {} from '@deepseek-ai/dsh-compaction'

export const PROVIDER = 'kin'
export const LANES = ['chat', 'task'] as const
export type Lane = (typeof LANES)[number]
const NAMES: Record<Lane, string> = { chat: 'KIN 聊天', task: 'KIN 做事' }
const FIRST_CHUNK_MS = 60_000
const CHAT_FIRST_CHUNK_MS = 60_000
const IDLE_CHUNK_MS = 120_000
const LONG_INPUT_TOKENS = 128_000
const COOL_MS = 5 * 60_000
const OPENCODE_ROUTE = /^opencode(?:-go)?$/i
/** One stable synthetic conversation per OpenCode route, for KIN calls that have no session. */
const opencodeFallback = new Map<string, ReturnType<typeof SessionId>>()

/** An emergency switch for relays that reject tool definitions before KIN can learn their shape. */
function replyToolEnabled(): boolean {
  return !/^(?:0|off|false|no)$/i.test(process.env.KIN_REPLY_TOOL ?? '')
}

/** Offer the reply tool without disturbing the caller's existing tools or its tool history. */
function addReplyTool(options: GenerateOptions): GenerateOptions {
  const tools = [...(options.tools ?? []).filter(tool => tool.name !== KIN_REPLY_TOOL.name), KIN_REPLY_TOOL]
  const history = options.toolHistory
  return {
    ...options,
    tools,
    ...(history ? { toolHistory: { ...history, tools: [...history.tools.filter(tool => tool.name !== KIN_REPLY_TOOL.name), KIN_REPLY_TOOL] } } : {}),
  }
}

/** Last resort for a route that rejects every tool definition: deliver the text envelope without them. */
function stripTools(options: GenerateOptions): GenerateOptions {
  return { ...options, tools: [], toolHistory: undefined }
}

/** How a reply request carries tools: the reply tool, the caller's tools, or none after a rejection. */
type RequestMode = 'reply' | 'tools' | 'plain'

/** A provider rejection that means “this route cannot take tools”, not a malformed reply. */
function isToolUnsupported(failure: LlmFailure): boolean {
  if (/^(?:UNSUPPORTED_TOOL|TOOLS?_NOT_SUPPORTED|FUNCTION_CALLING_NOT_SUPPORTED|TOOL_CHOICE_NOT_SUPPORTED)$/i.test(failure.code ?? '')) return true
  const message = failure.message ?? ''
  return /(?:tools?|function[ _-]?calling|tool[ _-]?choice)[^.!?]{0,60}(?:unsupported|not supported|not available|does not support|不支持)/i.test(message)
    || /(?:unsupported|not supported|does not support)[^.!?]{0,60}(?:tools?|function[ _-]?calling|tool[ _-]?choice)/i.test(message)
}

/**
 * OpenCode asks every request to carry a stable `x-opencode-session` per conversation; its
 * adapter builds that header from DSH's session id. A settings probe, Core's task relay and a
 * contact draft are not conversations and carry no session id, so give their route a stable
 * synthetic id instead of letting OpenCode reject the request with `MissingSessionID`.
 */
export function opencodeSession(provider: string, sessionId?: GenerateOptions['sessionId']): GenerateOptions['sessionId'] | undefined {
  if (!OPENCODE_ROUTE.test(provider)) return sessionId
  if (sessionId) return sessionId
  let id = opencodeFallback.get(provider)
  if (!id) {
    id = SessionId('ses_' + randomUUID().replaceAll('-', ''))
    opencodeFallback.set(provider, id)
  }
  return id
}

export interface Route {
  provider: string
  model: string
  /** Reasoning effort for this route; unset, the chat lane thinks lightly and the task lane uses the model's default. */
  effort?: string
  /** Verified relay input ceiling when tool definitions are present; independent of model capacity. */
  toolInputLimit?: number
  /** Bounded first-token wait for requests estimated at 128k tokens or more on this route. */
  longInputWaitMs?: number
}

/** How a lane's latest call went: which route answered and why the ones before it did not. */
export interface LastCall {
  at: string
  answered: Route | null
  failed: { route: Route; reason: string }[]
}

const laneOf = (model: string): Lane => (model === 'task' ? 'task' : 'chat')

export class KinModel extends LlmAdapter {
  readonly replyTargets = new Map<string, ReplyTarget>()
  readonly last: Partial<Record<Lane, LastCall>> = {}
  private readonly light = new Map<string, Promise<string | undefined>>()
  /** Routes that failed lately: why, and until when they wait behind the others. */
  private readonly cooling = new Map<string, { until: number; reason: string }>()
  /**
   * Memories and sources deleted since she was shown them, and when that was learned (preset.ts asks Core as each
   * turn starts; index.ts keeps the list): a block of her context that rests on one is not sent to a model again,
   * in a reply or in a summary of the conversation.
   */
  readonly erased = new Map<string, number>()
  /**
   * What each summary of a conversation (a DSH compaction, by its id) rests on, and when its writing began
   * (preset.ts reads both from the session log). One written before a deletion among these was learned of
   * carries the deleted words and is not sent again either; one written after was made without them.
   */
  readonly summaries = new Map<string, { at: number; rests: Set<string> }>()
  /** Providers that rejected the reply tool; their next replies go straight to the text envelope. */
  private readonly noReplyTool = new Set<string>()
  /** Providers that rejected every tool definition; their next replies are plain text so they are not lost. */
  private readonly noTools = new Set<string>()

  constructor(private readonly ctx: Context, private readonly configured: (lane: Lane) => Route[], private readonly replyTool = replyToolEnabled(), private readonly inputBudget = CONTEXT_WINDOW) {
    super()
  }

  /**
   * The effort a route runs at. Chatting needs feeling, not long hidden reasoning, and a model left
   * at its default (DeepSeek's is `high`) reasons at length before every reply; so an unset chat
   * route asks for `low` when the model offers it. Task routes keep the model's own default.
   */
  private effortOf(lane: Lane, route: Route): Promise<string | undefined> {
    if (route.effort || lane === 'task') return Promise.resolve(route.effort)
    const key = route.provider + '/' + route.model
    if (!this.light.has(key)) {
      this.light.set(key, this.ctx.llm.resolveModelInfo(route.provider, route.model)
        .then((info) => info.reasoning?.efforts.find((effort) => effort.id === 'low')?.id as string | undefined)
        .catch(() => undefined))
    }
    return this.light.get(key)!
  }

  /** The routes a call on this lane walks. */
  routes(lane: Lane): Route[] {
    const chosen = this.configured(lane)
    if (chosen.length) return chosen
    const fallback = this.ctx.get('agentDefaultModel')?.currentSelection()
    return fallback ? [{ provider: fallback.provider, model: fallback.model }] : []
  }

  override providerInfo() {
    return { id: PROVIDER, name: 'KIN' }
  }

  // Not advertised: DSH's model picker is for coding sessions; KIN's sessions ask for her lanes directly.
  override async listModels() {
    return []
  }

  // Any route of the lane may take the turn, so the conversation must fit the smallest of them.
  override async resolveModel(_provider: string, model: string, signal?: AbortSignal): Promise<LlmResolvedModelInfo> {
    const lane = laneOf(model)
    return this.describe(lane, await this.sizedRoutes(lane, signal))
  }

  /**
   * What DSH prices this lane with: the declared window and the output a request reserves. The reservation is
   * the most any route would take, but it must leave the host a threshold it can work with: below window minus
   * headroom, and above the verbatim tail it keeps — dsh-compaction-basic refuses a target that breaks either,
   * and a target it refuses can never compact.
   */
  private describe(lane: Lane, sized: Awaited<ReturnType<KinModel['sizedRoutes']>>): LlmResolvedModelInfo {
    const infos = sized.map((route) => route.info)
    const images = infos.length > 0 && infos.every((info) => info.inputModalities?.includes('image'))
    const window = Math.min(...sized.map(({ window }) => window))
    const declared = declaredWindow(window, this.inputBudget)
    const reserved = sized.length
      ? Math.min(Math.max(...sized.map(({ output }) => Math.min(OUTPUT_BUDGET, output))), Math.max(0, declared - HEADROOM_TOKENS - RETAIN_TOKENS - 1))
      : 0
    return {
      provider: PROVIDER, id: lane, name: NAMES[lane],
      inputModalities: images ? ['text', 'image'] : ['text'],
      ...(sized.length ? { context: { contextWindow: declared }, ...(reserved > 0 ? { defaultMaxTokens: reserved } : {}) } : {}),
    }
  }

  /** Each route's own window and the output it reserves, paired with its model facts. */
  private async sizedRoutes(lane: Lane, signal?: AbortSignal) {
    const routes = this.routes(lane)
    const settled = await Promise.allSettled(routes.map((route) => this.ctx.llm.resolveModelInfo(route.provider, route.model, signal)))
    return settled.flatMap((result, index) => (result.status !== 'fulfilled' || !result.value.context ? [] : [{
      route: routes[index], info: result.value,
      window: result.value.context.contextWindow, output: result.value.defaultMaxTokens ?? OUTPUT_BUDGET,
    }]))
  }

  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const lane = laneOf(options.model)
    // Older sessions can already contain the relay envelope. Do not feed it back as spoken dialogue.
    const messages = options.messages.map((message) => {
      // A block of her context that rests on something deleted since: its words are not sent again.
      if (message.role === 'user' && message.source?.kind === 'kin-context' && message.source.rests?.some((id) => this.erased.has(id))) {
        return { ...message, content: [{ type: 'text' as const, text: '（这里原来有一段你想起来的事，其中有后来被删掉的内容，已经撤下。）' }] }
      }
      const summary = message.role === 'user' && message.source?.kind === 'compact-checkpoint' ? this.summaries.get(message.source.compactionId) : undefined
      if (summary && [...summary.rests].some((id) => (this.erased.get(id) ?? 0) >= summary.at)) {
        return { ...message, content: [{ type: 'text' as const, text: '（这里原来是前面对话的摘要，其中有后来被删掉的内容，已经撤下；前面说过的事，需要时用 kin_recall 找。）' }] }
      }
      if (message.role !== 'assistant') return message
      const content = message.content.map((block) => block.type === 'text' ? { ...block, text: answerText(block.text) } : block)
      if (content.every((block, i) => block.type !== 'text' || block.text === (message.content[i] as { text: string }).text)) return message
      return { ...message, content, source: { ...message.source, replayState: undefined } }
    })
    // DSH owns the pressure decision: it prices this conversation with the usage the provider reported and
    // compacts at its own ratio of the window declared above. This guard only steers a request toward a route that
    // can hold it: a route whose own window is smaller than the request is *estimated* to be is skipped while a
    // wider route is left. The estimate is an upper bound, not a measurement, so when every route is over it no
    // route is dropped: her own order is tried and the provider answers for itself — a real overflow comes back as
    // CONTEXT_WINDOW_EXCEEDED, which is what asks the host to compact. Failing a turn on the bound alone threw away
    // replies a relay would have carried.
    const routes = this.routes(lane)
    // Each route's own input room, priced while the request is sized; empty when this request is not preflighted.
    const ceilingOf = new Map<string, number>()
    let eligible: Set<string> | undefined
    if (options.sessionId && !options.purpose) {
      const sized = await this.sizedRoutes(lane, options.signal)
      // A route whose facts cannot be resolved stays in the walk: it is tried, fails, and its reason shows on
      // her page like any other. Only a route that is known to be too small for this request is left out.
      const over = new Set<string>()
      let worst = 0
      for (const { route, window, output } of sized) {
        const id = route.provider + '/' + route.model
        // The output this request reserves there, capped the way the send path caps it.
        const ceiling = physicalCeiling(window, Math.min(options.maxTokens ?? OUTPUT_BUDGET, output))
        const estimate = estimateRequestTokens(
          modelRequest({ ...options, messages, provider: route.provider, model: route.model }, route),
          this.ctx.llm.imageRequestPricing?.(route.provider, route.model), ref => this.ctx.llm.fileRequestText(ref))
        ceilingOf.set(id, ceiling)
        worst = Math.max(worst, estimate)
        if (estimate >= ceiling) over.add(id)
      }
      if (over.size) {
        const left = routes.map((route) => route.provider + '/' + route.model).filter((id) => !over.has(id))
        if (left.length) eligible = new Set(left)
        // Over every ceiling is only the bound speaking, and the bound is not a measurement: rather than fail the
        // turn on a guess, her routes are tried as usual and the provider's answer decides.
        else {
          try {
            this.ctx.logger('kin').warn('preflight: estimated %d tokens over every route ceiling (tightest %d) for %s; trying her routes anyway',
              worst, Math.min(...ceilingOf.values()), options.sessionId)
          } catch { /* the walk continues without a log */ }
        }
      }
    }
    const target = options.sessionId && !options.purpose && lane === 'chat' ? this.replyTargets.get(options.sessionId) : undefined
    // No boundary is a degraded reply, not a failed one: answer as plain text and leave the fact where her page
    // can show it, because a turn that never calls a model is worse than one without a reply envelope.
    if (options.sessionId && !options.purpose && lane === 'chat' && !target) {
      try {
        this.ctx.logger('kin').warn('reply boundary missing for %s; answering as plain text', options.sessionId)
        const dataDir = this.ctx.kin?.dataDir
        if (dataDir) noteDegradation(dataDir, 'reply-boundary', `session ${options.sessionId}`)
      } catch { /* the reply still goes out */ }
    }
    const failed: LastCall['failed'] = []
    let failure: LlmFailure | undefined
    // The first "this history is too long" answer, kept because the host compacts on that code alone.
    let overflow: LlmFailure | undefined
    let overflowRoom: number | undefined
    const key = (route: Route) => route.provider + '/' + route.model
    const cool = (route: Route) => (this.cooling.get(key(route))?.until ?? 0) > Date.now()
    const allowed = (route: Route) => eligible === undefined || eligible.has(key(route))
    const order = [...routes.filter((route) => !cool(route) && allowed(route)), ...routes.filter((route) => cool(route) && allowed(route))]
    for (const [index, route] of order.entries()) {
      if (options.signal?.aborted) return
      const room = ceilingOf.get(key(route))
      // No route that is not wider than the one that already overflowed can hold this request either: sending the
      // same oversized prompt there buys nothing but another refusal and another upload.
      if (overflowRoom !== undefined && room !== undefined && room <= overflowRoom) {
        failed.push({ route, reason: `skipped: ${overflowRoom}-token overflow already showed this request does not fit a ${room}-token room` })
        continue
      }
      const withReplyTool = Boolean(target && this.replyTool && !this.noReplyTool.has(key(route)) && !this.noTools.has(key(route)))
      const hasOtherTools = Boolean(options.tools?.length || options.toolHistory?.tools.length)
      const initialMode: RequestMode = withReplyTool ? 'reply' : this.noTools.has(key(route)) ? 'plain' : 'tools'
      const requestOptions = initialMode === 'reply' ? addReplyTool(options) : initialMode === 'plain' ? stripTools(options) : options
      let estimatedTokens: number | undefined
      const requestEstimate = () => {
        if (estimatedTokens !== undefined) return estimatedTokens
        const request = modelRequest({ ...requestOptions, messages, provider: route.provider, model: route.model }, route)
        return estimatedTokens = estimateRequestTokens(request, this.ctx.llm.imageRequestPricing?.(route.provider, route.model),
          ref => this.ctx.llm.fileRequestText(ref))
      }
      if (route.toolInputLimit && requestOptions.tools?.length) {
        const estimate = requestEstimate()
        if (estimate >= Math.max(0, route.toolInputLimit - 8192)) {
          failure = { code: 'CONTEXT_WINDOW_EXCEEDED', message: `Route tool-input limit: estimated ${estimate} tokens exceeds safe budget ${route.toolInputLimit - 8192} (relay limit ${route.toolInputLimit}).` }
          failed.push({ route, reason: failure.message })
          continue
        }
      }
      const attempt = new AbortController()
      const stop = () => attempt.abort()
      options.signal?.addEventListener('abort', stop, { once: true })
      const normalPatience = lane === 'chat' && index < order.length - 1 ? CHAT_FIRST_CHUNK_MS : FIRST_CHUNK_MS
      const patience = route.longInputWaitMs && requestEstimate() >= LONG_INPUT_TOKENS
        ? Math.max(normalPatience, Math.min(300_000, route.longInputWaitMs)) : normalPatience
      let timedOut: 'first' | 'idle' | undefined
      let timer = setTimeout(() => { timedOut = 'first'; stop() }, patience)
      const held: StreamChunk[] = []
      let answering = false
      let acceptedEmpty = false
      let finished = false
      failure = undefined
      // A model's own facts that never come are not waited on past a stop or this route's patience.
      const effort = await Promise.race([
        this.effortOf(lane, route),
        new Promise<undefined>((resolve) => attempt.signal.addEventListener('abort', () => resolve(undefined), { once: true })),
      ])
      // Observe transport tokens before envelope decoding: hidden reasoning is progress too.
      const observe = async function* (source: AsyncIterable<StreamChunk>) {
        for await (const chunk of source) {
          if (((chunk.type === 'text-delta' || chunk.type === 'reasoning-delta') && Boolean(chunk.text))
            || (chunk.type === 'tool-call-delta' && Boolean(chunk.argumentsDelta))
            || (chunk.type === 'block-end' && (chunk.block.type === 'tool-call'
              || ((chunk.block.type === 'text' || chunk.block.type === 'reasoning') && Boolean(chunk.block.text))))) {
            clearTimeout(timer)
            timer = setTimeout(() => { timedOut = 'idle'; stop() }, IDLE_CHUNK_MS)
          }
          yield chunk
        }
      }
      try {
        const info = await this.ctx.llm.resolveModelInfo?.(route.provider, route.model, attempt.signal)
        const maxTokens = Math.min(options.maxTokens ?? OUTPUT_BUDGET, info?.defaultMaxTokens ?? OUTPUT_BUDGET)
        const resetPatience = () => {
          clearTimeout(timer)
          timedOut = undefined
          timer = setTimeout(() => { timedOut = 'first'; stop() }, patience)
        }
        const send = (feedback: string | undefined, mode: RequestMode) => modelOutput(observe(this.ctx.llm.stream(modelRequest({
          ...(mode === 'reply' ? addReplyTool(options) : mode === 'plain' ? stripTools(options) : options), sessionId: opencodeSession(route.provider, options.sessionId),
          messages: feedback ? [...messages, { role: 'user', content: [{ type: 'text', text: feedback }] }] : messages, maxTokens, provider: route.provider, model: route.model, signal: attempt.signal,
          reasoningEffort: effort ? ReasoningEffortId(effort) : undefined,
        }, route))))
        // A route that rejects tool definitions before any content is retried without them;
        // this is the capability probe, so a free relay cannot turn “no tools” into a lost reply.
        const owner = this
        const source = async function* (feedback?: string) {
          let mode = initialMode
          const rejected = (failure: LlmFailure): boolean => {
            if (mode === 'reply') {
              owner.noReplyTool.add(key(route))
              try { owner.ctx.logger('kin').warn('reply: %s rejected kin_reply (%s); retrying as text envelope', key(route), failure.code) } catch {}
              mode = 'tools'
              return true
            }
            if (mode === 'tools' && hasOtherTools) {
              owner.noTools.add(key(route))
              try { owner.ctx.logger('kin').warn('reply: %s rejected tools (%s); retrying as plain text', key(route), failure.code) } catch {}
              mode = 'plain'
              return true
            }
            return false
          }
          for (let attempt = 0; ; attempt++) {
            if (feedback || attempt > 0) resetPatience()
            let sawContent = false
            let terminal: Extract<StreamChunk, { type: 'finish' }> | undefined
            try {
              for await (const chunk of send(feedback, mode)) {
                if (chunk.type === 'finish') { terminal = chunk; break }
                if (chunk.type === 'text-delta' || chunk.type === 'reasoning-delta' || chunk.type === 'tool-call-delta'
                  || (chunk.type === 'block-end' && ['text', 'reasoning', 'tool-call'].includes(chunk.block.type))) sawContent = true
                yield chunk
              }
            } catch (error) {
              const failure = { code: (error as { code?: string }).code ?? 'ROUTE_FAILED', message: (error as Error).message }
              if (!sawContent && mode !== 'plain' && isToolUnsupported(failure) && rejected(failure)) continue
              throw error
            }
            if (terminal && !sawContent && mode !== 'plain' && terminal.reason.kind === 'error'
              && isToolUnsupported(terminal.reason.failure) && rejected(terminal.reason.failure)) continue
            if (terminal) yield terminal
            return
          }
        }
        const output = target ? replyWithCorrection(source, {
          rejected: reason => { failed.push({ route, reason: 'INVALID_REPLY_ENVELOPE: ' + reason }) },
          diagnose: message => { try { this.ctx.logger('kin').warn('%s', message) } catch {} },
          dropped: reason => {
            try {
              const dataDir = this.ctx.kin?.dataDir
              if (dataDir) noteDegradation(dataDir, 'reply-boundary', reason)
            } catch { /* the turn goes on regardless */ }
          },
          signal: attempt.signal, accepted: empty => { acceptedEmpty = empty },
          save: async (note, reply) => {
            const { channel: _channel, ...scope } = this.ctx.kin.scopeOf(target.sessionId)
            const saved = await this.ctx.kin.mind.call<{ state: string }>('private-note-save', {
              id: target.id, group_id: target.id, ...(target.inputId ? { input_id: target.inputId } : {}),
              ...(target.sourceIds?.length ? { source_ids: target.sourceIds } : {}),
              text: note, reply_text: reply, session: target.sessionId, provider: route.provider, model: route.model, ...scope,
            })
            if (saved.state !== 'saved') throw new Error('note not saved')
          },
        }) : source()
        for await (const chunk of output) {
          if (chunk.type === 'finish') {
            finished = true
            if (answering && (chunk.reason.kind === 'error' || chunk.reason.kind === 'aborted')) {
              const cause = chunk.reason.failure
              // Keep the original terminal failure; the compaction engine guards agent-level
              // recovery after partial output, including transports whose receipts are still pending.
              throw LlmError.fromFailure(cause)
            }
          }
          if (!answering) {
            if (chunk.type === 'finish' && (chunk.reason.kind === 'error' || chunk.reason.kind === 'aborted')) {
              failure = chunk.reason.failure
              break
            }
            if (chunk.type === 'finish') {
              if (acceptedEmpty) { yield* held; yield rememberRoute(chunk, route) }
              break
            }
            // Thinking and incomplete tool arguments have not answered or executed anything yet.
            const visible = (chunk.type === 'text-delta' && Boolean(chunk.text))
              || (chunk.type === 'block-end' && (chunk.block.type === 'tool-call' || (chunk.block.type === 'text' && Boolean(chunk.block.text))))
            if (!visible) {
              held.push(chunk)
              continue
            }
            answering = true
            yield* held
          }
          yield rememberRoute(chunk, route)
        }
        if (answering && !finished) throw LlmError.fromFailure({ message: '模型开始回复后连接中断，未收到结束确认', code: 'INCOMPLETE_RESPONSE' })
        if (!answering && !acceptedEmpty && !failure) failure = { code: 'NO_RESPONSE', message: '模型没有返回内容' }
      } catch (error) {
        if ((error as { code?: string }).code === 'REPLY_NOTE_SAVE_FAILED') {
          this.last[lane] = { at: new Date().toISOString(), answered: null, failed: [...failed, { route, reason: (error as Error).message }] }
          throw error
        }
        if (answering) {
          const reason = (error as Error).message
          this.cooling.set(key(route), { until: Date.now() + COOL_MS, reason })
          this.last[lane] = { at: new Date().toISOString(), answered: null, failed: [...failed, { route, reason }] }
          throw error
        }
        failure = { code: (error as { code?: string }).code ?? 'ROUTE_FAILED', message: (error as Error).message }
      } finally {
        clearTimeout(timer)
        options.signal?.removeEventListener('abort', stop)
      }
      if (options.signal?.aborted) {
        if (failure) yield { type: 'finish', reason: { kind: 'aborted', failure } }
        return
      }
      if (!failure) {
        this.cooling.delete(key(route))
        // A route still waiting its minutes out was not tried this time; her page keeps saying why.
        const resting = order.slice(index + 1).filter(cool).map((route) => ({ route, reason: this.cooling.get(key(route))!.reason }))
        this.last[lane] = { at: new Date().toISOString(), answered: route, failed: [...failed, ...resting] }
        return
      }
      const reason = timedOut === 'first' ? `${patience / 1000} 秒未收到首个 token（含思考）`
        : timedOut === 'idle' ? '120 秒未收到后续输出' : describe(failure)
      // "This history is too long" is the one failure the host can act on (it compacts and retries), so it survives
      // a later route's timeout or quota error instead of being replaced by it.
      if (failure.code === 'CONTEXT_WINDOW_EXCEEDED') {
        overflow ??= failure
        overflowRoom ??= room
      }
      // A route that answered "this history is too long" is healthy: the request is what does not fit, and the host
      // is about to compact for it. Cooling the route would push her own first choice behind the backups for five
      // minutes over a history problem it did not cause.
      if (failure.code !== 'CONTEXT_WINDOW_EXCEEDED') this.cooling.set(key(route), { until: Date.now() + COOL_MS, reason })
      failed.push({ route, reason })
    }
    this.last[lane] = { at: new Date().toISOString(), answered: null, failed }
    yield {
      type: 'finish',
      reason: { kind: 'error', failure: overflow ?? failure ?? { code: 'NO_ROUTE', message: 'KIN 还没有可用的模型路线' } },
    }
  }
}

/** A successful connectivity check requires visible text and a successful terminal event. */
export async function probe(ctx: Context, route: Route): Promise<{ ok: boolean; ms: number; reason?: string }> {
  const started = Date.now()
  const ms = () => Date.now() - started
  let visible = false
  try {
    for await (const chunk of modelOutput(ctx.llm.stream({
      provider: route.provider, model: route.model, sessionId: opencodeSession(route.provider),
      reasoningEffort: route.effort ? ReasoningEffortId(route.effort) : undefined,
      messages: [{ role: 'user', content: [{ type: 'text', text: '只回复：连通成功' }] }], maxTokens: 4096, signal: AbortSignal.timeout(FIRST_CHUNK_MS),
    }))) {
      if ((chunk.type === 'text-delta' && chunk.text.trim())
        || (chunk.type === 'block-end' && chunk.block.type === 'text' && chunk.block.text.trim())) visible = true
      if (chunk.type !== 'finish') continue
      if (chunk.reason.kind === 'error' || chunk.reason.kind === 'aborted') {
        return { ok: false, ms: ms(), reason: describe(chunk.reason.failure) }
      }
      return visible && chunk.reason.kind === 'stop' ? { ok: true, ms: ms() }
        : { ok: false, ms: ms(), reason: visible ? '回复未正常完成：' + chunk.reason.kind : '没有可见回复' }
    }
    return { ok: false, ms: ms(), reason: visible ? '回复未收到结束确认' : '没有回应' }
  } catch (error) {
    return { ok: false, ms: ms(), reason: (error as Error).message.slice(0, 200) }
  }
}

function describe(failure: LlmFailure): string {
  if (failure.status) return `${failure.status} ${failure.message}`.slice(0, 200)
  return failure.message.slice(0, 200) || failure.code
}
