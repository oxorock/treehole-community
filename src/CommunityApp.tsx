import { WikiDocument, WikiDock, WikiOutline, jumpTo } from './WikiPage'
import { Button, TextField, Form, RetryButton, useRetrySeconds } from './controls'
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDownWideNarrow,
  LayoutGrid,
  ChevronRight,
  CircleUserRound,
  Star,
  Globe,
  Layers,
  Hand,
  GitBranch,
  Laptop,
  FolderGit2,
  SquarePen,
  Pin,
  MessageSquare,
  MessagesSquare,
  History,
  Ellipsis,
  Settings2,
  LayoutList,
  Bookmark,
  Check,
  ChevronDown,
  ArrowUp,
  FolderClosed,
  Plane,
  Clock3,
  Feather,
  Flame,
  Blocks,
  House,
  KeyRound,
  IdCard,
  LockKeyhole,
  LogOut,
  MessageSquareText,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Smile,
  UserPlus,
  Users,
  X,
} from 'lucide-react'
import { AvatarArt, GameArt } from './art'
import {
  api,
  relative,
  categories,
  communityPath,
  message,
  requestLimit,
  type Category,
  type Community,
  type Feed,
  type GameId,
  type Panel,
  type Post,
  type Profile,
  type Thread,
  type View,
} from './model'
import { AdminBadge, Menu, Modal, useEditorBack } from './ui'
import { Account, Invite } from './Account'
import { Nickname } from './Nickname'
import { Workspace, Folder } from './Workspace'
import { Initials, useConfluence, useWorkspaceTab } from './Appearance'
import { Password } from './Password'
import { Toast } from './Toast'
import { Detail, PostCard, Write, type DraftState, type Reactions } from './Posts'
import { games } from './games/catalog.js'
import { GameList, Play, useGameBests } from './Play'
import { mergeLatest, useFeedStream, useNewPosts, type FeedHeads } from './live'
import { useLiveRooms } from './LiveRooms'
import { useLobbyScores } from './lobby'
import Notifications from './Notifications'
import { Recovery } from './Recovery'
import { failedPoll, pauseForLogout, poll } from './polling'
import './hot-feed.css'
import './feed-controls.css'

// Storage can be disabled in a private browser. The server still decides membership.
function preferredCommunity(id?: number) {
  try {
    if (id !== undefined) localStorage.setItem('treehole-community', String(id))
    return Number(localStorage.getItem('treehole-community'))
  } catch {
    return 0
  }
}

// Resolve the initial destination before mounting any feed, inbox or lobby
// effects. A link never grants membership, even if the room exists.
function roomLink(profile: Profile) {
  const hash = location.hash
  const match = /^#play\/([1-9]\d{0,15})\/([a-z]+)\/([1-9]|1[0-2])$/.exec(hash)
  if (!match || !Number.isSafeInteger(Number(match[1]))) return null
  const game = games.find((item) => item.id === match[2])
  if (!game) return null
  const member = profile.communities.find((c) => c.id === Number(match[1]))
  return { hash, memberId: member?.id, game: game.id, room: Number(match[3]) }
}
type RoomLink = NonNullable<ReturnType<typeof roomLink>>

function clearRoomLink() {
  if (location.hash.startsWith('#play/'))
    history.replaceState(history.state, '', location.pathname + location.search)
}

const tabs = [
  ['home', '树洞广场', House],
  ['games', '摸鱼游戏', Blocks],
  ['saved', '我的收藏', Bookmark],
] as const
type VisibleFeed = Feed & { hotOverlap?: number }
type PostChange = Pick<Post, 'id'> & Partial<Post>
// Only keep changes confirmed while this particular list request is in flight.
// A null entry means the post was deleted. Unstarring only hides it in Saved.
type FeedChanges = Map<number, PostChange | null> & { ownNickname?: string }
function applyChanges(next: Feed, changes: FeedChanges, view: View, openId?: number): Feed {
  if (!changes.size && !changes.ownNickname) return next
  let removed = 0
  const posts = next.posts.flatMap((post) => {
    const patch = changes.get(post.id)
    if (patch === null) {
      removed++
      return []
    }
    const updated = patch ? { ...post, ...patch } : post
    if (view === 'saved' && !updated.saved && updated.id !== openId) return []
    return [updated.mine && changes.ownNickname ? { ...updated, nickname: changes.ownNickname } : updated]
  })
  return { ...next, posts, total: Math.max(0, next.total - removed) }
}
const startingFeed: VisibleFeed = { posts: [], hasMore: false, total: 0 }
const pageSize = 40
const sorts = [
  ['latest', '最新发布', Clock3],
  ['hot', '最受欢迎', Flame],
] as const

function searchShortcut(e: KeyboardEvent) {
  return (
    ((e.key === '/' && !e.metaKey && !e.ctrlKey) ||
      (e.key.toLowerCase() === 'k' && (e.metaKey || e.ctrlKey))) &&
    !e.altKey &&
    !e.shiftKey &&
    !e.defaultPrevented &&
    !e.repeat &&
    !document.querySelector('[role="dialog"]') &&
    !e.isComposing &&
    !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)
  )
}

type FeedRefreshProps = { busy: boolean; editing: boolean; until: number; onClick: () => void }
function FeedRefresh({ busy, editing, until, onClick }: FeedRefreshProps) {
  const remaining = useRetrySeconds(until)
  return (
    <Button
      className="feed-refresh"
      aria-label="刷新树洞"
      aria-busy={busy}
      aria-controls="post-list"
      data-hint={remaining ? remaining + ' 秒后可刷新' : '刷新树洞'}
      disabled={busy || editing || remaining > 0}
      onClick={onClick}
    >
      <RefreshCw size={17} />
      <span>刷新</span>
    </Button>
  )
}

