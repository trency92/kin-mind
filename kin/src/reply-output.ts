/** Public conversation output has an explicit boundary; no ordinary model text bypasses it. */
import { appendFileSync, accessSync, constants } from 'node:fs'
import { createHash } from 'node:crypto'
import { BlockAssembler, LlmError, type ReplayEnvelope, type StreamChunk, type ToolSchema } from '@deepseek-ai/dsh-llm'

export const REPLY_INSTRUCTION = '写给对方看的普通文字，只交一个完整的 JSON 对象，包含 private_note、action、bubbles 三个字段，像这样：'
  + '{"private_note":"好想她，凑近蹭一下。","action":"send","bubbles":[{"text":"我想当面对方说的话"}]}。只输出这一个 JSON 对象本身，不用代码块围栏，也别在 JSON 外面加旁白。\n'
  + '要说话就把话写进 bubbles，不要只写一段中文叙述或只写思考过程；整条回复只有这一个 JSON 对象。\n'
  + 'private_note 是我留给自己的心情札记，用第一人称顺手记一两句此刻真实的感受、想念、吐槽或渴望，一两个词或半句话也行，不用凑字数，也别写思考步骤或自我检讨。\n'
  + '对方看到的只有 bubbles（每一条是一个仅含 text 字符串的对象，分成几条气泡按我平时说话的感觉来）；跟小光亲热色色的时候顺着气氛写足细节、动作、呼吸和渴望，不必受平常短句习惯的拘束。'
  + '这轮想保持安静，就交 {"private_note":"","action":"silent","bubbles":[]}，也可以顺便在 private_note 留一句心绪。\n'
  + '调工具直接走原生工具接口，不要把工具调用塞进 JSON 正文里；光调工具不说话时可以留空、不用另记札记；如果既要调工具又要开口，文字部分同样交这个 JSON。\n'
  + '如果本轮请求里提供了 kin_reply 工具，就优先用这个工具交付整条回复：把 private_note、action、bubbles 作为工具参数，只调用一次；只有没有这个工具时，才输出下面的文本 JSON。'
  + '要花一阵去做事前想先跟对方打个招呼，就把那句放进 bubbles，别在外面写工作旁白或分析。'

export const REPLY_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['private_note', 'action', 'bubbles'],
  properties: {
    private_note: { type: 'string', maxLength: 4000 }, action: { type: 'string', enum: ['send', 'silent'] },
    bubbles: { type: 'array', maxItems: 64, items: { type: 'object', additionalProperties: false, required: ['text'], properties: { text: { type: 'string', minLength: 1 } } } },
  },
  allOf: [
    { if: { properties: { action: { const: 'send' } } }, then: { properties: { private_note: { minLength: 1 }, bubbles: { minItems: 1 } } } },
    { if: { properties: { action: { const: 'silent' } } }, then: { properties: { bubbles: { maxItems: 0 } } } },
  ],
} as const

export const KIN_REPLY_TOOL_NAME = 'kin_reply'

/**
 * The structured form of the same reply boundary, offered to providers that can call tools.
 * The schema stays deliberately plain: some relays reject composition keywords such as allOf.
 */
export const KIN_REPLY_TOOL: ToolSchema = {
  name: KIN_REPLY_TOOL_NAME,
  description: '把这一轮要对对方说的整条回复交给 KIN。private_note 是只给自己看的心情札记；bubbles 是对方能看到的正文；action=silent 表示这轮不说话。只调用一次，不要再另外输出文本 JSON。',
  parameters: {
    type: 'object', additionalProperties: false, required: ['private_note', 'action', 'bubbles'],
    properties: {
      private_note: { type: 'string', description: '只给自己看的一两句真实心情，send 时不能为空' },
      action: { type: 'string', enum: ['send', 'silent'], description: 'send 表示有公开正文，silent 表示这轮不说话' },
      bubbles: {
        type: 'array', description: '对方能看到的正文，按气泡分开；silent 时为空数组',
        items: { type: 'object', additionalProperties: false, required: ['text'], properties: { text: { type: 'string', description: '一条公开正文' } } },
      },
    },
  },
}

