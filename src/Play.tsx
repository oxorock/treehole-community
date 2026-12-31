import { Button } from './controls'
import { useConfluence } from './Appearance'
import { useOpenNotes } from './Workspace'
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
} from 'react'
import {
  Check,
  ChevronDown,
  Copy,
  Maximize,
  Minimize,
  Dice5,
  ShieldCheck,
  Zap,
  ChevronRight,
  Gamepad2,
  Play as PlayIcon,
  SquareTerminal,
  BookOpen,
  Trophy,
  UsersRound,
  Wifi,
} from 'lucide-react'
import { games } from './games/catalog.js'
import { communityPath, roomProtocol, type Community, type GameId } from './model'
import { AvatarArt, GameArt } from './art'
import { ErrorText, Modal, memberName } from './ui'
import { gameConnection, type Packet } from './gameConnection'
import { LiveRooms, type RoomSummary, type JoinGame } from './LiveRooms'
import { RoomPicker } from './RoomPicker'
import type { ScoreActivity } from './lobby'
import { useOffline } from './useOffline'
import './room-roster.css'
import './flight-room.css'
const Game = lazy(() => import('./games/party')) as ComponentType<{
  state: unknown
  me: number
  send: (action: unknown) => void
}>
type Bests = Partial<Record<GameId, number>>
// The room can report a new personal best before the scores endpoint has finished saving it.
// Keep confirmed results in this signed-in component only and scope them by community.
export function useGameBests({ id, alias }: Community) {
  const activity = useMemo<ScoreActivity>(() => ({}), [id, alias])
  const [last, setLast] = useState<{ activity: ScoreActivity; scores: Bests }>()
  const remember = useCallback(
    (game: GameId, points: number, played: boolean) => {
      // Closing after the last input can race the final best frame.
      if (played) activity.last = { at: Date.now() }
      if (points <= 0) return
      setLast((prev) => {
        const scores = prev?.activity === activity ? prev.scores : {}
        return (scores[game] ?? 0) >= points ? prev : { activity, scores: { ...scores, [game]: points } }
      })
    },
    [activity],
  )
  return { recent: last?.activity === activity ? last.scores : undefined, remember, activity }
}
type GameListProps = { play: JoinGame; rooms?: RoomSummary[]; all?: () => void; scores?: Bests; recent?: Bests }
export function GameList({ play, all, rooms = [], scores, recent }: GameListProps) {
  const button = useRef<HTMLButtonElement>(null)
  const wiki = useConfluence()
  const notes = useOpenNotes()
  const [guide, showGuide] = useState(false)
  const g = games[0]
  const activeRooms = rooms.filter((room) => room.game === g.id)
  const available = Array.from({ length: 12 }, (_, i) => i + 1).find(
    (n) => !activeRooms.some((r) => r.room === n && r.count >= 6),
  )
  const best = Math.max(scores?.party ?? 0, recent?.party ?? 0)
  const enter = () => play(g.id, available)
  if (all)
    return (
      <section className="game-list card">
        <div className="section-title">
          <h2>
            <Gamepad2 size={23} />
            摸鱼游戏
          </h2>
          <Button className="subtle" onClick={all}>
            去大厅 <ChevronRight size={15} />
          </Button>
        </div>
        <div className="game-rows">
          <Button className="game-row row-party" data-open-game="" onClick={enter}>
            <GameArt id={g.id} size={52} />
            <span className="game-meta">
              <b>{g.title}</b>
              <span>{g.description}</span>
            </span>
            <span className="launch">
              <PlayIcon size={14} fill="currentColor" />
            </span>
          </Button>
        </div>
      </section>
    )
  return (
    <section className="game-library">
      <div className="library-heading">
        <h1>{wiki ? '摸鱼游戏' : '插件'}</h1>
        <span>{wiki ? '仅同社区的朋友可加入' : '仅限当前工作区成员'}</span>
      </div>
      <div className="game-rows">
        <Button
          ref={button}
          className="game-row row-party"
          data-open-game=""
          onClick={enter}
          disabled={!available}
        >
          <img src="/games/party.webp" alt="" width={1120} height={560} />
          <span className="flight-intro">
            <span className="game-stats">
              <span>
                <UsersRound size={16} /> 1–6 人
              </span>
              <span>
                <Trophy size={16} /> 最佳 {scores || best ? best : '—'}
              </span>
            </span>
            <b>{g.title}</b>
            <span>3D 飞行棋，每队四架飞机。每轮一起玩 9 秒小游戏，赢加速和金币！</span>
            <span className="flight-enter">
              <PlayIcon size={17} fill="currentColor" />
              {available ? '进入房间' : '房间已满'}
            </span>
          </span>
        </Button>
      </div>
      <LiveRooms rooms={activeRooms} play={play} fallback={button} />
      {!wiki && (
        <div className="cx-extensions">
          <Button onClick={notes}>
            <SquareTerminal size={20} />
            <span>
              <b>本地便签</b>
              <small>随手记录，退出即清空</small>
            </span>
            <ChevronRight size={15} />
          </Button>
          <Button onClick={() => showGuide(true)}>
            <BookOpen size={20} />
            <span>
              <b>工作区指南</b>
              <small>会话、邀请与协作</small>
            </span>
            <ChevronRight size={15} />
          </Button>
          {guide && (
            <Modal title="工作区指南" kind="shortcuts-dialog" close={() => showGuide(false)}>
              <div className="stack">
                <p>新对话会发布到当前社区。按 / 搜索，进入会话后可回复、收藏或发送表情。按 Esc 返回列表。</p>
                <p>在侧栏选择「邀请朋友」分享当前社区的邀请码。邀请码会定期更换，已加入的成员不受影响。</p>
                <p>选择「飞行派对」进入房间，复制房间链接给同一社区的朋友。链接不能替代邀请码。</p>
                <p className="hint">按 F8 临时切到本地便签。游戏仍在运行，便签不会上传。</p>
              </div>
            </Modal>
          )}
        </div>
      )}
      <div className="flight-guide">
        <div>
          <Dice5 />
          <b>选一架出发</b>
          <span>12 轮派对赛或四机到达的经典赛。落在同色格多飞 4 格，穿过飞跃门多飞 12 格。</span>
        </div>
        <div>
          <Zap />
          <b>随机抽一关</b>
          <span>跳雷云、穿星环、海岛夺宝……大家同时玩，六关不重样。</span>
        </div>
        <div>
          <ShieldCheck />
          <b>守住领先</b>
          <span>掷骰前买引擎、护盾或自选骰。每局还能翻骰一次，把 1 点翻成 6 点。</span>
        </div>
      </div>
    </section>
  )
}

