// Verify the Codex local review panel and thread controls at desktop and phone widths.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chromium } from 'playwright-core'
import { createLocalServer } from '../server/local.js'
import { creationCode } from './invite-fixtures.mjs'

const invite = creationCode()
const credentials = { username: 'local-' + creationCode().slice(0, 10), password: creationCode() }
const content = '编辑器布局回环：桌面与手机窗口都应保留可用的标题和操作图标。'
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
  const result = await post('communities/' + profile.communities[0].id + '/posts', {
    content,
    category: '日常',
  })
  assert.equal(result.status(), 200, 'fixture post creation failed with HTTP ' + result.status())
  await context.close()
}

async function inspectThread(page, width) {
  const detail = page.getByRole('dialog', { name: '树洞详情' })
  const layout = await detail.evaluate((el) => {
    const box = (node) => {
      const r = node.getBoundingClientRect()
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }
    }
    const heading = el.querySelector('.modal-heading')
    const title = el.querySelector('.thread-title')
    const chatTools = el.querySelector('.chat-tools')
    const form = el.querySelector('.comment-form')
    const controls = form
      ? [...form.querySelectorAll('textarea, .codex-tools button, button.primary')].filter(
          (node) => getComputedStyle(node).display !== 'none',
        )
      : []
    return {
      viewport: innerWidth,
      heading: box(heading),
      title: box(title),
      chatTools: chatTools && getComputedStyle(chatTools).display !== 'none' ? box(chatTools) : null,
      controls: controls.map(box),
      form: box(form),
    }
  })
  assert.equal(layout.viewport, width)
  assert.ok(layout.heading.width > 0, 'thread heading must remain visible')
  if (layout.chatTools) {
    assert.ok(layout.chatTools.left >= layout.heading.left - 1, 'thread actions start inside the heading')
    assert.ok(layout.chatTools.right <= layout.heading.right + 1, 'thread actions stay inside the heading')
    assert.ok(
      Math.abs(
        layout.title.top + layout.title.height / 2 - (layout.chatTools.top + layout.chatTools.height / 2),
      ) < 8,
      'thread title and actions must remain on one aligned row',
    )
    assert.ok(layout.title.right <= layout.chatTools.left + 2, 'thread title must not overlap its action icons')
  }
  assert.ok(layout.controls.length >= 4, 'comment editor and its operation controls must be visible')
  for (const control of layout.controls) {
    assert.ok(control.left >= layout.form.left - 1, 'editor control must not overflow left')
    assert.ok(control.right <= layout.form.right + 1, 'editor control must not overflow right')
    assert.ok(
      control.top >= layout.form.top - 1 && control.bottom <= layout.form.bottom + 1,
      'editor control must fit vertically',
    )
  }
  const panel = detail.locator('.cx-review')
  if (width >= 1100) {
    await panel.waitFor()
    const reviewBox = await panel.evaluate((el) => ({
      width: el.clientWidth,
      scrollWidth: el.scrollWidth,
      headerWidth: el.querySelector('.cx-review-head').clientWidth,
      headerScrollWidth: el.querySelector('.cx-review-head').scrollWidth,
    }))
    assert.ok(reviewBox.width > 0, 'review panel must have a visible width')
    assert.ok(reviewBox.scrollWidth <= reviewBox.width + 1, 'review panel must not overflow horizontally')
    assert.ok(
      reviewBox.headerScrollWidth <= reviewBox.headerWidth + 1,
      'review title and header controls must fit',
    )
  } else {
    assert.equal(await panel.count(), 0, 'phone layout hides the review panel')
    assert.equal(
      await button(detail, '打开代码审阅').isVisible(),
      false,
      'phone layout hides the review toggle',
    )
  }
}

