import { ApiError } from './model'

const slowAfter = 60_000
const stopAfter = 180_000
const wakeGap = 3000
type Reason = 'initial' | 'tick' | 'resume'
export const failedPoll = (error: unknown) => ({
  retryAfter: error instanceof ApiError ? error.retryAfter || (error.status === 429 ? 60_000 : 0) : 0,
})

// The server can revoke a session before the logout response reaches the
// browser. Suspend automatic reads immediately, including wake events.
let signingOut = false
let generation = 0
export async function pauseForLogout(send: () => Promise<void>) {
  if (signingOut) return
  signingOut = true
  try {
    await send()
    generation++
  } finally {
    signingOut = false
  }
}

// Only for automatic GETs. Explicit actions still use the normal request path.
// Schedule from completion so a slow connection never queues another refresh.
export function poll(
  // null listens for initial visibility, reconnect and wake only.
  interval: number | null,
  read: (reason: Reason, wakeEvent?: Event) => Promise<void | ReturnType<typeof failedPoll>>,
  // A previous view can still have a fresh local snapshot. The number is
  // how long until the original poll was due, not a new full interval.
  immediate: boolean | number = true,
  // A component that pauses polling can retain its backoff. Manual reads
  // may also move the next scheduled tick without recreating the poller.
  timing: { retryAt: number; nextAt?: number; limit?: { current: number } } = { retryAt: 0 },
  changes?: EventTarget,
  options: { skip?: () => boolean } = {},
) {
  const session = generation
  let stopped = false
  let initial = immediate !== false
  let pending = false
  let blurred = false
  let interrupted = false
  let awaySince: number | undefined
  let lastInput = Date.now()
  let lastWake = -Infinity
  let failures = 0
  let dirty = false
  let nextChange = 0
  function changed() {
    if (!enabled() || dirty) return
    dirty = true
    if (!pending) schedule(0)
  }
  let timer: number | undefined
  const enabled = () => !stopped && !blurred && !document.hidden && navigator.onLine !== false
  const retryAt = () => Math.max(timing.retryAt, timing.limit?.current ?? 0)
  function schedule(wait: number | null) {
    clearTimeout(timer)
    if (interval === null || wait === null) return
    if (dirty) wait = Math.max(250, nextChange - Date.now(), retryAt() - Date.now())
    if (enabled() && (dirty || Date.now() - lastInput < stopAfter))
      timer = window.setTimeout(() => run('tick'), Math.min(wait, 2_147_483_647))
  }
  async function run(reason: Reason, event?: Event) {
    if (session !== generation || !enabled() || pending || (!dirty && Date.now() - lastInput >= stopAfter))
      return
    // Keep a normal timer for a failed logout. A successful one retires
    // this generation even if React has not unmounted the page yet.
    if (signingOut) return schedule(interval)
    const wait = Math.max(retryAt(), reason === 'tick' ? (timing.nextAt ?? 0) : 0) - Date.now()
    if (wait > 0) return schedule(wait)
    // Skip only ordinary timer ticks while a change stream is healthy.
    // Changes and every resume path still force an authoritative read.
    if (reason === 'tick' && !initial && !dirty && options.skip?.()) {
      schedule(interval)
      return
    }
    clearTimeout(timer)
    if (dirty) nextChange = Date.now() + 3000
    dirty = false
    pending = true
    interrupted = false
    // An initially hidden/offline page still needs its first load when resumed.
    const firstRead = initial
    const result = await read(initial ? 'initial' : reason, event).catch(failedPoll)
    initial = false
    pending = false
    if (stopped) return
    if (interval === null) {
      // A failed first read may have straddled an offline/online pair.
      // Once loaded, waking must never replace a manually paged view.
      if (firstRead && result && !result.retryAfter && (interrupted || navigator.onLine === false)) {
        initial = true
        lastWake = -Infinity
        if (enabled()) void run('resume')
      }
      return
    }
    if (result && !result.retryAfter && (interrupted || navigator.onLine === false)) {
      // A disconnected request should recover on the next online event.
      // If connectivity already returned during the read, schedule it now.
      lastWake = -Infinity
      failures = 0
      // Do not mistake this failed refresh for a recent usable snapshot.
      if (timing.nextAt !== undefined) timing.nextAt = 0
      schedule(0)
      return
    }
    if (result) {
      failures = Math.min(6, failures + 1)
      const delay = Math.max(result.retryAfter, Math.min(300_000, interval * 2 ** failures))
      timing.retryAt = Date.now() + delay
      schedule(delay)
    } else {
      failures = 0
      timing.retryAt = 0
      schedule(interval * (Date.now() - lastInput >= slowAfter ? 3 : 1))
    }
  }
  function suspend() {
    awaySince ??= Date.now()
    clearTimeout(timer)
  }
  function resume(event?: Event) {
    if (event?.type === 'offline' && pending) interrupted = true
    if (!enabled()) return suspend()
    lastInput = Date.now()
    // A momentary tab switch can reuse a recent lobby or inbox snapshot.
    // Never extend its deadline or suppress a first load or a longer absence.
    if (awaySince !== undefined && lastInput - awaySince < wakeGap && (timing.nextAt ?? 0) > lastInput)
      lastWake = lastInput
    awaySince = undefined
    // A paired focus event must not postpone a refresh that came due
    // during a second, brief switch.
    const due = Math.max(retryAt(), timing.nextAt ?? 0)
    if (lastInput - lastWake < wakeGap && (!due || due > lastInput)) {
      if (!pending) schedule(due ? due - lastInput : interval)
      return
    }
    lastWake = lastInput
    run('resume', event)
  }
  function input(event: Event) {
    // Entering a room covers the feed and pauses the lobby and badge.
    // Avoid starting reads the dialog would immediately discard. On a
    // cancelled tap, keep the next scheduled refresh so the page stays live.
    if (
      !blurred &&
      !initial &&
      enabled() &&
      Date.now() - lastInput >= slowAfter &&
      ((event instanceof PointerEvent && event.button === 0) ||
        (event instanceof KeyboardEvent && (event.key === 'Enter' || event.key === ' '))) &&
      event.target instanceof Element &&
      event.target.closest('[data-open-game]:enabled')
    ) {
      lastInput = Date.now()
      if (!pending) schedule(interval)
      return
    }
    if (blurred) return focus(event)
    if (!enabled()) return
    if (Date.now() - lastInput >= slowAfter) resume(event)
    else lastInput = Date.now()
  }
  function blur() {
    blurred = true
    suspend()
  }
  function focus(event: Event) {
    blurred = false
    resume(event)
  }
  const inputs = ['pointerdown', 'keydown', 'wheel'] as const
  for (const event of inputs) window.addEventListener(event, input, { passive: true, capture: true })
  changes?.addEventListener('change', changed)
  document.addEventListener('visibilitychange', resume)
  window.addEventListener('blur', blur)
  window.addEventListener('focus', focus)
  window.addEventListener('online', resume)
  window.addEventListener('offline', resume)
  if (immediate === true || (typeof immediate === 'number' && immediate <= 0)) run('initial')
  else schedule(immediate === false ? interval : immediate)
  return () => {
    stopped = true
    clearTimeout(timer)
    for (const event of inputs) window.removeEventListener(event, input, true)
    changes?.removeEventListener('change', changed)
    document.removeEventListener('visibilitychange', resume)
    window.removeEventListener('blur', blur)
    window.removeEventListener('focus', focus)
    window.removeEventListener('online', resume)
    window.removeEventListener('offline', resume)
  }
}