// The viewport layout also works on browsers without the Fullscreen API.
function ExpandRoom() {
  const button = useRef<HTMLButtonElement>(null)
  const [expanded, setExpanded] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const watch = () => setExpanded(document.fullscreenElement === button.current?.closest('.game-dialog'))
    document.addEventListener('fullscreenchange', watch)
    return () => document.removeEventListener('fullscreenchange', watch)
  }, [])
  if (!document.fullscreenEnabled || failed) return null
  return (
    <Button
      ref={button}
      className="expand-room"
      aria-label={expanded ? '退出全屏' : '全屏游戏'}
      onClick={async () => {
        const dialog = button.current?.closest<HTMLElement>('.game-dialog')
        try {
          if (dialog && document.fullscreenElement === dialog) await document.exitFullscreen()
          else if (dialog) await dialog.requestFullscreen({ navigationUI: 'hide' })
        } catch {
          setFailed(true)
        }
      }}
    >
      {expanded ? <Minimize size={18} /> : <Maximize size={18} />}
    </Button>
  )
}

function RoomCopy({ link }: { link: string }) {
  const [copied, setCopied] = useState(false)
  const [manual, show] = useState(false)
  const text = useRef<HTMLSpanElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  function dismiss() {
    show(false)
    trigger.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    trigger.current?.focus({ preventScroll: true })
  }
  useLayoutEffect(() => {
    if (!manual || !text.current) return
    const linkText = text.current
    linkText.focus({ preventScroll: true })
    const selection = window.getSelection()
    selection?.selectAllChildren(linkText)
    const box = linkText.parentElement!
    const viewport = window.visualViewport
    function fit() {
      const zoomed = viewport && viewport.scale > 1
      box.style.maxWidth = zoomed ? Math.max(140, viewport.width - 8) + 'px' : ''
      box.style.maxHeight = zoomed ? Math.max(96, viewport.height - 8) + 'px' : ''
      box.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      linkText.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
    fit()
    viewport?.addEventListener('resize', fit)
    const escape = (e: KeyboardEvent) => {
      if (
        e.key !== 'Escape' ||
        e.repeat ||
        linkText.closest('.game-dialog')?.querySelector('.room-info [aria-expanded="true"]')
      )
        return
      e.preventDefault()
      e.stopPropagation()
      dismiss()
    }
    document.addEventListener('keydown', escape, true)
    return () => {
      viewport?.removeEventListener('resize', fit)
      document.removeEventListener('keydown', escape, true)
    }
  }, [manual])
  const request = useRef(0)
  const timer = useRef<number | undefined>(undefined)
  // A permission prompt can outlive this room. Let the original write finish
  // without showing its result after a room change, a close or a newer click.
  useLayoutEffect(
    () => () => {
      request.current++
      clearTimeout(timer.current)
    },
    [],
  )
  async function copy() {
    const id = ++request.current
    const active = document.activeElement
    clearTimeout(timer.current)
    setCopied(false)
    show(false)
    try {
      await navigator.clipboard.writeText(link)
      if (request.current !== id) return
      setCopied(true)
      timer.current = window.setTimeout(() => setCopied(false), 2200)
    } catch {
      // A permission prompt can resolve after the user has opened the picker
      // or roster. Focusing the fallback would close their new panel.
      if (request.current !== id || document.activeElement !== active) return
      if (!trigger.current?.closest('.game-dialog')?.querySelector('.room-info [aria-expanded="true"]'))
        show(true)
    }
  }
  return (
    <>
      {' '}
      <Button
        ref={trigger}
        aria-expanded={manual}
        className="room-copy"
        onClick={copy}

        onKeyDown={(e) => e.stopPropagation()}
        aria-live="polite"
      >
        {copied ? <Check size={15} /> : <Copy size={15} />}
        {copied ? '已复制' : '复制房间链接'}
      </Button>
      {manual && (
        <div className="room-share-fallback" onKeyDown={(e) => e.stopPropagation()}>
          <strong>长按或选中链接复制</strong>
          <span role="group" ref={text} tabIndex={0} aria-label="房间链接">
            {link}
          </span>
          <Button className="room-copy" onClick={dismiss}>
            收起链接
          </Button>
        </div>
      )}
    </>
  )
}

function RoomRoster({ players, me }: { players: Packet['players']; me: number }) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  const id = useId()
  useLayoutEffect(() => {
    if (!open) return
    const panel = root.current?.querySelector<HTMLElement>('.room-roster-panel')
    const viewport = window.visualViewport
    if (!panel || !viewport) return
    const fit = () => {
      const zoomed = viewport.scale > 1
      panel.style.maxWidth = zoomed ? Math.max(144, viewport.width - 8) + 'px' : ''
      panel.toggleAttribute('data-compact', zoomed)
      if (zoomed) panel.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
    fit()
    viewport.addEventListener('resize', fit)
    return () => viewport.removeEventListener('resize', fit)
  }, [open, players.length])
  useEffect(() => {
    if (!open) return
    const outside = (e: Event) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false)
    }
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      setOpen(false)
      toggle.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      toggle.current?.focus({ preventScroll: true })
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside, true)
    document.addEventListener('keydown', escape, true)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside, true)
      document.removeEventListener('keydown', escape, true)
    }
  }, [open])
  return (
    <div className="room-roster" ref={root}>
      <Button
        ref={toggle}
        type="button"
        className="room-roster-toggle"
        aria-label={'房间成员，' + players.length + '/6 人'}
        aria-expanded={open}
        aria-controls={open ? id : undefined}

        onKeyDown={(e) => e.stopPropagation()}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="online inline">
          <Wifi size={15} />
          {players.length}/6
          <ChevronDown size={13} />
        </span>
        <span className="team" aria-hidden="true">
          {players.map((p) => (
            <span
              key={p.alias}
              className={p.alias === me ? 'self' : ''}
              data-hint={memberName(p.avatar, p.nickname) + ' #' + p.alias + (p.alias === me ? ' (我)' : '')}
            >
              <AvatarArt index={p.avatar} size={26} />
            </span>
          ))}
        </span>
      </Button>
      {open && (
        <div className="room-roster-panel" id={id}>
          <strong>房间成员</strong>
          <ul aria-label="房间成员">
            {players.map((p) => (
              <li key={p.alias}>
                <AvatarArt index={p.avatar} size={24} />
                <span className="roster-identity">
                  <bdi className="truncate" data-hint={memberName(p.avatar, p.nickname)}>
                    {memberName(p.avatar, p.nickname)}
                  </bdi>
                  <span>#{p.alias}</span>
                </span>
                {p.alias === me && <b>我</b>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

export function Play({
  game,
  initialRoom,
  community,
  remember,
  close,
}: {
  remember: (game: GameId, points: number, played: boolean) => void
  game: GameId
  initialRoom: number
  community: Community
  close: () => void
}) {
  const [room, setRoom] = useState(initialRoom)
  const offline = useOffline()
  const link = location.origin + location.pathname + '#play/' + community.id + '/' + game + '/' + room
  const [key, retry] = useState(0)
  const [packet, setPacket] = useState<Packet>()
  const [error, fail] = useState('')
  const [attempt, reconnecting] = useState(0)
  const active = useRef<{ room: number; connection: ReturnType<typeof gameConnection> } | null>(null)
  const send = useCallback((action: unknown) => active.current?.connection.send(action), [])
  const browsing = useCallback((number: number, activePicker: boolean) => {
    if (active.current?.room === number) active.current.connection.holdRetry(activePicker)
  }, [])
  const { alias: me, id } = community
  useEffect(() => {
    reconnecting(0)
    setPacket(undefined)
    fail('')
    const url = new URL(communityPath(id) + '/play/' + game + '/' + room, location.href)
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
    let best = 0
    const connection = gameConnection(
      url,
      me,
      (frame) => {
        best = Math.max(best, frame.best)
        setPacket(frame)
      },
      (n) => {
        setPacket(undefined)
        reconnecting(n)
      },
      fail,
      roomProtocol(),
    )
    active.current = { room, connection }
    return () => {
      connection.close()
      active.current = null
      remember(game, best, connection.played)
    }
  }, [id, me, room, key, game, remember])
  return (
    <Modal title={games.find((g) => g.id === game)!.title} close={close} kind="game-dialog">
      <div className="room-info">
        <RoomPicker room={room} choose={setRoom} browsing={browsing} />
        {packet && !error && (
          <>
            <RoomRoster key={link} players={packet.players} me={me} />
            <span className="best">
              <Trophy size={16} />
              最佳 {packet.best}
            </span>
          </>
        )}
      </div>
      <div role="region" aria-label="游戏操作区" tabIndex={0}>
        {error ? (
          <div className="empty">
            <ErrorText value={error} />
            <Button className="button soft" onClick={() => retry(key + 1)}>
              重新连接
            </Button>
          </div>
        ) : !packet ? (
          <div className="empty" role="status">
            {offline
              ? '网络已断开，联网后会自动尝试进入 ' + room + ' 号房间'
              : attempt
                ? '联机中断，正在重连（第 ' + attempt + ' 次）…'
                : '正在进入游戏…'}
          </div>
        ) : (
          <Suspense fallback={<div className="empty">正在加载场景…</div>}>
            <Game key={link} state={packet.state} me={me} send={send} />
          </Suspense>
        )}
      </div>
      <div className="hint game-tip">
        <span>
          你是 #{me}
          <span className="room-privacy"> · 仅同社区成员可加入</span>
        </span>
        <ExpandRoom />
        <RoomCopy key={link} link={link} />
      </div>
    </Modal>
  )
}