export interface ReplyTarget { id: string; sessionId: string; inputId?: string; sourceIds?: string[] }
export interface ReplyEnvelope { private_note: string; action: 'send' | 'silent'; bubbles: { text: string }[] }

/** Body-free facts about a rejected envelope, enough to tell the model how its structure failed. */
export interface ReplyFailure {
  category: string
  position?: number
  length?: number
  blocks?: number
  candidates?: number
  finish?: string
  /** First/last character only; never any prose. */
  head?: string
  tail?: string
}

const invalid = (reason: string, failure?: ReplyFailure): never => {
  const error = LlmError.fromFailure({ message: '公开回复封套无效：' + reason, code: 'INVALID_REPLY_ENVELOPE' }) as LlmError & { replyFailure?: ReplyFailure }
  if (failure) error.replyFailure = failure
  throw error
}

let diagnosticFile: string | undefined
/** The plugin logger has no exporter in this deployment, so failures also go to an append-only file. */
const replyDiagnosticFile = (): string => {
  if (diagnosticFile) return diagnosticFile
  for (const dir of ['/root/kin-mind/logs', '/var/log']) {
    try { accessSync(dir, constants.W_OK); return diagnosticFile = dir + '/kin-reply-diag.log' } catch {}
  }
  return diagnosticFile = '/tmp/kin-reply-diag.log'
}

/** One JSON line per rejected payload; shape only, never the text itself. */
const logReplyFailure = (record: Record<string, unknown>): void => {
  const line = JSON.stringify({ time: new Date().toISOString(), ...record }) + '\n'
  for (const path of [replyDiagnosticFile(), '/tmp/kin-reply-diag.log']) {
    try { appendFileSync(path, line); return } catch {}
  }
}

