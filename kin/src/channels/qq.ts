/**
 * QQ through the official bot API (bot.q.qq.com): `AppID` + `AppSecret` for an access token, a WebSocket
 * gateway that carries what arrives, and messages sent to the person's openid. A voice part goes as the
 * platform's own 语音 (file_type 3); its player shows that as a voice bubble, unlike WeChat's file.
 *
 * Two rules of this platform shape what she can do here: a passive reply is only good for 60 minutes and
 * four messages per message that arrived (so a batch of her bubbles goes as one message — `combine`), and
 * anything sent outside that window is an active message the person can switch off in their QQ.
 */
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { call, hash, imageType, keep, outcome, preview, sent, Store, type Answer, type State } from './store.js'
import type { Address, Inbound, Part, Sent, Transport } from './transport.js'
import { mp3Of } from './voice.js'

export interface QQAccount {
  appId: string
  appSecret: string
  /** Where the open API lives: the platform's own address unless a test stands in for it. */
  baseUrl?: string
}

interface QQState extends State {
  /** The message id a passive reply is answering, per chat, and how many replies it has taken. */
  replies: Record<string, { id: string; at: number; seq: number }>
  /** The token the platform gave, with the moment it stops being good. */
  token?: { value: string; until: number }
}

/** Event names this transport cares about, under GROUP_AND_C2C_EVENT (1 << 25) — the only intent it asks for. */
const INTENT = 1 << 25
const API = 'https://api.bot.qq.com'
/** A passive reply stops being good after 60 minutes; it is given up a little early, not on the edge. */
const REPLY_WINDOW = 55 * 60_000
const MINUTE = 60_000

interface Attachment {
  url?: string
  filename?: string
  size?: number
  content_type?: string
  /** QQ converts a voice message to WAV for us; when present, nothing has to be decoded. */
  voice_wav_url?: string
  /** The platform's own words for the voice, when it heard it. */
  asr_refer_text?: string
}

interface Payload {
  op: number
  s?: number
  t?: string
  d?: any
}

export class QQ implements Transport {
  readonly id = 'qq'
  /** Her bubbles are one message here: four passive replies an hour is the whole budget per incoming message. */
  readonly combine = true
  private readonly store: Store<QQState>
  private socket?: WebSocket
  private heartbeat?: ReturnType<typeof setInterval>
  private round = 0
  private seq = 0
  private session?: string
  private current: ReturnType<Transport['status']> = { state: 'stopped' }
  private inbound: (message: Inbound) => void = () => {}
  private closed = false

  constructor(
    private readonly account: QQAccount,
    private readonly dir: string,
    private readonly log: (message: string) => void,
  ) {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    this.store = new Store(join(dir, 'state.json'), { seen: {}, sent: {}, replies: {} })
  }

  async start(inbound: (message: Inbound) => void) {
    this.inbound = inbound
    void this.connect()
  }

  async close() {
    this.closed = true
    this.round++
    clearInterval(this.heartbeat)
    try { this.socket?.close() } catch { /* already gone */ }
    this.current = { state: 'stopped' }
    this.store.close()
  }

  status() {
    return this.current
  }

  async send(to: Address, part: Part, id: string, retryUnknown = false): Promise<Sent> {
    const prior = this.store.value.sent[id]
    if (prior && (prior.state === 'accepted' || (prior.state === 'unknown' && !retryUnknown))) return sent(prior)
    const at = Date.now()
    const fail = (reason: string) => (retryUnknown && prior?.state === 'unknown'
      ? this.store.settle(id, { ...prior, reason })
      : this.store.settle(id, { chat: to.chat, at, state: 'failed', reason }))
    if ('file' in part && (part.kind === 'file' || part.kind === 'video') && !part.named) return fail('QQ 上只发主人点名要的文件')
    let body: Record<string, unknown>
    try {
      body = 'text' in part ? { msg_type: 0, content: part.text } : { msg_type: 7, media: { file_info: await this.upload(to, part) } }
    } catch (error) {
      return fail((error as Error).message)
    }
    // A reply to the message that arrived beats an active one: it is free, and it needs no switch left on.
    const reply = this.store.value.replies[to.chat]
    if (reply && Date.now() - reply.at < REPLY_WINDOW) {
      body.msg_id = reply.id
      body.msg_seq = ++reply.seq
    }
    this.store.settle(id, { chat: to.chat, at, state: 'unknown', reason: 'sending' })
    const answer = await call(`${this.api()}/v2/users/${encodeURIComponent(to.chat)}/messages`, {
      method: 'POST', headers: await this.headers(), body: JSON.stringify(body),
    }, 20_000)
    return this.store.settle(id, {
      chat: to.chat, at,
      ...outcome(answer, refusal, (whole) => (whole.body as { id?: string })?.id),
    })
  }

