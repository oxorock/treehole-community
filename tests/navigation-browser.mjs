// Exercise Codex and Confluence long-post navigation on a loopback-only workspace.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chromium } from 'playwright-core'
import { createLocalServer } from '../server/local.js'
import { creationCode } from './invite-fixtures.mjs'

const invite = creationCode()
const credentials = { username: 'local-' + creationCode().slice(0, 10), password: creationCode() }
const longPost = '这是一段用于浏览器导航检查的长帖。它会在列表里折叠显示，打开后应能读到完整内容。 '
  .repeat(18)
  .trim()
const otherPost = '另一条会话，用来检查切换后的顶部标题。'
const browser = await chromium.launch({ args: ['--disable-webgl'] })
const server = createLocalServer({ dbPath: ':memory:', creationCodes: [invite] })
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const origin = 'http://127.0.0.1:' + server.address().port
const button = (scope, name) => scope.getByRole('button', { name, exact: true }).first()
let phase = 'seed'

async function seed() {
  const context = await browser.newContext()
  const post = (path, data) => context.request.post(origin + '/api/' + path, { headers: { origin }, data })
  const response = await post('register', {
    ...credentials,
    inviteCode: invite,
    avatar: 2,
    communityName: '回环空间',
  })
  assert.equal(response.status(), 200, 'fixture registration failed with HTTP ' + response.status())
  const profile = await response.json()
  const posts = 'communities/' + profile.communities[0].id + '/posts'
  for (const content of [
    ...Array.from({ length: 12 }, (_, i) => '列表位置测试 ' + (i + 1)),
    otherPost,
    longPost,
  ]) {
    const result = await post(posts, { content, category: '日常' })
    assert.equal(result.status(), 200, 'fixture post creation failed with HTTP ' + result.status())
  }
  await context.close()
}

async function exercise(theme, mobile) {
  const device = mobile ? 'mobile' : 'desktop'
  phase = theme + ' ' + device + ' login'
  const context = await browser.newContext({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    isMobile: mobile,
    hasTouch: mobile,
    locale: 'zh-CN',
    reducedMotion: 'reduce',
  })
  const page = await context.newPage()
  page.setDefaultTimeout(12000)
  let documentLoads = 0
  page.on('request', (request) => {
    if (request.isNavigationRequest() && new URL(request.url()).pathname === '/') documentLoads++
  })
  await page.route('**/*', (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
  )
  const activate = async (name, scope = page) => {
    const target = button(scope, name)
    if (mobile) await target.tap()
    else await target.click()
  }
  await page.goto(origin)
  await page.getByLabel('邀请码', { exact: true }).fill(creationCode())
  await activate('验证邀请码')
  await page.getByRole('alert').first().waitFor()
  await activate('已有账号，去登录')
  await page.getByPlaceholder('输入用户名').fill(credentials.username)
  await page.getByPlaceholder('输入密码').fill(credentials.password)
  await activate('登录')
  await page.getByRole('button', { name: '切换社区' }).waitFor()
  await page.locator('.feed').waitFor()

  if (theme !== 'Codex') {
    phase = theme + ' ' + device + ' theme switch'
    await activate('切换主题')
    await activate(theme, page.locator('.theme-picker'))
    await page.locator('html[data-theme=' + theme.toLowerCase() + ']').waitFor()
  }
  const card = page.locator('.feed .post').filter({ hasText: longPost }).first()
  phase = theme + ' ' + device + ' preview sizing'
  const more = button(card, '查看全文')
  await more.waitFor()
  const size = await more.evaluate((el) => ({
    font: parseFloat(getComputedStyle(el).fontSize),
    width: el.getBoundingClientRect().width,
    parent: el.parentElement.getBoundingClientRect().width,
  }))
  assert.ok(size.font <= 14, 'preview action font must be at most 14px')
  assert.ok(size.width < size.parent * 0.8, 'preview action must not fill the card width')
  await more.click()
  const detail = page.getByRole('dialog', { name: '树洞详情' })
  await detail.locator('.full .content').getByText(longPost, { exact: true }).waitFor()
  assert.ok(
    await detail.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    'thread detail must not overflow horizontally',
  )

  phase = theme + ' ' + device + ' return button and Escape'
  assert.ok(
    await detail.locator('.back-to-list').evaluate((el) => {
      const box = el.getBoundingClientRect()
      return [...el.children].every((child) => {
        const r = child.getBoundingClientRect()
        return r.left >= Math.max(box.left, 0) - 1 && r.right <= box.right + 1
      })
    }),
    'back icon and label fit inside the clickable area',
  )
  await activate('返回列表', detail)
  await detail.waitFor({ state: 'hidden' })
  await more.click()
  await detail.waitFor()
  await page.keyboard.press('Escape')
  await detail.waitFor({ state: 'hidden' })

  phase = theme + ' ' + device + ' history back without document reload'
  await page.evaluate(() => window.scrollTo(0, 0))
  await card.scrollIntoViewIfNeeded()
  await page.evaluate(() => window.scrollTo(0, Math.max(0, document.body.scrollHeight - innerHeight)))
  const loadsBefore = documentLoads
  await card.scrollIntoViewIfNeeded()
  const scrollBefore = await page.evaluate(() => scrollY)
  await button(card, '查看全文').click()
  await detail.waitFor()
  await page.goBack()
  await detail.waitFor({ state: 'hidden' })
  assert.equal(documentLoads, loadsBefore, 'browser back must close the thread without reloading')
  assert.ok(
    Math.abs((await page.evaluate(() => scrollY)) - scrollBefore) < 4,
    'list scroll position must remain',
  )

  phase = theme + ' ' + device + ' forward reopens the same visible post'
  await page.goForward()
  await detail.locator('.full .content').getByText(longPost, { exact: true }).waitFor()
  assert.equal(documentLoads, loadsBefore)
  await page.goBack()
  await detail.waitFor({ state: 'hidden' })

  phase = theme + ' ' + device + ' back with comment draft'
  await card.scrollIntoViewIfNeeded()
  await button(card, '查看全文').click()
  await detail.waitFor()
  const draft = detail.getByLabel('评论', { exact: true })
  await draft.fill('临时草稿保留检查')
  await page.goBack()
  await detail.getByRole('alert').getByText('要放弃这条评论吗？').waitFor()
  await activate('继续写', detail)
  assert.equal(await draft.inputValue(), '临时草稿保留检查')

  if (theme === 'Codex' && !mobile) {
    phase = theme + ' ' + device + ' switch thread title'
    const other = detail.locator('.thread-nav .thread-link').filter({ hasText: otherPost }).first()
    await other.click()
    await detail.getByRole('alert').getByText('要放弃这条评论吗？').waitFor()
    await activate('放弃', detail)
    await detail.locator('.thread-title h2').getByText(otherPost, { exact: true }).waitFor()
  }

  await context.close()
  console.log('PASS', theme, device, 'long-post navigation and history')
}

try {
  await seed()
  for (const theme of ['Codex', 'Confluence']) for (const mobile of [false, true]) await exercise(theme, mobile)
} catch (err) {
  throw new Error('Navigation check failed during ' + phase + ' (' + err.name + ')')
} finally {
  await browser.close()
  server.close()
}