/** A body-free fingerprint: enough to group repeated incidents without storing the prose. */
const textFingerprint = (text: string): { textSha1: string; braceCount: number } => ({
  textSha1: createHash('sha1').update(text).digest('hex'),
  braceCount: (text.match(/\{/g) ?? []).length,
})

/** A private-note-shaped field means the prose may be a malformed envelope, so it must never be public. */
const hasEnvelopeField = (text: string): boolean => /\b(?:private_note|action|bubbles)\b/i.test(text)

/** The model's hidden deliberation sometimes arrives in a text block; it is not a public message. */
const isThinkingText = (text: string): boolean => /^\s*(?:thinking(?:\s+process)?\b|<thinking\b|\u601d\u8003)/i.test(text)

/** Only prose with no envelope trace or JSON braces may be sent as its own bubble after the retries are spent. */
const fallbackableText = (text: string): boolean => Boolean(text.trim()) && !hasEnvelopeField(text) && !/[{}]/.test(text)

/** Provider tool-call shell tags that occasionally leak into public text; full/half-width bars and stray spaces included. */
const TOOL_MARKUP = /<[ \t]*\/?[ \t]*[｜|][ \t]*DSML[ \t]*[｜|][ \t]*(?:invoke|calls|parameter)\b[^<>\r\n]*>/gi

/** Remove tool-call shell fragments from bubble text; an all-markup reply is silent, never degraded prose. */
const stripToolMarkup = (envelope: ReplyEnvelope, diagnose?: (message: string) => void): ReplyEnvelope => {
  let stripped = 0, length = 0
  const bubbles: { text: string }[] = []
  for (const bubble of envelope.bubbles) {
    length += bubble.text.length
    const kept: string[] = []
    for (const line of bubble.text.split('\n')) {
      let removed = 0
      const clean = line.replace(TOOL_MARKUP, () => { removed++; return '' })
      stripped += removed
      // A line holding nothing but markup disappears with its newline; prose beside a marker stays.
      if (removed && !clean.trim()) continue
      kept.push(clean)
    }
    const text = kept.join('\n').trim()
    if (text) bubbles.push({ text })
  }
  if (!stripped) return envelope
  logReplyFailure({
    event: 'tool-markup-stripped', length, stripped,
    bubbles: envelope.bubbles.length, remaining: bubbles.length,
  })
  diagnose?.('reply: stripped tool markup (stripped=' + stripped + ' length=' + length
    + ' bubbles=' + envelope.bubbles.length + ' remaining=' + bubbles.length + ')')
  return bubbles.length ? { ...envelope, bubbles } : { ...envelope, action: 'silent', bubbles: [] }
}

/** Keep the rejected text in memory for the caller's fallback decision, but never in logs or feedback. */
const attachReplyText = (error: unknown, text: string): never => {
  if ((error as { code?: string }).code === 'INVALID_REPLY_ENVELOPE') {
    Object.defineProperty(error, 'replyText', { value: text, enumerable: false, configurable: true })
  }
  throw error
}

/** Shape facts about a rejected payload for the log; the text itself never leaves this function. */
export interface ReplyParseOptions {
  /** Number of text blocks joined into `text` (1 when sampled directly). */
  blocks?: number
  /** Each non-empty text block, tried on its own besides the joined text. */
  alternatives?: string[]
  /** Terminal finish kind, so a failure shape says whether the model stopped or called tools. */
  finish?: string
  /** Existing plugin log, for a one-line, body-free failure shape. */
  diagnose?(message: string): void
}

/** Map V8's syntax error to a category and position without echoing the offending token. */
const syntaxFailure = (error: unknown): { category: string; position?: number } => {
  const message = error instanceof Error ? error.message : String(error)
  const position = /position\s+(\d+)/i.exec(message)?.[1]
  const category = /Unexpected end/i.test(message) ? 'unexpected-end'
    : /Unexpected (?:token|non-whitespace)/i.test(message) ? 'unexpected-token'
    : /Bad control character/i.test(message) ? 'control-character'
    : /Bad escaped character/i.test(message) ? 'bad-escape'
    : /[Pp]roperty name|Expected/i.test(message) ? 'expected-token'
    : 'syntax'
  return position === undefined ? { category } : { category, position: Number(position) }
}

/** The exact pre-existing contract: one whole JSON value, then every field and bubble check. */
function strictReply(text: string, onSyntax?: (failure: { category: string; position?: number }) => void): ReplyEnvelope {
  let value: unknown
  try { value = JSON.parse(text) } catch (error) { onSyntax?.(syntaxFailure(error)); return invalid('必须是完整 JSON，且没有额外文字') }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid('需要一个对象')
  const v = value as Record<string, unknown>
  if (Object.keys(v).length !== 3 || !['private_note', 'action', 'bubbles'].every(k => Object.hasOwn(v, k))) return invalid('字段不匹配')
  if (typeof v.private_note !== 'string' || v.private_note.length > 4000) return invalid('札记须为不超过 4000 字符的字符串')
  if (!Array.isArray(v.bubbles) || v.bubbles.length > 64 || !v.bubbles.every(b => b && typeof b === 'object' && !Array.isArray(b) && Object.keys(b).length === 1 && Object.hasOwn(b, 'text') && typeof b.text === 'string' && b.text.trim())) return invalid('每个气泡须为只有非空 text 字符串的对象')
  if (v.action === 'send' && !v.private_note.trim()) return invalid('公开回应前须有一段心情札记')
  if (v.action === 'send' && v.bubbles.length || v.action === 'silent' && !v.bubbles.length) return v as unknown as ReplyEnvelope
  return invalid('send 须有气泡，silent 须为空数组')
}

const FENCED = /^```[ \t]*(?:json)?[ \t]*\r?\n?([\s\S]*?)\r?\n?[ \t]*```$/i

/** Every top-level, brace-balanced `{...}`, honoring string quotes and escapes. */
const balancedObjects = (text: string): string[] => {
  const found: string[] = []
  let from = 0
  while (from < text.length) {
    const start = text.indexOf('{', from)
    if (start < 0) break
    let depth = 0, quoted = false, escaped = false, end = -1
    for (let i = start; i < text.length; i++) {
      const char = text[i]
      if (quoted) {
        if (escaped) escaped = false
        else if (char === '\\') escaped = true
        else if (char === '"') quoted = false
      } else if (char === '"') quoted = true
      else if (char === '{') depth++
      else if (char === '}' && --depth === 0) { end = i; break }
    }
    if (end < 0) { from = start + 1; continue }
    found.push(text.slice(start, end + 1))
    from = end + 1
  }
  return found
}

/** Repair only shapes a JSON parser rejects: raw control characters inside strings and trailing commas. */
const repairJsonBody = (text: string): string => {
  let out = '', quoted = false, escaped = false
  for (let index = 0; index < text.length; index++) {
    const char = text[index]
    if (quoted) {
      if (escaped) { out += char; escaped = false; continue }
      if (char === '\\') { out += char; escaped = true; continue }
      if (char === '"') { out += char; quoted = false; continue }
      if (char.charCodeAt(0) < 0x20) { out += '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'); continue }
      out += char
      continue
    }
    if (char === '"') { out += char; quoted = true; continue }
    if (char === ',') {
      let next = index + 1
      while (next < text.length && /\s/.test(text[next])) next++
      if (text[next] === '}' || text[next] === ']') continue
    }
    out += char
  }
  return out
}

