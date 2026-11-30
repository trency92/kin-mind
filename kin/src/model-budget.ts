/** Complete-request token estimate and the input budget this adapter declares to its host. */
import type { GenerateOptions, ImageBlock, LlmImageRequestPricing } from '@deepseek-ai/dsh-llm'
import { Tiktoken } from 'js-tiktoken/lite'
import cl100k from 'js-tiktoken/ranks/cl100k_base'
import type { FileAttachmentRef } from '@deepseek-ai/dsh-attachment'

let tokenizer: Tiktoken | undefined

/** KIN's default input-history budget; a deployment may narrow it with the plugin's `inputBudget`. */
export const CONTEXT_WINDOW = 648_000
/** Auto-compact an idle session when no activity occurs for 1 hour and history exceeds 256k tokens. */
export const IDLE_COMPACT_TOKENS = 256_000
export const IDLE_COMPACT_MS = 60 * 60_000
/** Default generation budget; physical adapter output ceilings remain independently configured. */
export const OUTPUT_BUDGET = 128_000
export const PRESSURE_RATIO = 0.9
export const HEADROOM_TOKENS = 32_768
/** The verbatim tail the compaction config keeps (`retainTokens` in cordis.patch.yml). A pressure threshold
 *  must stay above it, so it is part of the smallest window that can compact at all. */
export const RETAIN_TOKENS = 20_000
/** The smallest declared window this bundle's compaction policy can price: a request reserves at most
 *  `OUTPUT_BUDGET`, the headroom is paid next, and the retained tail has to stay below the threshold. */
export const MIN_DECLARED_WINDOW = OUTPUT_BUDGET + HEADROOM_TOKENS + RETAIN_TOKENS + 1

/**
 * The window KIN declares to DSH: the smallest route's own capacity, narrowed by the deployment budget.
 * DSH owns the pressure decision — its token meter prices what the provider reported, so its threshold
 * is comparable with what the provider actually charges, and it compacts before this ceiling is near.
 */
export function declaredWindow(window: number, budget = CONTEXT_WINDOW): number {
  if (window <= 0) return 0
  // The host prices integers: a fractional budget would make its compact spec throw instead of compacting.
  return budget > 0 ? Math.min(window, Math.floor(budget)) : window
}

/**
 * What one route can physically hold once its own output reservation and the headroom are paid.
 * A request at or above this never reaches that route: the guard skips it instead of asking DSH to
 * compress, which is DSH's call to make from its own measurement.
 */
export function physicalCeiling(window: number, output: number): number {
  if (window <= 0) return 0
  // A request that carries its own output reservation: the completion is charged to the same window, so the
  // prompt may only be what the window holds after it and the margin. A tiny window cannot reserve all of it,
  // so the reservation is bounded to 40% there instead of leaving no room for the conversation at all.
  const reserve = Math.min(output + HEADROOM_TOKENS, Math.floor(window * 0.4))
  return Math.max(0, Math.floor(window - reserve))
}

/**
 * BPE estimate of the complete request, including tool definitions, arguments/results and expanded files.
 * Only what an adapter puts on the wire is counted: content blocks, the system prompt and the tool schemas.
 * Message provenance (`source`, ids, a snapshot's own copy of its text under `source.sections`) and
 * `toolHistory` never leave this process — pricing them inflated a 90k-token request to 600k here and
 * tripped the budget guard long before the provider saw any pressure.
 * Bounded chunks avoid quadratic work on long unbroken strings. Chunk boundaries can slightly
 * overcount; cl100k is a shared estimate, not a claim to reproduce every provider's tokenizer.
 */
export function estimateRequestTokens(options: GenerateOptions, imagePricing?: LlmImageRequestPricing,
  fileText?: (ref: FileAttachmentRef) => string, cache = new Map<string, number>()): number {
  const images: ImageBlock[] = []
  const messages = options.messages.map(message => ({ role: message.role, content: message.content.map(block => {
    if (block.type === 'image') { images.push(block); return { type: 'image' } }
    if (block.type === 'file' && fileText) return { type: 'text', text: fileText(block.attachment) }
    return block
  }) }))
  const prices = imagePricing?.priceImages(images)
  const text = JSON.stringify({ system: options.system, messages, tools: options.tools,
    imageText: prices?.map(price => price.text) })
  // Unknown image routes get a conservative visual allowance; known adapters own exact image projection.
  const visual = prices?.reduce((sum, price) => sum + price.visualTokens, 0) ?? images.length * 16_384
  tokenizer ??= new Tiktoken(cl100k)
  let tokens = 0
  for (let start = 0; start < text.length;) {
    let end = Math.min(start + 4096, text.length)
    if (end < text.length && text.charCodeAt(end - 1) >= 0xd800 && text.charCodeAt(end - 1) <= 0xdbff) end--
    const chunk = text.slice(start, end)
    let count = cache.get(chunk)
    if (count === undefined) { count = tokenizer.encode(chunk, [], []).length; cache.set(chunk, count) }
    tokens += count
    start = end
  }
  return tokens + messages.length * 8 + visual
}
