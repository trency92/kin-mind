/**
 * Feishu, as legacy/feishu did it: messages pushed over the long connection, and a catch-up every 15 s that
 * lists each chat she knows from where the last complete one began (5 min overlap, never more than a day back),
 * so what a dropped connection missed still comes in, once. Attachments are saved to her data dir. Sends carry
 * an idempotency key Feishu keeps for an hour; delivery retries reuse that key.
 *
 * Her words go out as Feishu shows them: markdown as a rich-text post (a plain message would show the symbols),
 * anything else as text. While she writes, the message she is answering carries a reaction — this platform has
 * no typing state for a bot — and it is taken back when the turn ends. A reaction that fails is cosmetic and
 * never fails the turn or a send.
 */
import { mkdirSync, readFileSync, statSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { cardText, forwardText, looksMarkdown, markdownPost, postText } from './feishu-rich.js'
import { connect, type Socket } from './feishu-socket.js'
import { call, hash, imageType, keep, outcome, preview, sent, Store, type State } from './store.js'
import type { Address, Inbound, Part, Sent, Transport } from './transport.js'
import { oggDuration } from './voice.js'

export interface FeishuAccount {
  appId: string
  appSecret: string
  /** The Feishu (or Lark) open platform address, e.g. https://open.<domain>. */
  domain: string
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const CATCH_UP_EVERY = 15_000
const OVERLAP = 5 * MINUTE
const LOOKBACK = 24 * 60 * MINUTE
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024
const TOKEN_INVALID_CODES = new Set([99991661, 99991663, 99991664])
const FILE_TYPES: Record<string, string> = { '.pdf': 'pdf', '.doc': 'doc', '.docx': 'doc', '.xls': 'xls', '.xlsx': 'xls', '.ppt': 'ppt', '.pptx': 'ppt', '.mp4': 'mp4' }
/** The reaction that stands in for "typing": Feishu has no typing state for a bot, only reactions to react to. */
const WORKING = 'Typing'
/** A reaction is only put on a message that just came in: on a day-old one it would read as nonsense. */
const REACTION_FRESH = 10 * MINUTE
/** The emoji he uses, in words she reads; anything else is named by its platform type. */
const EMOJI_WORDS: Record<string, string> = {
  THUMBSUP: '点赞', OK: 'OK', DONE: '完成', HEART: '爱心', SMILE: '微笑', LAUGH: '大笑',
  CRY: '哭', ANGRY: '生气', THANKS: '感谢', CLAP: '鼓掌', THINKING: '思考', SURPRISE: '惊讶',
}

interface FeishuState extends State {
  /** Every chat she has heard from or written to, and the time before which nothing in it is missing. */
  chats: Record<string, { kind: Address['kind']; covered: number }>
}

/** One message as a pushed event and a listed one both describe it. */
interface Message {
  id: string
  chat: string
  kind: Address['kind']
  type: string
  content: string
  sender: string
  fromBot: boolean
  mentions: { key: string; id?: string; name?: string }[]
  at: number
  parentId?: string
}

const MAX_PARENT_CACHE = 256

type Resource = { key: string; type: 'image' | 'file'; kind: 'image' | 'voice' | 'video' | 'file'; name?: string; sticker?: boolean }

export class Feishu implements Transport {
  readonly id = 'feishu'
  private readonly store: Store<FeishuState>
  private token?: { value: string; until: number }
  private tokenPending?: Promise<string>
  private bot?: Promise<string>
  private socket?: Socket
  private timer?: NodeJS.Timeout
  private catchingUp = false
  /** Messages being taken in, by chat: each chat in its own order, so one chat's download holds up no other. */
  private readonly intake = new Map<string, Promise<void>>()
  /** Bounded LRU cache of quoted parent message snippets so replied-to context stays intact without extra API calls. */
  private readonly parentSnippets = new Map<string, string>()
  /** The last thing a person said in a chat, and when: where a "typing" reaction goes, if it is still fresh. */
  private readonly heard = new Map<string, { id: string; at: number }>()
  /** The reaction standing in for "typing", by chat, so it can be taken back; `tries` counts failed removals. */
  private readonly reacting = new Map<string, { message: string; id: string; tries: number }>()
  /** An add on its way: a stop that arrives meanwhile waits for it rather than leaving the mark behind. */
  private readonly adding = new Map<string, Promise<void>>()
  /** Reaction attempts that failed in a row: after a few the platform evidently will not have them, and it is not asked again. */
  private reactionsRefused = 0
  private readonly reactionSaid = new Set<string>()
  /** When a rich-text refusal was last logged: a tenant that dislikes posts must not fill her log with it. */
  private postSaid = 0
  /** Chat names asked for and kept (a shared chat card says only its id). */
  private readonly names = new Map<string, { name?: string; until: number }>()
  /** Who is in a group, by chat, read once an hour rather than once a message. */
  private readonly memberships = new Map<string, { until: number; names: Promise<Map<string, string>> }>()
  private closed = false
  private problem?: string
  private current: ReturnType<Transport['status']> = { state: 'stopped' }
  private inbound: (message: Inbound) => void = () => {}

  constructor(
    private readonly account: FeishuAccount,
    private readonly dir: string,
    private readonly log: (message: string) => void,
    private readonly onConnected?: () => void,
  ) {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    this.store = new Store(join(dir, 'state.json'), { seen: {}, sent: {}, chats: {} })
  }

  async start(inbound: (message: Inbound) => void) {
    this.inbound = inbound
    this.socket = connect({
      ...this.account,
      onEvent: (event) => this.pushed(event),
      onState: (state, reason) => {
        if (this.closed) return
        const prev = this.current.state
        this.current = { state, ...(reason ? { reason } : {}) }
        if (state === 'connected' && prev !== 'connected') this.onConnected?.()
      },
    })
    this.timer = setInterval(() => void this.catchUp(), CATCH_UP_EVERY)
    void this.catchUp()
  }

  async close() {
    this.closed = true
    clearInterval(this.timer)
    this.socket?.close()
    // A "typing" mark left standing would sit on his message for good: taken back while the token still works.
    for (const standing of this.reacting.values()) {
      void this.api('DELETE', `/open-apis/im/v1/messages/${encodeURIComponent(standing.message)}/reactions/${encodeURIComponent(standing.id)}`, undefined, false, 5_000).catch(() => {})
    }
    this.reacting.clear()
    this.current = { state: 'stopped' }
    // It hands over and writes nothing more, so it cannot undo what the connection opened next keeps. A message
    // it was still taking in was never marked seen: that one is given to the next connection again (a push left
    // unanswered is sent again, and catch-up lists the rest).
    this.store.close()
  }

  status() {
    return this.problem && this.current.state === 'connected' ? { ...this.current, reason: this.problem } : this.current
  }

  async send(to: Address, part: Part, id: string, retryUnknown = false): Promise<Sent> {
    const prior = this.store.value.sent[id]
    if (prior && (prior.state === 'accepted' || (prior.state === 'unknown' && !retryUnknown))) return sent(prior)
    if (retryUnknown && prior?.state === 'unknown' && Date.now() - prior.at >= HOUR) {
      const reason = '超过飞书 1 小时去重窗口，无法安全重试'
      this.store.settle(id, { ...prior, reason })
      return { ...sent(prior), reason, expired: true }
    }
    const fail = (reason: string) => this.store.settle(id, retryUnknown && prior?.state === 'unknown'
      ? { ...prior, reason }
      : { chat: to.chat, at: Date.now(), state: 'failed', reason })
    if ('file' in part && (part.kind === 'file' || part.kind === 'video') && !part.named) return fail('飞书上只发对方点名要的文件')
    this.store.value.chats[to.chat] ??= { kind: to.kind, covered: Date.now() }
    const existing = retryUnknown && prior?.state === 'unknown' && prior.request && typeof prior.request === 'object'
      ? prior.request as { receive_id: string; msg_type: string; content: string; uuid: string }
      : undefined
    // Kept whether this is a first send or a retry, so a post the platform refuses can still go as text.
    const words = 'text' in part ? part.text : undefined
    let message: { msg_type: string; content: string } | undefined
    try {
      if (!existing) {
        if ('text' in part) message = this.compose(part.text)
        else message = await this.upload(part)
      }
      await this.tenant()
    } catch (error) {
      return fail((error as Error).message)
    }
    // The same delivery id always gives the same uuid: Feishu makes at most one message of it within the hour.
    const request = existing ?? { receive_id: to.chat, ...message!, uuid: hash(id).slice(0, 32) }
    const at = retryUnknown && prior?.state === 'unknown' ? prior.at : Date.now()
    // On disk before the platform can see it: a stop half way leaves it unknown, never unsent.
    this.store.settle(id, { chat: to.chat, at, request, state: 'unknown', reason: 'sending' })
    const result = await this.submit(request)
    // A post the platform refused still reaches him as plain text, under the same id and uuid: words that show
    // their markdown symbols are better than a reply that never arrives.
    if (result.state === 'failed' && request.msg_type === 'post' && words !== undefined) {
      if (Date.now() - this.postSaid >= HOUR) {
        this.postSaid = Date.now()
        this.log(`feishu refused a rich-text post (${result.reason ?? 'no reason given'}), sent as text`)
      }
      const plain = { ...request, msg_type: 'text', content: JSON.stringify({ text: words }) }
      this.store.settle(id, { chat: to.chat, at, request: plain, state: 'unknown', reason: 'sending' })
      return this.store.settle(id, { chat: to.chat, at, request: plain, ...(await this.submit(plain)) })
    }
    return this.store.settle(id, { chat: to.chat, at, request, ...result })
  }

  /** Her words as Feishu shows them: markdown as a rich-text post, anything else as text. */
  private compose(text: string): { msg_type: 'text' | 'post'; content: string } {
    return looksMarkdown(text)
      ? { msg_type: 'post', content: markdownPost(text) }
      : { msg_type: 'text', content: JSON.stringify({ text }) }
  }

  /**
   * Feishu has no typing state for a bot: the sign is the reaction she puts on the message she is answering,
   * taken back when the turn ends. Failing to put it on or take it off is cosmetic — logged once, then dropped.
   */
  async typing(to: Address, on: boolean) {
    if (!on) {
      // An add still on its way is waited for, so the mark it makes can be taken back in the same breath.
      await this.adding.get(to.chat)?.catch(() => {})
      const standing = this.reacting.get(to.chat)
      if (!standing) return
      try {
        await this.api('DELETE', `/open-apis/im/v1/messages/${encodeURIComponent(standing.message)}/reactions/${encodeURIComponent(standing.id)}`, undefined, false, 10_000)
        this.reacting.delete(to.chat)
      } catch (error) {
        // The id is kept for one more turn's end: dropping it now would leave the mark up for good.
        standing.tries++
        if (standing.tries >= 2) this.reacting.delete(to.chat)
        this.reactionProblem((error as Error).message)
      }
      return
    }
    const heard = this.heard.get(to.chat)
    if (!heard || Date.now() - heard.at > REACTION_FRESH) return
    if (this.reacting.has(to.chat) || this.adding.has(to.chat) || this.reactionsRefused >= 3) return
    const work = (async () => {
      try {
        const data = await this.api('POST', `/open-apis/im/v1/messages/${encodeURIComponent(heard.id)}/reactions`,
          { reaction_type: { emoji_type: WORKING } }, false, 10_000)
        const id = data?.reaction_id
        if (typeof id === 'string' && id) this.reacting.set(to.chat, { message: heard.id, id, tries: 0 })
        this.reactionsRefused = 0
      } catch (error) {
        this.reactionsRefused++
        this.reactionProblem((error as Error).message)
      }
    })()
    this.adding.set(to.chat, work)
    try {
      await work
    } finally {
      this.adding.delete(to.chat)
    }
  }

  /** Said once per reason: a platform that will not have reactions must not fill her log turn after turn. */
  private reactionProblem(reason: string) {
    if (this.reactionSaid.has(reason) || this.reactionSaid.size >= 8) return
    this.reactionSaid.add(reason)
    this.log(`feishu reactions unavailable: ${reason}`)
  }

  /**
   * A tap of an emoji on a message of hers, as something she hears. Only on her own words: her receipts say what
   * she sent, so a reaction elsewhere — or one from the bot itself — is not a message to her.
   */
  private async reacted(data: any, added: boolean) {
    if (String(data.operator_type ?? '') !== 'user') return
    const messageId = String(data.message_id ?? '')
    const emoji = String(data.reaction_type?.emoji_type ?? '')
    const reactor = String(data.user_id?.open_id ?? data.user_id?.user_id ?? '')
    if (!messageId || !emoji || !reactor) return
    // Her own "typing" mark must not come back to her as something he did.
    if (emoji === WORKING) return
    const receipt = Object.values(this.store.value.sent).find((one) => one.platformId === messageId)
    if (!receipt) return
    const chat = receipt.chat
    const at = Number(data.action_time)
    // Millisecond values from the platform land far inside what a date can hold; anything else is taken as now.
    const when = Number.isFinite(at) && at > 0 && at <= 8.64e15 ? at : Date.now()
    const id = `reaction:${messageId}:${emoji}:${reactor}:${added ? 'add' : 'remove'}:${when}`
    // Marked before anything else can await: the same tap delivered twice is one thing heard. Written down now,
    // so a restart between the tap and the next save cannot make it arrive again.
    if (!this.store.fresh(id)) return
    this.store.save()
    const kind = this.store.value.chats[chat]?.kind ?? 'direct'
    const senderName = kind === 'group' ? await this.senderName(chat, reactor) : undefined
    this.inbound({
      transport: this.id, id, chat, kind, sender: reactor,
      ...(senderName ? { senderName } : {}),
      text: added ? `[点了个表情：${EMOJI_WORDS[emoji] ?? emoji}]` : `[把表情收回去了：${EMOJI_WORDS[emoji] ?? emoji}]`,
      at: new Date(when).toISOString(),
    })
  }

  async check(_to: Address, id: string): Promise<Sent> {
    const receipt = this.store.value.sent[id]
    // Receipts are kept a week: an older unknown send can no longer be confirmed, and failed would mean "send it again".
    if (!receipt) return { state: 'unknown', reason: '这条发送的记录已经不在了，没法确认' }
    if (receipt.state !== 'unknown') return sent(receipt)
    if (receipt.platformId) {
      const data = await this.api('GET', '/open-apis/im/v1/messages/' + encodeURIComponent(receipt.platformId)).catch(() => null)
      if (data?.items?.some((item: { chat_id: string }) => item.chat_id === receipt.chat)) {
        return this.store.settle(id, { ...receipt, state: 'accepted', reason: undefined })
      }
    }
    if (Date.now() - receipt.at >= HOUR) {
      return { ...sent(receipt), expired: true, reason: '超过飞书 1 小时去重窗口，无法安全重试' }
    }
    return sent(receipt)
  }

  private async submit(request: unknown, refreshed = false): Promise<Omit<import('./store.js').Receipt, 'chat' | 'at'>> {
    const answer = await call(this.url('/open-apis/im/v1/messages?receive_id_type=chat_id'), {
      method: 'POST', headers: { authorization: 'Bearer ' + await this.tenant(), 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify(request),
    }, 12_000)
    if (!refreshed && !('error' in answer) && (answer.status === 401 || TOKEN_INVALID_CODES.has(answer.body?.code))) {
      this.token = undefined
      return this.submit(request, true)
    }
    return outcome(answer,
      (body) => (Number.isInteger(body.code) && body.code !== 0 ? `飞书拒绝了：${body.code} ${body.msg ?? ''}`.trim() : undefined),
      ({ body }) => body.data?.message_id)
  }

  private async upload(part: Exclude<Part, { text: string }>) {
    const info = statSync(part.file)
    if (!info.isFile() || info.size === 0 || info.size > MAX_UPLOAD_BYTES) {
      throw new Error('附件不存在、不是普通文件或超过 50 MB 上限')
    }
    const bytes = readFileSync(part.file)
    const name = basename(part.file)
    if (part.kind === 'image') {
      const { image_key } = await this.api('POST', '/open-apis/im/v1/images', () => {
        const form = new FormData()
        form.set('image_type', 'message')
        form.set('image', new Blob([bytes]), name)
        return form
      })
      return { msg_type: 'image', content: JSON.stringify({ image_key }) }
    }
    const voice = part.kind === 'voice'
    const duration = voice ? oggDuration(bytes) : undefined
    const { file_key } = await this.api('POST', '/open-apis/im/v1/files', () => {
      const form = new FormData()
      form.set('file_type', voice ? 'opus' : FILE_TYPES[extname(name).toLowerCase()] ?? 'stream')
      form.set('file_name', name)
      if (duration) form.set('duration', String(duration))
      form.set('file', new Blob([bytes]), name)
      return form
    })
    return { msg_type: voice ? 'audio' : 'file', content: JSON.stringify({ file_key }) }
  }

  private async pushed(event: any) {
    const type = event.header?.event_type
    // He taps an emoji on something she said: that reaches her like a word, not as a lifecycle signal.
    if (type === 'im.message.reaction.created_v1' || type === 'im.message.reaction.deleted_v1') {
      void this.reacted(event.event ?? {}, type === 'im.message.reaction.created_v1')
        .catch((error) => this.log(`feishu reaction event not taken in: ${(error as Error).message}`))
      return
    }
    if (type !== 'im.message.receive_v1') return
    const { message, sender } = event.event ?? {}
    if (!message?.message_id || !message?.chat_id) return
    // ACK WebSocket events within Feishu's 3s deadline instead of awaiting slow media downloads.
    void this.enqueue({
      id: message.message_id, chat: message.chat_id, kind: message.chat_type === 'p2p' ? 'direct' : 'group',
      type: message.message_type, content: message.content, sender: sender?.sender_id?.open_id, fromBot: sender?.sender_type !== 'user',
      mentions: (message.mentions ?? []).map((m: any) => ({ key: m.key, id: m.id?.open_id, name: m.name })), at: Number(message.create_time),
      ...(message.parent_id ? { parentId: String(message.parent_id) } : {}),
    })
  }

  /** Lists every known chat from where its coverage ends; one failing chat never starves the rest. */
  private async catchUp() {
    if (this.catchingUp) return
    this.catchingUp = true
    const failures: string[] = []
    try {
      for (const [chat, known] of Object.entries(this.store.value.chats)) {
        if (this.closed) return
        try {
          const began = Date.now()
          const from = Math.max(known.covered - OVERLAP, began - LOOKBACK)
          let page = ''
          do {
            const data = await this.api('GET', `/open-apis/im/v1/messages?container_id_type=chat&container_id=${encodeURIComponent(chat)}`
              + `&start_time=${Math.floor(from / 1000)}&sort_type=ByCreateTimeAsc&page_size=50${page && '&page_token=' + encodeURIComponent(page)}`)
            if (this.closed) return
            for (const item of data.items ?? []) {
              if (item.deleted || item.upper_message_id) continue
              await this.enqueue({
                id: item.message_id, chat, kind: known.kind, type: item.msg_type, content: item.body?.content ?? '{}',
                sender: item.sender?.id, fromBot: item.sender?.sender_type !== 'user',
                mentions: (item.mentions ?? []).map((m: any) => ({ key: m.key, id: m.id, name: m.name })), at: Number(item.create_time),
                ...(item.parent_id ? { parentId: String(item.parent_id) } : {}),
              })
            }
            page = data.has_more ? data.page_token ?? '' : ''
          } while (page)
          known.covered = began
          this.store.save()
        } catch (error) {
          failures.push(`${chat}: ${(error as Error).message}`)
        }
      }
      if (failures.length) {
        const message = failures[0]!
        if (this.problem !== message) this.log(`feishu catch-up failed: ${message}`)
        this.problem = message
      } else {
        this.problem = undefined
      }
    } finally {
      this.catchingUp = false
    }
  }

  private enqueue(message: Message) {
    const taken = (this.intake.get(message.chat) ?? Promise.resolve()).then(() => this.take(message))
    const settled = taken.catch(() => {}).finally(() => { if (this.intake.get(message.chat) === settled) this.intake.delete(message.chat) })
    this.intake.set(message.chat, settled)
    return taken
  }

  private async take(message: Message) {
    if (this.closed) return
    this.store.value.chats[message.chat] ??= { kind: message.kind, covered: message.at || Date.now() }
    if (message.fromBot || this.store.value.seen[message.id]) return
    this.heard.set(message.chat, { id: message.id, at: message.at || Date.now() })
    const [read, senderName] = await Promise.all([
      this.read(message),
      message.kind === 'group' ? this.senderName(message.chat, message.sender) : Promise.resolve(undefined),
    ])
    const { text, resources, mentioned } = read
    const quoted = message.parentId ? await this.parentSnippet(message.parentId) : undefined
    const files: NonNullable<Inbound['files']> = []
    const notes: string[] = []
    for (const [index, resource] of resources.entries()) {
      try {
        let bytes: Uint8Array
        if (resource.sticker) {
          try {
            bytes = await this.download(message.id, resource)
          } catch {
            bytes = await this.download(message.id, { ...resource, type: resource.type === 'file' ? 'image' : 'file' })
          }
        } else {
          bytes = await this.download(message.id, resource)
        }
        const detected = resource.kind === 'image' ? imageType(bytes) : undefined
        const name = resource.sticker
          ? `sticker.${detected ?? 'webp'}`
          : (resource.name ?? (resource.kind === 'image' ? `image.${detected ?? 'png'}` : 'file'))
        const path = keep(join(this.dir, 'media', hash(message.id).slice(0, 16)), `${index + 1}-${name}`, bytes)
        const look = resource.kind === 'image' ? await preview(path, bytes) : undefined
        files.push({ path, kind: resource.kind, ...(resource.name ? { name: resource.name } : {}), ...(look ? { preview: look } : {}) })
      } catch (error) {
        // The message still goes in; this attachment is named as missing.
        this.log(`feishu attachment not downloaded: ${(error as Error).message}`)
        notes.push(resource.sticker
          ? '[表情]'
          : `[${{ image: '图片', voice: '语音', video: '视频', file: '文件' }[resource.kind]}没下载下来${resource.name ? '：' + resource.name : ''}]`)
      }
    }
    const selfSummary = text || (files[0] ? `[${{ image: '图片', voice: '语音', video: '视频', file: '文件' }[files[0].kind]}${files[0].name ? '：' + files[0].name : ''}]` : '')
    if (selfSummary) this.cacheParentSnippet(message.id, selfSummary)
    const said = [quoted ? `[回复引用：${quoted}]` : '', text, ...notes].filter(Boolean).join('\n')
    if (this.closed) return
    // Seen once it is handed over, not while it downloads: another chat's save meanwhile must not mark it taken.
    this.store.fresh(message.id)
    this.inbound({
      transport: this.id, id: message.id, chat: message.chat, kind: message.kind, sender: message.sender,
      ...(senderName ? { senderName } : {}),
      ...(message.kind === 'group' ? { mentioned } : {}), ...(said ? { text: said } : {}), ...(files.length ? { files } : {}),
      at: new Date(message.at || Date.now()).toISOString(),
    })
    this.store.save()
  }

  private cacheParentSnippet(id: string, snippet: string) {
    const clean = snippet.replace(/\s+/g, ' ').trim().slice(0, 160)
    if (this.parentSnippets.has(id)) this.parentSnippets.delete(id)
    else if (this.parentSnippets.size >= MAX_PARENT_CACHE) {
      const oldest = this.parentSnippets.keys().next().value
      if (oldest !== undefined) this.parentSnippets.delete(oldest)
    }
    this.parentSnippets.set(id, clean)
  }

  private async parentSnippet(parentId: string): Promise<string | undefined> {
    if (this.parentSnippets.has(parentId)) {
      const hit = this.parentSnippets.get(parentId)!
      this.parentSnippets.delete(parentId)
      this.parentSnippets.set(parentId, hit)
      return hit || undefined
    }
    const data = await this.api('GET', `/open-apis/im/v1/messages/${encodeURIComponent(parentId)}`).catch(() => null)
    const item = data?.items?.[0]
    if (!item) return undefined
    let snippet = ''
    try {
      const content = JSON.parse(item.body?.content || '{}') ?? {}
      switch (item.msg_type) {
        case 'text': snippet = String(content.text ?? ''); break
        case 'post': {
          snippet = postText(content)
          break
        }
        case 'image': snippet = '[图片]'; break
        case 'audio': snippet = '[语音]'; break
        case 'file': snippet = content.file_name ? `[文件：${content.file_name}]` : '[文件]'; break
        case 'media': snippet = content.file_name ? `[视频：${content.file_name}]` : '[视频]'; break
        case 'sticker': snippet = '[表情]'; break
        default: snippet = item.msg_type ? `[${item.msg_type}]` : ''
      }
    } catch { /* ignore unparseable parent body */ }
    this.cacheParentSnippet(parentId, snippet)
    return this.parentSnippets.get(parentId) || undefined
  }

  /** Text and attachments of one message; mentions read as @name, hers taken out. */
  private async read(message: Message) {
    const content = JSON.parse(message.content || '{}') ?? {}
    const resources: Resource[] = []
    let text = ''
    switch (message.type) {
      case 'text': text = content.text ?? ''; break
      case 'post':
        // Pushed and listed posts may come wrapped in a locale; their pictures and files go to `resources`.
        text = postText(content, resources)
        break
      case 'image': resources.push({ key: content.image_key, type: 'image', kind: 'image' }); break
      case 'file': resources.push({ key: content.file_key, type: 'file', kind: 'file', name: content.file_name }); break
      case 'audio': resources.push({ key: content.file_key, type: 'file', kind: 'voice', name: 'voice.opus' }); break
      case 'media': resources.push({ key: content.file_key, type: 'file', kind: 'video', name: content.file_name ?? 'video.mp4' }); break
      case 'sticker':
        if (content.file_key) resources.push({ key: content.file_key, type: 'file', kind: 'image', sticker: true })
        else text = '[表情]'
        break
      case 'merge_forward': {
        // The event only says it is one; what it carries is listed from the message itself.
        const lines = forwardText(await this.forwarded(message.id))
        text = lines ? `[合并转发的聊天记录]\n${lines}` : '[合并转发的聊天记录]'
        break
      }
      case 'share_chat': {
        const name = await this.chatName(String(content.chat_id ?? content.open_chat_id ?? ''))
        text = name ? `[分享的群聊：${name}]` : '[分享了一个群聊]'
        break
      }
      case 'interactive':
      case 'card':
        text = cardText(content) || '[卡片消息]'
        break
      default: text = `[${message.type}]`
    }
    // Without her own id (Feishu not answering) a mention of her reads as @name; never treat undefined === undefined as @her.
    const bot = message.mentions.length ? await this.botId().catch(() => undefined) : undefined
    const isBot = (id?: string) => Boolean(bot && id === bot)
    for (const mention of message.mentions) text = text.replaceAll(mention.key, isBot(mention.id) ? '' : '@' + (mention.name ?? ''))
    return { text: text.trim(), resources, mentioned: message.mentions.some((mention) => isBot(mention.id)) }
  }

  private async download(messageId: string, resource: Resource) {
    let refreshedToken = false
    const path = `/open-apis/im/v1/messages/${encodeURIComponent(messageId)}/resources/${encodeURIComponent(resource.key)}?type=${encodeURIComponent(resource.type)}`
    for (let attempt = 1; ; attempt++) {
      try {
        const response = await fetch(this.url(path), {
          headers: { authorization: 'Bearer ' + await this.tenant() }, signal: AbortSignal.timeout(120_000),
        })
        if (response.status === 401 && !refreshedToken) {
          refreshedToken = true
          this.token = undefined
          continue
        }
        if (!response.ok) {
          const error = Object.assign(new Error(`飞书附件下载 ${response.status}`), {
            fatal: response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429,
          })
          throw error
        }
        return new Uint8Array(await response.arrayBuffer())
      } catch (error) {
        if ((error as { fatal?: boolean }).fatal || attempt === 3) throw error
        await new Promise((resume) => setTimeout(resume, attempt * 2000))
      }
    }
  }

  private botId() {
    this.bot ??= this.api('GET', '/open-apis/bot/v3/info').then((data) => data.bot.open_id as string)
    return this.bot.catch((error) => {
      this.bot = undefined
      throw error
    })
  }

  /** The messages inside a merged-and-forwarded one: the event itself carries only the marker. */
  private async forwarded(id: string): Promise<any[]> {
    const data = await this.api('GET', `/open-apis/im/v1/messages/${encodeURIComponent(id)}`, undefined, false, 15_000).catch(() => undefined)
    if (!Array.isArray(data?.items)) return []
    // The answer carries the merged message itself as well as what it carries: the marker is not a sub-message.
    return data.items.filter((item: { message_id?: string }) => item?.message_id !== id)
  }

  /** A shared chat's name, where the platform lets her read it: an id alone says nothing to her. */
  private chatName(chatId: string): Promise<string | undefined> {
    if (!chatId) return Promise.resolve(undefined)
    const cached = this.names.get('chat:' + chatId)
    if (cached && cached.until > Date.now()) return Promise.resolve(cached.name)
    this.names.set('chat:' + chatId, { until: Date.now() + 6 * HOUR })
    return this.api('GET', `/open-apis/im/v1/chats/${encodeURIComponent(chatId)}`, undefined, false, 8_000)
      .then((data) => {
        const name = typeof data?.name === 'string' && data.name.trim() ? data.name.trim() : undefined
        this.names.set('chat:' + chatId, { name, until: Date.now() + (name ? 24 * HOUR : 6 * HOUR) })
        return name
      })
      .catch(() => undefined)
  }

  /** What the platform calls a group's member: without it a stranger in a group reads as "有人". */
  private async senderName(chat: string, openId: string): Promise<string | undefined> {
    if (!openId) return undefined
    // A name is worth a moment, never a stalled intake: the list is read in the background and used next time.
    let timer: NodeJS.Timeout | undefined
    const soon = new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), 1_500) })
    try {
      const names = await Promise.race([this.members(chat), soon])
      return names?.get(openId)
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * Who is in a group, as the platform names them: the chat's member list (which carries names even where the
   * contact API does not) read once, then kept for an hour. A refusal leaves the group without names, not broken.
   */
  private members(chat: string): Promise<Map<string, string>> {
    const cached = this.memberships.get(chat)
    if (cached && cached.until > Date.now()) return cached.names
    const names = (async () => {
      const found = new Map<string, string>()
      let page = ''
      for (let round = 0; round < 2; round++) {
        const data = await this.api('GET', `/open-apis/im/v1/chats/${encodeURIComponent(chat)}/members?member_id_type=open_id&page_size=100`
          + (page ? `&page_token=${encodeURIComponent(page)}` : ''), undefined, false, 4_000)
        for (const item of data?.items ?? []) {
          if (typeof item?.member_id === 'string' && typeof item?.name === 'string' && item.name.trim()) found.set(item.member_id, item.name.trim())
        }
        page = data?.has_more && typeof data.page_token === 'string' ? data.page_token : ''
        if (!page) break
      }
      return found
    })().catch(() => {
      // Read again in a quarter of an hour rather than an hour: the platform may only have been busy.
      const empty = new Map<string, string>()
      this.memberships.set(chat, { until: Date.now() + 15 * MINUTE, names: Promise.resolve(empty) })
      return empty
    })
    this.memberships.set(chat, { until: Date.now() + HOUR, names })
    return names
  }

  private async api(method: string, path: string, body?: FormData | (() => FormData) | Record<string, unknown>, refreshed = false, timeout?: number): Promise<any> {
    const form = typeof body === 'function' ? body() : body
    const payload = form instanceof FormData ? form : form ? JSON.stringify(form) : undefined
    const headers: Record<string, string> = { authorization: 'Bearer ' + await this.tenant() }
    if (payload && !(form instanceof FormData)) headers['content-type'] = 'application/json; charset=utf-8'
    const response = await fetch(this.url(path), {
      method, headers, body: payload, signal: AbortSignal.timeout(timeout ?? (payload ? 180_000 : 30_000)),
    })
    let value: { code?: number; msg?: string; data?: any } | undefined
    try { value = await response.json() as { code?: number; msg?: string; data?: any } } catch { /* non-JSON error */ }
    if (!refreshed && (response.status === 401 || (value?.code !== undefined && TOKEN_INVALID_CODES.has(value.code)))) {
      this.token = undefined
      return this.api(method, path, body, true, timeout)
    }
    if (!value) throw new Error(`飞书响应无法解析 ${path.split('?')[0]}：http ${response.status}`)
    if (value.code !== 0) throw new Error(`飞书拒绝了 ${path.split('?')[0]}：${value.code} ${value.msg ?? ''}`.trim())
    return value.data ?? value
  }

  private async tenant(): Promise<string> {
    if (this.token && this.token.until > Date.now()) return this.token.value
    if (this.tokenPending) return this.tokenPending
    const pending = (async () => {
      const response = await fetch(this.url('/open-apis/auth/v3/tenant_access_token/internal'), {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ app_id: this.account.appId, app_secret: this.account.appSecret }), signal: AbortSignal.timeout(15_000),
      })
      const value = await response.json() as { code: number; msg?: string; tenant_access_token: string; expire: number }
      if (value.code !== 0) throw new Error(`飞书不认这个应用：${value.code} ${value.msg ?? ''}`.trim())
      this.token = { value: value.tenant_access_token, until: Date.now() + (value.expire - 300) * 1000 }
      return this.token.value
    })().finally(() => { if (this.tokenPending === pending) this.tokenPending = undefined })
    this.tokenPending = pending
    return pending
  }

  private url(path: string) {
    return this.account.domain.replace(/\/$/, '') + path
  }
}
