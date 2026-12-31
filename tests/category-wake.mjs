// A real touch after idle should load only the selected category.
// Run against a previous build with --baseline to see both old and new queries.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chromium } from 'playwright-core'
import { createLocalServer } from '../server/local.js'
import { creationCode } from './invite-fixtures.mjs'

const baseline = process.argv.includes('--baseline')
const grant = creationCode()
const server = createLocalServer({
  dbPath: ':memory:',
  creationCodes: [grant],
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const origin = 'http://127.0.0.1:' + server.address().port
const browser = await chromium.launch()
const page = await browser.newPage({
  locale: 'zh-CN',
  viewport: { width: 360, height: 740 },
  isMobile: true,
  hasTouch: true,
})
const calls = [],
  errors = []
page.on('pageerror', (e) => errors.push(e.name))
await page.route('**/*', (route) => {
  const url = new URL(route.request().url())
  if (url.origin !== origin) return route.abort()
  if (url.pathname.endsWith('/posts'))
    calls.push(url.searchParams.get('filter') === 'saved' ? '收藏' : url.searchParams.get('category') || '全部')
  if (url.pathname.endsWith('/notifications')) calls.push('通知')
  return route.continue()
})
await page.addInitScript(() => {
  const fetch = window.fetch
  const pending = new Set()
  window.fetch = (...args) => {
    const call = fetch(...args)
    const done = call.then((res) => res.clone().text()).catch(() => {})
    pending.add(done)
    done.finally(() => pending.delete(done))
    return call
  }
  window.flushRequests = async () => {
    while (pending.size) await Promise.all([...pending])
  }
})
async function settle() {
  await page.waitForTimeout(40)
  await page.evaluate(() => window.flushRequests())
  await page.waitForTimeout(40)
}
async function post(path, data) {
  const response = await page.request.post(origin + '/api/' + path, {
    headers: { origin },
    data,
  })
  assert.equal(response.status(), 200)
  return response.json()
}
try {
  const owner = await post('register', {
    username: 'category-wake',
    password: creationCode(),
    avatar: 3,
    inviteCode: grant,
    communityName: '分类实测',
  })
  const path = 'communities/' + owner.communities[0].id + '/posts'
  for (const category of ['日常', '吐槽', '心事']) {
    await post(path, { content: '分类实测' + category, category })
  }
  await page.clock.install({ time: new Date() })
  await page.goto(origin)
  await page.locator('.post').first().waitFor()
  await page.clock.pauseAt(new Date((await page.evaluate(() => Date.now())) + 1200))
  await settle()
  assert.deepEqual(calls.splice(0).sort(), ['全部', '通知'].sort())
  let previous = '全部'
  async function wake(name, key) {
    const target = page.locator('.pills').getByRole('button', { name, exact: true })
    await page.clock.fastForward(65_000)
    await settle()
    // Let the previous navigation finish focusing the list before the
    // next keyboard gesture. The animation frame clock is paused here.
    if (key) await target.focus()
    calls.length = 0
    if (key) await page.keyboard.press(key)
    else {
      const box = await target.boundingBox()
      await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
    }
    await settle()
    const category = key === 'Tab' ? previous : name
    console.log(key || 'touch', previous, '→', category, calls)
    const expected = baseline || previous !== category ? [category, '通知'] : ['通知']
    if (baseline && previous !== category) expected.push(previous)
    assert.deepEqual(calls.splice(0).sort(), expected.sort())
    assert.equal(await page.locator('.pills [aria-pressed=true]').innerText(), category)
    assert.equal(await page.locator('.post').count(), 1)
    assert.ok((await page.locator('.post').innerText()).includes('分类实测' + category))
    previous = category
  }
  for (const category of ['日常', '吐槽', '心事']) await wake(category)
  await wake('心事')
  await wake('日常', 'Tab')
  await wake('日常', 'Enter')
  await wake('吐槽', 'Space')
  for (const [name, current, next, key] of [
    ['我的收藏', '吐槽', '收藏'],
    ['树洞广场', '收藏', '全部', 'Enter'],
    ['树洞广场', '全部', '全部', 'Space'],
    ['摸鱼游戏', '全部', ''],
  ]) {
    const target = page.getByRole('button', { name, exact: true }).first()
    await page.clock.fastForward(65_000)
    await settle()
    // Let the previous navigation finish focusing the list before the
    // next keyboard gesture. The animation frame clock is paused here.
    if (key) await target.focus()
    calls.length = 0
    if (key) await page.keyboard.press(key)
    else {
      const box = await target.boundingBox()
      await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
    }
    await settle()
    const lists = calls.filter((kind) => kind !== '通知')
    console.log(key || 'touch', current, '→', name, lists)
    const expected = next ? [next] : []
    assert.deepEqual(lists.sort(), expected.sort())
  }
  await page.locator('.game-library').waitFor()
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
  server.close()
}