async function exercise(width, height, phone) {
  phase = width + 'px login'
  const context = await browser.newContext({
    viewport: { width, height },
    isMobile: phone,
    hasTouch: phone,
    locale: 'zh-CN',
    reducedMotion: 'reduce',
  })
  if (width >= 1100) await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin })
  const page = await context.newPage()
  page.setDefaultTimeout(12000)
  await page.route('**/*', (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
  )
  const activate = async (name, scope = page) => {
    const target = button(scope, name)
    if (phone) await target.tap()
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
  const card = page.locator('.feed .post').filter({ hasText: content }).first()
  await card.waitFor()
  phase = width + 'px open thread'
  await activate('查看评论', card)
  const detail = page.getByRole('dialog', { name: '树洞详情' })
  await detail.locator('.conversation[aria-busy=false]').waitFor()
  await detail.locator('.thread-title h2').getByText(content, { exact: true }).waitFor()

  if (width >= 1100) {
    phase = width + 'px open and operate review panel'
    await activate('打开代码审阅', detail)
    const panel = detail.locator('.cx-review')
    await panel.waitFor()
    await panel.locator('.cx-review-title strong').getByText('Review', { exact: true }).waitFor()
    await inspectThread(page, width)

    const fileHead = panel.locator('.cx-review-filehead')
    const previous = button(panel, '上一个变更')
    const next = button(panel, '下一个变更')
    phase = width + 'px review next change'
    await next.click()
    const firstChange = panel.locator('.cx-review-line[aria-current="true"]')
    await firstChange.waitFor()
    const firstText = await firstChange.evaluate((el) => el.textContent)
    phase = width + 'px review next and previous change'
    await next.click()
    await page.waitForFunction(
      (text) => document.querySelector('.cx-review-line[aria-current="true"]')?.textContent !== text,
      firstText,
    )
    const secondChange = panel.locator('.cx-review-line[aria-current="true"]')
    await secondChange.waitFor()
    const secondText = await secondChange.evaluate((el) => el.textContent)
    assert.notEqual(secondText, firstText, 'next change must select a different diff row')
    await previous.click()
    await page.waitForFunction(
      (text) => document.querySelector('.cx-review-line[aria-current="true"]')?.textContent === text,
      firstText,
    )
    await expectCurrentRow(panel, firstText)

    assert.equal(await fileHead.getAttribute('aria-expanded'), 'true')
    phase = width + 'px review folding disables navigation'
    await fileHead.click()
    assert.equal(await fileHead.getAttribute('aria-expanded'), 'false')
    assert.equal(await previous.isDisabled(), true, 'folding the file disables previous change')
    assert.equal(await next.isDisabled(), true, 'folding the file disables next change')
    assert.equal(await panel.getByRole('table').count(), 0, 'file diff must fold')
    await fileHead.click()
    assert.equal(await fileHead.getAttribute('aria-expanded'), 'true')
    assert.equal(await previous.isDisabled(), false)
    assert.equal(await next.isDisabled(), false)

    phase = width + 'px review file switch'
    const testFile = panel
      .locator('.cx-review-files .cx-review-file')
      .filter({ hasText: 'tests/test_kv_cache.py' })
    await testFile.click()
    assert.equal(await testFile.getAttribute('aria-pressed'), 'true')
    await panel.getByRole('table', { name: 'tests/test_kv_cache.py 差异' }).waitFor()
    assert.equal(
      await panel.locator('.cx-review-line[aria-current="true"]').count(),
      0,
      'switching files clears selected row',
    )
    phase = width + 'px review source copy'
    await activate('复制修改后的文件', panel)
    await panel.getByRole('status').getByText('已复制 tests/test_kv_cache.py', { exact: true }).waitFor()
    const copied = await page.evaluate(() => navigator.clipboard.readText())
    assert.ok(copied.includes('def test_uses_kv_heads_and_cache_dtype():'))
    assert.ok(!copied.includes('def estimate_gib(shape, batch, tokens):'), 'copy omits deleted source lines')

    await activate('关闭 Review', panel)
    await panel.waitFor({ state: 'detached' })
    await activate('打开代码审阅', detail)
    await panel.waitFor()
    await page.keyboard.press('Escape')
    await detail.waitFor({ state: 'hidden' })
  } else {
    phase = width + 'px phone heading and editor layout'
    await inspectThread(page, width)
    await page.keyboard.press('Escape')
    await detail.waitFor({ state: 'hidden' })
  }

  phase = width + 'px return button'
  await activate('查看评论', card)
  await detail.waitFor()
  await activate('返回列表', detail)
  await detail.waitFor({ state: 'hidden' })
  await context.close()
  console.log('PASS', width + 'px', 'review and thread controls')
}

async function expectCurrentRow(panel, text) {
  await panel.locator('.cx-review-line[aria-current="true"]').filter({ hasText: text }).waitFor()
}

try {
  await seed()
  await exercise(1440, 900, false)
  await exercise(1100, 900, false)
  await exercise(390, 844, true)
} catch (err) {
  throw new Error('Review check failed during ' + phase + ' (' + err.name + ')')
} finally {
  await browser.close()
  server.close()
}
