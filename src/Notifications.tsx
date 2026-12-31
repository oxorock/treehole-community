import { Button, RetryButton } from './controls'
import { useCallback, useEffect, useEffectEvent, useId, useRef, useState } from 'react'
import { Bell, CheckCheck, Heart, MessageCircle, UserPlus } from 'lucide-react'
import { AvatarArt } from './art'
import { Initials, useConfluence } from './Appearance'
import { AdminBadge, memberName } from './ui'
import { EmojiIcon } from './EmojiPicker'
import { emojiName } from './emoji.js'
import { failedPoll, poll } from './polling'
import {
  api,
  ApiError,
  communityPath,
  message,
  rateLimited,
  readThread,
  requestLimit,
  relative,
  type Community,
  type Member,
  type Post,
  type Thread,
} from './model'
import type { FeedHeads } from './live'
import './notifications.css'

const events = {
  like: { label: '赞了你的树洞', Icon: Heart },
  comment: { label: '评论了你的树洞', Icon: MessageCircle },
  join: { label: '加入了你的社区', Icon: UserPlus },
}
type Item = Member & {
  id: number
  kind: keyof typeof events
  postId: number | null
  commentId: number | null
  emoji?: string
  preview: string
  createdAt: number
  read: boolean
}
type Inbox = { unread: number; items?: Item[]; correctedDuring?: number }
type Receipts = { ids: Set<number>; allRead?: number[] }
// Apply only acknowledgements for rows this tab has actually seen. A
// receipt for another account, an old menu or a newer item cannot infer a count.
function reconcileRead(inbox: Inbox, { ids, allRead }: Receipts, filtered: boolean) {
  if (!ids.size || !inbox.items) return inbox
  // The count may exceed the 40 loaded rows. Accept a server-confirmed zero
  // only for the exact same ordered page, never for a badge or a newer list.
  const clear = allRead?.length === inbox.items.length && inbox.items.every((row, i) => row.id === allRead[i])
  let seen = 0
  const items = inbox.items.flatMap((item) => {
    if (item.read || !ids.has(item.id)) return [item]
    seen++
    return filtered ? [] : [{ ...item, read: true }]
  })
  return seen || clear ? { unread: clear ? 0 : Math.max(0, inbox.unread - seen), items } : inbox
}

type Props = {
  community: Community
  paused: boolean
  onHeads?: (heads: FeedHeads) => void
  onOpen: (post: Post, initial: Thread) => void
  notify: (message: string) => void
}

export default function Notifications(props: Props) {
  // Keep old responses and open panels scoped to their original membership.
  return <InboxMenu key={props.community.id + '/' + props.community.alias} {...props} />
}

