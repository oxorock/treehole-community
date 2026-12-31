// Run against a fresh build. Only ephemeral accounts in a loopback SQLite database.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { createLocalServer } from '../server/local.js'
import { checkCustom } from './custom-controls.mjs'
import { creationCode } from './invite-fixtures.mjs'
import { createInvitation } from './ui-join-fixtures.mjs'

const grants = [creationCode(), creationCode()]
const credentials = { username: 'local-' + creationCode().slice(0, 10), password: creationCode() }
const primary = '河畔书房'
const secondary = '山野研究所'
const note = '今天路上遇见一只橘猫，它一路跟着我走到了家门口。'
const other = '山里的花开了，周末去散步吧。'
const wiki = process.argv.includes('--confluence')
const theme = wiki ? 'Confluence' : 'Codex'
const snapshots = process.env.WORKSPACE_PREVIEW ? await mkdtemp('/tmp/treehole-workspace-') : null
const browser = await chromium.launch({ args: ['--disable-webgl'] })
const server = createLocalServer({ dbPath: ':memory:', creationCodes: grants })
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const origin = 'http://127.0.0.1:' + server.address().port
const button = (scope, name) => scope.getByRole('button', { name, exact: true }).first()
const posts = (page, content) => page.locator('.feed .post').filter({ hasText: content }).first()
let phase = 'creating the two isolated communities'

async function seed() {
  const context = await browser.newContext()
  const post = async (path, data, client = context) => {
    const r = await client.request.post(origin + '/api/' + path, { headers: { origin }, data })
    assert.equal(r.status(), 200, path)
    return r.json()
  }
  const profile = await post('register', {
    ...credentials,
    inviteCode: grants[0],
    avatar: 3,
    communityName: primary,
  })
  const first = 'communities/' + profile.communities[0].id + '/posts'
  for (const [content, category] of [
    ['正在看一本关于海洋的书。你们最近有什么好书推荐吗？', '提问'],
    ['周五傍晚的天气很好，适合去公园走走。', '分享'],
    [note, '日常'],
  ])
    await post(first, { content, category })
  const address = 'communities/' + profile.communities[0].id
  const invitation = await context.request.get(origin + '/api/' + address + '/invite')
  const visitor = await browser.newContext()
  await post(
    'register',
    {
      username: 'reader-' + creationCode().slice(0, 10),
      password: creationCode(),
      avatar: 1,
      inviteCode: (await invitation.json()).code,
    },
    visitor,
  )
  const feed = await (await context.request.get(origin + '/api/' + first)).json()
  const thread = first + '/' + feed.posts.find((p) => p.content === note).id + '/comments'
  await post(thread, { content: '它是不是尾巴尖有一小截白色？我早上也在巷口见过它。' }, visitor)
  await post(thread, { content: '是的！它在门口坐了好久，最后在花盆旁边睡着了。' })
  await post(thread, { content: '明天再路过的时候，看看它还在不在。' }, visitor)
  await visitor.close()
  const code = await createInvitation(browser, origin, grants[1], secondary)
  const { community } = await post('communities/join', { code })
  await post('communities/' + community.id + '/posts', { content: other, category: '分享' })
  await context.close()
}

async function inspect(page, label) {
  await checkCustom(page)
  await page.evaluate(() => document.fonts.ready)
  if (!wiki && ['desktop-entry', 'desktop-feed', 'desktop-thread'].includes(label)) {
    const bar = page.locator(label === 'desktop-thread' ? '.thread-nav .cx-window' : '.rail-head')
    const toggle = button(bar, label === 'desktop-thread' ? '收起会话侧栏' : '收起侧栏')
    assert.ok(await toggle.isVisible())
    assert.ok(await toggle.evaluate((el) => el === el.parentElement.firstElementChild), label)
  }
  if (snapshots)
    await page.screenshot({
      path: snapshots + '/' + label + '.png',
      animations: 'disabled',
      mask: [page.locator('input:not(:placeholder-shown), .code-field')],
    })
  assert.ok(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth <= innerWidth &&
        [...document.querySelectorAll('.modal-box,.conversation,.thread-view')].every(
          (el) => el.scrollWidth <= el.clientWidth + 1,
        ),
    ),
    label,
  )
}

