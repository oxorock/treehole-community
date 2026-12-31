import { useState } from 'react'
import {
  Search,
  SquarePen,
  ArrowLeft,
  MessageCircle,
  Pin,
  PanelLeft,
  ListFilter,
  Check,
  SquareTerminal,
  ChevronDown,
  ChevronRight,
  ArrowRight,
  FolderGit2,
  BookOpen,
  Clock3,
  Settings2,
  PanelRight,
  Ellipsis,
} from 'lucide-react'
import { Button, TextField, Label } from './controls'
import { ThemeMark, useConfluence } from './Appearance'
import { type Community, type Post, relative } from './model'
import { WikiReader } from './WikiPage'
import { Menu } from './ui'
import { ThemeMenu } from './Theme'
import { CodexReview, reviewAdded, reviewRemoved } from './CodexReview'

type Page = { post: Post; space: string }

function excerpt(post: Post) {
  const chars = Array.from(post.content.trim().split('\n')[0])
  return chars.slice(0, 30).join('') + (chars.length > 30 ? '…' : '')
}

type Layout = Page & {
  collapsed: boolean
  toggle: () => void
  back: () => void
  review: boolean
  toggleReview: () => void
}
export function ThreadTitle({
  post,
  space,
  back,
  notes,
  collapsed,
  toggle,
  review,
  toggleReview,
}: Layout & { notes: () => void }) {
  const wiki = useConfluence()
  return (
    <>
      <Button className="tool back-to-list" aria-label="返回列表" onClick={back}>
        <ArrowLeft size={17} />
        <span>返回</span>
      </Button>
      <span className="mobile-mark">
        <ThemeMark wiki={wiki} size={20} />
      </span>
      {wiki ? (
        <div className="thread-title">
          <MessageCircle size={17} />
          <h2 className="truncate">
            页面评论<span className="wiki-current-thread"> · {excerpt(post)}</span>
          </h2>
        </div>
      ) : (
        <>
          {collapsed && (
            <Button aria-label="展开会话侧栏" className="tool nav-expand" onClick={toggle}>
              <PanelLeft size={16} />
            </Button>
          )}
          <div className="thread-title">
            <h2 className="truncate" aria-live="polite">
              {excerpt(post)}
            </h2>
            <span className="truncate">{space}</span>
          </div>
          <Menu name="会话选项" className="cx-thread-menu" align="right" label={<Ellipsis size={16} />}>
            <Button onClick={back}>
              <BookOpen size={15} />
              返回列表
            </Button>
            <Button
              onClick={() => document.querySelector('.thread-view .full')?.scrollIntoView({ block: 'start' })}
            >
              <ArrowLeft size={15} />
              回到原文
            </Button>
            <Button
              onClick={() =>
                document
                  .querySelector('.thread-view .conversation > :last-child')
                  ?.scrollIntoView({ block: 'end' })
              }
            >
              <MessageCircle size={15} />
              本页最后一条
            </Button>
          </Menu>
          <div className="chat-tools">
            <Button onClick={back} aria-label="所有会话" className="chat-action">
              <BookOpen size={14} />
              会话列表
            </Button>
            <Button
              onClick={() =>
                document.querySelector<HTMLTextAreaElement>('.thread-view .comment-form textarea')?.focus()
              }
              className="chat-action"
            >
              <MessageCircle size={14} />
              回复
            </Button>
            <Button className="tool" aria-label="本地便签" onClick={notes}>
              <SquareTerminal size={15} />
            </Button>
            <Button
              className="cx-diff-toggle"
              onClick={toggleReview}
              aria-label={review ? '收起代码审阅' : '打开代码审阅'}
              aria-pressed={review}
              data-hint="本地示例 · 代码审阅"
            >
              <span>+{reviewAdded}</span>
              <span>−{reviewRemoved}</span>
              <PanelRight size={15} />
            </Button>
          </div>
        </>
      )}
      <div className="thread-header-theme">
        <ThemeMenu />
      </div>
    </>
  )
}
type Navigation = Layout & {
  pages: Post[]
  create: () => void
  open: (p: Post) => void
  disabled: boolean
  avatar: number
  community: Community
}
function shortTime(time: number) {
  const minutes = Math.floor((Date.now() - time) / 60000)
  return minutes < 1
    ? '刚刚'
    : minutes < 60
      ? minutes + 'm'
      : minutes < 1440
        ? Math.floor(minutes / 60) + 'h'
        : Math.floor(minutes / 1440) + 'd'
}
export function ThreadSidebar({
  pages,
  post,
  space,
  create,
  open,
  disabled,
  avatar,
  community,
  back,
  collapsed,
  toggle,
  review,
  toggleReview,
}: Navigation) {
  const wiki = useConfluence()
  const [query, setQuery] = useState('')
  const [project, expand] = useState(true)
  const [mode, setMode] = useState<'all' | 'mine' | 'saved'>('all')
  function list(search: string) {
    const needle = search.trim().toLowerCase()
    const matching = pages.filter(
      (p) =>
        (wiki || mode === 'all' || (mode === 'mine' ? p.mine : p.saved)) &&
        (!needle || p.content.toLowerCase().includes(needle)),
    )
    const visible = matching.slice(0, 40)
    if (!needle && (wiki || mode === 'all') && !visible.some((p) => p.id === post.id)) visible.unshift(post)
    return (
      <>
        {!visible.length && <p className="hint">已加载的内容中没有匹配项</p>}
        {visible.map((p) => (
          <Button
            key={p.id}
            className={'rail-link thread-link' + (p.id === post.id ? ' active' : '')}
            aria-current={p.id === post.id ? 'page' : undefined}
            disabled={disabled && p.id !== post.id}
            aria-label={(wiki ? '打开页面 ' : '切换会话 ') + excerpt(p)}
            onClick={() => open(p)}
          >
            {wiki ? <MessageCircle size={15} /> : p.saved ? <Pin size={13} /> : null}
            <span className="truncate">{excerpt(p)}</span>
            <time>{wiki ? relative(p.createdAt) : shortTime(p.createdAt)}</time>
          </Button>
        ))}
      </>
    )
  }
  if (wiki)
    return (
      <WikiReader
        space={space}
        post={post}
        avatar={avatar}
        community={community}
        create={create}
        disabled={disabled}
        back={back}
      >
        {list}
      </WikiReader>
    )
  const preview = review && (
    <div className="cx-review-pane">
      <CodexReview close={toggleReview} />
    </div>
  )
  if (collapsed) return preview
  const idx = pages.findIndex((p) => p.id === post.id)
  const older = idx >= 0 ? pages[idx + 1] : undefined
  return (
    <>
      {preview}
      <aside className="thread-nav">
        <div className="cx-window">
          <span className="cx-lights" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          <Button className="tool" aria-label="收起会话侧栏" onClick={toggle}>
            <PanelLeft size={15} />
          </Button>
          <Button className="tool" aria-label="回到列表" onClick={back}>
            <ArrowLeft size={16} />
          </Button>
          <Button
            className="tool"
            aria-label="下一条会话"
            disabled={!older || disabled}
            onClick={() => older && open(older)}
          >
            <ArrowRight size={16} />
          </Button>
          <ThemeMenu product />
        </div>
        <div className="thread-actions">
          <Button className="rail-link" disabled={disabled} onClick={create}>
            <SquarePen size={15} />
            新对话
          </Button>
          <Label className="page-search">
            <Search size={15} />
            <TextField
              aria-label="在已加载内容中搜索"
              placeholder="搜索"
              value={query}
              autoComplete="off"
              maxLength={100}
              onChange={(e) => setQuery(e.target.value)}
            />
          </Label>
          <Button className="rail-link" onClick={back}>
            <Clock3 size={15} />
            最近会话
          </Button>
          <Button
            className={'rail-link' + (mode === 'saved' ? ' active' : '')}
            aria-pressed={mode === 'saved'}
            onClick={() => setMode(mode === 'saved' ? 'all' : 'saved')}
          >
            <Pin size={15} />
            已收藏
          </Button>
        </div>
        <div className="rail-caption">
          项目
          <Menu name="筛选会话" align="right" label={<ListFilter size={15} />}>
            {(['all', 'mine', 'saved'] as const).map((id, i) => (
              <Button key={id} onClick={() => setMode(id)}>
                {['所有会话', '我发起的', '已收藏'][i]}
                {id === mode && <Check size={14} />}
              </Button>
            ))}
          </Menu>
          <Button aria-label="发起会话" className="tool" disabled={disabled} onClick={create}>
            <SquarePen size={14} />
          </Button>
        </div>
        <Button className="thread-space" onClick={() => expand(!project)} aria-expanded={project}>
          <FolderGit2 size={15} />
          <bdi className="truncate">{space}</bdi>
          {project ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        </Button>
        <div className="rail-scroll">
          {(project || query) && (
            <>
              <div className="rail-caption">
                {query ? '搜索结果' : mode === 'saved' ? '已收藏' : mode === 'mine' ? '我的对话' : '对话'}
              </div>
              {list(query)}
            </>
          )}
        </div>
        <Button
          className="cx-settings"
          onClick={() =>
            document.querySelector<HTMLButtonElement>('.thread-header-theme .menu-toggle')?.click()
          }
        >
          <Settings2 size={16} />
          外观设置
        </Button>
      </aside>
    </>
  )
}
