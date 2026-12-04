import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { serveAdminPage } from './admin-page.ts'
import { createAccountService } from './service.ts'

const env = process.env
const host = env.ACCOUNT_HOST ?? '127.0.0.1'
const port = Number(env.ACCOUNT_PORT ?? 5180)
const mysqlUrl = env.MYSQL_URL?.trim()
if (!mysqlUrl) throw new Error('请配置 MYSQL_URL，账户服务需要 MySQL。')

const publicUrl = URL.parse(env.ACCOUNT_PUBLIC_ORIGIN?.trim() ?? '')
const loopback = ['127.0.0.1', '::1']
const loopbackOrigin = host === '::1' ? '[::1]' : host
const localHttp = loopback.includes(host) && publicUrl?.origin === 'http://' + loopbackOrigin + ':' + port
if (
  !publicUrl ||
  (publicUrl.protocol !== 'https:' && !localHttp) ||
  publicUrl.username ||
  publicUrl.password ||
  publicUrl.pathname !== '/' ||
  publicUrl.search ||
  publicUrl.hash
) {
  throw new Error('ACCOUNT_PUBLIC_ORIGIN 须使用 HTTPS；仅在本机回环监听且地址与端口匹配时允许 HTTP。')
}

if (!env.ADMIN_PASSWORD) throw new Error('请在 .env 配置 ADMIN_PASSWORD。')

const service = await createAccountService({
  mysqlUrl,
  mysqlCaFile: env.MYSQL_CA_FILE,
  adminEmail: env.ADMIN_EMAIL,
  adminPassword: env.ADMIN_PASSWORD,
  allowShortAdminPassword: localHttp,
  publicOrigin: publicUrl.origin,
  tokensPerPoint: env.TOKENS_PER_POINT === undefined ? undefined : Number(env.TOKENS_PER_POINT),
  trialTokens: Number(env.TRIAL_TOKENS ?? 0),
  apiKey: env.MODEL_API_KEY?.trim() || undefined,
  baseUrl: env.MODEL_BASE_URL?.trim() || undefined,
  model: env.MODEL_ID?.trim() || undefined,
})
const adminDirectory = fileURLToPath(new URL('../../admin/dist', import.meta.url))
const server = createServer(serveAdminPage(adminDirectory, service.handle))
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () =>
    server.close(async () => {
      await service.close()
      process.exitCode = 0
    }),
  )
}
server.listen(port, host, () => console.log(`Pi DOCX Studio account service: ${host}:${port}`))