function InboxMenu({ community, onOpen, notify, paused, onHeads }: Props) {
  const wiki = useConfluence()

  // If a network blocks WebSocket upgrades, piggyback on the normal badge
  // cadence. A change of transport never restarts that timer.
  const backup = useEffectEvent(() => onHeads)
  const path = communityPath(community.id)
  const [limitedUntil] = useState(() => requestLimit(path + '/notifications'))
  const [readDeadline] = useState(() => requestLimit(path + '/notifications/read'))
  const [data, setData] = useState<Inbox>()
  const [error, setError] = useState('')
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLElement>(null)
  const pending = useRef<'badge' | 'load' | 'read' | null>(null)
  const pendingFilter = useRef(false)
  const version = useRef(0)
  const timing = useRef({ nextAt: 0, retryAt: 0, limit: limitedUntil })
  const openingRequest = useRef<number | null>(null)
  const unreadOnly = useRef(false)
  const receipts = useRef<BroadcastChannel | null>(null)
  const duringRequest = useRef<Receipts | null>(null)
  const id = useId()
  const unread = data?.unread ?? 0
  const olderUnread = unread - (data?.items?.filter((item) => !item.read).length ?? 0)

  useEffect(() => {
    // Never persist or share notification contents, user IDs, or session tokens.
    // Without BroadcastChannel the normal refresh remains authoritative.
    let channel: BroadcastChannel
    try {
      channel = new BroadcastChannel('treehole-read-' + community.id)
    } catch {
      return
    }
    receipts.current = channel
    channel.onmessage = ({ data }) => {
      const list = data?.allRead ?? data
      if (!Array.isArray(list) || !list.length || list.length > 40 || !list.every(Number.isSafeInteger)) return
      const receipt: Receipts = { ids: new Set(list), allRead: data?.allRead }
      if (duringRequest.current) {
        for (const id of receipt.ids) duringRequest.current.ids.add(id)
        if (receipt.allRead) duringRequest.current.allRead = receipt.allRead
      }
      const filtered = unreadOnly.current
      const badge = pending.current === 'badge' ? version.current : undefined
      setData((current) => {
        if (!current) return current
        const next = reconcileRead(current, receipt, filtered)
        // A filtered list loses the very IDs that proved this correction.
        return badge && next !== current ? { ...next, correctedDuring: badge } : next
      })
    }
    return () => {
      channel.close()
      receipts.current = null
    }
  }, [community.id])

  const load = useCallback(
    async (badge = false, filtered = false, toggle = false) => {
      if (paused || document.hidden) return
      if (limitedUntil.current) {
        if (!badge) setError('操作太快了，请稍后再试')
        return
      }
      if (navigator.onLine === false) {
        if (!badge) {
          // A recent badge cannot stand in for the list the reader requested.
          // Let the existing online handler retry it once, subject to Retry-After.
          timing.current.nextAt = Date.now()
          setError('网络已断开，请联网后重试。')
        }
        return
      }
      // A full list can supersede an in-flight badge, never the reverse.
      if (
        pending.current === 'read' ||
        (badge && pending.current) ||
        (pending.current === 'load' && (!toggle || pendingFilter.current === filtered))
      )
        return
      const request = ++version.current
      const seen = (duringRequest.current = { ids: new Set<number>() })
      pending.current = badge ? 'badge' : 'load'
      pendingFilter.current = filtered
      try {
        const report = badge ? backup() : undefined
        const next = await api<Inbox & { heads?: FeedHeads }>(
          path +
            '/notifications' +
            (badge ? '?badge=1' + (report ? '&heads=1' : '') : filtered ? '?unread=1' : ''),
        )
        if (request === version.current) {
          if (next.heads) report?.(next.heads)
          unreadOnly.current = filtered
          timing.current.nextAt = Date.now() + 20_000
          // A badge has no row IDs to reconcile against a concurrent receipt.
          // Keep the corrected list until the next scheduled snapshot.
          if (badge && seen.ids.size)
            setData((current) =>
              current?.correctedDuring === request || current?.items?.some((item) => seen.ids.has(item.id))
                ? current
                : next,
            )
          else setData(reconcileRead(next, seen, filtered))
          setError('')
        }
      } catch (err) {
        const failure = failedPoll(err)
        if (rateLimited(err)) limitedUntil.current = Date.now() + failure.retryAfter
        if (request !== version.current) return
        setError(message(err))
        return failure
      } finally {
        if (request === version.current) {
          pending.current = null
          duringRequest.current = null
        }
      }
    },
    [path, paused, limitedUntil],
  )

  useEffect(() => {
    if (paused) {
      setOpen(false)
      setBusy(false)
      return
    }
    const stop = poll(
      20_000,
      async (_reason, event) => {
        const activation =
          event?.type === 'pointerdown' ||
          (event instanceof KeyboardEvent && (event.key === 'Enter' || event.key === ' '))
        if (panel.current && event instanceof KeyboardEvent && event.key === 'Escape') return
        if (activation && event.target instanceof Element) {
          // A close needs no list. Read, retry and filter buttons already issue
          // the appropriate request; a pointer-down refresh would be discarded.
          if (panel.current && root.current?.contains(event.target) && event.target.closest('button')) return
          if (!panel.current && button.current?.contains(event.target)) return load()
        }
        return load(!panel.current, !!panel.current && unreadOnly.current)
      },
      timing.current.nextAt - Date.now(),
      timing.current,
    )
    return () => {
      version.current++
      pending.current = null
      duringRequest.current = null
      stop()
    }
  }, [load, paused])

  useEffect(() => {
    if (!open) return
    function outside(event: Event) {
      if (!root.current?.contains(event.target as Node)) setOpen(false)
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return
      setOpen(false)
      button.current?.focus({ preventScroll: true })
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [open])

  function rememberPress() {
    // Waking an idle tab on press may finish loading before the click.
    openingRequest.current = pending.current === 'load' ? version.current : null
  }
  async function read(item?: Item) {
    if (pending.current === 'read') return
    if (navigator.onLine === false) {
      notify('网络已断开，请联网后重试。')
      return
    }
    // This deadline applies only to marking notifications read. Keep
    // refreshing the badge and opening previously read posts normally.
    let marking = !item?.read
    const remaining = Math.ceil((readDeadline.current - Date.now()) / 1000)
    if (marking && remaining > 0) {
      notify(remaining + ' 秒后可再次标为已读')
      return
    }
    // A poll that started before marking items read must never restore the badge.
    const request = ++version.current
    const seen = (duringRequest.current = { ids: new Set<number>() })
    const active = panel.current
    const trigger = document.activeElement
    // The all-read button becomes disabled, and a read join becomes plain text.
    // Keep keyboard users in the inbox without taking focus back after they move.
    function preserveFocus() {
      if (panel.current === active && active?.contains(trigger) && document.activeElement === trigger)
        button.current?.focus({ preventScroll: true })
    }
    if (!item) preserveFocus()
    let reconcile = false
    pending.current = 'read'
    setBusy(true)
    try {
      if (marking) {
        const next = await api<Inbox>(path + '/notifications/read', item ? { id: item.id } : {})
        marking = false
        if (request !== version.current) return
        if (!item?.postId) preserveFocus()
        unreadOnly.current = false
        timing.current.nextAt = Date.now() + 20_000
        setData(reconcileRead(next, seen, false))
        setError('')
        const ids = item ? [item.id] : next.items?.filter((row) => row.read).map((row) => row.id)
        try {
          if (ids?.length) receipts.current?.postMessage(!item && next.unread === 0 ? { allRead: ids } : ids)
        } catch {
          /* Tab sync is optional, the server receipt succeeded. */
        }
      }
      if (item?.postId && panel.current === active) {
        const suffix = item.commentId ? '?targetComment=' + item.commentId : ''
        const thread = await readThread(path + '/posts/' + item.postId, suffix)
        if (panel.current !== active) return
        setOpen(false)
        button.current?.focus({ preventScroll: true })
        onOpen(thread.post, { ...thread, targetComment: item.commentId })
      }
    } catch (err) {
      if (marking && rateLimited(err))
        readDeadline.current = Date.now() + (failedPoll(err).retryAfter || 60_000)
      const missing = err instanceof ApiError && err.status === 404
      if (panel.current === active) {
        if (missing) preserveFocus()
        notify(message(err))
      }
      // A failed detail GET does not invalidate the inbox. Reconcile only
      // disappeared entries or an uncertain read receipt on an open panel.
      const rejected = err instanceof ApiError && err.status >= 400 && err.status < 500
      reconcile = missing || (marking && !rejected)
    } finally {
      if (request === version.current) {
        pending.current = null
        duringRequest.current = null
        setBusy(false)
        if (reconcile && panel.current === active) load(false, unreadOnly.current)
      }
    }
  }

  return (
    <div className="notifications" ref={root}>
      <Button
        className="icon-button notifications-toggle"
        ref={button}
        aria-label="通知"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        data-hint={unread ? (!data?.items && unread === 100 ? '99+' : unread) + ' 条未读通知' : '通知'}
        onPointerDown={rememberPress}
        onPointerCancel={() => {
          openingRequest.current = null
        }}
        onKeyDown={rememberPress}
        onClick={() => {
          if (!open && openingRequest.current !== version.current) load()
          openingRequest.current = null
          setOpen(!open)
        }}
      >
        <Bell size={20} />
        {unread > 0 && <span className="notifications-count">{unread > 99 ? '99+' : unread}</span>}
      </Button>
      {open && (
        <section className="notifications-panel" ref={panel} id={id} aria-label="社区通知">
          <div className="notifications-heading">
            <h2>通知</h2>
            <span className="truncate">{community.name}</span>
            <Button className="text-action" disabled={!unread || busy} onClick={() => read()}>
              <CheckCheck size={16} />
              全部已读
            </Button>
          </div>
          <div className="notifications-body" aria-busy={busy}>
            {data?.items && (unreadOnly.current || olderUnread > 0) && (
              <Button
                className="text-action inbox-filter"
                disabled={busy}
                onClick={() => load(false, !unreadOnly.current, true)}
              >
                {unreadOnly.current ? '返回最近通知' : '查看未读通知（' + unread + '）'}
              </Button>
            )}
            {error && (
              <div className="notifications-error" role="alert">
                {error}
                <RetryButton until={limitedUntil.current} retry={() => load(false, unreadOnly.current)} />
              </div>
            )}
            {!data?.items && !error && <p className="notifications-empty">正在加载通知…</p>}
            {data?.items && !data.items.length && !error && (
              <p className="notifications-empty">
                <Bell size={27} />
                {unreadOnly.current
                  ? unread > 0
                    ? '通知状态已变化，返回最近通知后可刷新。'
                    : '未读通知已清空'
                  : '还没有新通知'}
              </p>
            )}
            {data?.items?.map((item) => {
              const { label, Icon } = events[item.kind]
              const Tag = !item.postId && item.read ? 'div' : Button
              return (
                <Tag
                  key={item.id}
                  className={'notification-item' + (item.read ? '' : ' unread')}
                  onClick={Tag === Button ? () => read(item) : undefined}
                >
                  <span className="notification-avatar">
                    {wiki ? (
                      <Initials name={memberName(item.avatar, item.nickname)} index={item.avatar} size={36} />
                    ) : (
                      <AvatarArt index={item.avatar} size={36} />
                    )}
                    <span className={'notification-kind ' + item.kind}>
                      <Icon size={11} strokeWidth={2.6} />
                    </span>
                  </span>
                  <span className="notification-copy">
                    <span>
                      <b data-hint={'社区匿名编号 #' + item.alias}>
                        <bdi className="community-nickname">{memberName(item.avatar, item.nickname)}</bdi>
                      </b>{' '}
                      {item.isAdmin && <AdminBadge />}{' '}
                      {item.emoji ? (
                        <>
                          回应了你的{item.commentId ? '评论' : '树洞'}
                          <span className="notification-emoji" role="img" aria-label={emojiName(item.emoji)}>
                            <EmojiIcon emoji={item.emoji} />
                          </span>
                        </>
                      ) : (
                        label
                      )}
                    </span>
                    {item.preview && <span className="notification-preview">{item.preview}</span>}
                    <span className="notification-meta">
                      #{item.alias} ·{' '}
                      <time dateTime={new Date(item.createdAt).toISOString()}>{relative(item.createdAt)}</time>
                    </span>
                  </span>
                  {!item.read && <span className="notification-dot" aria-label="未读" role="img" />}
                </Tag>
              )
            })}
          </div>
        </section>
      )}
    </div>
  )
}
