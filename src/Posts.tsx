import { Button, TextArea, Form, useRetrySeconds } from './controls'
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type ClipboardEvent,
  type DragEvent,
  type MouseEvent,
  type PointerEvent,
  type RefObject,
} from 'react'
import {
  Bookmark,
  Heart,
  MessageCircle,
  Ellipsis,
  Copy,
  Trash2,
  ArrowUp,
  PenLine,
  Info,
  MessageSquare,
  FileText,
  ThumbsUp,
  Reply as ReplyIcon,
} from 'lucide-react'
import {
  api,
  ApiError,
  categories,
  communityPath,
  message,
  rateLimited,
  readThread,
  requestLimit,
  type Category,
  type Post,
  type Reply,
  type Thread,
  type Community,
} from './model'
import { AdminBadge, ErrorText, Menu, Modal, PlainText, Writer, memberName } from './ui'
import { Initials, ThemeMark, useConfluence } from './Appearance'
import { CodexTools, CodexStatus } from './CodexComposer'
import { useOpenNotes } from './Workspace'
import { ThreadSidebar, ThreadTitle } from './ThreadNavigation'
import { failedPoll, poll } from './polling'
import { Toast } from './Toast'
import { useOffline } from './useOffline'
import { useSubmitLimit } from './useSubmitLimit'
import { EmojiChips, EmojiPicker } from './EmojiPicker'
import { useEmojiReplies } from './useEmojiReplies'

function submissionId() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  // Non-HTTPS LAN previews may expose getRandomValues but not randomUUID.
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 15) | 64
  bytes[8] = (bytes[8] & 63) | 128
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}

// Shared by the list and detail cards in this login. Only pending writes
// need per-action records. A successful write invalidates older snapshots.
export type Reactions = { revision: number; pending: Map<string, { value: boolean | string | null }> }
type Actions = {
  isAdmin?: boolean
  reactions: RefObject<Reactions>
  community: Community
  post: Post
  open: (post: Post) => void
  update: (post: Pick<Post, 'id'> & Partial<Post>) => void
  remove: (id: number, keepDraft?: boolean) => void
  notify: (msg: string, returnToFeed?: number) => void
}
function missingPost(error: unknown) {
  // A repeated reply submission can also get a 404 for a removed reply.
  return error instanceof ApiError && error.status === 404 && error.message === '这条树洞已不存在'
}
// Some touch browsers synthesize a click after a long press, even without
// a selection. Leave the press itself and the system's text selection alone.
function useTextPress() {
  const down = useRef<number | null>(null)
  return {
    onPointerDownCapture(e: PointerEvent) {
      down.current = e.pointerType === 'touch' ? e.timeStamp : null
    },
    onClickCapture(e: MouseEvent) {
      const start = down.current
      down.current = null
      if (e.detail && start !== null && e.timeStamp - start >= 500) {
        e.preventDefault()
        e.stopPropagation()
      }
    },
  }
}

// Only the newest request can report its result, and only while its text
// is still on the active surface. The browser owns the clipboard operation.
let lastCopy = 0
async function copyText(value: string, source: HTMLElement | null, notify: Actions['notify']) {
  if (!source) return
  const request = ++lastCopy
  const trigger = document.activeElement
  let copied = false
  try {
    await navigator.clipboard.writeText(value)
    copied = true
  } catch {
    // Without clipboard permission the text is still selectable.
  }
  if (request !== lastCopy || !source.isConnected || source.closest('[inert]')) return
  if (source instanceof HTMLTextAreaElement) {
    if (!copied && trigger === document.activeElement) source.select()
    notify(copied ? '已复制草稿' : '请长按草稿复制')
  } else notify(copied ? '已复制文字' : '请长按正文选择文字复制')
}

