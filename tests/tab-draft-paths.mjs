// Isolated mobile tabs and two fictional communities. Credentials never leave this loopback test.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chromium } from 'playwright-core'
import { createLocalServer } from '../server/local.js'
import { roomNumber } from './room-picker.mjs'
import { creationCode } from './invite-fixtures.mjs'
const grants = [creationCode(), creationCode()]
const server = createLocalServer({ dbPath: ':memory:', creationCodes: grants })
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const origin = 'http://127.0.0.1:' + server.address().port
const browser = await chromium.launch({ args: ['--disable-webgl', '--disable-gpu'] })
const shared = await browser.newContext({
  locale: 'zh-CN',
  viewport: { width: 375, height: 740 },
  isMobile: true,
  hasTouch: true,
  reducedMotion: 'reduce',
})
shared.setDefaultTimeout(25000)
const outside = await browser.newContext()
const users = [
  { username: '春云甲', password: creationCode() },
  { username: '秋云乙', password: creationCode() },
  { username: '新芽丙', password: creationCode() },
]
const names = ['北部漫步', '滨海夜读']
const bodies = ['清早的阳光', '月光下的沙滩']
const privateDraft = '周六一起去听海风。'
const replyDraft = '想和你聊一聊早晨。'
const issues = [],
  errors = []
const button = (page, name) => page.getByRole('button', { name, exact: true }).first()
const tap = (page, name) => button(page, name).tap()
const dlg = (p) => p.getByRole('dialog')
const editor = (p, type) => p.getByLabel(type === 'post' ? '树洞正文' : '评论', { exact: true })
const path = (i) => 'communities/' + (i + 1)
const link = (i) => origin + '/#play/' + (i + 1) + '/party/9'
const posts = (p) => p.locator('.feed .post')
const waitFeed = (p, i) => posts(p).filter({ hasText: bodies[i] }).waitFor()
const gate = (p) => p.locator('.entry-login').waitFor()
const calls = []
async function api(ctx, path, data) {
  const result = await ctx.request.fetch(origin + '/api/' + path, {
    headers: { origin },
    data,
    method: data ? 'POST' : 'GET',
  })
  assert.equal(result.status(), 200, path)
  return result.json()
}
async function logout(p) {
  await tap(p, '个人菜单')
  await tap(p, '退出登录')
  await gate(p)
}
async function login(p, i) {
  await tap(p, '已有账号，去登录')
  await p.getByPlaceholder('输入用户名').fill(users[i].username)
  await p.getByPlaceholder('输入密码').fill(users[i].password)
  await tap(p, '登录')
  await waitFeed(p, i)
}
function record(label, ok, details = {}) {
  console.log(ok ? 'PASS' : 'OBSERVED', label, JSON.stringify(details))
  if (!ok) issues.push(label)
}
const secrets = async (p, values) =>
  p.evaluate((needles) => {
    const fields = Array.from(document.querySelectorAll('textarea,input')).map((el) => el.value)
    const body = [document.body.innerText, document.body.innerHTML, ...fields].join('\n')
    const stored = JSON.stringify([localStorage, sessionStorage])
    const found = (scope) => needles.filter((token) => scope.includes(token)).length
    return {
      visible: found(body),
      stored: found(stored),
      editors: document.querySelectorAll('textarea').length,
    }
  }, values)
const settle = (p) => p.waitForTimeout(280)
let prompts = 0
shared.on('page', (p) => {
  p.on('dialog', async (d) => {
    prompts++
    await d.dismiss()
  })
  p.on('pageerror', (e) => errors.push(e.name))
  p.on('request', (r) => {
    const url = new URL(r.url())
    if (url.pathname.startsWith('/api/')) calls.push({ p, path: url.pathname, method: r.method() })
  })
})
await shared.route('**/*', (r) => (new URL(r.request().url()).origin === origin ? r.continue() : r.abort()))
const isWrite = (entry) =>
  entry.method === 'POST' && (entry.path.endsWith('/posts') || entry.path.endsWith('/comments'))