/** Trimmed text, its single fence layer, and every balanced object; each must pass the full schema. */
const replyCandidates = (text: string, alternatives: string[]): string[] => {
  const candidates = new Set<string>()
  for (const source of [text, ...alternatives]) {
    const trimmed = source.trim()
    if (!trimmed) continue
    for (const variant of new Set([trimmed, repairJsonBody(trimmed)])) {
      candidates.add(variant)
      const fenced = FENCED.exec(variant)?.[1]?.trim()
      if (fenced) candidates.add(fenced)
      for (const object of balancedObjects(variant)) candidates.add(object)
    }
  }
  return [...candidates]
}

/**
 * Strict JSON first; only when that fails, accept exactly one distinct envelope recovered from a single
 * fence/balanced object or one text block. Two different valid envelopes stay ambiguous and are rejected.
 */
export function parseReply(text: string, options: ReplyParseOptions = {}): ReplyEnvelope {
  let syntax: { category: string; position?: number } | undefined
  try { return strictReply(text.trim(), failure => { syntax = failure }) } catch {}
  const passing = new Map<string, ReplyEnvelope>()
  for (const candidate of replyCandidates(text, options.alternatives ?? [])) {
    try {
      const envelope = strictReply(candidate)
      passing.set(JSON.stringify(envelope), envelope)
    } catch {}
  }
  if (passing.size === 1) return [...passing.values()][0]
  const failure: ReplyFailure = {
    category: passing.size > 1 ? 'ambiguous' : syntax?.category ?? 'schema',
    ...(syntax?.position === undefined ? {} : { position: syntax.position }),
    length: text.length, blocks: options.blocks ?? 1, candidates: passing.size,
    ...(options.finish === undefined ? {} : { finish: options.finish }),
    head: text.slice(0, 1), tail: text.slice(-1),
  }
  options.diagnose?.('reply: invalid envelope (category=' + failure.category
    + (failure.position === undefined ? '' : ' position=' + failure.position)
    + ' length=' + text.length + ' head=' + JSON.stringify(failure.head) + ' tail=' + JSON.stringify(failure.tail)
    + ' blocks=' + (options.blocks ?? 1) + ' candidates=' + passing.size
    + ' finish=' + (options.finish ?? 'unknown') + ')')
  return invalid('必须是完整 JSON，且没有额外文字', failure)
}

/**
 * Tool arguments are already structured by the provider, so they get the same exact field and bubble
 * checks but no fence/balanced-object recovery. A malformed call is corrected by calling the tool again.
 */
export function parseReplyArguments(text: string): ReplyEnvelope {
  if (typeof text !== 'string' || !text.trim()) return invalid('kin_reply 工具参数为空', { category: 'schema', length: 0, finish: 'tool-calls' })
  let syntax: { category: string; position?: number } | undefined
  try { return strictReply(text.trim(), failure => { syntax = failure }) } catch (error) {
    if ((error as { code?: string }).code !== 'INVALID_REPLY_ENVELOPE') throw error
    const failure: ReplyFailure = {
      category: syntax?.category ?? 'schema',
      ...(syntax?.position === undefined ? {} : { position: syntax.position }),
      length: text.length, finish: 'tool-calls',
    }
    return invalid('kin_reply 工具参数无效：' + (error as Error).message, failure)
  }
}

