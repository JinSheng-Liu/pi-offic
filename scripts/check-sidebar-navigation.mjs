import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = await mkdtemp(join(tmpdir(), 'studio-sidebar-'))
let app, browser

try {
  process.env.PI_DOCX_DATA_DIR = root
  const { createApiMiddleware } = await import('../server/api.mjs')
  app = createServer(createApiMiddleware({ staticRoot: resolve(process.argv[2] || 'dist') }))
  app.listen(0, '127.0.0.1')
  await once(app, 'listening')
  const origin = `http://127.0.0.1:${app.address().port}`
  const savedName = '侧栏回归合成文稿.docx'
  const create = await fetch(`${origin}/api/documents?name=${encodeURIComponent(savedName)}`, { method: 'POST' })
  assert.equal(create.status, 201)

  const { chromium } = await import(process.env.PI_PLAYWRIGHT_CORE || 'playwright-core')
  browser = await chromium.launch({
    executablePath: process.env.PI_CHROME,
    headless: true,
    args: ['--disable-background-networking'],
  })

  async function openPage(width) {
    const page = await browser.newPage({ viewport: { width, height: 900 } })
    page.setDefaultTimeout(6000)
    await page.route('**/*', route =>
      route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort(),
    )
    await page.goto(origin)
    return page
  }

  async function checkDocumentSidebar(page) {
    const sidebar = page.locator('#studio-sidebar')
    for (const name of ['新文稿任务', '管理排版模板', '文序 · 新任务']) {
      assert.equal(await sidebar.getByRole('button', { name, exact: true }).count(), 0)
    }
    const navigation = sidebar.getByRole('navigation', { name: '工作区导航' })
    const outline = navigation.getByRole('button', { name: '展开或收起文档目录' })
    await outline.waitFor()
    assert.equal(await navigation.getByRole('button').count(), 1)
    return outline
  }

  const desktop = await openPage(1440)
  const expand = desktop.getByRole('button', { name: '展开文稿列表', exact: true })
  const collapse = desktop.getByRole('button', { name: '收起侧边栏', exact: true })
  const backdrop = desktop.locator('.sidebar-backdrop')
  await desktop.getByRole('button', { name: '新文稿任务' }).waitFor()
  await desktop.getByRole('button', { name: '管理排版模板' }).waitFor()
  await collapse.click()
  await desktop.getByRole('button', { name: '新建空白文稿', exact: true }).click()
  await desktop.locator('.main-column .docx-page').first().waitFor()
  await expand.click()
  await backdrop.waitFor()
  const outline = await checkDocumentSidebar(desktop)
  await collapse.click()
  await backdrop.waitFor({ state: 'hidden' })
  const wasExpanded = await outline.getAttribute('aria-expanded')
  await outline.click()
  assert.equal(await outline.getAttribute('aria-expanded'), wasExpanded === 'true' ? 'false' : 'true')
  await desktop.getByRole('button', { name: '引用排版模板' }).click()
  await desktop.getByRole('button', { name: '管理模板', exact: true }).click()
  await desktop.getByRole('button', { name: '返回文稿', exact: true }).click()
  assert.equal(await collapse.count(), 0, '从模板库返回文稿时，左侧抽屉应保持收起')
  await backdrop.waitFor({ state: 'hidden' })
  await desktop.getByRole('button', { name: '返回', exact: true }).click()
  assert.equal(await expand.count(), 1, '返回首页应保留桌面侧栏收起偏好')
  await desktop.getByRole('button', { name: '新文稿任务' }).waitFor()
  await desktop.getByRole('button', { name: '管理排版模板' }).waitFor()
  await expand.click()
  await desktop.locator('.sidebar-doc-btn').filter({ hasText: '侧栏回归合成文稿' }).click()
  await desktop.locator('.main-column .docx-page').first().waitFor()
  assert.equal(await expand.count(), 1, '从最近文稿进入编辑器应显示收起的侧栏')
  await backdrop.waitFor({ state: 'hidden' })

  const mobile = await openPage(390)
  const trigger = mobile.getByRole('button', { name: '展开文稿列表与导航', exact: true })
  await mobile.getByRole('button', { name: '新建空白文稿', exact: true }).click()
  await trigger.click()
  const drawer = mobile.getByRole('dialog', { name: '主导航与文稿' })
  const close = drawer.getByRole('button', { name: '收起侧边栏', exact: true })
  await drawer.waitFor()
  await checkDocumentSidebar(mobile)
  assert.equal(await close.evaluate(button => document.activeElement === button), true)
  assert.equal(await mobile.locator('.app-layout > .main-column').evaluate(workspace => workspace.inert), true)
  await mobile.keyboard.press('Shift+Tab')
  const settings = drawer.getByRole('button', { name: '模型服务设置', exact: true })
  assert.equal(await settings.evaluate(button => document.activeElement === button), true)
  await mobile.keyboard.press('Tab')
  assert.equal(await close.evaluate(button => document.activeElement === button), true)
  await mobile.keyboard.press('Escape')
  await drawer.waitFor({ state: 'hidden' })
  assert.equal(await trigger.evaluate(button => document.activeElement === button), true)

  await trigger.click()
  await settings.click()
  const settingsDialog = mobile.getByRole('dialog', { name: '模型设置', exact: true })
  await settingsDialog.waitFor()
  await mobile.keyboard.press('Escape')
  await settingsDialog.waitFor({ state: 'hidden' })
  await drawer.waitFor()
  await mobile.locator('.sidebar-backdrop').click({ position: { x: 360, y: 20 } })
  await drawer.waitFor({ state: 'hidden' })
  assert.equal(await trigger.evaluate(button => document.activeElement === button), true)
  await mobile.getByRole('button', { name: '更多选项', exact: true }).click()
  await mobile.getByRole('menuitem', { name: '返回首页' }).click()
  await mobile.getByRole('button', { name: '新建空白文稿', exact: true }).waitFor()
  console.log('Sidebar navigation, desktop preference, and mobile drawer focus passed.')
} finally {
  await browser?.close()
  if (app?.listening) {
    app.closeAllConnections()
    await new Promise(done => app.close(done))
  }
  await rm(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 })
}
