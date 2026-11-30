/** The input budget, the physical ceiling and a cheap upper bound on one request's cost. */
import type { GenerateOptions, ImageBlock, LlmImageRequestPricing } from '@deepseek-ai/dsh-llm'
import type { FileAttachmentRef } from '@deepseek-ai/dsh-attachment'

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

/** Characters a BPE vocabulary charges roughly two tokens for: CJK ideographs, kana, hangul, compatibility forms. */
function isWide(code: number): boolean {
  return (code >= 0x3040 && code <= 0x30ff) || (code >= 0x3400 && code <= 0x4dbf) || (code >= 0x4e00 && code <= 0x9fff)
    || (code >= 0xac00 && code <= 0xd7a3) || (code >= 0xf900 && code <= 0xfaff) || (code >= 0x20000 && code <= 0x2fa1f)
}

/**
 * An upper bound on what one complete request costs its provider: two tokens per CJK character (the worst any
 * cl100k-style vocabulary charges, and above what this relay bills), one token per three other ASCII characters,
 * one per character for anything else, plus a per-message and per-image allowance.
 *
 * Only what an adapter puts on the wire is counted — content blocks, the system prompt, the tool schemas — since
 * message provenance (`source`, with its own copy of a snapshot's text under `sections`) and `toolHistory` never
 * leave this process; pricing those turned a measured 93k-token turn into a 600k refusal.
 *
 * This is deliberately not a tokenizer: the guard it feeds only asks "could this route physically hold it", and a
 * bound is O(n) — cl100k took 9.5s on a 660k-character request and minutes on repeated characters, while being
 * wrong about this provider by a factor of three. Base64-shaped content can under-count by half; the headroom and
 * the provider's own overflow answer cover it.
 */
export function estimateRequestTokens(options: GenerateOptions, imagePricing?: LlmImageRequestPricing,
  fileText?: (ref: FileAttachmentRef) => string): number {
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
  let wide = 0
  let narrow = 0
  let other = 0
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index)
    // ASCII text and whitespace merge into words (three characters to a token); every other ASCII character —
    // quotes, braces, commas — is its own token, which is what punctuation-dense code and JSON really cost.
    if (code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d
      || (code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a)) narrow += 1
    else if (code < 0x80) other += 1
    else if (code >= 0xd800 && code <= 0xdbff) { wide += 1; index += 1 }   // an astral pair, two tokens
    else if (isWide(code)) wide += 1
    else other += 1
  }
  return 2 * wide + Math.ceil(narrow / 3) + other + messages.length * 8 + visual
}