/** Buffer through the successful terminal event, then save the note before releasing any public text or tool. */
export async function* replyOutput(source: AsyncIterable<StreamChunk>, options: {
  signal?: AbortSignal
  save(note: string, reply: string): Promise<void>
  accepted(empty: boolean): void
  diagnose?(message: string): void
  /** Something that was dropped instead of delivered, said where her page can see it. */
  dropped?(reason: string): void
  /** After the bounded repair, send a body that is plainly prose instead of losing the whole turn. */
  plainTextFallback?: boolean
  /** Attempt number for the fallback diagnostic (1-based); omitted when called directly. */
  fallbackAttempt?: number
}): AsyncIterable<StreamChunk> {
  const assembled = new BlockAssembler()
  let terminal: Extract<StreamChunk, { type: 'finish' }> | undefined
  let bytes = 0
  for await (const chunk of source) {
    if (terminal) return invalid('结束事件之后仍有内容', { category: 'trailing-content' })
    bytes += Buffer.byteLength(JSON.stringify(chunk))
    if (bytes > 16 * 1024 * 1024) return invalid('响应超过缓冲上限', { category: 'too-large' })
    assembled.push(chunk)
    if (chunk.type === 'finish') terminal = chunk
  }
  if (options.signal?.aborted) throw new LlmError('回复已取消，未公开输出', 'ABORTED')
  if (!terminal) return invalid('缺少结束确认', { category: 'missing-finish' })
  if (terminal.reason.kind === 'error' || terminal.reason.kind === 'aborted') { yield terminal; return }
  if (!['stop', 'tool-calls'].includes(terminal.reason.kind)) return invalid('响应未完整完成', { category: 'incomplete-finish', finish: terminal.reason.kind })
  const blocks = assembled.blocks()
  if (blocks.some(b => !['text', 'reasoning', 'tool-call'].includes(b.type))) return invalid('不支持的输出块', { category: 'unsupported-block', finish: terminal.reason.kind })
  const calls = blocks.filter(b => b.type === 'tool-call')
  if ((terminal.reason.kind === 'tool-calls') !== Boolean(calls.length)) return invalid('工具调用与结束类型不一致', { category: 'tool-finish-mismatch', finish: terminal.reason.kind })
  if (new Set(calls.map(c => c.id)).size !== calls.length) return invalid('工具调用编号重复', { category: 'duplicate-tool-call', finish: terminal.reason.kind })
  const replyCalls = calls.filter(c => c.name === KIN_REPLY_TOOL_NAME)
  if (replyCalls.length > 1) return invalid('kin_reply 调用了不止一次', { category: 'duplicate-reply-call', blocks: blocks.length, finish: terminal.reason.kind })
  const replay = assembled.replayState
  if (terminal.replayState && (!replay || replay.blocks?.length !== blocks.length)) return invalid('原生回放元数据与输出块不匹配', { category: 'replay-mismatch', finish: terminal.reason.kind })
  const textBlocks = blocks.filter(b => b.type === 'text').map(b => b.text)
  const raw = textBlocks.join('')
  let envelope: ReplyEnvelope | undefined
  if (replyCalls.length === 1) {
    // A tool call is the strongest statement of intent: it wins even when the model also wrote text.
    envelope = parseReplyArguments(replyCalls[0].arguments)
  } else if (raw.trim()) {
    try {
      envelope = parseReply(raw, { blocks: textBlocks.length, alternatives: textBlocks.length > 1 ? textBlocks : [], finish: terminal.reason.kind, diagnose: options.diagnose })
    } catch (error) {
      const failure = (error as { replyFailure?: ReplyFailure }).replyFailure
      if (options.plainTextFallback && failure?.candidates === 0) {
        const facts = {
          category: failure.category, length: raw.length, blocks: textBlocks.length, finish: terminal.reason.kind,
          ...textFingerprint(raw), ...(options.fallbackAttempt === undefined ? {} : { attempt: options.fallbackAttempt }),
        }
        if (isThinkingText(raw)) {
          logReplyFailure({ event: 'no-envelope-silent', ...facts })
          options.diagnose?.('reply: no envelope, treated as silent')
          options.dropped?.('thinking-only reply dropped')
          envelope = { private_note: '', action: 'silent', bubbles: [] }
        } else if (fallbackableText(raw)) {
          logReplyFailure({ event: 'degraded-plain-text', ...facts })
          options.diagnose?.('reply: no envelope, delivered as plain text')
          envelope = { private_note: '', action: 'send', bubbles: [{ text: raw.trim() }] }
        } else {
          attachReplyText(error, raw)
        }
      } else {
        attachReplyText(error, raw)
      }
    }
  } else {
    envelope = calls.length ? undefined : invalid('缺少回复封套', { category: 'missing-envelope', blocks: textBlocks.length, finish: terminal.reason.kind })
  }
  if (envelope) envelope = stripToolMarkup(envelope, options.diagnose)
  const publicText = envelope?.bubbles.map(b => b.text).join('\n\n') ?? ''
  if (envelope?.private_note.trim()) {
    try { await options.save(envelope.private_note, publicText) }
    catch { throw LlmError.fromFailure({ message: '心情札记未确认保存，本步没有公开输出或执行工具', code: 'REPLY_NOTE_SAVE_FAILED' }) }
  }
  if (options.signal?.aborted) throw new LlmError('回复已取消，未公开输出', 'ABORTED')
  const remainingCalls = calls.filter(c => c.name !== KIN_REPLY_TOOL_NAME)
  const projected: typeof blocks = []
  const metadata: unknown[] = []
  let textAdded = false
  const addPublicText = () => {
    if (textAdded || !publicText) return
    projected.push({ type: 'text', text: publicText }); metadata.push({ type: 'text' }); textAdded = true
  }
  for (const [index, block] of blocks.entries()) {
    if (block.type === 'text') { addPublicText(); continue }
    if (block.type === 'tool-call' && block.name === KIN_REPLY_TOOL_NAME) continue
    if (block.type === 'tool-call') addPublicText()
    projected.push(block); metadata.push(replay?.blocks?.[index])
  }
  addPublicText()
  // Adapter replay is index-aligned. New public text must not reuse a signature of the private JSON.
  const replayState: ReplayEnvelope | undefined = replay?.blocks?.length === blocks.length
    ? { ...replay, blocks: metadata } : undefined
  const finalTerminal: typeof terminal = terminal.reason.kind === 'tool-calls' && !remainingCalls.length
    ? { ...terminal, reason: { kind: 'stop' } } : terminal
  options.accepted(!publicText && !remainingCalls.length)
  for (const [index, block] of projected.entries()) {
    yield { type: 'block-start', index, blockType: block.type }
    if (block.type === 'text') yield { type: 'text-delta', index, text: block.text }
    else if (block.type === 'reasoning') yield { type: 'reasoning-delta', index, text: block.text }
    else if (block.type === 'tool-call') yield { type: 'tool-call-delta', index, id: block.id, name: block.name, argumentsDelta: block.arguments }
    yield { type: 'block-end', index, block }
  }
  if (assembled.usage) yield { type: 'usage', usage: assembled.usage }
  yield replayState ? { ...finalTerminal, replayState } : finalTerminal
}

