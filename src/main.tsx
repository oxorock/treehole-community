import { Button, InviteField, Form, Label, useRetrySeconds } from './controls'
import { lazy, Suspense, useEffect, useRef, useState, type FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import {
  ArrowUp,
  ChevronDown,
  CircleHelp,
  Ellipsis,
  FolderClosed,
  KeyRound,
  LoaderCircle,
  LogIn,
  Plus,
  ShieldCheck,
  SquarePen,
} from 'lucide-react'
import '@fontsource-variable/noto-sans-sc'
import './style.css'
import { Hints } from './Hints'
import { Account } from './Account'
import { api, ApiError, guest, message, requestLimit, resetSession, type Profile } from './model'
import { ErrorText, Menu, Modal } from './ui'
import { Recovery } from './Recovery'

import { validCodeShape } from './invite.js'
import { Workspace, Folder, Sprout, ScratchLayer } from './Workspace'
import './workspace.css'
import './surfaces.css'
import { ThemeProvider, SpaceArt, useConfluence } from './Appearance'
import './themes.css'
import './workspace-views.css'
import './codex-thread.css'
import './wiki-thread.css'
import './codex-surfaces.css'
import './codex-ui.css'

const CommunityApp = lazy(() => import('./CommunityApp'))
type Session = { profile: Profile; firstInvite?: boolean; offer?: string; entered?: number }
type EntryPanel = { mode: 'login' } | { mode: 'register'; code: string; creating: boolean }

function Entry({
  onLogin,
  notice,
  retry,
}: {
  onLogin: (s: Session) => void
  notice: string
  retry: () => void
}) {
  const wiki = useConfluence()
  const [code, setCode] = useState('')
  const [panel, show] = useState<EntryPanel>()
  const [busy, setBusy] = useState(false)
  const [error, fail] = useState('')
  // On some phones the keyboard shortens only the visual viewport.
  const [short, setShort] = useState(false)
  useEffect(() => {
    const view = window.visualViewport
    if (!view) return
    const fit = () => setShort(view.scale === 1 && view.width < 520 && view.height <= 430)
    fit()
    view.addEventListener('resize', fit)
    return () => view.removeEventListener('resize', fit)
  }, [])
  // Invitation checks share a budget, separate from member login.
  const limit = requestLimit('entry:verify')
  const wait = useRetrySeconds(limit.current)
  const restoreWait = useRetrySeconds(requestLimit('/api/me').current)
  async function verify(event: FormEvent) {
    event.preventDefault()
    if (busy || !code || limit.current) return
    setBusy(true)
    fail('')
    try {
      const { creating } = await api<{ creating: boolean }>('/api/invites/check', { code })
      show({ mode: 'register', code, creating })
      setCode('')
    } catch (err) {
      if (err instanceof ApiError && err.status === 429) limit.current = Date.now() + (err.retryAfter || 60_000)
      fail(message(err))
    } finally {
      setBusy(false)
    }
  }
  const input = useRef<HTMLInputElement>(null)
  const [guide, showGuide] = useState<'invite' | 'privacy'>()
  const login = () => show({ mode: 'login' })
  function start() {
    requestAnimationFrame(() => input.current?.focus())
  }
  async function paste() {
    const previous = input.current?.value
    try {
      const value = (await navigator.clipboard.readText()).trim()
      if (!input.current || input.current.disabled || input.current.value !== previous) return
      if (!validCodeShape(value)) fail('剪贴板中没有完整的邀请码，请手动粘贴 43 位代码。')
      else {
        setCode(value)
        fail('')
      }
    } catch {
      fail('无法读取剪贴板，请在输入框中手动粘贴。')
    }
    start()
  }
  return (
    <Workspace
      entry
      heading={
        <>
          <strong className="entry-title">{wiki ? '空间访问' : '新对话'}</strong>
          <Menu name="更多选项" label={<Ellipsis size={18} />} className="more-start">
            <Button onClick={login}>
              <LogIn size={16} />
              登录账号
            </Button>
            <Button onClick={() => showGuide('invite')}>
              <KeyRound size={16} />
              获取邀请码
            </Button>
            <Button onClick={() => showGuide('privacy')}>
              <ShieldCheck size={16} />
              隐私与安全
            </Button>
          </Menu>
        </>
      }
      rail={
        <>
          <div className="rail-actions">
            <Button className="rail-link" onClick={start}>
              <SquarePen size={17} />
              {wiki ? '输入邀请码' : '新对话'}
            </Button>
            <Button className="rail-link" onClick={login}>
              <LogIn size={17} />
              登录账号
            </Button>
          </div>
          <div className="rail-caption">{wiki ? '空间' : '项目'}</div>
          <Folder name="treehole">
            <Button className="rail-link active" onClick={start}>
              <span>加入社区</span>
            </Button>
            <Button className="rail-link" onClick={() => showGuide('invite')}>
              获取邀请码
            </Button>
            <Button className="rail-link" onClick={() => showGuide('privacy')}>
              隐私与安全
            </Button>
          </Folder>
        </>
      }
      extra={
        <Button className="rail-link" onClick={() => showGuide('invite')}>
          <CircleHelp size={17} />
          帮助
        </Button>
      }
    >
      <main className={short ? 'entry entry-short' : 'entry'}>
        <section className="start-center entry-content">
          {wiki ? <SpaceArt /> : <Sprout />}
          <h1>{wiki ? '加入树洞空间' : '今天想聊点什么？'}</h1>
          {!wiki && (
            <Menu
              name="选择进入方式"
              className="project-picker"
              label={
                <>
                  <FolderClosed size={16} /> 树洞
                </>
              }
              arrow
            >
              <Button onClick={start}>
                <KeyRound size={16} />
                使用邀请码
              </Button>
              <Button onClick={login}>
                <LogIn size={16} />
                登录已有账号
              </Button>
            </Menu>
          )}
          <Form className="prompt" onSubmit={verify}>
            <Label className="entry-code">
              {wiki && <span className="wiki-field-label">社区邀请码</span>}
              <InviteField
                ref={input}
                aria-label="邀请码"
                aria-describedby="invite-source"
                placeholder="粘贴朋友分享的 43 位邀请码"
                value={code}
                disabled={busy}
                onChange={(e) => {
                  setCode(e.target.value.trim())
                  fail('')
                }}
              />
            </Label>
            <div className="prompt-tools">
              <Button
                className="tool"
                type="button"
                disabled={busy}
                aria-label="从剪贴板粘贴邀请码"
                data-hint="粘贴邀请码"
                onClick={paste}
              >
                <Plus size={20} />
              </Button>
              <Button className="access" type="button" onClick={() => showGuide('privacy')}>
                <ShieldCheck size={16} /> 仅限受邀 <ChevronDown size={13} />
              </Button>
              <Button type="button" className="entry-login" disabled={busy} onClick={login}>
                已有账号，去登录
              </Button>
              <Button
                className="button primary send"
                aria-label={wait ? wait + ' 秒后重试' : busy ? '正在验证…' : '验证邀请码'}
                data-hint="验证邀请码"
                disabled={busy || !code || wait > 0}
              >
                {busy ? (
                  <LoaderCircle size={18} className="rotating" />
                ) : (
                  <ArrowUp size={20} strokeWidth={2.3} />
                )}
              </Button>
            </div>
          </Form>
          <ErrorText value={error} />
          {wait > 0 && (
            <div className="entry-cooldown" role="status">
              {wait} 秒后可重新验证
            </div>
          )}
          <p id="invite-source">
            <KeyRound size={15} />
            请向朋友索取邀请码，已加入的成员可直接登录。
          </p>
          {notice && (
            <div className="retry-login">
              <span role="status">{notice}</span>{' '}
              <Button type="button" disabled={busy || restoreWait > 0} onClick={retry} className="text-action">
                {restoreWait ? restoreWait + ' 秒后重新确认' : '重新确认登录状态'}
              </Button>
            </div>
          )}
        </section>
        {guide && (
          <Modal title={guide === 'invite' ? '获取邀请码' : '隐私与安全'} close={() => showGuide(undefined)}>
            <div className="stack rule-details">
              {guide === 'invite' ? (
                <>
                  <b>请社区里的朋友发一份邀请码</b>
                  <p>
                    每位成员都可以在「切换社区」中选择「邀请朋友」，复制 43
                    位邀请码。粘贴到这里后，点向上箭头验证。
                  </p>
                  <p>邀请码定期更换。如果失效，请朋友重新复制。已加入的成员直接登录即可。</p>
                </>
              ) : (
                <>
                  <b>只有受邀成员能查看社区</b>
                  <p>请使用独立的用户名和密码。登录名只用于登录，社区里使用匿名昵称和预设头像。</p>
                  <p>密码可凭当前密码修改，忘记后无法找回或重置。</p>
                </>
              )}
              <Button
                className="button primary"
                onClick={() => {
                  showGuide(undefined)
                  start()
                }}
              >
                返回输入邀请码
              </Button>
            </div>
          </Modal>
        )}
        {panel && (
          <Account
            mode={panel.mode}
            profile={guest}
            registration={panel.mode === 'register' ? panel : undefined}
            close={() => show(undefined)}
            done={(profile, _, firstInvite, offer) => onLogin({ profile, firstInvite, offer })}
          />
        )}
      </main>
    </Workspace>
  )
}
const loading = (
  <div className="entry" role="status">
    正在确认登录状态…
  </div>
)
const sessionSignal = 'treehole-session'
function App() {
  const [session, set] = useState<Session>()
  const [notice, hint] = useState('')
  const channel = useRef<BroadcastChannel | null>(null)
  const retry = useRef<() => void>(() => {})
  useEffect(() => {
    let generation = 0
    const expire = () => {
      generation++
      resetSession()
      set({ profile: guest })
      hint('登录已失效，请重新登录。')
    }
    async function reload(manual = false) {
      if (manual && requestLimit('/api/me').current) return
      const request = ++generation
      // Only the guest gate offers manual retries. Preserve its independent
      // deadlines until a new login or an external account change.
      if (!manual) resetSession()
      // Discard the previous account's private UI before reading a new
      // profile. A navigation prompt must never leave this tab stuck.
      set(undefined)
      hint('')
      try {
        const profile = await api<Profile>('/api/me')
        if (generation === request) set({ profile })
      } catch (error) {
        if (generation !== request) return
        if (error instanceof ApiError && error.status === 429) {
          requestLimit('/api/me').current = Date.now() + (error.retryAfter || 60_000)
          hint('确认登录状态过于频繁，请稍后再试。')
        } else hint('暂时无法连接服务器，请稍后再试。')
        set({ profile: guest })
      }
    }
    retry.current = () => reload(true)
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) reload()
    }
    let latest = ''
    const changed = (signal: unknown) => {
      if (typeof signal !== 'string' || !signal || signal === latest) return
      latest = signal
      if (signal.startsWith('out:')) expire()
      else reload()
    }
    const storage = (event: StorageEvent) => {
      if (event.key === sessionSignal) changed(event.newValue)
    }
    window.addEventListener('storage', storage)
    window.addEventListener('signed-out', expire)
    window.addEventListener('pageshow', restore)
    try {
      const bus = new BroadcastChannel(sessionSignal)
      channel.current = bus
      bus.onmessage = (e) => changed(e.data)
    } catch {
      // Storage events still work on browsers without BroadcastChannel.
    }
    reload()
    return () => {
      generation++
      window.removeEventListener('storage', storage)
      window.removeEventListener('signed-out', expire)
      window.removeEventListener('pageshow', restore)
      channel.current?.close()
    }
  }, [])
  function update(next: Session) {
    // A founder creating a different community should see their new invitation first.
    if (next.firstInvite && location.hash.startsWith('#play/'))
      history.replaceState(null, '', location.pathname + location.search)
    set(next)
    hint('')
    if (!next.profile.user) resetSession()
    announce(!!next.profile.user)
  }
  function announce(signedIn: boolean) {
    const signal = (signedIn ? 'in:' : 'out:') + Date.now()
    channel.current?.postMessage(signal)
    try {
      localStorage.setItem(sessionSignal, signal)
      localStorage.removeItem(sessionSignal)
    } catch {
      // A missed event cannot make requests valid under another login.
    }
  }
  if (!session) return loading
  if (!session.profile.user || !session.profile.communities.length)
    return <Entry onLogin={update} notice={notice} retry={() => retry.current()} />
  // Login is complete. This tab alone can confirm or discard the pending
  // invitation. A reload or an account change always drops it.
  if (session.offer)
    return (
      <main className="entry">
        <Account
          mode="join"
          offer={session.offer}
          profile={session.profile}
          close={() => set({ profile: session.profile })}
          done={(profile, community) => set({ profile, entered: community?.id })}
        />
      </main>
    )
  return (
    <Recovery>
      <Hints />
      <Suspense fallback={loading}>
        <CommunityApp
          initial={session.profile}
          entered={session.entered}
          firstInvite={!!session.firstInvite}
          onLogout={() => update({ profile: guest })}
          onSessionRenewed={() => announce(true)}
        />
      </Suspense>
    </Recovery>
  )
}
createRoot(document.getElementById('root')!).render(
  <ThemeProvider>
    <ScratchLayer>
      <App />
    </ScratchLayer>
  </ThemeProvider>,
)
