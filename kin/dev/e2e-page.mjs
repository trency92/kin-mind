// Offline page check: what the browser gets on its first screen — the page shell, KIN's bundle, and the
// routes her page calls at mount — against a fresh isolated instance with a scripted mock model.
// Usage: node dev/e2e-page.mjs        (run `npm run build` first)
import { bootDsh, signIn } from './env.mjs'

const BUDGET = { firstHome: 15_000, chat: 5_000, asset: 20_000 }
const kinFiles = {
  'models.json': { chat: [{ provider: 'kin-test', model: 'scripted' }], task: [{ provider: 'kin-test', model: 'scripted' }] },
  'health.json': { frozen: { since: new Date().toISOString() }, problems: {}, resolved: [], checked: {}, days: [] },
}

const { root, mock, dsh, url } = await bootDsh({ name: 'page', mockText: '嗯嗯，我在呢。', kinFiles })
const at = await url
const checks = []
const check = (name, ok, detail = '') => { checks.push({ name, ok, detail }); console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ' · ' + detail : ''}`) }

try {
  // The login link mints the cookie her browser would hold.
  const login = await fetch(at, { redirect: 'manual' })
  const cookie = login.headers.getSetCookie().map((value) => value.split(';')[0]).join('; ')
  const page = await fetch(new URL('/', at), { headers: { cookie } })
  const html = await page.text()
  check('the page shell answers with a session cookie', page.status === 200 && cookie.length > 0, `${page.status}, ${html.length}B`)
  check('the shell declares a mobile viewport', /<meta name="viewport" content="width=device-width, initial-scale=1"/.test(html))

  const time = async (route) => {
    const started = Date.now()
    const response = await fetch(new URL(route, at), { headers: { cookie } })
    return { ms: Date.now() - started, status: response.status, body: await response.json().catch(() => null) }
  }

  // Her page's first calls, right after boot: these used to wait for a whole recovery pass.
  const first = await time('api/kin/home')
  check('her state answers soon after boot', first.status === 200 && first.ms < BUDGET.firstHome, `${first.ms}ms, ${first.status}`)
  check('her state carries her inner life', Boolean(first.body?.overview && first.body?.state), Object.keys(first.body?.state ?? {}).slice(0, 3).join(','))
  const chat = await time('api/kin/chat')
  check('her conversation opens', chat.status === 200 && Boolean(chat.body?.sessionId) && chat.ms < BUDGET.chat, `${chat.ms}ms, ${chat.body?.sessionId ?? 'none'}`)
  const again = await time('api/kin/home')
  check('her state carries the conversation once it exists', Boolean(again.body?.chat?.sessionId), `${again.ms}ms`)

  // Her name is the owner's: kept beside the persona, filled into `{{name}}` at read time, and left raw
  // in the text the editor saves -- so renaming her never rewrites the owner's own words.
  const renamed = await fetch(new URL('api/kin/identity', at), {
    method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ name: '小测试' }),
  })
  const named = await time('api/kin/home')
  const edited = await time('api/kin/settings')
  check('her name comes from the owner, not the source', renamed.status === 200 && named.body?.name === '小测试', `${renamed.status}, ${named.body?.name}`)
  check('the persona keeps {{name}} for the editor', Boolean(edited.body?.persona?.includes('{{name}}')) && edited.body?.name === '小测试', `name ${edited.body?.name}`)

  // Her bundle is one script of the shell: find it, weigh it, and look for what keeps a phone from a blank page.
  // The shell preloads the plugin bundles by href (the module loader takes them from there).
  const scripts = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((match) => match[1].replaceAll('&amp;', '&'))
    .filter((src) => src.includes('plugin') || src.includes('assets/') || src.endsWith('.js'))
  let kin
  for (const src of scripts) {
    const started = Date.now()
    const response = await fetch(new URL(src, at), { headers: { cookie } })
    const body = await response.text()
    const ms = Date.now() - started
    if (!body.includes('kin-chat-skeletons')) continue
    kin = { src, status: response.status, bytes: Buffer.byteLength(body), ms, body }
    break
  }
  check('KIN\'s page bundle is served', Boolean(kin) && kin.status === 200, kin ? `${kin.bytes}B in ${kin.ms}ms` : `${scripts.length} scripts, none with her page`)
  check('the bundle waits within a budget instead of loading forever', Boolean(kin?.body.includes('kin-chat-retry') && kin.body.includes('kin-boot-fail')))
  check('decorations are gated, not drawn by default', Boolean(kin?.body.includes('data-decor') && kin.body.includes("kin.decor")))
  check('a narrow pane still gets one column without container queries', Boolean(kin?.body.includes('max-width: 860px')))
  check('her chat is not reported as a failure at mount', chat.status === 200, `${chat.status}`)
  check('every page route answers', await (async () => {
    for (const route of ['diary', 'dreams', 'letters', 'explore', 'settings', 'health', 'plans']) {
      const answer = await time('api/kin/' + route)
      if (answer.status !== 200) {
        console.log(`   ${route} answered ${answer.status} ${JSON.stringify(answer.body).slice(0, 240)}`)
        return false
      }
    }
    return true
  })())
  check('the word search answers with hits and a count, and an unheard word is empty, not an error', await (async () => {
    const said = await time('api/kin/search?q=' + encodeURIComponent('的'))
    const nobody = await time('api/kin/search?q=' + encodeURIComponent('这种词没人说过xyzzy'))
    if (said.status !== 200 || nobody.status !== 200) return false
    if (typeof said.body.count !== 'number' || !Array.isArray(said.body.hits)) return false
    return nobody.body.hits.length === 0
  })())
} finally {
  dsh.kill('SIGTERM')
  await Promise.race([new Promise((done) => dsh.once('exit', done)), new Promise((done) => setTimeout(done, 5000))])
  if (dsh.exitCode === null && dsh.signalCode === null) dsh.kill('SIGKILL')
  await mock.close()
}

const failed = checks.filter((item) => !item.ok)
console.log(`\n${checks.length - failed.length}/${checks.length} checks passed · instance ${root}`)
if (failed.length) process.exitCode = 1