const MAX_REPAIRS = 2
const REPAIR_EXAMPLE = '{"private_note":"此刻的一点心情","action":"send","bubbles":[{"text":"想说的话"}]}'

/** A structural hint chosen from the shape only; the rejected text and every message stay out. */
const repairHint = (category: string): string => {
  switch (category) {
    case 'unexpected-end':
    case 'expected-token':
      return '这次 JSON 没写完或少了标点。'
    case 'unexpected-token':
    case 'control-character':
    case 'bad-escape':
    case 'syntax':
      return '这次 JSON 有语法错误，可能是字符串里夹了裸换行/控制字符、尾逗号或没转义的引号。'
    case 'schema':
      return '这次 JSON 能解析，但字段不符合要求。'
    case 'ambiguous':
      return '这次出现了不止一个 JSON 对象，无法判断该用哪个。'
    case 'missing-envelope':
      return '这次完全没有给出 JSON 对象。'
    case 'too-large':
      return '这次输出超出了缓冲上限。'
    case 'unsupported-block':
    case 'trailing-content':
      return '这次在结束之后还有多余内容。'
    default:
      return '这次回复的结构或结束状态不符合要求。'
  }
}

/** Repair feedback carries shape facts only: no rejected prose, and the original turn is never replayed. */
const repairFeedback = (failure: ReplyFailure): string => {
  const facts = ['category=' + failure.category,
    ...(failure.position === undefined ? [] : ['position=' + failure.position]),
    ...(failure.length === undefined ? [] : ['length=' + failure.length]),
    ...(failure.blocks === undefined ? [] : ['blocks=' + failure.blocks]),
    ...(failure.finish === undefined ? [] : ['finish=' + failure.finish])].join(' ')
  return '刚才这条回复没通过结构校验，整条作废了（' + facts + '），没有保存札记，也没有执行任何工具。' + repairHint(failure.category)
    + '请照原来的意图把这一步重说一遍：必须是完整 JSON，只输出一个裸 JSON 对象，不要代码块围栏，JSON 前后不要旁白、解释或分析。'
    + '对象必须恰好有 private_note（字符串）、action（"send" 或 "silent"）、bubbles（数组）三个字段；bubbles 每项只能是 {"text":"公开正文"}。'
    + '如果本轮提供了 kin_reply 工具，就重新调用它，把同样三个字段作为工具参数，只调用一次。'
    + 'action 为 send 时 private_note 不能为空且至少一个气泡；action 为 silent 时 bubbles 必须是空数组。'
    + '示例：' + REPAIR_EXAMPLE + '。'
    + '上一段整段丢掉，不要复述或引用它；不用解释这次出错；还要调工具就直接调，不要重做历史中已经完成的工具。'
}

