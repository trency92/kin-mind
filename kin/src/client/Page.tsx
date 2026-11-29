/**
 * KIN's page in DSH: glass over her sky. Her chat stays on the left; on the right, what she is like
 * right now, her little world, or her settings, picked from a floating dock. On a narrow pane the
 * chat is one more place in the dock.
 */
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import { api, useApi, type Home } from './api.js'
import { createChat } from './Chat.js'
import { useDecor } from './decor.js'
import { glide, useNarrow, useSheen, useWindowActive } from './glass.js'
import { Bento, Bubble, Pulse, Sliders } from './icons.js'
import { Now } from './Now.js'
import { Orb, warmthOf } from './Orb.js'
import { Settings } from './Settings.js'
import { Sky } from './Sky.js'
import { World, type Place } from './World.js'

type Section = 'chat' | 'now' | 'world' | 'settings'

const SECTIONS: { id: Section; label: string; icon: typeof Bubble }[] = [
  { id: 'chat', label: '聊天', icon: Bubble },
  { id: 'now', label: '此刻', icon: Pulse },
  { id: 'world', label: '小世界', icon: Bento },
  { id: 'settings', label: '设置', icon: Sliders },
]

export function createPage(ctx: Context) {
  const Chat = createChat(ctx)

  return function Page() {
    const home = useApi<Home>('api/kin/home', 30_000)
    const root = useRef<HTMLDivElement>(null)
    const narrow = useNarrow(root, 860)
    const [section, setSection] = useState<Section>('chat')
    const [place, setPlace] = useState<Place>()
    const [chatId, setChatId] = useState<string>()
    const [chatError, setChatError] = useState<string>()
    const [chatAttempt, setChatAttempt] = useState(0)
    // A line for her composer to start with (the calendar's 和她说说); a new id each time, so the same line can come again.
    const [seed, setSeed] = useState<{ text: string; id: number }>()
    const [speaking, setSpeaking] = useState(false)
    const [decor, setDecor] = useDecor()
    useSheen(root, decor)
    const active = useWindowActive()

    // Decouple desktop chat startup from slow home state reads, and keep trying: a route that is still
    // waking (or one bad answer) used to leave her chat on its skeletons until the page was reloaded.
    useEffect(() => {
      if (chatId) return
      let cancelled = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const open = (attempt: number) => {
        void api<{ sessionId: string }>('api/kin/chat')
          .then((chat) => {
            if (cancelled) return
            if (chat?.sessionId) {
              setChatId((prev) => prev ?? chat.sessionId)
              setChatError(undefined)
              return
            }
            if (attempt < 4) timer = setTimeout(() => open(attempt + 1), 1_000 * 2 ** attempt)
          })
          .catch((error: Error) => {
            if (cancelled) return
            setChatError(error.message)
            if (attempt < 4) timer = setTimeout(() => open(attempt + 1), 1_000 * 2 ** attempt)
          })
      }
      open(0)
      return () => { cancelled = true; if (timer) clearTimeout(timer) }
    }, [chatId, chatAttempt])

    // Her desktop conversation exists from the first visit on.
    useEffect(() => {
      if (!home.data || chatId) return
      if (home.data.chat) return setChatId(home.data.chat.sessionId)
      void api<{ sessionId: string }>('api/kin/chat', {})
        .then((chat) => { if (chat?.sessionId) setChatId(chat.sessionId) })
        .catch((error: Error) => setChatError(error.message))
    }, [home.data, chatId])

    const retryChat = () => {
      setChatError(undefined)
      setChatAttempt((attempt) => attempt + 1)
    }

    const warmth = warmthOf(home.data?.state.dimensions)
    const name = home.data?.name ?? 'KIN'
    const feeling = home.data?.overview.affect_layers?.feeling ?? home.data?.state.affect_layers?.feeling?.text
    const status = home.error ? '她的心智还没醒来：' + home.error : feeling ? `此刻：${feeling}` : '正在醒来…'
    // Side by side, the chat is always there and the dock picks what sits beside it.
    const shown: Section = !narrow && section === 'chat' ? 'now' : section
    const open = (next: Section) => glide(() => { setSection(next); setPlace(undefined) })
    // 此刻 leads into a place of her little world.
    const visit = (next: Place) => glide(() => { setSection('world'); setPlace(next) })
    // Into her chat with a line begun; on a narrow pane the chat is a place of its own, so it comes to the front.
    const talk = (text: string) => {
      setSeed((last) => ({ text, id: (last?.id ?? 0) + 1 }))
      if (narrow) glide(() => setSection('chat'))
    }
    const dock = <Dock sections={narrow ? SECTIONS : SECTIONS.slice(1)} current={shown} onPick={open} />

    return (
      <div className="kin" ref={root} data-section={shown} data-decor={decor ? 'on' : 'off'} data-inactive={active ? undefined : ''} data-narrow={narrow ? '' : undefined}>
        {decor ? <Sky warmth={warmth} /> : null}
        <div className="kin-stage">
          <section className="kin-chat-col kin-glass" aria-label={`和 ${name} 聊天`}>
            <header className="kin-chat-head">
              <Orb size={38} warmth={warmth} speaking={speaking} />
              <div className="kin-who">
                <strong>{name}</strong>
                <span>{status}</span>
              </div>
            </header>
            <Chat sessionId={chatId} name={name} warmth={warmth} seed={seed} onSpeakingChange={setSpeaking}
              openError={chatError} onRetry={retryChat} />
          </section>
          <main className="kin-right">
            {shown === 'settings' ? <Settings decor={decor} setDecor={setDecor} />
              : shown === 'world' ? <World home={home.data} place={place} go={(next) => glide(() => setPlace(next))} openSettings={() => open('settings')} talk={talk} />
              : <Now home={home.data} error={home.error} go={visit} talk={talk} />}
            {narrow ? null : dock}
          </main>
        </div>
        {narrow ? dock : null}
      </div>
    )
  }
}

/** The floating pill: a lens of thicker glass slides to the place you pick. */
function Dock({ sections, current, onPick }: { sections: typeof SECTIONS; current: Section; onPick: (section: Section) => void }) {
  const index = Math.max(0, sections.findIndex((item) => item.id === current))
  return (
    <nav className="kin-dock kin-glass" role="tablist" aria-label="KIN" style={{ '--kin-n': sections.length, '--kin-i': index } as CSSProperties}>
      <span className="kin-dock-lens" aria-hidden="true" />
      {sections.map(({ id, label, icon: Icon }) => (
        <button key={id} type="button" role="tab" aria-selected={id === current} className="kin-dock-item" onClick={() => onPick(id)}>
          <Icon size={20} />
          <span>{label}</span>
        </button>
      ))}
    </nav>
  )
}
