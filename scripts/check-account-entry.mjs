import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join, relative } from 'node:path'
import { createAccountService } from '../server/accounts/service.mjs'
import { serveAdminPage } from '../server/accounts/admin-page.mjs'
import { openTestAccounts } from '../test/helpers/account-store.mjs'
import { paragraphDocument } from '../test/helpers/docx-fixture.mjs'

const email = 'workbench-test@example.invalid'
const secondEmail = 'workbench-second@example.invalid'
const password = 'synthetic browser test password'
const document = '账户门禁测试稿.docx'
const temporary = join(process.cwd(), 'tmp')
await mkdir(temporary, { recursive: true })
const root = await mkdtemp(join(temporary, 'studio-account-entry-'))
let accounts, workspace, browser, service, dev

async function close(server) {
  if (!server?.listening) return
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
}

try {
  service = await createAccountService({
    store: openTestAccounts(),
    adminEmail: 'admin-test@example.invalid',
    adminPassword: password,
    apiKey: 'synthetic-model-key',
    fetcher: async () => { throw new Error('零余额时不应调用模型') },
  })
  accounts = createServer(serveAdminPage(join(process.cwd(), 'admin/dist'), service.handle)).listen(0, '127.0.0.1')
  await once(accounts, 'listening')
  process.env.ACCOUNT_SERVICE_URL = 'http://127.0.0.1:' + accounts.address().port
  process.env.DOCX_DATA_DIR = root
  const { startServer } = await import('../server/api.mjs')
  workspace = startServer({ port: 0 })
  await once(workspace, 'listening')
  const url = 'http://127.0.0.1:' + workspace.address().port
  const { chromium } = await import(process.env.PLAYWRIGHT_CORE_PATH || 'playwright-core')
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, headless: true })
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true })
  const page = await context.newPage()
  page.setDefaultTimeout(10000)
  const errors = []
  const localRequests = []
  const chatResults = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('request', request => {
    if (new URL(request.url()).pathname.startsWith('/api/documents')) localRequests.push(request.url())
  })
  page.on('response', response => {
    if (response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith('/chat')) {
      chatResults.push(response.status())
    }
  })
  const heading = name => page.getByRole('heading', { name, exact: true })
  const button = name => page.getByRole('button', { name, exact: true })
  const registerTab = page.getByRole('tab', { name: '注册账户', exact: true })
  const signIn = async (action, autofill, accountEmail = email) => {
    await page.getByLabel('邮箱', { exact: true }).fill(accountEmail)
    const secret = page.getByLabel('密码', { exact: true })
    assert.equal(await secret.getAttribute('autocomplete'), autofill)
    await secret.fill(password)
    await button(action).click()
  }

  await page.goto(url)
  await heading('登录文序').waitFor()
  assert.equal(await page.locator('.app-layout').count(), 0)
  assert.equal(localRequests.length, 0)
  await registerTab.click()
  await heading('注册文序账户').waitFor()
  await signIn('注册并进入', 'new-password')
  const badge = page.getByRole('button', { name: /^我的账户：/u })
  await badge.waitFor()
  assert.match(await badge.getAttribute('aria-label'), /，0\.00 积分$/u)

  const feedbackText = '导出后页码仍需核对。\n第二行 <文本>。'
  const feedbackTrigger = button('反馈')
  const feedbackForm = page.getByRole('dialog', { name: '意见反馈' })
  for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
    await page.setViewportSize(viewport)
    const controls = page.locator(viewport.width === 390 ? '.mobile-chrome-end' : '.home-chrome-controls')
    const trigger = controls.getByRole('button', { name: '反馈', exact: true })
    const theme = trigger.locator('xpath=following-sibling::*[last()]')
    const [triggerBox, themeBox] = await Promise.all([trigger.boundingBox(), theme.boundingBox()])
    assert.ok(triggerBox && themeBox && triggerBox.x + triggerBox.width <= themeBox.x)
  }
  await feedbackTrigger.focus()
  await feedbackTrigger.press('Enter')
  await feedbackForm.waitFor()
  const feedbackField = feedbackForm.getByLabel('反馈内容')
  assert.equal(await feedbackField.evaluate(el => el === el.ownerDocument.activeElement), true)
  await page.keyboard.press('Escape')
  await feedbackForm.waitFor({ state: 'hidden' })
  assert.equal(await feedbackTrigger.evaluate(el => el === el.ownerDocument.activeElement), true)
  await feedbackTrigger.click()
  await feedbackField.fill(feedbackText)
  await page.route('**/api/account/feedback', route => route.fulfill({
    status: 503, contentType: 'application/json', body: JSON.stringify({ error: '反馈暂未提交，请稍后重试。' }),
  }), { times: 1 })
  await feedbackForm.getByRole('button', { name: '提交反馈' }).click()
  await feedbackForm.getByText('反馈暂未提交，请稍后重试。', { exact: true }).waitFor()
  assert.equal(await feedbackField.inputValue(), feedbackText)
  await context.clearCookies()
  await feedbackForm.getByRole('button', { name: '提交反馈' }).click()
  await heading('登录文序').waitFor()
  await signIn('登录', 'current-password')
  await feedbackTrigger.click()
  assert.equal(await feedbackField.inputValue(), feedbackText)
  await feedbackForm.getByRole('button', { name: '提交反馈' }).click()
  await feedbackForm.getByText('反馈已提交。', { exact: true }).waitFor()
  await feedbackForm.getByRole('button', { name: '完成' }).click()
  const adminUrl = 'http://127.0.0.1:' + accounts.address().port
  assert.equal((await context.request.post(adminUrl + '/api/admin/login', { data: { username: 'admin', password } })).status(), 200)
  const adminPage = await context.newPage()
  await adminPage.goto(adminUrl + '/admin/')
  await adminPage.getByRole('link', { name: '用户反馈' }).click()
  await adminPage.getByRole('heading', { name: '用户反馈' }).waitFor()
  const received = adminPage.getByRole('listitem').filter({ hasText: '导出后页码仍需核对。' })
  await received.getByRole('link', { name: email }).waitFor()
  assert.equal(await received.locator('p').textContent(), feedbackText)
  await adminPage.reload()
  await received.getByRole('link', { name: email }).waitFor()
  await adminPage.close()

  const me = await (await context.request.get(url + '/api/account/me')).json()
  const uploaded = await context.request.post(url + '/api/documents?name=' + encodeURIComponent(document), {
    headers: { 'content-type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'x-studio-workspace': me.user.id },
    data: Buffer.from(paragraphDocument(['这是一份隔离测试文稿。'])),
  })
  assert.equal(uploaded.status(), 201)
  const { id } = await uploaded.json()

  await page.reload()
  await badge.waitFor()
  await page.getByText('账户门禁测试稿', { exact: true }).click()
  const composer = page.getByRole('textbox', { name: '输入排版要求' })
  const send = page.getByRole('button', { name: '发送', exact: true })
  await composer.fill('请总结文档内容。')
  await send.click()
  const dialog = page.getByRole('dialog', { name: email, exact: true })
  try {
    await dialog.getByText(/可用积分不足/u).waitFor()
  } catch (error) {
    console.warn('Browser checkpoint', {
      chatResults, errors, alerts: await page.getByRole('alert').allTextContents(),
      chat: await page.locator('.chat-messages').innerText().catch(() => ''),
    })
    throw error
  }
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  assert.equal(await composer.inputValue(), '请总结文档内容。')
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: '导出', exact: true }).click(),
  ])
  assert.equal(download.suggestedFilename(), document)

  const expiredPrompt = '会话过期时应保留这段要求。'
  await context.clearCookies()
  await composer.fill(expiredPrompt)
  await send.click()
  await heading('登录文序').waitFor()
  assert.ok(chatResults.includes(401))
  await signIn('登录', 'current-password')
  assert.equal(await composer.inputValue(), expiredPrompt)

  // Retaining the mounted editor across expiry must not leave an invisible modal blocking login.
  await page.locator('.app-layout').evaluate(rootElement => {
    const dialog = window.document.createElement('dialog')
    dialog.id = 'account-test-modal'
    rootElement.append(dialog)
    dialog.showModal()
  })
  await context.clearCookies()
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await heading('登录文序').waitFor()
  assert.equal(await page.locator('#account-test-modal[open]').count(), 0)
  await signIn('登录', 'current-password')
  assert.equal(await composer.inputValue(), expiredPrompt)
  const paragraph = page.getByText('这是一份隔离测试文稿。', { exact: true })
  await paragraph.click()
  await page.keyboard.press('End')
  await page.keyboard.insertText('已编辑。')
  await page.getByText('这是一份隔离测试文稿。已编辑。', { exact: true }).waitFor()
  await context.clearCookies()
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await heading('登录文序').waitFor()
  await signIn('登录', 'current-password', secondEmail)
  await page.getByRole('alert').filter({ hasText: '当前工作台有未保存的修改' }).waitFor()
  await signIn('登录', 'current-password')
  await page.getByText('这是一份隔离测试文稿。已编辑。', { exact: true }).waitFor()
  const stale = await context.newPage()
  await stale.goto(url)
  await stale.getByText('账户门禁测试稿', { exact: true }).waitFor()
  await badge.click()
  await dialog.getByRole('button', { name: '退出登录', exact: true }).click()
  await heading('登录文序').waitFor()
  assert.equal(await page.locator('.app-layout').count(), 0)
  await stale.getByRole('heading', { name: '登录文序', exact: true }).waitFor()
  await registerTab.click()
  await signIn('注册并进入', 'new-password', secondEmail)
  await badge.waitFor()
  await page.getByText('账户门禁测试稿', { exact: true }).waitFor({ state: 'hidden' })
  await badge.click()
  const secondDialog = page.getByRole('dialog', { name: secondEmail, exact: true })
  await secondDialog.getByRole('button', { name: '退出登录', exact: true }).click()
  await heading('登录文序').waitFor()
  await signIn('登录', 'current-password')
  await page.getByText('账户门禁测试稿', { exact: true }).click()
  await page.getByText('这是一份隔离测试文稿。已编辑。', { exact: true }).waitFor()
  assert.deepEqual(errors, [])

  await close(workspace)
  const { createServer: createVite } = await import('vite')
  dev = await createVite({ configLoader: 'native', server: { host: '127.0.0.1', watch: null } })
  await dev.listen(0)
  const devUrl = 'http://127.0.0.1:' + dev.httpServer.address().port
  const path = join(root, 'accounts', me.user.id, 'documents', id, 'metadata.json')
  const slash = value => value.replaceAll('\\', '/')
  for (const filePath of ['/' + slash(relative(process.cwd(), path)), '/@fs/' + slash(path)]) {
    assert.equal((await fetch(devUrl + filePath)).status, 403)
  }
  console.log('Verified feedback submission and viewing, registration, saved session, no-credit export, account switching, and private Vite files.')
} finally {
  await dev?.close()
  await browser?.close()
  await close(workspace)
  await close(accounts)
  await service?.close()
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
}