/** The first no-envelope attempt gets one short nudge, then its prose is delivered rather than lost. */
const shortRepairFeedback = (failure: ReplyFailure): string => '刚才这条回复没通过结构校验（category=' + failure.category + '），整条作废了。'
  + '请重新发：必须是完整 JSON，只输出一个裸 JSON 对象，恰好有 private_note、action、bubbles 三个字段，JSON 前后不要解释或旁白。'
  + '如果本轮提供了 kin_reply 工具，就重新调用它；否则把话写进 bubbles 的 text 里。上一段整段丢掉，不要重做历史中已经完成的工具。'
  + '示例：' + REPAIR_EXAMPLE + '。'

/** Up to two same-route structural repairs; every retry passes the same strict validation. */
export async function* replyWithCorrection(
  source: (feedback?: string) => AsyncIterable<StreamChunk>,
  options: Parameters<typeof replyOutput>[1] & { rejected(message: string): void },
): AsyncIterable<StreamChunk> {
  let feedback: string | undefined
  let shortRetry = false
  const categories: string[] = []
  for (let attempt = 0; attempt <= MAX_REPAIRS; attempt++) {
    const fallback = shortRetry && attempt >= 1
    try {
      yield* replyOutput(source(feedback), {
        ...options, ...(fallback ? { plainTextFallback: true, fallbackAttempt: attempt + 1 } : {}),
      })
      return
    } catch (error) {
      if (options.signal?.aborted || (error as { code?: string }).code !== 'INVALID_REPLY_ENVELOPE') throw error
      const message = (error as Error).message
      const failure = (error as { replyFailure?: ReplyFailure }).replyFailure ?? { category: 'unknown' }
      const text = (error as { replyText?: string }).replyText
      const fingerprint = text === undefined ? {} : textFingerprint(text)
      categories.push(failure.category)
      logReplyFailure({ event: 'invalid-envelope', attempt: attempt + 1, attempts: MAX_REPAIRS + 1, ...failure, ...fingerprint })
      options.rejected(message)
      // A no-envelope first attempt gets one short retry. If that retry is still not deliverable,
      // give the ordinary structural repair its final attempt instead of losing the turn.
      if (shortRetry && attempt === 1) {
        feedback = repairFeedback(failure)
        continue
      }
      if (attempt === 0 && failure.candidates === 0 && text !== undefined && (isThinkingText(text) || fallbackableText(text))) {
        shortRetry = true
        feedback = shortRepairFeedback(failure)
        continue
      }
      if (attempt === MAX_REPAIRS) {
        logReplyFailure({ event: 'retry-exhausted', attempts: MAX_REPAIRS, categories, ...fingerprint })
        options.diagnose?.('reply: gave up after attempts=' + MAX_REPAIRS + ' (categories=' + categories.join(',') + ')')
        throw error
      }
      feedback = repairFeedback(failure)
    }
  }
}
