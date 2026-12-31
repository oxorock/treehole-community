// One headless phone, loopback HTTP only. All posts, drafts and logins are fictional.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chromium } from 'playwright-core'
import { createLocalServer } from '../server/local.js'
import { creationCode } from './invite-fixtures.mjs'
const grant = creationCode()
const server = createLocalServer({ dbPath: ':memory:', creationCodes: [grant] })
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const origin = 'http://127.0.0.1:' + server.address().port
const browser = await chromium.launch({ args: ['--disable-webgl'] })
const p = await browser.newPage({
  locale: 'zh-CN',
  viewport: { width: 320, height: 540 },
  isMobile: true,
  hasTouch: true,
  reducedMotion: 'reduce',
})
p.setDefaultTimeout(25000)

const path = '/api/communities/1/posts/1'
const message = '整理周末读书会笔记。'
const draft = '刚写到一半的回复。'
const peer = { username: '山水之间', password: creationCode() }
const card = p.locator('.feed .post').filter({ hasText: message }).first()
const detail = p.locator('.detail-dialog')
const editor = detail.getByRole('textbox', { name: '评论' })
const panel = detail.locator('.conversation')
const retry = panel.locator('.error button').first()
const button = (name, root = detail) => root.getByRole('button', { name, exact: true }).first()
const earlier = button('查看更早的评论')
const calls = [],
  errors = [],
  issues = []
let fault = 0,
  held
