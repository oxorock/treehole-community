import { Button, Link } from './controls'
import {
  Fragment,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { X, Check, ChevronDown, ShieldCheck } from 'lucide-react'
import { useConfluence, Initials } from './Appearance'
import { AvatarArt, avatarNames } from './art/avatars'
import { relative, type Reply, type Post, type Category } from './model'
import './overlay.css'
import './moderation.css'
import './nickname-display.css'

type Layer = { panel: HTMLDivElement; origin: HTMLElement | null; dismiss: () => void }
const layers: Layer[] = []

// Keep one same-document history entry while reading or composing. Only an
// opaque marker reaches browser history, never a title, id, community or draft.
// Switching between threads reuses this entry. A room link owns its own hash.
export function useEditorBack(active: boolean) {
  const wasOpen = useRef(false)
  const frame = useRef(0)
  const arm = useEffectEvent(() => {
    if (!active || location.hash || history.state?.treeholeEditor) return
    try {
      history.pushState({ treeholeEditor: true }, '')
    } catch {
      // Embedded browsers may disable history. The explicit Back button still works.
    }
  })
  useLayoutEffect(() => {
    // Only a transition within the signed-in app may consume this entry.
    // Unmounting on logout or account expiry must never navigate the browser.
    if (active) arm()
    else if (wasOpen.current && !location.hash && history.state?.treeholeEditor) history.back()
    wasOpen.current = active
    return () => cancelAnimationFrame(frame.current)
  }, [active])
  return useEffectEvent(() => {
    if (!active || location.hash || history.state?.treeholeEditor) return
    const note = document.querySelector<HTMLButtonElement>('.scratch .exit-note')
    if (note) note.click()
    else layers.at(-1)?.dismiss()
    // Only re-arm if a picker or a draft confirmation kept the editor open.
    frame.current = requestAnimationFrame(arm)
  })
}

function focusOrigin() {
  const el = document.activeElement
  // The invitation field and submit button are both disabled during verification.
  if (el === document.body && !layers.length) return document.querySelector<HTMLElement>('.entry-code input')
  if (!(el instanceof HTMLElement) || el === document.body) return null
  // Menu items disappear as soon as they open a panel.
  return el.closest('.menu')?.querySelector<HTMLElement>('.menu-toggle') ?? el
}

function restoreFocus(trigger?: HTMLElement | null) {
  trigger?.focus({ preventScroll: true })
  // Pinch zoom can pan the visual viewport away from the header even while
  // the page itself is locked. Keep ordinary feed return positions untouched.
  if ((window.visualViewport?.scale ?? 1) > 1 && trigger?.closest('.topbar'))
    trigger.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}

function cycleFocus(panel: HTMLElement, event: KeyboardEvent) {
  const stops = [
    ...panel.querySelectorAll<HTMLElement>(
      'button, a[href], input, textarea, [tabindex], [contenteditable="true"]',
    ),
  ].filter(
    (el) =>
      el.tabIndex >= 0 &&
      !el.matches(':disabled') &&
      !el.closest('[inert]') &&
      el.getClientRects().length &&
      getComputedStyle(el).visibility === 'visible',
  )
  const active = document.activeElement
  const edge = event.shiftKey ? stops[0] : stops.at(-1)
  if (active instanceof HTMLElement && active !== edge && stops.includes(active)) return
  event.preventDefault()
  const next = (event.shiftKey ? stops.at(-1) : stops[0]) ?? panel
  next.focus()
}

export function Modal({
  children,
  title,
  close,
  kind = '',
  heading,
  sidebar,
}: {
  heading?: ReactNode
  sidebar?: ReactNode
  children: ReactNode
  title: string
  close: () => void
  kind?: string
}) {
  const ref = useRef<HTMLDivElement>(null)
  // Capture before React moves focus to an autoFocus field at commit time.
  const [origin] = useState(focusOrigin)
  const dismiss = useEffectEvent(close)
  const pressedOutside = useRef(false)
  useLayoutEffect(() => {
    const panel = ref.current!
    const overlay = panel.parentElement!
    const root = document.getElementById('root')
    const previous = layers.at(-1)
    if (previous) previous.panel.inert = true
    else {
      document.documentElement.classList.add('locked')
      if (root) root.inert = true
    }
    const layer = { panel, origin, dismiss }
    layers.push(layer)
    // A phone keyboard may shrink only the visual viewport. Keep the form
    // scrollable above it, without cancelling the user's pinch zoom.
    const viewport = window.visualViewport
    function fit(event?: Event) {
      const normal = viewport?.scale === 1
      overlay.style.setProperty('--overlay-height', normal ? viewport.height + 'px' : '100dvh')
      overlay.style.top = normal ? viewport.offsetTop + 'px' : '0'
      const height = normal ? viewport.height : window.innerHeight
      panel.toggleAttribute('data-compact', height <= 370)
      const field = document.activeElement
      if (normal && event?.type !== 'scroll' && field?.matches('input, textarea') && panel.contains(field))
        field.scrollIntoView({ block: 'nearest' })
    }
    if (!panel.contains(document.activeElement)) {
      const field = panel.querySelector<HTMLElement>(
        '[autofocus], .account-dialog input:enabled, .write-dialog textarea',
      )
      const start = field ?? panel
      start.focus({ preventScroll: true })
    }
    fit()
    viewport?.addEventListener('resize', fit)
    viewport?.addEventListener('scroll', fit)
    previous?.panel.setAttribute('aria-hidden', 'true')
    function key(event: KeyboardEvent) {
      if (layers.at(-1) !== layer || event.isComposing || event.keyCode === 229 || event.defaultPrevented)
        return
      if (event.key === 'Tab') cycleFocus(panel, event)
      if (
        event.key !== 'Escape' ||
        event.repeat ||
        panel.querySelector(
          '[aria-expanded="true"]:not(.thread-space, .folder, .wiki-section-toggle, .cx-review-filehead)',
        )
      )
        return
      event.preventDefault()
      event.stopPropagation()
      dismiss()
    }
    document.addEventListener('keydown', key, true)
    return () => {
      document.removeEventListener('keydown', key, true)
      viewport?.removeEventListener('resize', fit)
      viewport?.removeEventListener('scroll', fit)
      const index = layers.indexOf(layer)
      layers.splice(index, 1)
      const above = layers[index]
      if (above) {
        if (panel.contains(above.origin)) above.origin = layer.origin
        return
      }
      const top = layers.at(-1)
      if (top) {
        top.panel.inert = false
        top.panel.removeAttribute('aria-hidden')
      } else {
        if (root) root.inert = false
        document.documentElement.classList.remove('locked')
      }
      const trigger = layer.origin
      if (trigger?.isConnected && !trigger.matches(':disabled')) restoreFocus(trigger)
      else top?.panel.focus({ preventScroll: true })
    }
  }, [origin])
  return createPortal(
    <div
      className="modal-overlay"
      onPointerDown={(e) => {
        pressedOutside.current = e.target === e.currentTarget && e.button === 0
        if (pressedOutside.current) e.preventDefault()
      }}
      onClick={(e) => {
        if (pressedOutside.current && e.target === e.currentTarget && kind !== 'game-dialog') close()
        pressedOutside.current = false
      }}
    >
      <div
        ref={ref}
        className={'modal ' + kind}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        data-open=""
        onKeyDown={(e) => {
          // Space activates a focused button. Game shortcuts belong to the
          // play surface, except controls that explicitly support holding.
          if (
            kind === 'game-dialog' &&
            e.code === 'Space' &&
            e.target instanceof HTMLButtonElement &&
            !e.target.hasAttribute('data-hold-space')
          )
            e.stopPropagation()
        }}
        tabIndex={-1}
      >
        {sidebar}
        <section className="modal-box">
          <div className="modal-heading">
            {heading ?? <h2>{title}</h2>}
            <Button
              className="icon-button"
              onClick={close}
              aria-label="关闭"
              onKeyDown={kind === 'game-dialog' ? (e) => e.stopPropagation() : undefined}
            >
              <X size={21} />
            </Button>
          </div>
          {children}
        </section>
      </div>
    </div>,
    document.body,
  )
}
function menuItems(container: HTMLElement) {
  return [
    ...container.querySelectorAll<HTMLButtonElement>(
      '.popover > button:enabled:not([hidden]):not([aria-disabled="true"])',
    ),
  ]
}

export function Menu({
  label,
  name,
  description,
  children,
  align = 'left',
  arrow = false,
  className = '',
}: {
  label: ReactNode
  name: string
  description?: string
  children: ReactNode
  align?: 'left' | 'right'
  arrow?: boolean
  className?: string
}) {
  // Enter and Space disclose the buttons in normal Tab order. Only an arrow
  // shortcut moves focus into the group as soon as it opens.
  const [start, set] = useState<false | 'trigger' | 'first' | 'last'>(false)
  const open = !!start
  const id = useId()
  const ref = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (start === 'first' || start === 'last')
      menuItems(ref.current!)
        .at(start === 'first' ? 0 : -1)
        ?.focus()
  }, [start])
  useEffect(() => {
    if (!open) return
    const outside = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) set(false)
    }
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229 || e.defaultPrevented || e.repeat) return
      e.preventDefault()
      set(false)
      restoreFocus(trigger.current)
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
      document.removeEventListener('focusin', outside)
    }
  }, [open])
  return (
    <div
      ref={ref}
      className={'menu ' + className}
      onKeyDown={(e) => {
        const { key, nativeEvent } = e
        if (
          e.defaultPrevented ||
          e.altKey ||
          e.ctrlKey ||
          e.metaKey ||
          e.shiftKey ||
          nativeEvent.isComposing ||
          nativeEvent.keyCode === 229
        )
          return
        if (!open && key !== 'ArrowDown' && key !== 'ArrowUp') return
        if (!['ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(key)) return
        e.preventDefault()
        if (!open) {
          set(key === 'ArrowDown' ? 'first' : 'last')
          return
        }
        const items = menuItems(e.currentTarget)
        if (!items.length) return
        const index = items.indexOf(e.target as HTMLButtonElement)
        const forward = key === 'ArrowDown' || key === 'ArrowRight'
        if (key === 'Home' || key === 'End' || index === -1) {
          items.at(key === 'Home' || forward ? 0 : -1)?.focus()
        } else {
          items[(index + (forward ? 1 : -1) + items.length) % items.length].focus()
        }
      }}
    >
      <Button
        id={id}
        ref={trigger}
        className="menu-toggle"
        aria-label={name}
        aria-description={description}
        aria-expanded={open}
        aria-controls={open ? id + '-choices' : undefined}
        onClick={() => set(open ? false : 'trigger')}
      >
        {label}
        {arrow && <ChevronDown size={15} strokeWidth={2.3} />}
      </Button>
      {open && (
        <div
          id={id + '-choices'}
          className={'popover ' + align}
          role="group"
          aria-labelledby={id}
          aria-description="方向键移动，Home 和 End 跳到首尾，Esc 收起"
          onClick={(e) => {
            // Unmounting the focused option otherwise strands focus on body.
            if (e.currentTarget.contains(document.activeElement)) restoreFocus(trigger.current)
            set(false)
          }}
        >
          {children}
        </div>
      )}
    </div>
  )
}
export function AvatarChooser({ value, onChange }: { value: number; onChange: (id: number) => void }) {
  return (
    <div
      className="avatar-choices"
      role="group"
      aria-label="选择头像"
      aria-description="可用方向键选择预设头像"
      onKeyDown={(e) => {
        if (e.altKey || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing) return
        if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return
        const choices = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled')]
        const index = choices.indexOf(e.target as HTMLButtonElement)
        if (index < 0) return
        const columns = choices.filter((el) => el.offsetTop === choices[0].offsetTop).length
        const next = {
          ArrowLeft: index - 1,
          ArrowRight: index + 1,
          ArrowUp: index - columns,
          ArrowDown: index + columns,
          Home: 0,
          End: choices.length - 1,
        }[e.key]!
        e.preventDefault()
        const target = (next + choices.length) % choices.length
        choices[target].focus()
        onChange(target)
      }}
    >
      {avatarNames.map((name, i) => (
        <Button
          type="button"
          key={i}
          aria-label={name}
          aria-pressed={value === i}
          tabIndex={value === i ? 0 : -1}
          onClick={() => onChange(i)}
        >
          <AvatarArt index={i} size={48} />
          {value === i && (
            <i>
              <Check size={11} strokeWidth={3.5} />
            </i>
          )}
        </Button>
      ))}
    </div>
  )
}
export function Tag({ category }: { category: Category }) {
  return (
    <span className="tag" data-tag={category}>
      # {category}
    </span>
  )
}
export function AdminBadge() {
  return (
    <span className="admin-badge">
      <ShieldCheck size={13} strokeWidth={2.3} aria-hidden="true" />
      管理员
    </span>
  )
}
// A cached reply or an older room packet may predate community nicknames.
export function memberName(avatar: number, nickname?: string) {
  return nickname || '匿名' + avatarNames[avatar]
}

export function Writer({ item, alias = false }: { item: Post | Reply; alias?: boolean }) {
  const wiki = useConfluence()
  const name = memberName(item.avatar, item.nickname)
  return (
    <div className="writer">
      {wiki && <Initials name={name} index={item.avatar} />}
      <div>
        <div className="writer-name" data-hint={'社区匿名编号 #' + item.alias}>
          <bdi className="community-nickname">{name}</bdi>
          {item.mine && <small>我</small>}
          {item.isAdmin && <AdminBadge />}
          {'category' in item && <Tag category={item.category} />}
        </div>
        <div className="stamp">
          {alias && <span>#{item.alias} · </span>}
          <time dateTime={new Date(item.createdAt).toISOString()}>{relative(item.createdAt)}</time>
        </div>
      </div>
    </div>
  )
}
// Keep balanced brackets in URLs (e.g. wiki titles or IPv6 hosts) while leaving
// surrounding prose outside the anchor. Never change the original text.
function linkEnd(part: string) {
  // A closing quote in Chinese prose can precede more text without a space.
  // Keep balanced brackets in the path, including Chinese wiki titles.
  const closes: string[] = []
  for (let i = 0; i < part.length; i++) {
    const opening = '（【《'.indexOf(part[i])
    if (opening >= 0) closes.push('）】》'[opening])
    else if ('）】》'.includes(part[i]) && closes.pop() !== part[i]) {
      part = part.slice(0, i)
      break
    }
  }
  const caption =
    /\.(?:avif|bmp|gif|hei[cf]|jpe?g|png|svg|webp)(?=(?:（[^（）]*）|【[^【】]*】|《[^《》]*》)[.,;:!?…]*$)/iu.exec(
      part,
    )
  // Do not reinterpret a search term or fragment ending in a file name.
  if (caption && !/[?#]/.test(part.slice(0, caption.index)))
    part = part.slice(0, caption.index + caption[0].length)
  let end = part.length
  const excess = new Map(
    ['()', '[]', '{}'].map((pair) => [pair[1], part.split(pair[1]).length - part.split(pair[0]).length]),
  )
  while (end) {
    const char = part[end - 1]
    const n = excess.get(char) ?? 0
    if (n > 0) excess.set(char, n - 1)
    else if (!'.,;:!?…'.includes(char)) break
    end--
  }
  return end
}
export function PlainText({ text }: { text: string }) {
  const parts = text.split(/(https?:\/\/[^\s<>"'，。！？、；：“”‘’「」『』]+)/giu)
  return (
    <>
      {parts.map((part, i) => {
        if (!(i % 2)) return part
        const end = linkEnd(part)
        const href = part.slice(0, end)
        if (URL.canParse?.(href) === false) return part
        return (
          <Fragment key={i}>
            <Link
              href={href}
              target="_blank"
              onClick={(e) => e.stopPropagation()}
              rel="nofollow noopener noreferrer ugc"
            >
              {href}
            </Link>
            {part.slice(end)}
          </Fragment>
        )
      })}
    </>
  )
}
export function ErrorText({ value }: { value: string }) {
  return value ? (
    <p className="error" role="alert">
      {value}
    </p>
  ) : null
}