const absence = (s) => !s.visible && !s.stored && !s.editors
try {
  for (const [i, ctx] of [shared, outside].entries()) {
    await api(ctx, 'register', { ...users[i], inviteCode: grants[i], communityName: names[i], avatar: i + 1 })
    await api(ctx, path(i) + '/posts', { category: '日常', content: bodies[i] })
  }
  const invitation = (await api(outside, path(1) + '/invite')).code
  const p = await shared.newPage(),
    peer = await shared.newPage()
  await p.goto(origin)
  await waitFeed(p, 0)
  await tap(p, '写树洞')
  await editor(p, 'post').fill(privateDraft)
  await peer.goto(link(1))
  await dlg(peer).getByLabel('社区邀请码').fill(invitation)
  const replacement = (await api(outside, path(1) + '/invite', {})).code
  assert.ok(invitation !== replacement)
  const start = calls.length
  await dlg(peer).locator('.primary').tap()
  await dlg(peer).getByRole('alert').waitFor()
  await settle(p)
  const draft = await secrets(p, [privateDraft])
  const blocked = await secrets(peer, [names[1], bodies[1], privateDraft, users[0].username, users[1].username])
  const foreign = calls.filter((c) => c.path.startsWith('/api/' + path(1) + '/')).length
  const writes = calls.slice(start).filter(isWrite).length
  record(
    'expired room invitation cannot expose the foreign feed, draft or account names',
    absence(blocked) && foreign === 0,
    { ...blocked, foreign },
  )
  record(
    'previous community draft retained only in its own tab',
    draft.visible === 1 &&
      !draft.stored &&
      (await editor(p, 'post').inputValue()) === privateDraft &&
      writes === 0,
    { ...draft, writes },
  )
  await tap(dlg(peer), '关闭')
  await logout(peer)
  await gate(p)
  const gone = await secrets(p, [names[0], bodies[0], privateDraft, users[0].username, invitation])
  record('logout unmounts old portal even behind an invalid invite flow', absence(gone), gone)
  const held = Promise.withResolvers(),
    release = Promise.withResolvers()
  await p.route(
    origin + '/api/me',
    async (route) => {
      held.resolve()
      await release.promise
      await route.continue()
    },
    { times: 1 },
  )
  const switching = calls.length
  await login(peer, 1)
  await held.promise
  try {
    const loading = await secrets(p, [names[0], bodies[0], privateDraft, users[0].username, invitation])
    record('slow peer session refresh has no preceding content', absence(loading), loading)
  } finally {
    release.resolve()
  }
  await waitFeed(p, 1)
  await settle(p)
  const switched = await secrets(p, [
    names[0],
    bodies[0],
    privateDraft,
    users[0].username,
    users[1].username,
    invitation,
  ])
  const refreshes = calls.slice(switching).filter((c) => c.p === p && c.path === '/api/me').length
  record(
    'new member sees only their community after one session refresh',
    absence(switched) && refreshes === 1,
    { ...switched, refreshes },
  )
  await p.bringToFront()
  await tap(p, '查看评论')
  await dlg(p).locator('.conversation[aria-busy=false]').waitFor()
  await editor(p, 'reply').fill(replyDraft)
  const salt = await p.evaluate(() => window.performance.timeOrigin)
  const startLink = calls.length
  const prompt = p.getByRole('dialog', { name: '打开房间链接？' })
  const room = p.locator('.game-dialog .party-game')
  async function ask(i) {
    await p.goto(link(i))
    await prompt.waitFor()
    const destination = prompt.locator('.room-destination')
    await destination.getByText('飞行派对 · 9 号房间', { exact: true }).waitFor()
    await destination.getByText(i === 1 ? names[1] : '需要社区邀请码', { exact: true }).waitFor()
    assert.ok(!(await prompt.innerText()).includes(names[0]))
  }
  async function home() {
    await tap(p.locator('.game-dialog'), '关闭')
    await room.waitFor({ state: 'detached' })
    await tap(p, '树洞广场')
    await waitFeed(p, 1)
  }
  const contents = () => p.locator('.detail-dialog textarea').inputValue()
  await ask(0)
  for (const [width, height] of [
    [320, 568],
    [740, 320],
    [375, 740],
  ]) {
    await p.setViewportSize({ width, height })
    await p.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
    const box = await prompt.evaluate((node) => ({
      overflow: node.scrollWidth - node.clientWidth,
      below: node.scrollHeight - node.clientHeight,
    }))
    assert.ok(box.overflow <= 1 && box.below <= 1, JSON.stringify({ width, height, ...box }))
    if (process.env.DRAFT_SHOTS)
      await p.screenshot({ path: process.env.DRAFT_SHOTS + '-' + width + '.png', animations: 'disabled' })
  }
  const sameDocument = (await p.evaluate(() => window.performance.timeOrigin)) === salt
  const afterLink = await secrets(p, [replyDraft])
  const saves = calls.slice(startLink).filter(isWrite).length
  record(
    'same-origin foreign room link protects unsubmitted reply',
    sameDocument && (await contents()) === replyDraft && !saves && !afterLink.stored && !prompts,
    { sameDocument, prompts, saves, ...afterLink },
  )
  await tap(prompt, '保留草稿，继续写')
  await prompt.waitFor({ state: 'detached' })
  assert.equal(await contents(), replyDraft)
  assert.equal(new URL(p.url()).hash, '')
  await ask(1)
  await p.goBack()
  await prompt.waitFor({ state: 'detached' })
  record(
    'Back keeps current editor and sends no reply',
    (await contents()) === replyDraft && !calls.slice(startLink).some(isWrite),
  )
  await ask(0)
  await p.keyboard.press('Escape')
  await prompt.waitFor({ state: 'detached' })
  record('Escape also retains text', (await contents()) === replyDraft && !new URL(p.url()).hash)
  assert.equal(
    await p.locator('.detail-dialog .confirm').count(),
    0,
    'return must dismiss only the room prompt',
  )
  assert.ok(await button(dlg(p), '发送').isEnabled(), 'return must leave the original draft sendable')
  const nextDraft = '下一条还想再说几句。'
  const replyHeld = Promise.withResolvers(),
    replyFinish = Promise.withResolvers()
  await p.route(
    origin + '/api/' + path(1) + '/posts/*/comments',
    async (route) => {
      const response = await route.fetch()
      replyHeld.resolve()
      await replyFinish.promise
      await route.fulfill({ response })
    },
    { times: 1 },
  )
  await tap(dlg(p), '发送')
  await replyHeld.promise
  try {
    await editor(p, 'reply').fill(nextDraft)
    await ask(1)
    assert.equal(await button(prompt, '打开房间链接').isDisabled(), true)
  } finally {
    replyFinish.resolve()
  }
  await button(prompt, '保留草稿，继续写').waitFor()
  await tap(prompt, '保留草稿，继续写')
  await p.locator('.detail-dialog .reply').filter({ hasText: replyDraft }).waitFor()
  record(
    'a reply receipt does not discard the next draft',
    (await contents()) === nextDraft && calls.slice(startLink).filter(isWrite).length === 1,
  )
  await editor(p, 'reply').fill('')
  assert.equal(await contents(), '')
  await p.goto(link(1))
  await room.waitFor()
  record(
    'sent reply no longer prompts for a draft',
    (await roomNumber(p)) === '9' &&
      !(await prompt.count()) &&
      calls.slice(startLink).filter(isWrite).length === 1,
  )
  await home()
  await tap(p, '写树洞')
  await editor(p, 'post').fill(privateDraft)
  const beforeDiscard = calls.length
  await ask(0)
  await ask(1)
  await tap(prompt, '放弃草稿并打开链接')
  await room.waitFor()
  record(
    'explicitly discard a post for the latest link only',
    (await roomNumber(p)) === '9' &&
      !calls.slice(beforeDiscard).some(isWrite) &&
      absence(await secrets(p, [privateDraft])),
  )
  await home()
  await tap(p, '写树洞')
  const sharedPost = '刚刚走上观景台。'
  await editor(p, 'post').fill(sharedPost)
  const sent = Promise.withResolvers(),
    finish = Promise.withResolvers()
  await p.route(
    origin + '/api/' + path(1) + '/posts',
    async (route) => {
      if (route.request().method() !== 'POST') return route.continue()
      const response = await route.fetch()
      sent.resolve()
      await finish.promise
      await route.fulfill({ response })
    },
    { times: 1 },
  )
  const postStart = calls.length
  await tap(p, '匿名发布')
  await sent.promise
  try {
    await ask(1)
    record('no accidental discard while publishing', await button(prompt, '打开房间链接').isDisabled())
  } finally {
    finish.resolve()
  }
  await room.waitFor()
  await home()
  record(
    'accepted publication opens the link once and leaves no stale prompt',
    (await posts(p).filter({ hasText: sharedPost }).count()) === 1 &&
      calls.slice(postStart).filter(isWrite).length === 1 &&
      !(await prompt.count()),
  )
  await tap(p, '写树洞')
  await editor(p, 'post').fill(privateDraft)
  await ask(0)
  await peer.bringToFront()
  await logout(peer)
  await gate(p)
  const expired = await secrets(p, [privateDraft, replyDraft, users[1].username, bodies[1]])
  const staleRoom = !!new URL(p.url()).hash
  record('switching identity clears any pending navigation and draft', !staleRoom && absence(expired), {
    ...expired,
    staleRoom,
  })
  if (staleRoom) await p.goto(origin)
  await p.getByLabel('邀请码', { exact: true }).fill(replacement)
  await tap(p, '验证邀请码')
  await p.getByPlaceholder('设置用户名，最多 32 个字').fill(users[2].username)
  await p.locator('input[autocomplete=new-password]').fill(users[2].password)
  await tap(p, '显示密码')
  const current = (await api(outside, path(1) + '/invite', {})).code
  await tap(p, '注册并加入社区')
  await dlg(p).getByLabel('新邀请码').waitFor()
  const hidden = (await p.locator('input[autocomplete=new-password]').getAttribute('type')) === 'password'
  const registration = await secrets(peer, [users[2].username, users[2].password, replacement, replyDraft])
  record(
    'expired code during signup keeps local fields and masks password without leaking them',
    hidden &&
      absence(registration) &&
      (await p.locator('input[autocomplete=new-password]').inputValue()) === users[2].password &&
      (await p.getByPlaceholder('设置用户名，最多 32 个字').inputValue()) === users[2].username,
    { hidden, ...registration },
  )
  await dlg(p).getByLabel('新邀请码').fill(current)
  await tap(p, '注册并加入社区')
  await waitFeed(p, 1)
  await waitFeed(peer, 1)
  const signup = await secrets(peer, [users[2].username, users[2].password, current, replyDraft, privateDraft])
  record(
    'renewed code joins correct community without old drafts or credential echoes',
    absence(signup),
    signup,
  )
  console.log('Checks finished', JSON.stringify({ issues, errors }))
  assert.deepEqual(errors, [])
  assert.deepEqual(issues, [])
} finally {
  await browser.close()
  server.close()
}