export function PostCard(props: Actions & { detail?: boolean; onMissing?: () => void }) {
  const { post: p, open, detail, community, update, notify } = props
  const wiki = useConfluence()
  const Like = wiki ? ThumbsUp : Heart
  const canDelete = p.mine || props.isAdmin
  const [busy, working] = useState(false)
  const [confirm, ask] = useState(false)
  const url = communityPath(community.id) + '/posts/' + p.id
  const body = useRef<HTMLDivElement>(null)
  const [clipped, setClipped] = useState(false)
  function failed(err: unknown) {
    if (missingPost(err)) {
      if (props.onMissing) return props.onMissing()
      props.remove(p.id)
    }
    notify(message(err))
  }
  useEffect(() => {
    const el = body.current
    if (!el || detail) return
    const measure = () => setClipped(el.scrollHeight > el.clientHeight + 1)
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    document.fonts.addEventListener('loadingdone', measure)
    return () => {
      observer.disconnect()
      document.fonts.removeEventListener('loadingdone', measure)
    }
  }, [detail, p.content, wiki])
  async function react(action: 'like' | 'save') {
    if (busy) return
    if (navigator.onLine === false) return notify('网络已断开，请联网后重试。')
    const path = url + '/' + action
    const limit = requestLimit('POST ' + path)
    const wait = Math.ceil((limit.current - Date.now()) / 1000)
    if (wait > 0) return notify(wait + ' 秒后可重试')
    const { pending } = props.reactions.current
    const task = { value: action === 'like' ? !p.liked : !p.saved }
    if (pending.get(path)?.value === task.value) return notify('正在更新，请稍候')
    pending.set(path, task)
    working(true)
    try {
      const { post } = await api<{ post: Post }>(
        path,
        action === 'like' ? { liked: task.value } : { saved: task.value },
      )
      if (pending.get(path) !== task) return
      props.reactions.current.revision++
      update(
        action === 'like'
          ? { id: post.id, liked: post.liked, likes: post.likes }
          : { id: post.id, saved: post.saved },
      )
      if (action === 'save') notify(post.saved ? '已加入我的收藏' : '已取消收藏')
    } catch (err) {
      if (rateLimited(err)) limit.current = Date.now() + failedPoll(err).retryAfter
      if (pending.get(path) === task) failed(err)
    } finally {
      if (pending.get(path) === task) pending.delete(path)
      working(false)
    }
  }
  async function remove() {
    if (busy || !canDelete) return
    working(true)
    try {
      await api(url, {}, 'DELETE')
      props.remove(p.id)
      notify('已删除树洞', community.id)
    } catch (err) {
      failed(err)
    } finally {
      working(false)
    }
  }
  const textPress = useTextPress()
  const emojiControls = useEmojiReplies(props.reactions, notify)
  const emoji = emojiControls(url + '/emoji', p.emojis, (emojis) => update({ id: p.id, emojis }), failed, busy)
  return (
    <article className={detail ? 'post full' : 'card post'} data-mine={p.mine}>
      {!detail && (
        <Button className="open-session" onClick={() => open(p)} aria-label={wiki ? '打开页面' : '打开会话'}>
          {wiki ? <FileText size={19} /> : <MessageSquare size={17} />}
        </Button>
      )}
      <div className="post-head">
        <Writer item={p} alias={detail} />
        <Menu align="right" label={<Ellipsis size={21} />} name="更多操作" className="more">
          <Button onClick={() => copyText(p.content, body.current, notify)}>
            <Copy size={16} />
            复制文字
          </Button>
          {canDelete && (
            <Button className="danger" onClick={() => ask(true)}>
              <Trash2 size={16} />
              删除树洞
            </Button>
          )}
        </Menu>
      </div>
      {confirm && canDelete && (
        <div className="confirm">
          <p role="alert">
            {p.mine
              ? '删除后无法恢复。'
              : `以管理员身份删除 #${p.alias} 的树洞？帖子和全部评论将永久删除，作者账号不受影响。`}
          </p>
          <Button disabled={busy} onClick={() => ask(false)}>
            取消
          </Button>
          <Button disabled={busy} onClick={remove} className="danger">
            确认删除
          </Button>
        </div>
      )}
      <div
        className="content"
        ref={body}
        {...textPress}
        onClick={() => {
          if (!detail && !window.getSelection()?.toString()) open(p)
        }}
      >
        <PlainText text={p.content} />
      </div>
      {!detail && clipped && (
        <Button className="text-action expand-post" onClick={() => open(p)}>
          查看全文
        </Button>
      )}
      <div className="post-actions">
        <Button
          aria-label={p.liked ? '取消点赞' : '点赞'}
          aria-pressed={p.liked}
          disabled={busy}
          onClick={() => react('like')}
        >
          <Like size={19} fill={p.liked ? 'currentColor' : 'none'} />
          {p.likes}
        </Button>
        <Button
          aria-label="查看评论"
          onClick={() =>
            detail
              ? document.querySelector<HTMLTextAreaElement>('.detail-dialog .comment-form textarea')?.focus()
              : open(p)
          }
        >
          <MessageCircle size={19} />
          {p.commentCount}
        </Button>
        <EmojiPicker {...emoji} />
        <Button
          aria-label={p.saved ? '取消收藏' : '收藏'}
          aria-pressed={p.saved}
          disabled={busy}
          onClick={() => react('save')}
        >
          <Bookmark size={19} fill={p.saved ? 'currentColor' : 'none'} />
        </Button>
      </div>
      <EmojiChips {...emoji} />
    </article>
  )
}