async function exercise(mobile) {
  const device = mobile ? 'mobile' : 'desktop'
  phase = device + ' guest gate'
  const viewport = mobile ? { width: 320, height: 568 } : { width: 1440, height: 900 }
  const context = await browser.newContext({
    viewport,
    hasTouch: mobile,
    isMobile: mobile,
    locale: 'zh-CN',
    reducedMotion: 'reduce',
  })
  const page = await context.newPage()
  page.setDefaultTimeout(12000)
  const errors = []
  let feedReads = 0
  const localText = '便签内临时记录 周五午休'
  page.on('pageerror', (err) => errors.push(err.name))
  page.on('request', (req) => {
    if (req.url().includes(encodeURIComponent(localText)) || req.postData()?.includes(localText))
      errors.push('private note sent to server')
    if (req.method() === 'GET' && new URL(req.url()).pathname.endsWith('/posts')) feedReads++
  })
  await page.route('**/*', (r) => (new URL(r.request().url()).origin === origin ? r.continue() : r.abort()))
  const activate = async (name, scope = page) => {
    const element = button(scope, name)
    if (mobile) await element.tap()
    else await element.click()
  }
  const community = button(page, '切换社区')
  async function switchTo(name) {
    await activate('切换社区')
    await activate(name, page.locator('.communities .popover'))
    await community.filter({ hasText: name }).waitFor()
  }
  const gate = async () => {
    await page.getByLabel('邀请码', { exact: true }).waitFor()
    assert.equal(await page.locator('.feed, .game-library, .post, .communities').count(), 0)
    const body = await page.locator('body').innerText()
    assert.ok([primary, secondary, note, other].every((text) => !body.includes(text)))
  }
  await page.goto(origin)
  await gate()
  async function chooseTheme(name) {
    const initial = feedReads
    const scope = (await page.locator('.thread-view').count()) ? page.locator('.thread-view') : page
    phase = device + ' switching to ' + name
    await activate('切换主题', scope)
    await activate(name, scope.locator('.theme-picker'))
    await page.locator('html[data-theme=' + name.toLowerCase() + ']').waitFor()
    assert.equal(initial, feedReads)
  }
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'codex')
  if (wiki) {
    await chooseTheme(theme)
    await page.reload()
    await gate()
  }
  assert.equal(await page.locator('html').getAttribute('data-theme'), theme.toLowerCase())
  await inspect(page, device + '-entry')
  if (!mobile) {
    await activate(wiki ? '输入邀请码' : '新对话')
    await page.locator('.entry-code input:focus').waitFor()
    await activate('获取邀请码')
    const help = page.getByRole('dialog', { name: '获取邀请码' })
    await activate('返回输入邀请码', help)
    await gate()
  }
  await page.getByLabel('邀请码', { exact: true }).fill(creationCode())
  await activate('验证邀请码')
  await page.getByRole('alert').first().waitFor()
  await gate()
  assert.equal(feedReads, 0)
  phase = device + ' login'
  await activate('已有账号，去登录')
  await page.getByPlaceholder('输入用户名').fill(credentials.username)
  await page.getByPlaceholder('输入密码').fill(credentials.password)
  await activate('登录')
  await community.waitFor()
  if (!(await community.innerText()).includes(primary)) await switchTo(primary)
  await posts(page, note).waitFor()
  assert.ok(!(await page.locator('body').innerText()).includes(credentials.username))
  if (mobile) {
    const width = await page.locator('.top-inner .communities .truncate').evaluate((el) => el.clientWidth)
    assert.ok(width > 31, 'community switch must remain legible at 320px')
  }
  await inspect(page, device + '-feed')
  if (!wiki) {
    await activate('发言权限')
    await activate('查看工作区规则')
    await page.getByRole('dialog', { name: '树洞公约' }).waitFor()
    await page.keyboard.press('Escape')
    if (!mobile) {
      await activate('选择新对话分类')
      await activate('提问', page.locator('.cx-kind .popover'))
      await page.locator('.write-dialog').waitFor()
      await page.locator('.write-dialog [aria-pressed=true]').filter({ hasText: '提问' }).waitFor()
      await page.keyboard.press('Escape')
      await page.keyboard.press('Control+k')
      await page.locator(':focus[aria-label="搜索树洞"]').waitFor()
      await page.keyboard.press('Escape')
    }
  }
  if (wiki) {
    phase = device + ' moving from the article to page comments'
    await activate('页面评论')
    assert.ok(
      await page
        .locator('#discussion')
        .evaluate((el) => el === document.activeElement && el.getBoundingClientRect().top < innerHeight),
    )
    await inspect(page, device + '-comments')
    await page.evaluate(() => window.scrollTo(0, 0))
  }

  phase = device + ' thread shortcut'
  if (mobile) await activate('展开侧栏')
  const thread = page.locator('.rail-content .thread-link').filter({ hasText: note })
  if (mobile) await thread.tap()
  else await thread.press('Enter')
  const opened = page.getByRole('dialog', { name: '树洞详情' })
  await opened.locator('.full .content').getByText(note, { exact: true }).waitFor()
  await opened.locator('.reply').nth(2).waitFor()
  assert.equal(await page.title(), theme)
  if (!mobile) {
    phase = 'switching themes in a second tab'
    const sibling = await context.newPage()
    sibling.setDefaultTimeout(12000)
    await sibling.goto(origin)
    await sibling.locator('.feed').waitFor()
    for (const choice of [wiki ? 'Codex' : 'Confluence', theme]) {
      await button(sibling, '切换主题').click()
      await button(sibling, choice).click()
      await page.locator('html[data-theme=' + choice.toLowerCase() + ']').waitFor()
    }
    await sibling.close()
    await page.bringToFront()
  }
  const reply = opened.locator('.reply[data-mine=true]')
  const bubble = reply.locator('.content')
  assert.equal(await opened.locator('.writer .initials').count(), wiki ? 4 : 0)
  assert.equal(await bubble.evaluate((el) => parseInt(getComputedStyle(el).borderRadius) > 12), !wiki)
  await inspect(page, device + '-thread')
  if (!wiki && !mobile) {
    await activate('打开代码审阅', opened)
    await opened.locator('.cx-review').waitFor()
    await inspect(page, 'desktop-review')
    await activate('关闭 Review', opened)
  }
  if (mobile) {
    await page.setViewportSize({ width: 390, height: 844 })
    await inspect(page, 'phone-thread')
    await page.setViewportSize(viewport)
  }
  phase = device + ' live theme switch with a draft'
  const draft = opened.getByLabel('评论', { exact: true })
  const otherReply = opened.locator('.reply[data-mine=false]').first()
  await activate('回复', otherReply)
  const nickname = await otherReply.locator('.community-nickname').innerText()
  assert.equal(await draft.inputValue(), '@' + nickname + ' ')
  if (!wiki) {
    await activate('引用原文', opened)
    assert.ok((await draft.inputValue()).includes(note))
  }
  if (!mobile) {
    const filter = opened.getByLabel('在已加载内容中搜索')
    await filter.fill('橘猫')
    assert.equal(await opened.locator('.thread-link').count(), 1)
    await filter.clear()
  }
  await draft.fill('草稿不丢失')
  await chooseTheme(wiki ? 'Codex' : 'Confluence')
  assert.equal(await draft.inputValue(), '草稿不丢失')
  assert.equal(await opened.locator('.writer .initials').count(), wiki ? 0 : 4)
  await chooseTheme(theme)
  if (!mobile) {
    const another = opened.locator('.thread-nav .thread-link:not(.active)').first()
    await another.click()
    await activate('继续写', opened)
    assert.equal(await draft.inputValue(), '草稿不丢失')
    await another.click()
    await activate('放弃', opened)
    await opened.locator('.full .content').filter({ hasNotText: note }).waitFor()
  } else await draft.clear()
  if (!mobile) {
    await activate(wiki ? '创建页面' : '新对话', opened)
    await page.locator('.write-dialog').waitFor()
    await activate('关闭', page.locator('.write-dialog'))
  } else await activate('关闭', opened)
  assert.equal(await page.locator('.rail-dialog').count(), 0)
  phase = device + ' workspace navigation'
  if (!mobile) {
    const reads = feedReads
    await activate('收起侧栏')
    await button(page, '展开侧栏').waitFor()
    await posts(page, note).waitFor()
    await inspect(page, 'collapsed')
    await activate('展开侧栏')
    await button(page, '收起侧栏').waitFor()
    assert.equal(feedReads, reads)
    phase = 'switching to private notes and back'
    await page.keyboard.press('F8')
    const scratch = page.getByRole('textbox', { name: '本地便签' })
    await scratch.waitFor()
    await scratch.fill(localText)
    await scratch.press('Control+Enter')
    await page.getByText(localText, { exact: true }).waitFor()
    assert.equal(await scratch.inputValue(), '')
    assert.equal(await button(page, '切换社区').count(), 0)
    assert.ok(!(await page.locator('body').innerText()).includes(note))
    await inspect(page, 'notes')
    await activate('删除便签')
    await page.getByText(localText, { exact: true }).waitFor({ state: 'detached' })
    await scratch.fill(localText)
    await activate('添加便签')
    await page.keyboard.press('F8')
    await scratch.waitFor({ state: 'hidden' })
    assert.ok(
      await page.evaluate(
        (text) => !JSON.stringify([sessionStorage, localStorage, history.state, location.href]).includes(text),
        localText,
      ),
    )
    await posts(page, note).waitFor()
    assert.equal(feedReads, reads)
  } else {
    await page.setViewportSize({ width: 390, height: 844 })
    await inspect(page, 'phone-feed')
    await activate('展开侧栏')
    await page.locator('.rail-dialog').waitFor()
    await inspect(page, 'phone-rail')
    await activate('关闭', page.locator('.rail-dialog'))
    await activate('本地便签')
    await page.getByRole('textbox', { name: '本地便签' }).waitFor()
    await activate('返回工作区')
    await posts(page, note).waitFor()
  }
  await activate('摸鱼游戏')
  await page.locator('.game-library .row-party').waitFor()
  await inspect(page, device + '-games')
  assert.ok(
    await page.locator('.game-library .library-heading').evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
  )
  if (!wiki) {
    await page.locator('.cx-extensions button').filter({ hasText: '工作区指南' }).click()
    await page.getByRole('dialog', { name: '工作区指南' }).waitFor()
    await page.keyboard.press('Escape')
    await page.locator('.cx-extensions button').filter({ hasText: '本地便签' }).click()
    await activate('返回工作区')
  }
  await activate('树洞广场')
  await posts(page, note).waitFor()
  phase = device + ' search and focus'
  const search = page.getByLabel('搜索树洞', { exact: true })
  if (mobile) await activate('打开搜索')
  else await page.keyboard.press('/')
  await page.locator(':focus[aria-label="搜索树洞"]').waitFor()
  await search.fill('橘猫')
  await search.press('Enter')
  await page.locator('.posts[aria-busy=false] .post').filter({ hasText: note }).waitFor()
  await page.locator('.posts .post').nth(1).waitFor({ state: 'hidden' })
  await search.press('Escape')
  await page.locator('.posts .post').nth(1).waitFor()
  if (mobile) await page.setViewportSize(viewport)

  phase = device + ' write and read'
  await activate('写树洞')
  const field = page.getByLabel('树洞正文', { exact: true })
  await field.fill('今天的记录 ')
  await field.press('/')
  assert.equal(await field.inputValue(), '今天的记录 /')
  const content = '今天的记录 / ' + (mobile ? '山间晚风' : '黄昏微光')
  await field.fill(content)
  await inspect(page, device + '-compose')
  if (!mobile) {
    phase = 'private notes over an unpublished draft'
    await page.keyboard.press('F8')
    const scratch = page.getByRole('textbox', { name: '本地便签' })
    await scratch.waitFor()
    assert.equal(await scratch.inputValue(), '')
    assert.equal(await page.getByText(localText, { exact: true }).count(), 0)
    assert.ok(!(await field.isVisible()))
    await page.keyboard.press('F8')
    await field.waitFor()
    assert.equal(await field.inputValue(), content)
    phase = device + ' publishing'
  }
  await activate('匿名发布')
  const written = posts(page, content)
  await written.waitFor()
  await activate('查看评论', written)
  const detail = page.getByRole('dialog', { name: '树洞详情' })
  await detail.locator('.full .content').getByText(content, { exact: true }).waitFor()
  await detail.locator('.conversation[aria-busy=false]').waitFor()
  await draft.fill('这是一条回复')
  if (mobile) await activate('发送', detail)
  else await draft.press('Control+Enter')
  await detail.locator('.reply .content').filter({ hasText: '这是一条回复' }).waitFor()
  await activate('关闭', detail)
  await activate('收藏', written)
  await button(written, '取消收藏').waitFor()
  await activate('我的收藏')
  await written.waitFor()
  await posts(page, note).waitFor({ state: 'hidden' })
  await activate('树洞广场')
  await posts(page, note).waitFor()
  phase = device + ' switching and logout'
  if (mobile) await switchTo(secondary)
  else await activate(secondary, page.locator('.rail'))
  await posts(page, other).waitFor()
  assert.ok(!(await page.locator('body').innerText()).includes(note))
  await activate('刷新树洞')
  await page.locator('.posts[aria-busy=false]').waitFor()
  await switchTo(primary)
  await written.waitFor()
  assert.ok(!(await page.locator('body').innerText()).includes(other))
  await activate('个人菜单')
  await activate('退出登录')
  await gate()
  await page.reload()
  await gate()
  assert.deepEqual(errors, [])
  await page.context().close()
  console.log(
    'PASS',
    theme,
    device,
    'invite gate, navigation, search, composer, detail, saved posts, community isolation and logout',
  )
}

try {
  await seed()
  await exercise(false)
  await exercise(true)
} catch (err) {
  // Raw browser call logs may include the fields used during authentication.
  const line = err.stack?.match(/workspace-browser\.mjs:(\d+):\d+/)?.[1]
  throw new Error('Workspace check failed during ' + phase + ' (' + err.name + ', line ' + line + ')')
} finally {
  if (snapshots) console.log('Local UI previews at', snapshots)
  await browser.close()
  server.close()
}