type Props = {
  initial: Profile
  entered?: number
  firstInvite: boolean
  onLogout: () => void
  onSessionRenewed: () => void
}
export default function CommunityApp({ initial, entered, firstInvite, onLogout, onSessionRenewed }: Props) {
  const wiki = useConfluence()
  useWorkspaceTab(wiki)
  const [profile, setProfile] = useState(initial)
  const [link, setLink] = useState(() => (firstInvite ? null : roomLink(initial)))
  const [draft, setDraft] = useState<DraftState>('empty')
  const [pendingRoom, askToLeave] = useState<RoomLink | null>(null)
  const [communityId, setCommunityId] = useState(() => link?.memberId ?? entered ?? preferredCommunity())
  const community = profile.communities.find((c) => c.id === communityId) || profile.communities[0]
  const nameCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const { name } of profile.communities) counts.set(name, (counts.get(name) ?? 0) + 1)
    return counts
  }, [profile.communities])
  const membershipName = (c: Community) =>
    nameCounts.get(c.name) === 1 ? c.name : c.name + ' · 我的编号 #' + c.alias
  const { recent, remember, activity } = useGameBests(community)
  const user = profile.user!
  const [view, setView] = useState<View>(link ? 'games' : 'home')
  const [panel, setPanel] = useState<Panel | null>(
    firstInvite ? 'invite' : link ? (link.memberId ? link.game : 'join') : null,
  )
  const editorBack = useEditorBack(panel === 'detail' || panel === 'write')
  const [room, setRoom] = useState(link?.room ?? 1)
  const [linkVersion, followLink] = useState(0)
  const [selected, select] = useState<Post & { initialThread?: Thread; deleted?: boolean }>()
  // A deletion can complete after closing the post and switching to a different community.
  const openDetail = useRef<number | undefined>(undefined)
  // Forward may reopen a post still in the current, authenticated list.
  // Never retain a draft, snapshot or a notification body in browser history.
  const lastThread = useRef<{ community: number; id: number } | null>(null)
  useLayoutEffect(() => {
    openDetail.current = panel === 'detail' ? selected?.id : undefined
  }, [panel, selected?.id])
  const [feed, setFeed] = useState<VisibleFeed>(startingFeed)
  const [category, choose] = useState<Category | ''>('')
  const [sort, order] = useState<'latest' | 'hot'>('latest')
  const sortTitle = sorts.find(([value]) => value === sort)![1]
  const [query, search] = useState('')
  const [searchOpen, toggleSearch] = useState(false)
  const [composing, setComposing] = useState(false)
  const [keyword, setKeyword] = useState('')
  const [refresh, bump] = useState(0)
  const [busy, working] = useState(false)
  const [error, fail] = useState<{ message: string; more?: boolean }>()
  // A late request must not replace feedback on a different screen, even
  // after returning to the same community or reopening the same post.
  const postId = panel === 'detail' ? selected?.id : undefined
  const screen = useMemo(() => ({ communityId: community.id, postId }), [community.id, postId])
  const currentScreen = useRef(screen)
  const [notice, showToast] = useState<{ text: string; communityId: number; postId?: number }>()
  const toast = notice?.communityId === screen.communityId && notice.postId === screen.postId ? notice.text : ''
  const toastTimer = useRef<number | undefined>(undefined)
  const find = useRef<HTMLInputElement>(null)
  const searchTrigger = useRef<HTMLButtonElement>(null)
  const readingFeed = useRef<FeedChanges | null>(null)
  const reactions = useRef<Reactions>({ revision: 0, pending: new Map() })
  const visible = useRef({ id: community.id, view })
  useLayoutEffect(() => {
    visible.current = { id: community.id, view }
  }, [community.id, view])
  const checkedProfile = useRef(Date.now())
  useLayoutEffect(() => {
    currentScreen.current = screen
    showToast((current) =>
      current?.communityId === screen.communityId && current.postId === screen.postId ? current : undefined,
    )
  }, [screen])
  useEffect(() => () => clearTimeout(toastTimer.current), [])
  const notify = useCallback(
    (text: string, returnToFeed?: number) => {
      if (screen !== currentScreen.current) return
      clearTimeout(toastTimer.current)
      const target = returnToFeed ? { communityId: returnToFeed } : screen
      showToast({ text, ...target })
      toastTimer.current = window.setTimeout(() => showToast(undefined), 2800)
    },
    [screen],
  )
  function clearSearch() {
    setComposing(false)
    search('')
    setKeyword('')
    toggleSearch(false)
  }
  function dismissSearch(escape = false) {
    clearSearch()
    requestAnimationFrame(() => {
      const trigger = searchTrigger.current
      if (trigger?.getClientRects().length) trigger.focus({ preventScroll: true })
      else if (escape) find.current?.blur()
      else find.current?.focus({ preventScroll: true })
    })
  }
  function navigate(to: View) {
    lastThread.current = null
    // Publishing also returns here. Ignore an older list even before the new
    // view's effects start, including an outstanding "load more" response.
    readingFeed.current = null
    setView(to)
    choose('')
    order('latest')
    clearSearch()
    bump((n) => n + 1)
    window.scrollTo({ top: 0, behavior: 'instant' })
  }
  function enter(c: Community) {
    setCommunityId(c.id)
    preferredCommunity(c.id)
    setFeed(startingFeed)
    navigate('home')
  }
  async function logout() {
    try {
      await pauseForLogout(async () => {
        await api('/api/logout', {})
        onLogout()
      })
    } catch (e) {
      notify(message(e))
    }
  }
  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      if (panel || !searchShortcut(e)) return
      e.preventDefault()
      toggleSearch(true)
      requestAnimationFrame(() => find.current?.focus())
    }
    document.addEventListener('keydown', keys)
    return () => document.removeEventListener('keydown', keys)
  }, [panel])
  useEffect(() => {
    const next = query.trim()
    if (composing || next === keyword) return
    // Commit the query and leave the lobby together. Switching views on
    // the first keystroke would fetch the unfiltered feed first.
    const t = setTimeout(
      () => {
        if (view === 'games' && next) setView('home')
        setKeyword(next)
      },
      next ? 400 : 0,
    )
    return () => clearTimeout(t)
  }, [query, composing, keyword, view])

  // A new query replaces the results, but cannot reset a server deadline.
  // Keep the deadline only, never the search text or results. A search
  // limit should still let someone clear the query and read the homepage.
  const feedTiming = useMemo(
    () => ({
      retryAt: 0,
      limit: requestLimit(communityPath(community.id) + (keyword ? '/posts?search' : '/posts')),
    }),
    [community.id, view, keyword, category, sort, refresh],
  )
  const load = useCallback(
    async (previous?: VisibleFeed, onSuccess?: () => void, canApply?: () => boolean) => {
      if (view === 'games' || readingFeed.current) return
      if (feedTiming.limit.current || navigator.onLine === false) {
        fail({
          message: feedTiming.limit.current ? '操作太快了，请稍后再试' : '网络连接失败，请稍后重试',
          more: !!previous,
        })
        return
      }
      const request: FeedChanges = new Map()
      readingFeed.current = request
      working(true)
      fail(undefined)
      try {
        const params = new URLSearchParams({
          category,
          sort,
          q: keyword,
          filter: view === 'home' ? 'all' : view,
          limit: String(pageSize),
        })
        const last = previous?.posts.at(-1)
        if (last && sort === 'latest') {
          params.set('beforeAt', String(last.createdAt))
          params.set('beforeId', String(last.id))
        } else if (previous) {
          // Hot pages use offsets. Rows already returned still occupy slots,
          // even when we suppress them as duplicates in the rendered list.
          params.set('offset', String(previous.posts.length + (previous.hotOverlap ?? 0)))
        }
        const result = await api<Feed>(communityPath(community.id) + '/posts?' + params)
        if (request === readingFeed.current && (!canApply || canApply())) {
          const next = applyChanges(result, request, view, openDetail.current)
          setFeed((old) => {
            if (canApply) return mergeLatest(old, next)
            if (!previous) return next
            const seen = new Set(old.posts.map((post) => post.id))
            const added = next.posts.filter((post) => !seen.has(post.id))
            const overlap = next.posts.length - added.length
            return {
              ...next,
              // A deletion on an earlier page is absent from the new slice.
              total: previous.posts.some((p) => request.get(p.id) === null)
                ? Math.min(old.total, next.total)
                : next.total,
              posts: [...old.posts, ...added],
              hotOverlap: sort === 'hot' ? (old.hotOverlap ?? 0) + overlap : 0,
            }
          })
          onSuccess?.()
        }
      } catch (e) {
        const failure = failedPoll(e)
        if (failure.retryAfter) feedTiming.limit.current = Date.now() + failure.retryAfter
        if (request === readingFeed.current) fail({ message: message(e), more: !!previous })
        return failure
      } finally {
        if (request === readingFeed.current) {
          readingFeed.current = null
          working(false)
        }
      }
    },
    [community.id, view, keyword, category, sort, feedTiming],
  )
  const canCheckProfile = useEffectEvent(() => !panel)
  useEffect(() => {
    setFeed(startingFeed)
    working(false)
    fail(undefined)
    if (view === 'games') return
    if (feedTiming.limit.current) fail({ message: '操作太快了，请稍后再试' })
    else if (navigator.onLine === false) fail({ message: '网络连接失败，请稍后重试' })
    let active = true
    // The live channel reconciles the latest feed independently. A generic
    // focus or visibility event must not discard any manually loaded pages.
    const stop = poll(
      null,
      async (reason) => {
        if (reason === 'initial') return load()
        if (canCheckProfile() && Date.now() - checkedProfile.current >= 300_000) {
          checkedProfile.current = Date.now()
          try {
            const p = await api<Profile>('/api/me')
            if (!active || !canCheckProfile()) return
            if (!p.user || p.user.username !== user.username || !p.communities.length) {
              window.dispatchEvent(new Event('signed-out'))
              return
            }
            setProfile(p)
          } catch (err) {
            return failedPoll(err)
          }
        }
      },
      !feedTiming.limit.current,
      feedTiming,
    )
    return () => {
      active = false
      readingFeed.current = null
      stop()
    }
  }, [load, user.username, view, refresh, keyword, feedTiming])
  function refreshFeed() {
    void load(undefined, () => notify('已刷新'))
  }
  function openLink(next: RoomLink) {
    askToLeave(null)
    select(undefined)
    setLink(next)
    navigate('games')
    if (next.memberId) setCommunityId(next.memberId)
    setRoom(next.room)
    followLink((n) => n + 1)
    setPanel(next.memberId ? next.game : 'join')
  }
  function done(p: Profile, c?: Community) {
    if (link && c) {
      // Join straight into the latest requested room. Never briefly mount the
      // home feed, or reopen an old link after Back or another navigation.
      // A slower join response must not discard a newer membership.
      setProfile((current) => ({
        ...current,
        communities: [...current.communities.filter((other) => other.id !== c.id), c],
      }))
      const target = roomLink(p)
      if (target?.memberId === c.id) return openLink(target)
      if (target?.hash !== link.hash) return
    } else setProfile(p)
    if (link) {
      clearRoomLink()
      setLink(null)
    }
    if (c) {
      enter(c)
      notify('已进入社区', c.id)
    } else {
      bump((n) => n + 1)
      notify('头像已更新')
    }
    setPanel(null)
  }
  const close = () => {
    // Keep the original position while the user can still undo an unsave
    // in this dialog. Prune it only when returning to the visible list.
    if (panel === 'detail' && view === 'saved')
      setFeed((f) => (f.posts.some((p) => !p.saved) ? { ...f, posts: f.posts.filter((p) => p.saved) } : f))
    askToLeave(null)
    clearRoomLink()
    setLink(null)
    select(undefined)
    setPanel(null)
  }
  const [writeCategory, initialCategory] = useState<Category>()
  const write = () => {
    lastThread.current = null
    initialCategory(undefined)
    setPanel('write')
  }
  const actions = {
    community,
    isAdmin: user.isAdmin,
    reactions,
    notify,
    open: (p: Post, initialThread?: Thread) => {
      lastThread.current = { community: community.id, id: p.id }
      select({ ...p, initialThread })
      setPanel('detail')
    },
    update: (p: PostChange) => {
      if (visible.current.id !== community.id) return
      const request = readingFeed.current
      const earlier = request?.get(p.id)
      if (request && earlier !== null) request.set(p.id, { ...earlier, ...p })
      const savedOnly = visible.current.view === 'saved' && openDetail.current !== p.id
      // Late replies only patch the original post, even if a new dialog has opened.
      select((current) => (current?.id === p.id ? { ...current, ...p } : current))
      setFeed((f) => ({
        ...f,
        posts: f.posts.flatMap((x) => {
          if (x.id !== p.id) return [x]
          const updated = { ...x, ...p }
          return savedOnly && !updated.saved ? [] : [updated]
        }),
      }))
    },
    remove: (id: number, keepDraft = false) => {
      if (visible.current.id !== community.id) return
      readingFeed.current?.set(id, null)
      // A list deletion may finish after a new reply draft was started.
      // Only the live editor knows whether it is safe to dismiss the dialog.
      if (!keepDraft && openDetail.current === id)
        select((current) => (current?.id === id ? { ...current, deleted: true } : current))
      setFeed((f) =>
        f.posts.some((x) => x.id === id)
          ? { ...f, total: Math.max(0, f.total - 1), posts: f.posts.filter((x) => x.id !== id) }
          : f,
      )
    },
  }
  const play = useCallback((game: GameId, targetRoom = 1) => {
    setRoom(targetRoom)
    setPanel(game)
  }, [])
  useLayoutEffect(() => {
    // Do not leave a malformed #play fragment behind: a later manual join
    // should not be described as an invitation to a room.
    if (!link) return clearRoomLink()
    if (!link.memberId) return
    preferredCommunity(link.memberId)
    if (location.hash === link.hash) clearRoomLink()
  }, [link])
  function stay() {
    askToLeave(null)
    clearRoomLink()
  }
  function leaveEditor() {
    // Resolve membership again, and never discard for a superseded link.
    const next = roomLink(profile)
    if (next && next.hash === pendingRoom?.hash && draft !== 'pending') openLink(next)
  }
  const onHash = useEffectEvent(() => {
    const next = roomLink(profile)
    if (!next) {
      askToLeave(null)
      if (link && panel === 'join') close()
      else clearRoomLink()
      return
    }
    if (panel === 'invite' && firstInvite) return clearRoomLink()
    if (draft !== 'empty' && (panel === 'write' || panel === 'detail')) return askToLeave(next)
    openLink(next)
  })
  const onBack = useEffectEvent(() => {
    if (pendingRoom && !location.hash) askToLeave(null)
    else if (link && !location.hash) close()
    else if (!panel && !location.hash && history.state?.treeholeEditor) {
      const last = lastThread.current
      const post = last?.community === community.id && feed.posts.find((p) => p.id === last.id)
      if (post) actions.open(post)
      else history.replaceState(null, '')
    }
    // A room prompt and its underlying editor must not consume the same Back.
    else editorBack()
  })
  const dropPendingRoom = useEffectEvent(() => {
    // An invitation still awaiting consent belongs only to this login.
    if (location.hash === pendingRoom?.hash) clearRoomLink()
  })
  useEffect(() => {
    window.addEventListener('hashchange', onHash)
    window.addEventListener('popstate', onBack)
    return () => {
      dropPendingRoom()
      window.removeEventListener('hashchange', onHash)
      window.removeEventListener('popstate', onBack)
    }
  }, [])
  const game = games.find((g) => g.id === panel)
  const destination = pendingRoom && profile.communities.find((c) => c.id === pendingRoom.memberId)
  const inRoomFlow = !!game || (!!link && panel === 'join')
  // Keep only this membership's lobby data while moving between views. The
  // authenticated component unmounts before a different login is displayed.
  const lobby = view === 'games' && !inRoomFlow
  // The lobby and unread badge are covered by the modal. Stop their timers.
  // Scores are a one-time read. Opening an invite must not reload them.
  const rooms = useLiveRooms(community, lobby && !panel)
  const scores = useLobbyScores(community, lobby, activity, !!panel)
  const threadEvents = useMemo(() => new EventTarget(), [community.id])
  const latest = view === 'home' && sort === 'latest' && !keyword
  const updates = useNewPosts(
    feedTiming,
    feed.posts[0]?.id ?? 0,
    !latest || !!panel || composing || !!query.trim() || !!error,
    busy,
    (canApply, success) => void load(undefined, success, canApply),
  )
  function reportHeads(heads: FeedHeads) {
    if (latest) updates.announce(category ? (heads[category] ?? 0) : Math.max(0, ...Object.values(heads)))
  }
  const { backup, healthy } = useFeedStream(
    community.id,
    !inRoomFlow && view !== 'games' && !(firstInvite && panel === 'invite'),
    (change) => {
      if (change.type === 'heads') {
        reportHeads(change.heads)
      } else if (change.type === 'post') {
        if (latest && (!category || category === change.category)) updates.announce(change.id)
      } else if (change.type === 'removed') {
        updates.cancel(change.id)
        actions.remove(change.id)
      } else if (change.type === 'thread') {
        const { id, commentCount, likes } = change
        if ((commentCount !== undefined || likes !== undefined) && feed.posts.some((p) => p.id === id))
          actions.update({
            id,
            ...(commentCount !== undefined && { commentCount }),
            ...(likes !== undefined && { likes }),
          })
        if (openDetail.current === id) threadEvents.dispatchEvent(new Event('change'))
      }
    },
  )
  const present = () => {
    toggleSearch(true)
    requestAnimationFrame(() => find.current?.focus())
  }
  const retryFeed = error && (
    <div className={error.more || feed.posts.length ? 'card empty feed-retry' : 'card empty'}>
      <span role="status">{error.message}</span>
      <RetryButton until={feedTiming.limit.current} retry={() => (error.more ? load(feed) : refreshFeed())} />
    </div>
  )
  const empty = keyword
    ? '没有找到相关树洞'
    : category
      ? '这个分类还没有树洞'
      : view === 'saved'
        ? '还没有收藏的树洞'
        : view === 'mine'
          ? '你还没写过树洞'
          : '这里还很安静，写下第一条树洞吧'
  const labels = wiki
    ? { home: '为你推荐', games: '应用', saved: '已加星标', mine: '我的页面' }
    : { home: '最近会话', games: '插件', saved: '已收藏', mine: '我的会话' }
  const pageTitle = labels[view]
  const documentVisible = wiki && view === 'home' && !keyword
  const space = membershipName(community)
  const pinned = !wiki && view === 'home' && !keyword ? feed.posts.filter((p) => p.saved).slice(0, 4) : []
  const discuss = () => jumpTo('discussion')
  const communityMenu = () =>
    document.querySelector<HTMLButtonElement>('.topbar .communities .menu-toggle')?.click()
  const recentList = () => {
    navigate('home')
    requestAnimationFrame(discuss)
  }
  const home = () => {
    if (view !== 'home' || keyword || category || sort !== 'latest') navigate('home')
    else window.scrollTo({ top: 0, behavior: 'instant' })
  }
  return (
    <Workspace
      searching={searchOpen}
      heading={
        <>
          {!wiki && (
            <>
              <strong className="bar-title">{view === 'home' && !keyword ? '新对话' : pageTitle}</strong>
              <span className="crumb-slash">/</span>
            </>
          )}
          <Menu
            name="切换社区"
            description={'当前社区为' + membershipName(community)}
            label={
              <>
                {wiki ? <LayoutGrid size={17} /> : <FolderClosed size={15} />}
                <span className="truncate">{membershipName(community)}</span>
              </>
            }
            className="communities"
            arrow={!wiki}
          >
            <small>我的社区</small>
            {profile.communities.map((c) => (
              <Button
                key={c.id}
                aria-current={community.id === c.id ? 'true' : undefined}
                onClick={() => enter(c)}
              >
                <Users size={16} />
                <span>{membershipName(c)}</span>
                {community.id === c.id && <Check size={16} />}
              </Button>
            ))}
            <Button onClick={() => setPanel('invite')}>
              {community.isOwner ? <KeyRound size={16} /> : <UserPlus size={16} />}
              {community.isOwner ? '管理邀请码' : '邀请朋友'}
            </Button>
            <hr />
            <Button onClick={() => setPanel('join')}>
              <Plus size={17} />
              加入社区
            </Button>
          </Menu>
        </>
      }
      finder={
        <>
          <Button
            className="search-mobile icon-button"
            ref={searchTrigger}
            onClick={present}
            aria-label="打开搜索"
          >
            <Search size={20} />
          </Button>
          <Form
            className="search"
            role="search"
            onSubmit={(e) => {
              e.preventDefault()
              if (composing) return
              const next = query.trim()
              if (view === 'games' && next) setView('home')
              if (next && next === keyword) refreshFeed()
              setKeyword(next)
              if (next) window.scrollTo({ top: 0, behavior: 'instant' })
              find.current?.blur()
            }}
          >
            <Search size={17} />
            <TextField
              aria-label="搜索树洞"
              aria-controls={view !== 'games' ? 'post-list' : undefined}
              aria-keyshortcuts="/ Control+k Meta+k"
              enterKeyHint="search"
              placeholder={wiki ? '搜索' : '搜索会话'}
              ref={find}
              value={query}
              maxLength={100}
              onChange={(e) => search(e.currentTarget.value)}
              onCompositionStart={() => setComposing(true)}
              onCompositionEnd={(e) => {
                if (!composing) return
                setComposing(false)
                search(e.currentTarget.value)
              }}
              onKeyDown={(e) => {
                if (composing || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
                if (e.key === 'Escape') {
                  e.preventDefault()
                  dismissSearch(true)
                }
              }}
            />
            {query || searchOpen ? (
              <Button type="button" aria-label="清空搜索" onClick={() => dismissSearch()}>
                <X size={16} />
              </Button>
            ) : (
              <kbd>/</kbd>
            )}
          </Form>
          {wiki && view !== 'games' && (
            <Button className="button primary wiki-create" aria-label="写树洞" onClick={write}>
              <Plus size={17} />
              创建
            </Button>
          )}
        </>
      }
      tools={
        <>
          <Notifications
            key={community.id}
            community={community}
            onOpen={actions.open}
            notify={notify}
            onHeads={backup && latest ? reportHeads : undefined}
            paused={inRoomFlow || (lobby && !!panel)}
          />
          <Menu
            className="profile"
            align="right"
            name="个人菜单"
            description={'本社区匿名编号 #' + community.alias}
            label={
              wiki ? (
                <Initials name={community.nickname} index={user.avatar} size={30} />
              ) : (
                <AvatarArt index={user.avatar} size={38} />
              )
            }
            arrow
          >
            <small>
              <bdi className="profile-nickname">{community.nickname}</bdi>
              匿名编号 #{community.alias} {user.isAdmin && <AdminBadge />}
            </small>
            <Button aria-current={view === 'mine' ? 'page' : undefined} onClick={() => navigate('mine')}>
              <MessageSquareText size={17} />
              我的树洞
            </Button>
            <Button onClick={() => setPanel('nickname')}>
              <IdCard size={17} />
              修改昵称
            </Button>
            <Button onClick={() => setPanel('avatar')}>
              <Smile size={17} />
              更换头像
            </Button>
            <Button onClick={() => setPanel('password')}>
              <LockKeyhole size={17} />
              修改密码
            </Button>
            <Button onClick={() => setPanel('rules')}>
              <ShieldCheck size={17} />
              树洞公约
            </Button>
            <hr />
            <Button onClick={logout}>
              <LogOut size={16} />
              退出登录
            </Button>
          </Menu>
        </>
      }
      nav={
        <nav>
          {!wiki && (
            <>
              <Button className="side-action" onClick={write}>
                <SquarePen size={16} />
                新对话
              </Button>
              <Button className="side-action" onClick={present}>
                <Search size={16} />
                搜索
              </Button>
            </>
          )}
          {tabs.map(([id, title, Icon]) => (
            <Button
              key={id}
              aria-label={title}
              data-hint={id === 'games' ? title : undefined}
              className={view === id ? 'active' : ''}
              onClick={() => (id === 'home' ? (wiki ? home() : recentList()) : navigate(id))}
            >
              {wiki && id === 'home' ? (
                <CircleUserRound size={17} />
              ) : wiki && id === 'saved' ? (
                <Star size={17} />
              ) : id === 'home' ? (
                <History size={16} />
              ) : id === 'saved' ? (
                <Pin size={16} />
              ) : (
                <Icon size={17} />
              )}
              {labels[id]}
              {wiki && id === 'saved' && <ChevronRight className="side-action" size={14} />}
            </Button>
          ))}
          {wiki && (
            <>
              <Button className="side-action wiki-recent" onClick={recentList}>
                <Clock3 size={16} />
                最近使用
                <ChevronRight size={14} />
              </Button>
              <Button className="side-action wiki-spaces" onClick={communityMenu}>
                <Globe size={16} />
                空间
                <ChevronRight size={14} />
              </Button>
              <Button className="side-action wiki-more" onClick={() => setPanel('rules')}>
                <Ellipsis size={16} />
                更多
              </Button>
            </>
          )}
        </nav>
      }
      rail={
        <>
          {pinned.length > 0 && (
            <>
              <div className="rail-caption">已固定</div>
              {pinned.map((p) => (
                <Button key={p.id} className="rail-link pinned-link" onClick={() => actions.open(p)}>
                  <Pin size={14} />
                  <span className="truncate">{p.content}</span>
                  <time>{relative(p.createdAt)}</time>
                </Button>
              ))}
            </>
          )}
          {wiki ? (
            <Button className="rail-link wiki-panel-space" onClick={communityMenu}>
              <span className="space-sigil">
                <Layers size={16} />
              </span>
              <bdi className="truncate">{space}</bdi>
              <Ellipsis size={16} />
            </Button>
          ) : (
            <div className="rail-caption">
              项目
              <Button className="tool" aria-label="加入其他社区" onClick={() => setPanel('join')}>
                <Plus size={15} />
              </Button>
            </div>
          )}
          {profile.communities.map((c) =>
            c.id === community.id ? (
              wiki ? (
                <div className="wiki-shortcuts" key={c.id}>
                  <Button className="rail-link" aria-label="查看我的树洞" onClick={() => navigate('mine')}>
                    <LayoutList size={16} />
                    我的内容
                  </Button>
                  {documentVisible && <WikiOutline create={write} />}
                </div>
              ) : (
                <Folder key={c.id} name={membershipName(c)}>
                  <Button
                    aria-label="查看我的树洞"
                    className={'rail-link' + (view === 'mine' ? ' active' : '')}
                    onClick={() => navigate('mine')}
                  >
                    {labels.mine}
                  </Button>
                  <div className="game-list">
                    <Button
                      className="rail-link row-party"
                      aria-label="飞行派对"
                      data-open-game=""
                      onClick={() => play('party')}
                    >
                      <Plane size={15} />
                      Flight
                    </Button>
                  </div>
                </Folder>
              )
            ) : (
              <Button key={c.id} className="rail-link" onClick={() => enter(c)}>
                <FolderClosed size={17} />
                <span className="truncate">{membershipName(c)}</span>
              </Button>
            ),
          )}
          {wiki && (
            <Button className="rail-link join-link" aria-label="加入其他社区" onClick={() => setPanel('join')}>
              <Plus size={16} />
              加入空间
            </Button>
          )}
          {view !== 'games' && feed.posts.length > 0 && (
            <>
              <div className="rail-caption">
                {wiki ? '最近评论' : '对话'}
                {!wiki && (
                  <Button className="tool" aria-label="发起新对话" onClick={write}>
                    <SquarePen size={14} />
                  </Button>
                )}
              </div>
              {feed.posts.slice(0, 40).map((p) => (
                <Button
                  key={p.id}
                  className="rail-link thread-link"
                  aria-label={'打开帖子 ' + p.content.slice(0, 36)}
                  onClick={() => actions.open(p)}
                >
                  {wiki ? <MessageSquare size={15} /> : p.saved ? <Pin size={14} /> : null}
                  <span className="truncate">{[...p.content.slice(0, 124)].slice(0, 60).join('')}</span>
                  <time>{relative(p.createdAt)}</time>
                </Button>
              ))}
            </>
          )}
        </>
      }
      extra={
        <div className="community-info">
          <Button className="rail-link" onClick={() => setPanel('rules')}>
            <Settings2 size={16} />
            工作区规则
          </Button>
          <Button className="rail-link" onClick={() => setPanel('invite')}>
            <UserPlus size={17} />
            邀请朋友
          </Button>
          <div className="hint">
            {community.memberCount} 位成员{' '}
            {view !== 'games' && ' · ' + feed.total + (wiki ? ' 条评论' : ' 个会话')}
          </div>
        </div>
      }
    >
      <main
        className={
          'wrap page' +
          (documentVisible ? ' wiki-reading' : '') +
          (!wiki && view === 'home' && !keyword ? ' cx-start' : '')
        }
      >
        {view === 'games' ? (
          <GameList play={play} rooms={rooms} scores={scores} recent={recent} />
        ) : (
          <>
            {documentVisible ? (
              <>
                <WikiDocument
                  space={space}
                  comments={feed.total}
                  share={() => setPanel('invite')}
                  create={write}
                  discuss={discuss}
                />
                <WikiDock comments={feed.total} discuss={discuss} />
              </>
            ) : null}
            {!wiki && view === 'home' && !keyword && (
              <div className="cx-landing">
                <h1>
                  今天想在 <bdi className="truncate">{space}</bdi> 聊点什么？
                </h1>
                <div className="cx-compose">
                  <div className="write-prompt prompt">
                    <Button className="write-placeholder" aria-label="写树洞" onClick={write}>
                      输入消息，开始新对话
                    </Button>
                    <div className="prompt-tools">
                      <Button className="cx-add" aria-label="开始新对话" onClick={write}>
                        <Plus size={18} />
                      </Button>
                      <Menu
                        name="发言权限"
                        className="cx-access"
                        align="left"
                        label={
                          <>
                            <Hand size={15} /> 默认权限
                            <ChevronDown size={13} />
                          </>
                        }
                      >
                        <small>仅社区成员可见，显示社区昵称。</small>
                        <Button onClick={() => setPanel('rules')}>
                          <ShieldCheck size={15} /> 查看工作区规则
                        </Button>
                      </Menu>
                      <Button className="cx-scope" aria-label="选择发布社区" onClick={communityMenu}>
                        <ShieldCheck size={14} />
                        仅成员可见
                        <ChevronDown size={12} />
                      </Button>
                      <Menu
                        name="选择新对话分类"
                        className="cx-kind"
                        align="right"
                        label={
                          <>
                            <MessageSquare size={13} />
                            {category || '日常'}
                            <ChevronDown size={12} />
                          </>
                        }
                      >
                        {categories.map((c) => (
                          <Button
                            key={c}
                            onClick={() => {
                              lastThread.current = null
                              initialCategory(c)
                              setPanel('write')
                            }}
                          >
                            {c}
                            {c === (category || '日常') && <Check size={13} />}
                          </Button>
                        ))}
                      </Menu>
                      <Button className="send" aria-label="打开编辑器" onClick={write}>
                        <ArrowUp size={18} />
                      </Button>
                    </div>
                  </div>
                  <div className="cx-baseline">
                    <Button onClick={communityMenu}>
                      <FolderGit2 size={15} />
                      <bdi className="truncate">{space}</bdi>
                      <ChevronDown size={12} />
                    </Button>
                    <span>
                      <Laptop size={14} />
                      本地草稿
                    </span>
                    <Button onClick={discuss} aria-label="前往会话列表">
                      <GitBranch size={14} />
                      main
                      <ChevronDown size={11} />
                    </Button>
                  </div>
                </div>
              </div>
            )}
            {!documentVisible && (keyword || view !== 'home') && (
              <div className="view-heading">
                <h1>{keyword ? '搜索结果' : pageTitle}</h1>
                {!wiki && (
                  <Button className="button primary" aria-label="写树洞" onClick={write}>
                    <SquarePen size={16} />
                    新对话
                  </Button>
                )}
              </div>
            )}
            <div className="columns">
              <section className="feed" id="discussion" tabIndex={-1}>
                {documentVisible && (
                  <div className="wiki-comments-title">
                    <MessagesSquare size={18} />
                    <h2>{feed.total} 条页面评论</h2>
                    <Button onClick={write}>添加评论</Button>
                  </div>
                )}
                <div className="filters">
                  <div className="pills">
                    {(['', ...categories] as const).map((c) => (
                      <Button key={c} aria-pressed={category === c} onClick={() => choose(c)}>
                        {c || '全部'}
                      </Button>
                    ))}
                  </div>
                  <FeedRefresh
                    busy={busy}
                    editing={composing || query.trim() !== keyword}
                    until={feedTiming.limit.current}
                    onClick={refreshFeed}
                  />
                  <Menu
                    className="sort"
                    align="right"
                    name="排序方式"
                    description={'当前排序为' + sortTitle}
                    label={
                      <>
                        <ArrowDownWideNarrow size={17} />
                        <span>{sortTitle}</span>
                      </>
                    }
                    arrow
                  >
                    {sorts.map(([value, title, Icon]) => (
                      <Button
                        key={value}
                        aria-current={value === sort ? 'true' : undefined}
                        onClick={() => order(value)}
                      >
                        <Icon size={16} />
                        {title}
                        {value === sort && <Check size={14} />}
                      </Button>
                    ))}
                  </Menu>
                </div>
                {updates.reveal && !busy && (
                  <div className="live-notice" role="status">
                    <Button className="button primary" onClick={updates.reveal} aria-controls="post-list">
                      <ArrowUp size={16} />
                      有新帖，点击查看
                    </Button>
                  </div>
                )}
                <div className="posts" id="post-list" aria-busy={busy}>
                  {!error?.more && retryFeed}
                  {feed.posts.map((post) => (
                    <PostCard key={post.id} {...actions} post={post} />
                  ))}
                  {sort === 'hot' && !!feed.hotOverlap && !error && !busy && (
                    <div className="card hot-feed-update">
                      <span role="status">排名已变化，部分树洞可能还没显示。</span>
                      <Button
                        className="button soft"
                        onClick={() => {
                          window.scrollTo({ top: 0, behavior: 'instant' })
                          refreshFeed()
                        }}
                      >
                        刷新热门
                      </Button>
                    </div>
                  )}
                  {error?.more ? (
                    retryFeed
                  ) : busy ? (
                    <p className="feed-end" role={keyword ? 'status' : undefined}>
                      加载中…
                    </p>
                  ) : !feed.posts.length && !feed.hasMore && !error ? (
                    <div className="card empty">
                      <Feather size={32} />
                      <span role={keyword ? 'status' : undefined}>{empty}</span>
                      {keyword || category ? (
                        <Button
                          className="text-action"
                          onClick={() => {
                            choose('')
                            clearSearch()
                          }}
                        >
                          清除筛选
                        </Button>
                      ) : (
                        <Button
                          className="button soft"
                          onClick={() => (view === 'saved' ? navigate('home') : write())}
                        >
                          {view === 'saved' ? '去广场看看' : '写下第一条'}
                        </Button>
                      )}
                    </div>
                  ) : feed.hasMore ? (
                    <Button
                      className="button soft center feed-more"
                      aria-controls="post-list"
                      onClick={() => load(feed)}
                    >
                      加载更多
                      <ChevronDown size={17} />
                    </Button>
                  ) : (
                    !error && !feed.hotOverlap && <p className="feed-end">已经到底啦</p>
                  )}
                </div>
              </section>
            </div>
          </>
        )}
      </main>
      {(panel === 'join' || panel === 'avatar') && (
        <Account key={link?.hash ?? panel} mode={panel} profile={profile} close={close} done={done} />
      )}
      {panel === 'invite' && <Invite community={community} close={close} />}
      {panel === 'password' && (
        <Password
          close={close}
          saved={() => {
            onSessionRenewed()
            setPanel((current) => (current === 'password' ? null : current))
            notify('密码已修改')
          }}
        />
      )}
      {panel === 'nickname' && (
        <Nickname
          key={community.id}
          community={community}
          avatar={user.avatar}
          close={close}
          saved={(nickname) => {
            setProfile((prior) => ({
              ...prior,
              communities: prior.communities.map((c) => (c.id === community.id ? { ...c, nickname } : c)),
            }))
            if (visible.current.id !== community.id) return
            // Keep loaded pages and scroll position, including any in-flight
            // refresh that started before the name was saved.
            if (readingFeed.current) readingFeed.current.ownNickname = nickname
            setFeed((prior) => ({
              ...prior,
              posts: prior.posts.map((post) => (post.mine ? { ...post, nickname } : post)),
            }))
            setPanel((current) => (current === 'nickname' ? null : current))
            notify('昵称已更新')
          }}
        />
      )}
      {panel === 'write' && (
        <Write
          community={community}
          avatar={user.avatar}
          isAdmin={user.isAdmin}
          initial={writeCategory || category || '日常'}
          onDraft={setDraft}
          close={close}
          done={() => {
            const next = roomLink(profile)
            if (next) openLink(next)
            else {
              navigate('home')
              if (wiki) requestAnimationFrame(discuss)
              close()
            }
            notify('已匿名发布')
          }}
        />
      )}
      {panel === 'detail' && selected && (
        <Detail
          key={selected.id}
          {...actions}
          post={selected}
          create={() => {
            close()
            write()
          }}
          pages={view === 'saved' ? feed.posts.filter((p) => p.saved) : feed.posts}
          space={membershipName(community)}
          avatar={user.avatar}
          onDraft={setDraft}
          threadEvents={threadEvents}
          streamHealthy={healthy}
          initialThread={selected.initialThread}
          deleted={selected.deleted}
          toast={toast}
          close={close}
        />
      )}
      {pendingRoom && (
        <Modal title="打开房间链接？" close={stay} kind="room-link-dialog">
          <div className="stack">
            <div className="room-destination">
              <span aria-hidden="true">
                <GameArt id={pendingRoom.game} size={40} />
              </span>
              <div>
                <strong>
                  {games.find((g) => g.id === pendingRoom.game)?.title} · {pendingRoom.room} 号房间
                </strong>
                <span>{destination ? membershipName(destination) : '需要社区邀请码'}</span>
              </div>
            </div>
            <p role="status">
              {draft === 'pending'
                ? '正在处理，请稍候。'
                : draft === 'editing'
                  ? '打开链接会放弃未发送的草稿。'
                  : '已发送，可以打开朋友分享的链接了。'}
            </p>
            <Button className="button primary wide" onClick={stay}>
              {draft === 'editing' ? '保留草稿，继续写' : '留在当前页面'}
            </Button>
            <Button className="button soft wide" disabled={draft === 'pending'} onClick={leaveEditor}>
              {draft === 'editing' ? '放弃草稿并打开链接' : '打开房间链接'}
            </Button>
          </div>
        </Modal>
      )}
      {panel === 'rules' && (
        <Modal title="树洞公约" close={close}>
          <div className="stack rule-details">
            <b>保护彼此的隐私</b>
            <p>
              发言和游戏房间里会显示本社区的昵称、头像和匿名编号，登录名仅用于登录。改昵称后编号不变。请勿透露真实姓名、联系方式或他人的隐私。
            </p>
            <b>管理员权限</b>
            <p>
              管理员也匿名发言，发帖和评论时会显示「管理员」标识。管理员有权删除帖子。由于删除匿名账号无法阻止重新注册，一般不会删除账号。
            </p>
            <b>友善交流</b>
            <p>可以倾诉和讨论，请不要人身攻击、骚扰他人或发布广告。只把社区邀请码发给你信任的人。</p>
            <b>只分享文字</b>
            <p>不提供图片、音频或视频上传。如需分享图片，可使用外部图床并粘贴链接。打开外链前请留意隐私。</p>
            <Button className="button primary wide" onClick={close}>
              知道了
            </Button>
          </div>
        </Modal>
      )}
      {game && (
        <Recovery
          close={() => {
            close()
            navigate('games')
          }}
        >
          <Play
            key={[community.id, game.id, room, linkVersion].join('/')}
            initialRoom={room}
            remember={remember}
            game={game.id}
            community={community}
            close={close}
          />
        </Recovery>
      )}
      <div role="status">{toast && !panel && <Toast text={toast} />}</div>
    </Workspace>
  )
}
