import { once } from 'node:events'
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

export async function openBrowserPreviewWorkspace(staticRoot, workspacePrefix) {
  await readFile(join(staticRoot, 'test/fixtures/browser-preview.html'))
  const { chromium } = await import(process.env.PLAYWRIGHT_CORE_PATH || 'playwright-core')
  const scratch = await realpath(process.env.QA_SCRATCH_DIR || tmpdir())
  const root = await mkdtemp(join(scratch, workspacePrefix))
  if (dirname(root) !== scratch) throw Error('浏览器测试目录必须位于临时工作区内')
  // API 模块加载时读取工作区路径，先设定临时目录和离线模型配置。
  Object.assign(process.env, { DOCX_DATA_DIR: root, MODEL_API_KEY: '' })

  let server, browser
  async function close() {
    try {
      await browser?.close()
    } finally {
      if (server?.listening) {
        server.closeAllConnections()
        await new Promise(done => server.close(done))
      }
      await rm(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 })
    }
  }

  try {
    const { createApiMiddleware } = await import('../server/api.mjs')
    server = createServer(createApiMiddleware({ staticRoot }))
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    return {
      origin: `http://127.0.0.1:${server.address().port}`,
      async launchBrowser() {
        browser = await chromium.launch({
          executablePath: process.env.CHROME_PATH,
          headless: true,
          args: ['--disable-background-networking'],
        })
        return browser
      },
      close,
    }
  } catch (error) {
    await close()
    throw error
  }
}