const wait = () => p.waitForTimeout(180)
async function click(el) {
  await el.evaluate((b) => b.click())
  await wait()
}
const open = () => click(button('查看评论', card))
const close = () => click(button('关闭'))
async function go(seconds) {
  await p.clock.fastForward(seconds * 1000)
  await wait()
}
function check(label, ok, data = {}) {
  console.log(ok ? 'PASS' : 'OBSERVED', label, JSON.stringify(data))
  if (!ok) issues.push(label)
}
async function create(path, data, ctx = p) {
  const r = await ctx.request.post(origin + path, { data, headers: { origin } })
  assert.equal(r.status(), 200, path)
}
function hold(all = true, status = 0) {
  const arrived = Promise.withResolvers(),
    release = Promise.withResolvers(),
    start = calls.length
  held = { arrived, release, all, status }
  const target = held
  return {
    count: () => calls.length - start,
    ready: async () => {
      const at = await arrived.promise
      await wait()
      return at
    },
    finish: async () => {
      if (held === target) held = null
      release.resolve()
      await wait()
    },
  }
}
p.on('pageerror', (e) => errors.push(e.name))
await p.route('**/*', async (r) => {
  const url = new URL(r.request().url())
  if (url.origin !== origin) return r.abort()
  if (url.pathname !== path || r.request().method() !== 'GET') return r.continue()
  calls.push(url.search)
  if (fault) {
    const status = fault
    fault = 0
    return r.fulfill({
      status,
      headers: status === 429 ? { 'Retry-After': '60' } : {},
      json: { error: status === 429 ? '读取评论太快，请稍后重试。' : '读取评论失败，请重试。' },
    })
  }
  const gate = held
  if (!gate) return r.continue()
  if (!gate.all) held = null
  const result = await r.fetch()
  gate.arrived.resolve(await p.evaluate(() => Date.now()))
  await gate.release.promise
  if (gate.status) {
    return r.fulfill({
      status: gate.status,
      headers: gate.status === 429 ? { 'Retry-After': '60' } : {},
      json: { error: '读取评论失败，请重试。' },
    })
  }
  await r.fulfill({ response: result })
})
const pending = async () => (await panel.getAttribute('aria-busy')) === 'true' && (await retry.isDisabled())
async function repeat(button, n = 3) {
  for (let i = 0; i < n; i++) if (await button.count()) await click(button)
}
try {
  await create('/api/register', {
    username: '松山',
    password: creationCode(),
    avatar: 2,
    inviteCode: grant,
    communityName: '本地书房',
  })
  const code = (await (await p.request.get(origin + '/api/communities/1/invite')).json()).code
  const other = await browser.newContext()
  await create('/api/register', { ...peer, avatar: 1, inviteCode: code }, other)
  await other.close()
  await create(path.slice(0, -2), { category: '日常', content: message })
  for (let n = 1; n <= 41; n++) await create(path + '/comments', { content: '读书笔记' + n })
  await p.clock.install()
  await p.goto(origin)
  await card.waitFor()
  await p.clock.pauseAt(new Date(await p.evaluate(() => Date.now() + 1400)))
  fault = 429
  await open()
  await retry.waitFor()
  await editor.fill(draft)
  check('countdown is outside the repeating alert', await retry.evaluate((b) => !b.closest('[role=alert]')))
  const slow = hold()
  await go(61)
  await slow.ready()
  const since = Date.now()
  check('automatic recovery signals busy and blocks additional retries', await pending())
  await repeat(retry)
  await p.waitForTimeout(Math.max(0, 5000 - (Date.now() - since)))
  await slow.finish()
  await panel.getByText('读书笔记41', { exact: true }).waitFor()
  check(
    'one slow read after 429 preserves draft and cursor',
    slow.count() === 1 &&
      (await editor.inputValue()) === draft &&
      (await editor.evaluate((el) => document.activeElement === el)),
    { get: slow.count(), delay: Date.now() - since },
  )
  fault = 429
  await click(earlier)
  await retry.waitFor()
  const page = hold()
  await go(61)
  await page.ready()
  check('earlier-page recovery disables navigation', (await earlier.isDisabled()) && (await pending()))
  await repeat(earlier, 2)
  await repeat(retry, 2)
  await page.finish()
  await panel.getByText('读书笔记1', { exact: true }).waitFor()
  check(
    'retry keeps the requested page without duplicate reads',
    page.count() === 1 && calls.at(-1) === '?beforeComment=2' && (await editor.inputValue()) === draft,
    { get: page.count() },
  )
  await close()
  await click(button('放弃'))
  const reopen = hold()
  await open()
  await reopen.ready()
  await close()
  await open()
  await reopen.finish()
  await panel.getByText('读书笔记41', { exact: true }).waitFor()
  check(
    'closing then reopening the same in-flight page reuses the response',
    reopen.count() === 1 && (await editor.inputValue()) === '',
    { get: reopen.count() },
  )
  await close()
  await open()
  await panel.locator('.reply').first().waitFor()
  const fallback = hold()
  const healthyStarted = await p.evaluate(() => Date.now())
  for (let n = 0; n < 5; n++) await go(20)
  await go(19)
  check('healthy stream suppresses ordinary ticks before 120s', fallback.count() === 0, {
    reads: fallback.count(),
  })
  await go(1)
  const healthyAt = await fallback.ready()
  const healthyDelay = healthyAt - healthyStarted
  check(
    'healthy stream performs one 120s fallback read while idle',
    fallback.count() === 1 && healthyDelay >= 119_000 && healthyDelay <= 122_000,
    { reads: fallback.count(), delay: healthyDelay },
  )
  await go(70)
  await fallback.finish()
  await go(120)
  check('idle polling pauses after 3 minutes', fallback.count() === 1, { reads: fallback.count() })

  await close()
  fault = 503
  await open()
  await retry.waitFor()
  const idle = hold(true, 503)
  const failedAt = await p.evaluate(() => Date.now())
  await go(39)
  check('503 recovery waits for its retry deadline', idle.count() === 0, { reads: idle.count() })
  await go(1)
  const retryAt = await idle.ready()
  const retryDelay = retryAt - failedAt
  check('503 failure still gets one idle recovery read', idle.count() === 1 && retryDelay >= 39_000, {
    reads: idle.count(),
    delay: retryDelay,
  })
  await go(150)
  await idle.finish()
  await retry.waitFor()
  await go(120)
  check('failed detail polling pauses after 3 minutes idle', idle.count() === 1, {
    reads: idle.count(),
  })

  const manual = hold()
  await retry.focus()
  await p.keyboard.press('Enter')
  await manual.ready()
  check('manual retry announces pending state', await pending())
  for (let n = 0; n < 2; n++) {
    await p.keyboard.press('Enter')
    await wait()
  }
  await manual.finish()
  await panel.getByText('读书笔记41', { exact: true }).waitFor()
  const focus = await detail.evaluate((el) => ({
    tag: document.activeElement.tagName,
    inside: el.contains(document.activeElement),
  }))
  check(
    'idle retry reads once and returns keyboard focus to the discussion',
    manual.count() === 1 && focus.inside,
    { get: manual.count(), ...focus },
  )
  await close()
  fault = 429
  await open()
  await retry.waitFor()
  const stale = hold(false)
  await go(61)
  await stale.ready()
  const reply = '在重新加载时回复。'
  await editor.fill(reply)
  await click(button('发送'))
  await stale.finish()
  await wait()
  check(
    'a successful write still receives a fresh page',
    (await panel.getByText(reply, { exact: true }).isVisible()) && (await editor.inputValue()) === '',
    { reads: stale.count() },
  )
  await close()

  for (const name of ['点赞', '收藏', '更换头像']) {
    const old = hold(false)
    await open()
    await old.ready()
    await close()
    if (name === '更换头像') {
      await click(button('个人菜单', p))
      await click(button(name, p))
      await click(p.locator('.avatar-choices button').nth(5))
      await click(button('保存头像', p))
      await card.waitFor()
    } else {
      await click(button(name, card))
      await button('取消' + name, card).waitFor()
    }
    await open()
    await old.finish()
    await panel.locator('.reply').first().waitFor()
    const matches =
      name === '更换头像'
        ? (await panel.locator('.post .writer-name').innerText()) ===
          (await card.locator('.writer-name').innerText())
        : (await button('取消' + name, panel).count()) === 1
    check('fresh snapshot after ' + name, old.count() === 2 && matches, { reads: old.count() })
    await close()
  }
  await open()
  await panel.getByText(reply, { exact: true }).waitFor()
  const deletion = hold(false)
  await go(185)
  await editor.press('ArrowRight')
  await deletion.ready()
  const row = panel.locator('.reply').filter({ hasText: reply })
  await click(button('删除评论', row))
  await click(button('确认删除', row))
  await deletion.finish()
  await wait()
  check(
    'full refresh after a comment deletion ignores the earlier in-flight read',
    deletion.count() === 2 && (await row.count()) === 0,
    { reads: deletion.count() },
  )
  await close()
  const swap = hold(false)
  await open()
  await swap.ready()
  await close()
  await click(button('个人菜单', p))
  await click(button('退出登录', p))
  await click(button('已有账号，去登录', p))
  await p.getByPlaceholder('输入用户名').fill(peer.username)
  await p.getByPlaceholder('输入密码').fill(peer.password)
  await click(button('登录', p))
  await card.waitFor()
  await open()
  await swap.finish()
  await panel.getByText('读书笔记41', { exact: true }).waitFor()
  const ownButtons = await panel.locator('.reply [aria-label="删除评论"]').count()
  check(
    'a new login never reuses the prior account’s pending response',
    swap.count() === 2 && !ownButtons && !(await editor.inputValue()),
    { reads: swap.count(), ownButtons },
  )
  assert.deepEqual(errors, [])
  assert.deepEqual(issues, [])
} finally {
  held?.release.resolve()
  await browser.close()
  server.closeAllConnections()
  server.close()
}