  /** Puts a file up as one of the platform's own kinds, and answers with the `file_info` a message carries. */
  private async upload(to: Address, part: Exclude<Part, { text: string }>): Promise<string> {
    const type = part.kind === 'image' ? 1 : part.kind === 'video' ? 2 : part.kind === 'voice' ? 3 : 4
    const file = part.kind === 'voice'
      ? await mp3Of(part.file, `${to.chat}:${part.file}`, join(this.dir, 'voice-out')).catch(() => part.file)
      : part.file
    const bytes = readFileSync(file)
    // The platform takes 5 MB inline; a bigger file would need its four-step chunked upload.
    if (bytes.length > 5 * 1024 * 1024) throw new Error(`QQ 直传上限 5MB，这个文件 ${Math.round(bytes.length / 1048576)}MB`)
    const answer = await call(`${this.api()}/v2/users/${encodeURIComponent(to.chat)}/files`, {
      method: 'POST', headers: await this.headers(),
      body: JSON.stringify({ file_type: type, file_name: basename(file), file_data: bytes.toString('base64'), srv_send_msg: false }),
    }, 60_000)
    if ('error' in answer) throw new Error(`QQ 上传失败：${answer.error.message}`)
    const code = refusal(answer.body)
    if (code) throw new Error(code)
    const info = (answer.body as { file_info?: string })?.file_info
    if (!info) throw new Error('QQ 上传没有回执')
    return info
  }

  private async connect() {
    const round = ++this.round
    let failures = 0
    while (!this.closed && round === this.round) {
      try {
        const token = await this.token()
        const answer = await call(`${this.api()}/gateway`, { headers: { Authorization: `QQBot ${token}` } }, 15_000)
        const url = (answer as { body?: { url?: string } }).body?.url
        if (!url) throw new Error('QQ 没给网关地址')
        this.current = { state: 'connecting' }
        await this.watch(url, token, round)
        failures = 0
      } catch (error) {
        if (this.closed || round !== this.round) return
        failures++
        this.current = { state: failures >= 5 ? 'failed' : 'connecting', reason: (error as Error).message }
        await new Promise((resume) => setTimeout(resume, failures >= 3 ? 30_000 : 3_000))
      }
    }
  }

  /** One gateway connection, until it ends: a close or a socket error hands control back to `connect`. */
  private watch(url: string, token: string, round: number) {
    return new Promise<void>((done) => {
      const socket = new WebSocket(url)
      this.socket = socket
      const finish = () => {
        clearInterval(this.heartbeat)
        if (this.socket === socket) this.socket = undefined
        done()
      }
      socket.addEventListener('close', finish)
      socket.addEventListener('error', finish)
      socket.addEventListener('message', (event: MessageEvent) => {
        if (round !== this.round) return finish()
        let payload: Payload
        try { payload = JSON.parse(String(event.data)) } catch { return }
        if (typeof payload.s === 'number') this.seq = payload.s
        switch (payload.op) {
          case 10: {
            clearInterval(this.heartbeat)
            const every = payload.d?.heartbeat_interval ?? 45_000
            const beat = () => socket.send(JSON.stringify({ op: 1, d: this.seq || null }))
            this.heartbeat = setInterval(beat, Math.max(5_000, every - 5_000))
            socket.send(JSON.stringify({
              op: 2,
              d: { token: `QQBot ${token}`, intents: INTENT, shard: [0, 1], properties: { $os: 'linux', $browser: 'kin', $device: 'kin' } },
            }))
            break
          }
          case 0:
            if (payload.t === 'READY') {
              this.session = payload.d?.session_id
              this.current = { state: 'connected' }
            }
            if (payload.t === 'C2C_MESSAGE_CREATE') void this.take(payload.d).catch((error: Error) => this.log(`qq message not taken: ${error.message}`))
            break
          // The platform wants this connection replaced; opening a new one is all it asks.
          case 7: finish(); break
          case 9: this.session = undefined; finish(); break
          default: break
        }
      })
    })
  }

