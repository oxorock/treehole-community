import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowUp,
  Check,
  ChevronDown,
  FileText,
  FolderClosed,
  Keyboard,
  Monitor,
  PanelLeft,
  PanelLeftClose,
  PanelLeftOpen,
  SquareTerminal,
  Trash2,
} from 'lucide-react'
import { Button, TextArea } from './controls'
import { Modal } from './ui'
import { InstallButton } from './Install'
import { ThemeMenu } from './Theme'
import { ThemeMark, useConfluence } from './Appearance'

const narrow = matchMedia('(max-width: 840px)')
function subscribe(callback: () => void) {
  narrow.addEventListener('change', callback)
  return () => narrow.removeEventListener('change', callback)
}
const compact = () => narrow.matches

// The small terminal companion is drawn on a 26 x 22 pixel grid.
export function Sprout() {
  return (
    <svg className="sprout" viewBox="0 0 52 44" aria-hidden="true" shapeRendering="crispEdges">
      <path fill="#dfe8fc" d="M8 40h36v2H8z" />
      <path fill="#2962db" d="M24 13V6h-6V2h6v2h2v3h2V3h4V1h6v4h-4v2h-4v2h-2v4z" />
      <path fill="#427bf6" d="M12 12h28v2h4v4h2v6h4v10h-4v2h-4v4h-8v-4H18v4h-8v-4H6v-2H2V24h4v-6h2v-4h4z" />
      <path fill="#8ab3ff" d="M12 12h28v2H12zm-4 2h4v2H8zm-2 4h2v6H6zm-4 6h4v2H2z" />
      <path fill="#2356c9" d="M44 24h2v10h-2zM8 32h2v2h32v2H10zm2 6h8v2h-8zm24 0h8v2h-8z" />
      <path fill="#eff6ff" d="M14 18h24v2h2v10h-2v2H14v-2h-2V20h2z" />
      <path className="blinker" fill="#183779" d="M18 22h4v6h-4zm12 0h4v6h-4z" />
    </svg>
  )
}

export function Folder({ name, children }: { name: string; children: ReactNode }) {
  const [open, toggle] = useState(true)
  return (
    <section className="rail-group">
      <Button className="folder" aria-expanded={open} onClick={() => toggle(!open)}>
        <FolderClosed size={17} />
        <span className="truncate">{name}</span>
        <ChevronDown size={14} />
      </Button>
      {open && <div className="rail-files">{children}</div>}
    </section>
  )
}

function Scratch({ close }: { close: () => void }) {
  const wiki = useConfluence()
  const [notes, setNotes] = useState<string[]>([])
  const [draft, edit] = useState('')
  const field = useRef<HTMLTextAreaElement>(null)
  function add() {
    if (!draft.trim()) return
    setNotes((prev) => [...prev, draft])
    edit('')
    field.current?.focus()
  }
  const [{ focus, y }] = useState(() => ({ focus: document.activeElement, y: window.scrollY }))
  useLayoutEffect(() => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {})
    field.current?.focus({ preventScroll: true })
    return () => {
      requestAnimationFrame(() => {
        if (document.querySelector('.scratch')) return
        if (focus instanceof HTMLElement && focus.isConnected) {
          window.scrollTo({ top: y, behavior: 'instant' })
          focus.focus({ preventScroll: true })
        }
      })
    }
  }, [focus, y])
  return createPortal(
    <div className="scratch">
      <div className="desk-bar">
        <FileText size={17} /> <strong>本地便签</strong>
        <Button className="tool exit-note" aria-label="返回工作区" data-hint="返回工作区 · F8" onClick={close}>
          <SquareTerminal size={18} />
          <kbd>F8</kbd>
        </Button>
      </div>
      <div className="scratch-body">
        <section className="start-center">
          <h1>{wiki ? '工作笔记' : '今天想做点什么？'}</h1>
          <div className="scratch-project">
            <FolderClosed size={16} /> workspace
          </div>
          {notes.map((note, i) => (
            <div key={i} className="scratch-line">
              <Check size={16} />
              <span>{note}</span>
              <Button
                className="tool"
                aria-label="删除便签"
                onClick={() => setNotes(notes.filter((_, index) => index !== i))}
              >
                <Trash2 size={16} />
              </Button>
            </div>
          ))}
          <div className="prompt">
            <TextArea
              ref={field}
              rows={3}
              placeholder="记录待办事项或工作笔记"
              aria-label="本地便签"
              value={draft}
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => edit(e.currentTarget.value)}
            />
            <div className="prompt-tools">
              <Monitor size={16} /> 仅本地 · 返回后清空
              <Button
                className="button primary send"
                disabled={!draft.trim()}
                aria-label="添加便签"
                onClick={add}
              >
                <ArrowUp size={19} />
              </Button>
            </div>
          </div>
        </section>
      </div>
    </div>,
    document.body,
  )
}

