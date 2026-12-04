/**
 * What Feishu shows as rich text: her markdown as a `post`, and the words inside a post, a card or a forwarded
 * conversation as plain text. Everything here is pure — no network, no files — so a shape the platform changes
 * turns into less text, never into a failed message.
 */

/** One picture or file a post carries, so the caller can download it: it stays a placeholder in the text. */
export interface PostMedia {
  key: string
  type: 'image' | 'file'
  kind: 'image' | 'voice' | 'video' | 'file'
  name?: string
}

/**
 * Markdown a `post` renders and a `text` message would show as symbols: headings, lists, quotes, fences, bold,
 * links, tables. Plain words stay a plain message, so what she writes casually is not re-rendered by accident.
 */
const MARKDOWN = /(^|\n)[ \t]{0,3}(#{1,6}[ \t]|[-*+][ \t]|\d+[.)][ \t]|>[ \t]|```)|\*\*[^*\n]+\*\*|`[^`\n]+`|~~[^~\n]+~~|\[[^\]\n]+\]\([^)\s]+\)|(^|\n)[ \t]*\|[^\n]*\|[ \t]*(\n|$)/

export function looksMarkdown(text: string): boolean {
  return MARKDOWN.test(text)
}

/**
 * The `content` of a `post` message carrying her markdown. One `md` element per stretch between code fences: a
 * fence inside one large element swallows whatever comes after it in Feishu's renderer.
 */
export function markdownPost(text: string): string {
  const rows: { tag: 'md'; text: string }[][] = []
  let current: string[] = []
  let fenced = false
  const flush = () => {
    const body = current.join('\n').replace(/^\n+|\n+$/g, '')
    if (body.trim()) rows.push([{ tag: 'md', text: body }])
    current = []
  }
  for (const line of text.split('\n')) {
    const fence = /^[ \t]*(```|~~~)/.test(line)
    if (fence && !fenced) flush()
    current.push(line)
    if (fence) {
      fenced = !fenced
      if (!fenced) flush()
    }
  }
  flush()
  if (!rows.length) rows.push([{ tag: 'md', text }])
  return JSON.stringify({ zh_cn: { content: rows } })
}

/** An inline post element as text; pictures and files are recorded in `media` and named by a placeholder. */
function elementText(element: any, media: PostMedia[]): string {
  if (typeof element === 'string') return element
  if (!element || typeof element !== 'object') return ''
  switch (element.tag) {
    case 'img':
    case 'image': {
      const key = String(element.image_key ?? '')
      if (key) media.push({ key, type: 'image', kind: 'image' })
      return '[图片]'
    }
    case 'media':
    case 'video': {
      const key = String(element.file_key ?? '')
      const name = typeof element.file_name === 'string' ? element.file_name : undefined
      if (key) media.push({ key, type: 'file', kind: 'video', ...(name ? { name } : {}) })
      return name ? `[视频：${name}]` : '[视频]'
    }
    case 'at': {
      const id = String(element.user_id ?? '')
      if (id === '@_all') return '@所有人'
      // A placeholder is replaced by the mention's name once the message's mentions are known.
      return id.startsWith('@_') ? id : '@' + String(element.user_name ?? '')
    }
    case 'a': {
      const label = String(element.text ?? '').trim()
      const href = String(element.href ?? '').trim()
      return href ? (label && label !== href ? `${label} (${href})` : href) : label
    }
    case 'md':
      return String(element.text ?? '')
    case 'code_block':
    case 'pre': {
      const language = String(element.language ?? element.lang ?? '').trim()
      const code = String(element.text ?? element.content ?? '')
      return `${'```'}${language}\n${code.endsWith('\n') ? code : code + '\n'}${'```'}`
    }
    case 'code':
      return `\`${String(element.text ?? element.content ?? '')}\``
    case 'hr':
    case 'divider':
      return '\n---\n'
    case 'br':
      return '\n'
    case 'emotion':
    case 'emoji':
      return '[表情]'
    default:
      return typeof element.text === 'string' ? element.text : ''
  }
}

/**
 * A post's words, as pushed and as listed both describe it (a listed one may be wrapped in a locale), with its
 * pictures and files handed to `media`.
 */
export function postText(content: any, media: PostMedia[] = []): string {
  if (!content || typeof content !== 'object') return ''
  const post = content.content ? content : (Object.values(content)[0] as any) ?? {}
  if (!post || !Array.isArray(post.content)) return ''
  const lines = post.content.map((line: any[]) => (Array.isArray(line) ? line : [])
    .map((element) => elementText(element, media)).join(''))
  return [post.title, ...lines].filter(Boolean).join('\n')
}

const CARD_KEYS = ['content', 'text', 'title', 'subtitle', 'summary']
const CARD_LINES = 12
const CARD_CHARS = 900

/**
 * What an interactive card says, flattened: its texts, in order, once each. A card is built for eyes, so this
 * is a readable approximation — enough for her to know what was sent, never the whole JSON.
 */
export function cardText(content: any): string {
  const lines: string[] = []
  const seen = new Set<string>()
  let nodes = 0
  const add = (text: unknown) => {
    if (typeof text !== 'string') return
    const clean = text.replace(/\s+/g, ' ').trim()
    if (!clean || seen.has(clean) || lines.length >= CARD_LINES) return
    seen.add(clean)
    lines.push(clean)
  }
  const walk = (value: any, depth: number) => {
    if (!value || depth > 12 || nodes > 800) return
    if (Array.isArray(value)) {
      for (const item of value) walk(item, depth + 1)
      return
    }
    if (typeof value !== 'object') return
    nodes++
    for (const key of CARD_KEYS) {
      const text = value[key]
      if (typeof text === 'string') add(text)
      else if (text && typeof text === 'object' && typeof text.content === 'string') add(text.content)
    }
    for (const child of Object.values(value)) if (child && typeof child === 'object') walk(child, depth + 1)
  }
  walk(content && typeof content === 'object' && content.card ? content.card : content, 0)
  return lines.join('\n').slice(0, CARD_CHARS)
}

/** One message inside a forwarded conversation as a line: who said it, and what it said. */
function forwardedLine(item: any): string {
  if (!item || typeof item !== 'object') return ''
  const type = String(item.msg_type ?? item.message_type ?? '').toLowerCase()
  let content: any = item.body?.content ?? item.content
  if (typeof content === 'string') {
    try { content = JSON.parse(content) } catch { content = { text: content } }
  }
  let words = ''
  switch (type) {
    case 'text': words = String(content?.text ?? ''); break
    case 'post': words = postText(content); break
    case 'image': words = '[图片]'; break
    case 'file': words = content?.file_name ? `[文件：${content.file_name}]` : '[文件]'; break
    case 'audio': words = '[语音]'; break
    case 'media': words = content?.file_name ? `[视频：${content.file_name}]` : '[视频]'; break
    case 'sticker': words = '[表情]'; break
    case 'share_chat': words = '[分享了一个群聊]'; break
    case 'merge_forward': words = '[合并转发的聊天记录]'; break
    case 'interactive':
    case 'card': words = cardText(content); break
    default: words = ''
  }
  const sender = item.sender_name ?? item.sender?.sender_name ?? item.sender?.name
  // Never the platform id: what she reads carries names, or nobody's.
  return words ? (typeof sender === 'string' && sender.trim() ? `${sender.trim()}：${words}` : words) : ''
}

/** What came with a merged-and-forwarded message, as lines: `- 谁：说了什么`. */
export function forwardText(items: any): string {
  if (!Array.isArray(items)) return ''
  const lines: string[] = []
  for (const item of items.slice(0, 20)) {
    const line = forwardedLine(item)
    if (line) lines.push(`- ${line.replace(/\s+/g, ' ').trim()}`)
  }
  return lines.join('\n').slice(0, 4000)
}