  private async take(d: any) {
    if (this.closed || !d?.id) return
    const id = String(d.id)
    if (!this.store.fresh(id)) return
    const chat = String(d.author?.user_openid ?? d.author?.id ?? '')
    if (!chat) return
    // What she answers now is a reply to this message, for as long as the platform allows replies to it.
    this.store.value.replies[chat] = { id, at: Date.now(), seq: 0 }
    const texts: string[] = []
    const files: NonNullable<Inbound['files']> = []
    const content = String(d.content ?? '').replace(/<@!?[0-9]+>/g, '').trim()
    if (content) texts.push(content)
    for (const [index, item] of (Array.isArray(d.attachments) ? d.attachments : []).entries() as [number, Attachment][]) {
      const kind = item.content_type === 'voice' ? 'voice'
        : item.content_type?.startsWith('image/') ? 'image'
          : item.content_type?.startsWith('video/') ? 'video' : 'file'
      const link = kind === 'voice' ? (item.voice_wav_url || item.url) : item.url
      const transcript = kind === 'voice' ? (item.asr_refer_text?.trim() || undefined) : undefined
      try {
        if (!link) throw new Error('no url')
        const response = await fetch(link, { signal: AbortSignal.timeout(60_000) })
        if (!response.ok) throw new Error(`下载 ${response.status}`)
        const bytes = Buffer.from(await response.arrayBuffer())
        const name = kind === 'voice' ? (item.voice_wav_url ? 'voice.wav' : 'voice.silk')
          : kind === 'image' ? `image.${imageType(bytes) ?? 'jpg'}` : item.filename ?? 'file'
        const path = keep(join(this.dir, 'media', hash(id).slice(0, 16)), `${index + 1}-${name}`, bytes)
        const look = kind === 'image' ? await preview(path, bytes) : undefined
        files.push({ path, kind, ...(item.filename ? { name: item.filename } : {}), ...(transcript ? { transcript } : {}), ...(look ? { preview: look } : {}) })
      } catch (error) {
        this.log(`qq ${kind} not downloaded: ${(error as Error).message}`)
        texts.push(transcript ? `[语音] ${transcript}` : `[${PART_WORDS[kind]}没下载下来]`)
      }
    }
    const text = texts.join('\n').trim()
    this.inbound({
      transport: this.id, id, chat, kind: 'direct', sender: chat,
      ...(text ? { text } : {}), ...(files.length ? { files } : {}),
      at: new Date(d.timestamp ?? Date.now()).toISOString(),
    })
    this.store.save()
  }

  /** A token good for two hours, fetched again a minute before it runs out. */
  private async token() {
    const held = this.store.value.token
    if (held && held.until > Date.now() + MINUTE) return held.value
    const answer = await call(`${this.api()}/app/getAppAccessToken`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ appId: this.account.appId, clientSecret: this.account.appSecret }),
    }, 15_000)
    if ('error' in answer) throw new Error(`QQ 拿不到 token：${answer.error.message}`)
    const body = answer.body as { access_token?: string; expires_in?: string | number; code?: number; message?: string }
    if (!body?.access_token) throw new Error(`QQ 拿不到 token：${body?.code ?? answer.status} ${body?.message ?? ''}`.trim())
    const seconds = Number(body.expires_in ?? 7200)
    this.store.value.token = { value: body.access_token, until: Date.now() + seconds * 1000 }
    this.store.save()
    return body.access_token
  }

  private async headers() {
    return { 'content-type': 'application/json', Authorization: `QQBot ${await this.token()}` }
  }

  /** The open API's address: its own, or the one a test stands in for it. */
  private api() {
    return (this.account.baseUrl ?? API).replace(/\/$/, '')
  }
}

const PART_WORDS: Record<string, string> = { image: '图片', voice: '语音', video: '视频', file: '文件' }

/** What the platform said when it refused: its own code and words, or nothing when it did not refuse. */
function refusal(body: any): string | undefined {
  if (!body || typeof body !== 'object') return undefined
  const code = body.code ?? body.err_code
  const error = body.message ?? body.err_msg
  if (code === undefined || code === 0 || code === '0') return undefined
  return `QQ 拒绝了：${code}${error ? ' ' + error : ''}`
}
