import { useEffect, useEffectEvent, useState } from 'react'
import { communityPath, roomProtocol, type Category, type Feed } from './model'

export type FeedHeads = Partial<Record<Category, number>>
type Change =
  | { type: 'heads'; heads: FeedHeads }
  | { type: 'post'; id: number; category: Category }
  | { type: 'thread'; id: number; commentCount?: number; likes?: number }
  | { type: 'removed'; id: number }

// One read-only channel per foreground community. Reconnects receive category
// heads, so no history, credentials or unread text has to live in the browser.
export function useFeedStream(id: number, enabled: boolean, receive: (change: Change) => void) {
  const deliver = useEffectEvent(receive)
  const protocol = roomProtocol()
  const [connected, setConnected] = useState<number>()
  const [degraded, fallback] = useState(false)
  useEffect(() => {
    if (!enabled || !protocol || !window.WebSocket) return
    const url = new URL(communityPath(id) + '/live', location.href)
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
    let socket: WebSocket | undefined
    let timer: number | undefined
    let failures = 0
    let revoked = false
    function disconnect() {
      setConnected(undefined)
      clearTimeout(timer)
      const old = socket
      socket = undefined
      old?.close()
    }
    function connect() {
      clearTimeout(timer)
      if (document.hidden || !navigator.onLine) return disconnect()
      if (socket || revoked) return
      let ws: WebSocket
      const started = Date.now()
      try {
        ws = new WebSocket(url, protocol)
      } catch {
        fallback(true)
        return
      }
      socket = ws
      ws.onmessage = ({ data }) => {
        if (socket !== ws || typeof data !== 'string') return
        // The server sends a head snapshot after accepting the subscription.
        // A malformed frame must never disable the recovery reads.
        let change: Change
        try {
          change = JSON.parse(data)
        } catch {
          return ws.close()
        }
        if (change?.type === 'heads' && change.heads && typeof change.heads === 'object') {
          setConnected(id)
          fallback(false)
        } else if (change?.type !== 'thread' && change?.type !== 'post' && change?.type !== 'removed')
          return ws.close()
        deliver(change)
      }
      ws.onclose = ({ code }) => {
        if (socket !== ws) return
        socket = undefined
        setConnected(undefined)
        fallback(true)
        if (Date.now() - started > 60000) failures = 0
        if (code === 4005 || code === 4008) {
          revoked = true
          return
        }
        const wait = [1500, 5000, 15000, 60000][failures++]
        if (wait) timer = window.setTimeout(connect, wait + Math.random() * 500)
      }
    }
    function resume() {
      failures = 0
      connect()
    }
    document.addEventListener('visibilitychange', resume)
    window.addEventListener('online', resume)
    window.addEventListener('offline', disconnect)
    window.addEventListener('pagehide', disconnect)
    window.addEventListener('pageshow', resume)
    let disposed = false
    queueMicrotask(() => {
      if (!disposed) connect()
    })
    return () => {
      disposed = true
      disconnect()
      document.removeEventListener('visibilitychange', resume)
      window.removeEventListener('online', resume)
      window.removeEventListener('offline', disconnect)
      window.removeEventListener('pagehide', disconnect)
      window.removeEventListener('pageshow', resume)
    }
  }, [id, enabled, protocol])
  const backup = enabled && (degraded || !protocol || !window.WebSocket)
  return { backup, healthy: enabled && !backup && connected === id }
}

// Retain pages after the overlap, including the existing pagination cursor.
// If an entire page arrived while away, use its own cursor to avoid a gap.
export function mergeLatest(current: Feed, first: Feed): Feed {
  const last = first.posts.at(-1)
  if (!last || !first.hasMore) return first
  const overlap = current.posts.findIndex((p) => p.id === last.id)
  if (overlap < 0) return first
  return { ...first, posts: [...first.posts, ...current.posts.slice(overlap + 1)], hasMore: current.hasMore }
}

function atTop() {
  if (document.hidden || !navigator.onLine || window.getSelection()?.toString()) return false
  if (window.scrollY <= 8) return true
  const discussion = document.querySelector('.wiki-reading #discussion')
  if (!discussion) return false
  // Jumping past the article places the list just under the sticky toolbar.
  const top = discussion.getBoundingClientRect().top
  return top >= parseFloat(getComputedStyle(discussion).scrollMarginTop) - 8 && top < window.innerHeight
}

type Pending = { source: object; id: number }
export function useNewPosts(
  source: object,
  newest: number,
  paused: boolean,
  busy: boolean,
  read: (canApply: () => boolean, success: () => void) => void,
) {
  const [pending, setPending] = useState<Pending>()
  const [banner, show] = useState(false)
  const [next, schedule] = useState(0)
  const wanted = pending?.source === source && pending.id > newest ? pending : undefined
  const available = !!wanted && !paused && !busy
  const safe = useEffectEvent(() => !paused && atTop())
  function request(explicit: boolean) {
    if (!wanted || !available || (!explicit && !safe())) return
    schedule(Date.now() + 5000)
    // The reader may start scrolling or open an editor during the fetch.
    // Only clear the hint covered by this read, never a newer arrival.
    read(
      () => explicit || safe(),
      () => {
        setPending((p) => (p === wanted ? undefined : p))
        if (explicit) {
          const discussion = document.querySelector('.wiki-reading #discussion')
          if (discussion) discussion.scrollIntoView({ block: 'start', behavior: 'instant' })
          else window.scrollTo({ top: 0, behavior: 'instant' })
        }
      },
    )
  }
  const auto = useEffectEvent(() => request(false))
  useEffect(() => {
    if (pending && !wanted) setPending(undefined)
  }, [pending, wanted])
  useEffect(() => {
    if (!available) {
      show(false)
      return
    }
    // A stream of publications must not keep pushing the timer back.
    let timer: number | undefined
    function check() {
      const ready = atTop()
      show(!ready)
      if (!ready) {
        clearTimeout(timer)
        timer = undefined
      } else if (timer === undefined) {
        timer = window.setTimeout(
          () => {
            timer = undefined
            if (atTop()) auto()
            else show(true)
          },
          Math.max(300, next - Date.now()),
        )
      }
    }
    check()
    window.addEventListener('scroll', check, { passive: true })
    window.addEventListener('online', check)
    document.addEventListener('visibilitychange', check)
    document.addEventListener('selectionchange', check)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('scroll', check)
      window.removeEventListener('online', check)
      document.removeEventListener('visibilitychange', check)
      document.removeEventListener('selectionchange', check)
    }
  }, [source, available, next])
  return {
    announce(id: number) {
      if (id > newest) setPending((p) => (p?.source === source && p.id >= id ? p : { source, id }))
    },
    cancel(id: number) {
      setPending((p) => (p?.source === source && p.id === id ? undefined : p))
    },
    reveal: available && banner ? () => request(true) : null,
  }
}
