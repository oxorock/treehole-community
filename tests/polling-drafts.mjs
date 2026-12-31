// Isolated local Chromium. Count the author's browser requests, not the
// second member's setup/verification calls. The clock moves only in the page.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chromium } from 'playwright-core'
import { createLocalServer } from '../server/local.js'
import { creationCode } from './invite-fixtures.mjs'

const code = creationCode()
const server = createLocalServer({ dbPath: ':memory:', creationCodes: [code] })
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const origin = 'http://127.0.0.1:' + server.address().port
const browser = await chromium.launch()
const other = await browser.newContext()
const page = await browser.newPage({
  locale: 'zh-CN',
  viewport: { width: 360, height: 740 },
  isMobile: true,
  hasTouch: true,
})
if (process.env.NO_UUID === '1') {
  await page.addInitScript(() => Object.defineProperty(crypto, 'randomUUID', { value: undefined }))
}
const errors = [],
  findings = [],
  calls = []
const faults = new Map()
const attempts = []
function attempt(index = -1) {
  const id = attempts.at(index)
  assert.match(id, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/)
  return id
}
const issue = (condition, label) => {
  if (!condition) findings.push(label)
  console.log(condition ? 'PASS' : 'ISSUE', label)
}
const button = (name, scope = page) => scope.getByRole('button', { name, exact: true }).first()
const click = (name, scope) =>
  button(name, scope).evaluate((el) => {
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    el.click()
  })
