import { readFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { extname, join } from 'node:path'

const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
}

export function serveAdminPage(
  directory: string,
  api: (req: IncomingMessage, res: ServerResponse) => Promise<void> | void,
) {
  return async (req: IncomingMessage, res: ServerResponse) => {
    const url = URL.parse(req.url ?? '', 'http://localhost')
    if (!url) {
      res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
      res.end('请求地址无效。')
      return
    }
    const { pathname } = url
    if (!['GET', 'HEAD'].includes(req.method ?? '')) {
      await api(req, res)
      return
    }
    if (pathname === '/admin') {
      res.writeHead(308, { location: '/admin/' })
      res.end()
      return
    }
    const asset = /^\/admin\/assets\/([a-z0-9][a-z0-9._-]*\.(?:js|css))$/iu.exec(pathname)
    const entry = /^\/admin\/(?:(?:login|feedback)\/?|users(?:\/[a-f0-9-]{36})?\/?)?$/iu.test(pathname)
    if (!entry && !asset) {
      await api(req, res)
      return
    }

    const file = entry ? join(directory, 'index.html') : join(directory, 'assets', asset![1])
    try {
      const body = await readFile(file)
      res.writeHead(200, {
        'content-type': types[extname(file)] || 'application/octet-stream',
        'cache-control': entry ? 'no-store' : 'public, max-age=31536000, immutable',
        'content-security-policy':
          "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'",
        'x-content-type-options': 'nosniff',
      })
      res.end(req.method === 'HEAD' ? undefined : body)
    } catch (error: any) {
      const missingEntry = entry && error?.code === 'ENOENT'
      res.writeHead(missingEntry ? 503 : error?.code === 'ENOENT' ? 404 : 500, {
        'content-type': 'text/plain; charset=utf-8',
        'cache-control': 'no-store',
      })
      res.end(missingEntry ? '后台尚未构建，请先运行 npm run build:admin。' : '无法读取后台页面资源。')
    }
  }
}