const OpenScratch = createContext<() => void>(() => {})
export function useOpenNotes() {
  return useContext(OpenScratch)
}
// Keep the local sheet in place across session renewals, game reconnects and sign-out.
export function ScratchLayer({ children }: { children: ReactNode }) {
  const [notes, showNotes] = useState(false)
  useEffect(() => {
    function key(e: KeyboardEvent) {
      // Block shortcuts from the underlying game, editor or dialog while writing locally.
      if (notes) {
        e.stopImmediatePropagation()
        if (
          e.type === 'keydown' &&
          e.key === 'Enter' &&
          (e.metaKey || e.ctrlKey) &&
          !e.isComposing &&
          e.target instanceof HTMLTextAreaElement
        ) {
          e.preventDefault()
          document.querySelector<HTMLButtonElement>('.scratch .send')?.click()
        }
      }
      if (e.type === 'keydown' && e.key === 'F8' && !e.repeat && !e.altKey && !e.ctrlKey && !e.metaKey) {
        e.preventDefault()
        e.stopImmediatePropagation()
        showNotes((previous) => !previous)
      }
    }
    window.addEventListener('keydown', key, true)
    window.addEventListener('keyup', key, true)
    return () => {
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('keyup', key, true)
    }
  }, [notes])

  return (
    <OpenScratch.Provider value={() => showNotes(true)}>
      {children}
      {notes && <Scratch close={() => showNotes(false)} />}
    </OpenScratch.Provider>
  )
}
type Props = {
  rail: ReactNode
  nav?: ReactNode
  heading: ReactNode
  tools?: ReactNode
  finder?: ReactNode
  children: ReactNode
  searching?: boolean
  entry?: boolean
  extra?: ReactNode
}

export function Workspace({ rail, nav, heading, tools, finder, children, searching, entry, extra }: Props) {
  const wiki = useConfluence()
  const mobile = useSyncExternalStore(subscribe, compact)
  const [folded, fold] = useState(false)
  const [drawer, setDrawer] = useState(false)
  const showNotes = useContext(OpenScratch)
  const [help, setHelp] = useState(false)
  const visible = !mobile && !folded
  const toggle = () => (mobile ? setDrawer(!drawer) : fold(!folded))
  const panelName = visible ? '收起侧栏' : '展开侧栏'
  useEffect(() => setDrawer(false), [mobile])
  const sideToggle = (
    <Button
      className="tool panel-toggle"
      aria-label={panelName}
      data-hint={panelName}
      aria-expanded={visible || drawer}
      onClick={toggle}
    >
      {wiki ? visible ? <PanelLeftClose size={17} /> : <PanelLeftOpen size={17} /> : <PanelLeft size={16} />}
    </Button>
  )
  const side = (
    <div
      className="rail-content"
      onClick={(e) => {
        if (
          mobile &&
          (e.target as Element).closest('button:not(.folder):not(.install-button):not(.wiki-section-toggle)')
        )
          setDrawer(false)
      }}
    >
      <div className="rail-scroll">
        {visible && nav}
        {rail}
      </div>
      <div className="rail-bottom">
        <Button className="rail-link" onClick={() => setHelp(true)}>
          <Keyboard size={17} />
          快捷键
        </Button>
        {extra}
        {mobile && !entry && <InstallButton className="rail-link" />}
      </div>
    </div>
  )
  return (
    <div className={'workspace' + (visible ? ' expanded' : '') + (entry ? ' welcome' : '')}>
      {visible && (
        <aside className="rail">
          {!wiki && (
            <div className="desk-bar rail-head">
              <span className="cx-lights" aria-hidden="true">
                <i />
                <i />
                <i />
              </span>
              {sideToggle}
              <ThemeMenu product />
            </div>
          )}
          {side}
        </aside>
      )}
      <header className="topbar">
        <div className={'desk-bar top-inner ' + (searching ? 'searching' : '')}>
          {(!visible || wiki) && sideToggle}
          {wiki && !entry && <div className="wiki-switch">{heading}</div>}
          {(wiki || !visible) && (
            <div className={wiki ? 'wiki-brand' : 'compact-brand'}>
              <ThemeMark wiki={wiki} size={wiki ? 24 : 20} />
              {wiki && <span>Confluence</span>}
            </div>
          )}
          {(!wiki || entry) && heading}
          {wiki && finder}
          <div className="right-tools">
            <InstallButton className="tool install-tool" />
            <Button
              className="tool terminal-toggle"
              aria-label="本地便签"
              aria-keyshortcuts="F8"
              data-hint="本地便签 · F8"
              onClick={showNotes}
            >
              <SquareTerminal size={18} />
            </Button>
            <ThemeMenu />
            {!wiki && finder}
            {tools}
          </div>
        </div>
        {!visible && nav}
      </header>
      {children}
      {drawer && mobile && (
        <Modal title="树洞" close={() => setDrawer(false)} kind="rail-dialog">
          {side}
        </Modal>
      )}
      {help && (
        <Modal title="快捷键" close={() => setHelp(false)} kind="shortcuts-dialog">
          <div className="shortcut-list">
            <div>
              切换本地便签<kbd>F8</kbd>
            </div>
            {!entry && (
              <div>
                搜索当前社区<kbd>/ 或 Ctrl / ⌘ + K</kbd>
              </div>
            )}
            <div>
              关闭弹窗或菜单<kbd>Esc</kbd>
            </div>
            <div>
              添加本地便签<kbd>Ctrl / ⌘ + Enter</kbd>
            </div>
          </div>
          <p className="hint">便签只在当前窗口暂存，返回后清空。切换时联机游戏仍会继续。</p>
        </Modal>
      )}
    </div>
  )
}