const card = (text) => page.locator('.feed .post').filter({ hasText: text })
const writer = page.getByLabel('树洞正文')
const reply = page.getByLabel('评论', { exact: true })
const longPost = '长文开始🌲\n' + '落'.repeat(1993) + '尾'
const longReply = '评论开始🌲\n' + '叶'.repeat(493) + '尾'
assert.equal([...longPost].length, 2000)
assert.equal([...longReply].length, 500)
async function post(actor, path, data) {
  const r = await actor.request.post(origin + path, { headers: { origin }, data, maxRedirects: 0 })
  assert.equal(r.status(), 200)
  return r.json()
}
async function get(actor, path) {
  const r = await actor.request.get(origin + path, { maxRedirects: 0 })
  assert.equal(r.status(), 200)
  return r.json()
}
async function settle() {
  await page.waitForTimeout(70)
  await page.evaluate(() => window.flushRequests())
  await page.waitForTimeout(70)
}
async function advance(seconds) {
  await page.clock.fastForward(seconds * 1000)
  await settle()
}
async function waitForRetry(form) {
  const before = attempts.length
  await form.evaluate((el) => el.requestSubmit())
  await advance(89)
  assert.equal(attempts.length, before)
  await advance(2)
  assert.equal(attempts.length, before)
}
const count = (name) => calls.filter((c) => c === name).length
const mark = (name) => {
  console.log(name, calls.join(', ') || '(none)')
  calls.length = 0
}
page.on('pageerror', (e) => errors.push(e.name))
await page.addInitScript(() => {
  const fetch = window.fetch,
    pending = new Set()
  window.fetch = (...args) => {
    const request = fetch(...args)
    const body = request.then((r) => r.clone().text()).catch(() => {})
    pending.add(body)
    body.finally(() => pending.delete(body))
    return request
  }
  window.flushRequests = async () => {
    while (pending.size) await Promise.all([...pending])
  }
})
await page.route('**/*', async (route) => {
  const r = route.request(),
    u = new URL(r.url())
  if (u.origin !== origin) return route.abort()
  if (!u.pathname.startsWith('/api/')) return route.continue()
  const key = r.method() + ' ' + u.pathname.replace(/^\/api\/(?:communities\/\d+\/)?/, '')
  calls.push(key)
  if (/^POST posts(?:\/\d+\/comments)?$/.test(key)) attempts.push(r.postDataJSON().requestId)
  const fault = faults.get(key)
  faults.delete(key)
  if (fault === 'limit')
    return route.fulfill({
      status: 429,
      headers: { 'Retry-After': '90' },
      json: { error: '本次限流，请稍后重试' },
    })
  if (fault === 'lose-response') {
    const committed = await route.fetch({ maxRedirects: 0 })
    assert.equal(committed.status(), 200)
    return route.abort('connectionreset')
  }
  return route.continue()
})
try {
  const owner = await post(other, '/api/register', {
    username: 'orchard',
    password: creationCode(),
    avatar: 2,
    inviteCode: code,
    communityName: '春日随笔',
  })
  const base = '/api/communities/' + owner.communities[0].id
  const invite = await get(other, base + '/invite')
  await post(page, '/api/register', {
    username: 'writer',
    password: creationCode(),
    avatar: 1,
    inviteCode: invite.code,
  })
  const write = (actor, content) => post(actor, base + '/posts', { category: '日常', content })
  const mine = (await write(page, '正在等回复')).post.id
  const theirs = (await write(other, '写给朋友的诗')).post.id
  const comment = (content) => post(other, base + '/posts/' + mine + '/comments', { content })
  await comment('最初的回复')
  faults.set('GET posts', 'limit')
  faults.set('GET notifications', 'limit')
  await page.clock.install()
  await page.goto(origin)
  await page.getByText('本次限流，请稍后重试', { exact: true }).waitFor()
  await page.clock.pauseAt(new Date((await page.evaluate(() => Date.now())) + 1500))
  await settle()
  assert.equal(count('GET posts'), 1)
  assert.equal(count('GET notifications'), 1)
  mark('first 429s')
  await click('写树洞')
  await writer.fill(longPost)
  await advance(40)
  await page.context().setOffline(true)
  await comment('写长文中收到的回复')
  await advance(70)
  assert.deepEqual(calls, [])
  await page.context().setOffline(false)
  await page.locator('.notifications-count').filter({ hasText: '2' }).waitFor()
  await settle()
  assert.equal(await writer.inputValue(), longPost)
  assert.ok(await writer.isEditable())
  assert.equal(count('GET notifications'), 1)
  assert.equal(count('GET posts'), 0)
  mark('PASS reconnect after 429 while composing, unread=2')
  faults.set('POST posts', 'limit')
  await click('匿名发布')
  await page.locator('.write-dialog [role=alert]').waitFor()
  assert.equal(await writer.inputValue(), longPost)
  assert.equal(count('POST posts'), 1)
  await advance(91)
  assert.equal(count('POST posts'), 1)
  assert.equal(await writer.inputValue(), longPost)
  mark('PASS blocked 2000-character post still editable and not replayed')
  await click('匿名发布')
  await card('长文开始').waitFor()
  await settle()
  assert.equal(count('POST posts'), 1)
  assert.equal(count('GET posts'), 1)
  assert.equal(await card('长文开始').count(), 1)
  assert.equal(attempt(), attempt(-2))
  mark('PASS explicit retry of blocked post')
  await click('通知')
  const item = page.locator('.notification-item').filter({ hasText: '最初的回复' })
  await item.waitFor()
  await settle()
  assert.equal(await page.locator('.notification-item.unread').count(), 2)
  mark('opened unread list')
  faults.set('POST notifications/read', 'limit')
  await item.evaluate((el) => el.click())
  await page.getByText('本次限流，请稍后重试', { exact: true }).waitFor()
  await settle()
  assert.equal(await page.locator('.notification-item.unread').count(), 2)
  issue(!count('GET notifications'), 'no automatic inbox fetch immediately after a 429 on marking read')
  mark('rate-limited mark-read')
  await advance(91)
  await item.evaluate((el) => el.click())
  await page.locator('.detail-dialog').waitFor()
  await reply.fill(longReply)
  await advance(5)
  mark('retried marking read')
  await page.context().setOffline(true)
  await comment('回复草稿中收到的回复')
  await advance(90)
  assert.deepEqual(calls, [])
  mark('long reply offline')
  await page.context().setOffline(false)
  await page.locator('.reply').filter({ hasText: '回复草稿中收到的回复' }).waitFor()
  await settle()
  assert.equal(await reply.inputValue(), longReply)
  assert.equal(await page.locator('.notifications-count').innerText(), '2')
  assert.equal(count('GET notifications'), 1)
  assert.equal(count('GET posts/' + mine), 1)
  mark('PASS 500-character reply and unread count after reconnect')
  faults.set('POST posts/' + mine + '/comments', 'limit')
  await click('发送')
  await page.locator('.detail-dialog [role=alert]').waitFor()
  await settle()
  assert.equal(await reply.inputValue(), longReply)
  issue(!count('GET posts/' + mine), 'no automatic detail fetch immediately after 429 on comment')
  mark('rate-limited reply')
  await advance(91)
  await click('发送')
  await page.locator('.reply').filter({ hasText: '评论开始' }).waitFor()
  await settle()
  assert.equal(await reply.inputValue(), '')
  assert.equal(await page.locator('.reply').filter({ hasText: '评论开始' }).count(), 1)
  assert.equal(attempt(), attempt(-2))
  await click('关闭')
  await advance(200)
  mark('PASS explicit retry of blocked reply')
  // Rest the pointer on the button long enough for a wake-up request to finish.
  const bell = await button('通知').boundingBox()
  await page.mouse.move(bell.x + bell.width / 2, bell.y + bell.height / 2)
  await page.mouse.down()
  await settle()
  await page.mouse.up()
  await item.waitFor()
  await settle()
  issue(count('GET notifications') === 1, 'one inbox fetch after opening notifications from idle')
  assert.equal(await page.locator('.notification-item.unread').count(), 2)
  mark('wake then open unread list')
  await click('通知')
  await click('查看评论', card('写给朋友的诗'))
  await page.locator('.conversation[aria-busy="false"]').waitFor()
  await reply.fill(longReply)
  faults.set('POST posts/' + theirs + '/comments', 'lose-response')
  await click('发送')
  await page.locator('.detail-dialog [role=alert]').waitFor()
  await settle()
  assert.equal(await reply.inputValue(), longReply)
  await page.locator('.reply').filter({ hasText: '评论开始' }).first().waitFor()
  // Keep the recovery GET from silently fixing a duplicate insert in local state.
  faults.set('GET posts/' + theirs, 'limit')
  await click('发送')
  await page.locator('.conversation[aria-busy="false"]').waitFor()
  await settle()
  const received = await get(other, base + '/notifications')
  const duplicates = received.items.filter((n) => n.kind === 'comment' && n.postId === theirs)
  assert.equal(attempt(), attempt(-2))
  assert.equal(await reply.inputValue(), '')
  assert.equal(await page.locator('.reply').count(), 1)
  assert.equal(await page.locator('.conversation h3').innerText(), '对话 · 1')
  assert.equal((await get(other, base + '/posts/' + theirs)).comments.length, 1)
  issue(
    duplicates.length === 1,
    'exactly one comment notification after committed write lost its response, observed ' + duplicates.length,
  )
  mark('ambiguous reply retry')
  const submitted = attempt()
  await reply.fill(longReply)
  faults.set('POST posts/' + theirs + '/comments', 'limit')
  await click('发送')
  await settle()
  assert.notEqual(attempt(), submitted)
  await reply.fill('修改过的回复')
  await waitForRetry(page.locator('.comment-form'))
  await click('发送')
  await page.locator('.reply').filter({ hasText: '修改过的回复' }).waitFor()
  assert.notEqual(attempt(), attempt(-2))
  mark('PASS same text after success and edits start new submission IDs')
  await click('关闭')
  await click('写树洞')
  await writer.fill(longPost.replace('开始', '遗失'))
  faults.set('POST posts', 'lose-response')
  await click('匿名发布')
  await page.locator('.write-dialog [role=alert]').waitFor()
  await settle()
  await click('匿名发布')
  await card('长文遗失').first().waitFor()
  await settle()
  const copies = await card('长文遗失').count()
  assert.equal(attempt(), attempt(-2))
  assert.equal(
    (await get(other, base + '/posts')).posts.filter((p) => p.content.startsWith('长文遗失')).length,
    1,
  )
  issue(copies === 1, 'exactly one post after committed write lost its response, observed ' + copies)
  mark('ambiguous post retry')
  await click('写树洞')
  await writer.fill('分类验证')
  faults.set('POST posts', 'limit')
  await click('匿名发布')
  await page.locator('.write-dialog [role=alert]').waitFor()
  await click('# 分享')
  await waitForRetry(page.locator('.write-dialog form'))
  faults.set('POST posts', 'limit')
  await click('匿名发布')
  await settle()
  assert.notEqual(attempt(), attempt(-2))
  await writer.fill('更新了正文')
  await waitForRetry(page.locator('.write-dialog form'))
  await click('匿名发布')
  await card('更新了正文').waitFor()
  assert.notEqual(attempt(), attempt(-2))
  assert.equal(await card('更新了正文').locator('.tag').innerText(), '# 分享')
  mark('PASS changing post category or text starts a new submission')
  assert.deepEqual(errors, [])
  assert.deepEqual(findings, [])
} finally {
  await browser.close()
  server.close()
}