// A screenshot can share a clipboard item with a caption. Read only the
// separate plain text flavor, never HTML, file names or local media paths.
function caption(data: DataTransfer) {
  const text = data.getData('text/plain').replace(/\r\n?/g, '\n')
  const trimmed = text.trim()
  if (
    !trimmed ||
    Array.from(data.files).some((file) => file.name === trimmed) ||
    /(?:^|[^a-z0-9+.-])(?:file|filesystem|blob|content|data):/iu.test(text) ||
    /(?:^|[\s("'“：])(?:(?:[a-z]:|\.\.?|~)[\\/]|\\\\|\/)/iu.test(text) ||
    /(?:;base64,|<\s*(?:audio|video|img|picture|svg|source|embed|object|iframe)\b)/iu.test(text)
  )
    return ''
  return text
}
function plainOnly(show: (error: string) => void) {
  function receive(
    e: ClipboardEvent<HTMLTextAreaElement> | DragEvent<HTMLTextAreaElement>,
    data: DataTransfer,
  ) {
    if (!data.files.length) return
    e.preventDefault()
    const field = e.currentTarget
    if (field.readOnly || field.disabled) return
    const text = caption(data)
    if (!text) return show('树洞仅支持文字。图片可存到图床，再粘贴外部链接。')
    // A drop on a blurred field must not replace an old, invisible selection.
    const active = document.activeElement === field || e.type === 'paste'
    const start = active ? field.selectionStart : field.value.length
    field.setRangeText(text, start, active ? field.selectionEnd : start, 'end')
    // Run the same draft, length and request-ID updates as typing.
    field.dispatchEvent(new Event('input', { bubbles: true }))
    show('已保留文字，附件已略过。分享图片可粘贴图床链接。')
  }
  return {
    onPaste: (e: ClipboardEvent<HTMLTextAreaElement>) => receive(e, e.clipboardData),
    onDrop: (e: DragEvent<HTMLTextAreaElement>) => receive(e, e.dataTransfer),
  }
}

// Only the editing status leaves this component. A same-document room link
// bypasses beforeunload and requires a decision before unmounting the editor.
export type DraftState = 'empty' | 'editing' | 'pending'
type DraftEditor = { onDraft: (state: DraftState) => void }
function useDraftProtection(dirty: boolean, busy: boolean, onDraft: DraftEditor['onDraft']) {
  useLayoutEffect(() => {
    onDraft(!dirty ? 'empty' : busy ? 'pending' : 'editing')
    return () => onDraft('empty')
  }, [dirty, busy, onDraft])
  useEffect(() => {
    if (!dirty) return
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])
}
export function Write({
  community,
  avatar,
  isAdmin,
  close,
  done,
  initial,
  onDraft,
}: DraftEditor & {
  community: Community
  avatar: number
  isAdmin?: boolean
  close: () => void
  done: () => void
  initial: Category
}) {
  const wiki = useConfluence()
  const [category, set] = useState(initial)
  const url = communityPath(community.id) + '/posts'
  const publishLimit = useSubmitLimit(url)
  const sending = useRef(false)
  const [content, edit] = useState('')
  const editor = useRef<HTMLTextAreaElement>(null)
  // Preserve one submission ID across ambiguous network failures. An edit
  // starts a different submission even when the previous response was lost.
  const requestId = useRef<string | null>(null)
  const cleaned = content.trim()
  const length = [...cleaned].length
  const [busy, working] = useState(false)
  useDraftProtection(length > 0, busy, onDraft)
  const [error, fail] = useState('')
  const [confirm, ask] = useState(false)
  async function publish(e: FormEvent) {
    e.preventDefault()
    if (!length || length > 2000 || busy || confirm || sending.current || publishLimit.blocked()) return
    sending.current = true
    working(true)
    try {
      requestId.current ??= submissionId()
      await api(url, {
        content: cleaned,
        category,
        requestId: requestId.current,
      })
      requestId.current = null
      done()
    } catch (e) {
      sending.current = false
      fail(publishLimit.failure(e))
      working(false)
    }
  }
  return (
    <Modal
      title="写树洞"
      heading={<h2>{wiki ? '创建页面' : '新对话'}</h2>}
      close={() => {
        if (!busy) length ? ask(true) : close()
      }}
      kind="write-dialog"
    >
      <Form onSubmit={publish} className="stack">
        <div className="inline post-destination">
          {wiki ? <Initials name={community.nickname} index={avatar} /> : <ThemeMark wiki={false} />}
          <bdi className="community-nickname">{memberName(avatar, community.nickname)}</bdi>
          {isAdmin && <AdminBadge />}
          <span className="hint truncate">发布到 {community.name}</span>
        </div>
        <div className="editor">
          <TextArea
            autoFocus
            ref={editor}
            readOnly={busy}
            value={content}
            placeholder="把想说的话，悄悄放进树洞…"
            aria-label="树洞正文"
            rows={7}
            onChange={(e) => {
              requestId.current = null
              edit(e.target.value)
              ask(false)
              fail('')
            }}
            {...plainOnly(fail)}
          />
          <span className={length > 2000 ? 'danger' : ''}>{length} / 2000</span>
        </div>
        <div className="category-pick">
          {categories.map((c) => (
            <Button
              type="button"
              key={c}
              disabled={busy}
              aria-pressed={c === category}
              onClick={() => {
                if (c !== category) requestId.current = null
                set(c)
              }}
            >
              # {c}
            </Button>
          ))}
        </div>
        <div className="inline hint">
          <Info size={16} />
          仅支持文字。分享图片可粘贴图床链接，站内不加载图片。
        </div>
        <ErrorText value={error || publishLimit.hint} />
        {confirm ? (
          <div className="confirm" role="alert">
            要放弃这段文字吗？
            <Button
              autoFocus
              type="button"
              onClick={() => {
                ask(false)
                editor.current?.focus({ preventScroll: true })
                editor.current?.scrollIntoView({ block: 'nearest' })
              }}
            >
              继续写
            </Button>
            <Button className="danger" type="button" onClick={close}>
              放弃
            </Button>
          </div>
        ) : (
          // Keep the retry target focused. publish() rejects repeated submits while busy.
          <Button
            className="button primary end"
            disabled={!length || length > 2000}
            aria-disabled={busy || !!publishLimit.seconds || undefined}
          >
            <PenLine size={17} />
            {busy ? '正在发布…' : publishLimit.seconds ? publishLimit.seconds + ' 秒后重试' : '匿名发布'}
          </Button>
        )}
      </Form>
    </Modal>
  )
}
// Pointer/keyboard input is observed before onSubmit/onClick. These actions
// either fetch the authoritative thread themselves or dismiss it.
function handlesThreadRefresh(event?: Event) {
  if (event instanceof KeyboardEvent) {
    if (event.key === 'Escape') return true
    if (event.key !== 'Enter' && event.key !== ' ') return false
  } else if (event?.type !== 'pointerdown') return false
  return (
    event.target instanceof Element &&
    !!event.target.closest(
      '.detail-dialog :is(.comment-form button, .modal-heading button, .confirm .danger, .error .text-action, .reply-pages button, .emoji-picker button, .emoji-chips button):enabled',
    )
  )
}

export function Detail(
  props: Actions &
    DraftEditor & {
      pages: Post[]
      create: () => void
      space: string
      avatar: number
      threadEvents: EventTarget
      streamHealthy: boolean
      close: () => void
      initialThread?: Thread
      deleted?: boolean
      toast: string
    },
) {
  const streamHealth = useRef(props.streamHealthy)
  streamHealth.current = props.streamHealthy
  const offline = useOffline()
  const wiki = useConfluence()
  const { post, community, close, update, initialThread } = props
  const notes = useOpenNotes()
  const [collapsed, collapse] = useState(false)
  const [review, setReview] = useState(false)
  const layout = {
    collapsed,
    toggle: () => collapse((value) => !value),
    review,
    toggleReview: () => setReview((open) => !open),
  }
  const textPress = useTextPress()
  const [comments, set] = useState<Reply[]>(initialThread?.comments ?? [])
  const [thread, setThread] = useState(initialThread)
  const [cursor, move] = useState(
    initialThread?.targetComment && initialThread.comments.at(-1)?.id !== initialThread.lastComment
      ? 'targetComment=' + initialThread.targetComment
      : '',
  )
  const [target, setTarget] = useState(initialThread?.targetComment)
  // Only a targetComment result can tell us a notification lost its reply.
  // A live refresh of the latest 40 may simply have moved past it.
  const targeted = cursor === 'targetComment=' + target ? comments : initialThread?.comments
  const removedTarget = !!target && !targeted?.some((comment) => comment.id === target)
  const scrollTo = useRef<number | 'first' | 'last' | null>(removedTarget ? null : (target ?? null))
  const conversation = useRef<HTMLDivElement>(null)
  const [text, write] = useState('')
  const [discard, confirmDiscard] = useState(false)
  const destination = useRef<number | 'new' | null>(null)
  const edits = useRef(0)
  const requestId = useRef<string | null>(null)
  const editor = useRef<HTMLTextAreaElement>(null)
  const length = [...text.trim()].length
  const [error, fail] = useState('')
  const [busy, working] = useState(!initialThread)
  useDraftProtection(length > 0, busy, props.onDraft)
  const [loadError, setLoadError] = useState<{ text: string; until: number; retrying?: boolean }>()
  const retrying = !!loadError?.retrying
  const retryButton = useRef<HTMLButtonElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const readWait = useRetrySeconds(loadError?.until ?? 0)
  const [refresh, reload] = useState(0)
  const [missing, setGone] = useState(false)
  const gone = missing || props.deleted
  const unavailableNote = useRef<HTMLParagraphElement>(null)
  useLayoutEffect(() => {
    if (props.deleted && !length) close()
    else if (gone && document.activeElement === document.body)
      unavailableNote.current?.focus({ preventScroll: true })
  }, [props.deleted, length, close, gone])
  const { reactions } = props
  const emojiControls = useEmojiReplies(reactions, props.notify)
  const changing = useRef(false)
  const [deleting, ask] = useState(0)
  const [deleteError, setDeleteError] = useState('')
  const url = communityPath(community.id) + '/posts/' + post.id
  function unavailable() {
    setGone(true)
    props.remove(post.id, true)
  }
  function page(next: string, edge: 'first' | 'last') {
    if (busy || retrying || offline || requestLimit(url).current) return
    setTarget(undefined)
    scrollTo.current = edge
    ask(0)
    working(true)
    move(next)
    reload((n) => n + 1)
  }
  useEffect(() => {
    const jump = scrollTo.current
    if (jump === null || busy || loadError || !comments.length) return
    const id = jump === 'last' ? comments.at(-1)?.id : jump === 'first' ? comments[0].id : jump
    const frame = requestAnimationFrame(() => {
      const list = conversation.current
      const row = list?.querySelector<HTMLElement>('[data-reply="' + id + '"]')
      if (!list || !row || jump !== scrollTo.current) return
      // Center short replies, but open a long one at its first line.
      const fromStart = jump === 'first' || row.offsetHeight > list.clientHeight
      row.scrollIntoView({ block: fromStart ? 'start' : 'center', behavior: 'instant' })
      scrollTo.current = null
    })
    return () => cancelAnimationFrame(frame)
  }, [comments, busy, loadError])
  useEffect(() => {
    if (gone) return
    let active = true
    let known = !refresh ? initialThread : undefined
    let verified = Date.now()
    let lastDetailRead = Date.now()
    let forceDetailRead = false
    const limit = requestLimit(url)
    if (limit.current && !known) {
      working(false)
      setLoadError({ text: '查看评论过于频繁，请稍后再试。', until: limit.current })
    }
    async function sync(initial = false) {
      if (changing.current) return
      // Only recovery blocks paging. A healthy background poll stays quiet.
      setLoadError((e) => e && { ...e, retrying: true })
      try {
        const params = new URLSearchParams(cursor)
        // Refresh avatars occasionally even if the list itself hasn't changed.
        if (known && Date.now() - verified < 180_000) {
          params.set('knownCount', String(known.post.commentCount))
          params.set('knownLast', String(known.lastComment))
          params.set('knownEmojiVersion', String(known.emojiVersion ?? 0))
        }
        const revision = reactions.current.revision
        const data = await readThread(url, params.size ? '?' + params : '')
        if (!active || changing.current) return
        const fresh = revision === reactions.current.revision
        lastDetailRead = Date.now()
        forceDetailRead = !fresh
        if (!data.unchanged) {
          known = fresh ? data : undefined
          verified = Date.now()
          setThread(data)
          // A reply reaction may have been confirmed after this snapshot.
          // Keep the newer chips and request a full page at the next normal tick.
          set((current) => {
            if (fresh) return data.comments
            const byId = new Map(current.map((row) => [row.id, row]))
            return data.comments.map((row) =>
              byId.has(row.id) ? { ...row, emojis: byId.get(row.id)?.emojis } : row,
            )
          })
        }
        // Unchanged replies can still carry fresh likes and saves. A local
        // reaction confirmed while this read was in flight takes precedence.
        update(
          fresh
            ? { ...data.post, emojis: data.post.emojis ?? [] }
            : { id: data.post.id, commentCount: data.post.commentCount },
        )
        // The retry control is about to disappear. Never take focus from a draft.
        if (document.activeElement === retryButton.current) heading.current?.focus({ preventScroll: true })
        setLoadError(undefined)
      } catch (err) {
        forceDetailRead = true
        if (active && !changing.current) {
          if (missingPost(err)) return unavailable()
          setLoadError({ text: message(err), until: limit.current })
        }
        return failedPoll(err)
      } finally {
        if (active && changing.current) setLoadError((e) => e && { ...e, retrying: false })
        if (initial && active && !changing.current) working(false)
      }
    }
    if (!refresh && initialThread)
      update({
        id: post.id,
        commentCount: initialThread.post.commentCount,
        emojis: initialThread.post.emojis ?? [],
      })
    const stop = poll(
      20_000,
      async (reason, event) => {
        if (reason === 'resume' && handlesThreadRefresh(event)) return
        return sync(reason === 'initial')
      },
      !!refresh || !initialThread,
      { retryAt: 0, limit },
      props.threadEvents,
      {
        skip: () => streamHealth.current && !forceDetailRead && Date.now() - lastDetailRead < 120_000,
      },
    )
    return () => {
      active = false
      stop()
    }
  }, [url, refresh, gone, cursor, reactions, props.threadEvents])
  const replyLimit = useSubmitLimit(url + '/comments')
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (
      !length ||
      length > 500 ||
      busy ||
      changing.current ||
      discard ||
      gone ||
      offline ||
      replyLimit.blocked()
    )
      return
    // The send button becomes disabled. Keep a keyboard user's place before
    // the request, without reclaiming focus on reply or reopening a touch keyboard.
    const button = (e.nativeEvent as SubmitEvent).submitter
    if (button?.matches(':focus-visible')) editor.current?.focus({ preventScroll: true })
    const revision = edits.current
    let refreshAfter = true
    changing.current = true
    working(true)
    try {
      requestId.current ??= submissionId()
      const { comment } = await api<{ comment: Reply }>(url + '/comments', {
        content: text.trim(),
        requestId: requestId.current,
      })
      // A refresh between attempts may already contain the committed reply.
      if (!comments.some((existing) => existing.id === comment.id)) {
        if (!cursor) set((rows) => [...rows, comment].slice(-40))
        update({ id: post.id, commentCount: post.commentCount + 1 })
      }
      // An older page can still be mounted when the submission resolves.
      // Scroll only once this exact reply has arrived in the latest slice.
      setTarget(undefined)
      scrollTo.current = comment.id
      if (cursor) move('')
      // An earlier submission may finish while the next reply is being written.
      if (revision === edits.current) {
        requestId.current = null
        write('')
        confirmDiscard(false)
      }
      fail('')
    } catch (err) {
      refreshAfter = !rateLimited(err) && !missingPost(err)
      if (missingPost(err)) unavailable()
      else fail(replyLimit.failure(err))
    } finally {
      changing.current = false
      if (refreshAfter) reload((n) => n + 1)
      working(false)
    }
  }
  async function remove(id: number) {
    if (busy) return
    setDeleteError('')
    let refreshAfter = true
    changing.current = true
    working(true)
    try {
      await api(url + '/comments/' + id, {}, 'DELETE')
      set((rows) => rows.filter((c) => c.id !== id))
      update({ id: post.id, commentCount: post.commentCount - 1 })
      ask(0)
    } catch (err) {
      refreshAfter = !rateLimited(err) && !missingPost(err)
      if (missingPost(err)) unavailable()
      else setDeleteError(message(err))
    } finally {
      changing.current = false
      if (refreshAfter) reload((n) => n + 1)
      working(false)
    }
  }
  function changeText(value: string) {
    edits.current++
    requestId.current = null
    confirmDiscard(false)
    write(value)
    fail('')
  }
  function replyTo(item: Reply) {
    const prefix = '@' + memberName(item.avatar, item.nickname) + ' '
    if (!text.startsWith(prefix)) changeText(prefix + text)
    editor.current?.focus()
    requestAnimationFrame(() => editor.current?.setSelectionRange(prefix.length, prefix.length))
  }
  function quotePost() {
    const sample = Array.from(post.content.trim().replace(/\s+/g, ' ')).slice(0, 64).join('')
    const quote = '「' + sample + (sample.length < post.content.length ? '…' : '') + '」\n'
    if (!text.startsWith(quote)) changeText(quote + text)
    editor.current?.focus()
    requestAnimationFrame(() => editor.current?.setSelectionRange(quote.length, quote.length))
  }
  function dismiss() {
    destination.current = null
    if (length) confirmDiscard(true)
    else close()
  }
  function switchPage(next?: Post) {
    if (next?.id === post.id || changing.current) return
    if (!length) return next ? props.open(next) : props.create()
    destination.current = next?.id ?? 'new'
    confirmDiscard(true)
  }
  function discardAndLeave() {
    if (destination.current === 'new') return props.create()
    const next = props.pages.find((p) => p.id === destination.current)
    if (next) props.open(next)
    else close()
  }
  if (gone)
    return (
      <Modal title="树洞详情" close={dismiss} kind="detail-dialog">
        <div className="stack conversation">
          <p role="status" ref={unavailableNote} tabIndex={-1}>
            这条树洞已不存在。
          </p>
          {length > 0 && (
            <>
              <p className="hint">评论无法再发送。关闭前可以复制下面的草稿。</p>
              <div className="editor">
                <TextArea
                  aria-label="评论草稿"
                  readOnly
                  ref={editor}
                  value={text}
                  rows={4}
                  onFocus={(e) => e.currentTarget.select()}
                />
              </div>
              <Button className="button primary" onClick={() => copyText(text, editor.current, props.notify)}>
                <Copy size={16} />
                复制草稿
              </Button>
              <div role="status">{props.toast && <Toast text={props.toast} />}</div>
            </>
          )}
          {length > 0 && discard ? (
            <div className="confirm" role="alert">
              要放弃草稿吗？
              <Button
                autoFocus
                onClick={() => {
                  confirmDiscard(false)
                  editor.current?.focus({ preventScroll: true })
                }}
              >
                保留
              </Button>
              <Button className="danger" onClick={close}>
                放弃
              </Button>
            </div>
          ) : (
            <Button className="button" onClick={dismiss}>
              返回列表
            </Button>
          )}
        </div>
      </Modal>
    )
  return (
    <Modal
      title="树洞详情"
      close={dismiss}
      kind={'detail-dialog thread-view' + (!wiki && collapsed ? ' cx-collapsed' : '')}
      sidebar={
        <ThreadSidebar
          {...layout}
          back={dismiss}
          avatar={props.avatar}
          community={community}
          pages={props.pages}
          space={props.space}
          post={post}
          open={switchPage}
          create={() => switchPage()}
          disabled={busy}
        />
      }
      heading={<ThreadTitle {...layout} notes={notes} space={props.space} post={post} back={dismiss} />}
    >
      <div role="status">{props.toast && <Toast text={props.toast} />}</div>
      {removedTarget && (
        <p className="hint" role="status">
          通知里的评论已被删除。
        </p>
      )}
      <div className="conversation" ref={conversation} aria-busy={(busy || retrying) && !offline}>
        <PostCard {...props} detail onMissing={unavailable} />
        <h3 id="thread-comments" ref={heading} tabIndex={-1}>
          {wiki ? '评论' : '对话'} · {post.commentCount}
        </h3>
        {thread && thread.firstComment && comments[0]?.id > thread.firstComment && (
          <div className="reply-pages">
            <Button
              className="text-action"
              disabled={busy || retrying || offline || readWait > 0}
              onClick={() => page('beforeComment=' + comments[0].id, 'last')}
            >
              查看更早的评论
            </Button>
          </div>
        )}
        {loadError && !offline && (
          <div className="error">
            {retrying ? (
              <span role="status">正在重新加载评论…</span>
            ) : (
              <span role="alert">{loadError.text}</span>
            )}{' '}
            <Button
              className="text-action"
              ref={retryButton}
              aria-disabled={busy || retrying || readWait > 0 || undefined}
              onClick={() => {
                if (!busy && !retrying && !requestLimit(url).current) reload((n) => n + 1)
              }}
            >
              {readWait ? readWait + ' 秒后重试' : '重试'}
            </Button>
          </div>
        )}
        {!comments.length && !busy && !loadError && !post.commentCount && (
          <p className="hint">还没有评论，来留下第一句回应吧。</p>
        )}
        {comments.map((c) => {
          const emoji = emojiControls(
            url + '/comments/' + c.id + '/emoji',
            c.emojis,
            (emojis) => set((rows) => rows.map((row) => (row.id === c.id ? { ...row, emojis } : row))),
            (error) => {
              if (missingPost(error)) return unavailable()
              if (error instanceof ApiError && error.status === 404) {
                set((rows) => rows.filter((row) => row.id !== c.id))
                reload((n) => n + 1)
              }
              props.notify(message(error))
            },
            busy,
          )
          return (
            <div
              className={'reply' + (target === c.id ? ' reply-target' : '')}
              data-mine={c.mine}
              data-reply={c.id}
              key={c.id}
            >
              <div className="post-head">
                <Writer item={c} alias />
              </div>
              <div className="content" {...textPress}>
                <PlainText text={c.content} />
              </div>
              <div className="reply-tools">
                <Button
                  className={wiki ? 'reply-to' : 'icon-button'}
                  aria-label="回复"
                  data-hint="回复"
                  onClick={() => replyTo(c)}
                >
                  {wiki ? '回复' : <ReplyIcon size={15} />}
                </Button>
                <Button
                  className="icon-button"
                  aria-label="复制评论"
                  onClick={(e) => copyText(c.content, e.currentTarget, props.notify)}
                >
                  <Copy size={15} />
                </Button>
                <EmojiPicker {...emoji} />
                {c.mine && (
                  <Button
                    className="icon-button"
                    aria-label="删除评论"
                    disabled={busy}
                    onClick={() => {
                      setDeleteError('')
                      ask(c.id)
                    }}
                  >
                    <Trash2 size={15} />
                  </Button>
                )}
              </div>
              <EmojiChips {...emoji} />
              {deleting === c.id && (
                <div className="confirm">
                  <ErrorText value={deleteError} />
                  删除这条评论？
                  <Button disabled={busy} onClick={() => ask(0)}>
                    取消
                  </Button>
                  <Button className="danger" disabled={busy} onClick={() => remove(c.id)}>
                    确认删除
                  </Button>
                </div>
              )}
            </div>
          )
        })}
        {thread && ((comments.at(-1)?.id ?? 0) < thread.lastComment || (!comments.length && cursor)) && (
          <div className="reply-pages">
            {comments.length > 0 && (
              <Button
                className="text-action"
                disabled={busy || retrying || offline || readWait > 0}
                onClick={() => page('afterComment=' + comments.at(-1)!.id, 'first')}
              >
                查看后续评论
              </Button>
            )}
            <Button
              className="text-action"
              disabled={busy || retrying || offline || readWait > 0}
              onClick={() => page('', 'last')}
            >
              跳到最新
            </Button>
          </div>
        )}
      </div>
      {offline ? (
        <p className="hint" role="status">
          网络已断开，可以继续写草稿。联网后再发送。
        </p>
      ) : (
        <ErrorText value={error || replyLimit.hint} />
      )}
      {discard && (
        <div className="confirm" role="alert">
          要放弃这条评论吗？
          <Button
            autoFocus
            onClick={() => {
              confirmDiscard(false)
              editor.current?.focus()
            }}
          >
            继续写
          </Button>
          <Button className="danger" onClick={discardAndLeave}>
            放弃
          </Button>
        </div>
      )}
      {length >= 400 && (
        <span className={length > 500 ? 'reply-length danger' : 'reply-length hint'} role="status">
          {length > 500 ? '请再删减 ' + (length - 500) + ' 个字' : length + ' / 500'}
        </span>
      )}
      <Form className="comment-form" onSubmit={submit}>
        {wiki && <Initials index={props.avatar} name={community.nickname} />}
        <TextArea
          ref={editor}
          placeholder={wiki ? '添加评论…' : '继续对话…'}
          onKeyDown={(e) => {
            if (
              e.key === 'Enter' &&
              (e.metaKey || e.ctrlKey) &&
              !e.nativeEvent.isComposing &&
              e.keyCode !== 229
            ) {
              e.preventDefault()
              e.currentTarget.form?.requestSubmit()
            }
          }}
          value={text}
          rows={2}
          aria-label="评论"
          {...plainOnly(fail)}
          onChange={(e) => changeText(e.target.value)}
        />
        {!wiki && <CodexTools quote={quotePost} length={length} />}
        <Button
          className="button primary"
          aria-label={replyLimit.seconds ? undefined : '发送'}
          aria-keyshortcuts="Control+Enter Meta+Enter"
          disabled={busy || offline || !length || length > 500 || discard || !!replyLimit.seconds}
        >
          {replyLimit.seconds ? replyLimit.seconds + ' 秒后重试' : wiki ? '发送' : <ArrowUp size={19} />}
        </Button>
      </Form>
      {!wiki && <CodexStatus space={props.space} length={length} />}
    </Modal>
  )
}
