import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AccountClient } from '../accounts/client.ts'
import { sampleFrontMatterRegions } from '../document/front-matter/sample-front-matter.ts'
import { supplementTemplateSpecification } from '../document/templates/specification/template-spec-model.ts'
import { readTemplateSpecification } from '../document/templates/specification/template-specification.ts'
import { extractTemplateFromInspection } from '../document/templates/template-extract.ts'
import { inspect, problem } from '../engine.ts'
import { checkTemplateId } from '../layout-templates.ts'
import type { ModelSettingsConfig } from '../pi/pi.types.ts'
import { API_PREFIX, buildConfiguredModel, readRequestBody, readRequestJson, sendJson } from './http-utils.ts'

export interface TemplateRoutesDeps {
  store: any
  templates: any
  modelSettings: ModelSettingsConfig
  accountClient?: AccountClient
}

export async function handleTemplateRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  deps: TemplateRoutesDeps,
): Promise<boolean> {
  const { pathname } = url
  const { store, templates, modelSettings, accountClient } = deps

  if (pathname === `${API_PREFIX}/templates`) {
    if (req.method === 'GET') {
      sendJson(res, 200, { templates: await templates.list() })
      return true
    }
    if (req.method === 'POST') {
      sendJson(res, 201, await templates.save(await readRequestJson(req)))
      return true
    }
    throw problem('模板请求方法不支持', 405)
  }

  const extractPaths = [
    `${API_PREFIX}/templates/extract`,
    `${API_PREFIX}/templates/extract-draft`,
    `${API_PREFIX}/templates/extract-local-sample`,
  ]
  if (extractPaths.includes(pathname)) {
    if (req.method !== 'POST') throw problem('模板提取仅支持 POST 请求', 405)
    const isLocalSample = pathname.endsWith('/extract-local-sample')
    const contentType = String(req.headers['content-type'] || '')
    const docxMime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    if (isLocalSample && !contentType.startsWith(docxMime)) {
      throw problem('请上传 DOCX 排版样板', 415)
    }

    let bytes: Uint8Array
    let name: string
    let source: { documentId: string; revision: number } | undefined

    if (contentType.startsWith(docxMime)) {
      bytes = await readRequestBody(req, 20 * 1024 * 1024)
      if (!bytes.length) throw problem('上传的样板 DOCX 文件为空')
      name = url.searchParams.get('name') || ''
    } else {
      const body = await readRequestJson(req)
      const documentId = checkTemplateId(body?.documentId)
      const meta = await store.metadata(documentId)
      if (body.revision !== undefined && body.revision !== meta.revision) {
        throw problem('当前文档版本已变化，请重新加载后再提取', 409)
      }
      bytes = await store.bytes(documentId, meta.revision)
      name = meta.name
      source = { documentId, revision: meta.revision }
    }

    const inspected = await inspect(bytes)
    const specification = readTemplateSpecification(inspected)
    const settings: ModelSettingsConfig & { fetch?: typeof fetch } = { ...modelSettings }

    if (!isLocalSample && specification.pending.length) {
      if (accountClient) {
        const model = await accountClient.requireUser(req).catch(() => undefined)
        if (model) settings.model = model
        else settings.apiKey = ''
        settings.fetch = accountClient.modelFetch(req)
      }
      await supplementTemplateSpecification(specification, settings, buildConfiguredModel(settings))
    }

    const extracted = extractTemplateFromInspection(inspected, name, bytes, specification)
    if (sampleFrontMatterRegions(bytes).length) {
      extracted.frontMatterSource = await store.saveSampleSource(bytes)
    }

    if (isLocalSample) {
      sendJson(res, 200, {
        name: extracted.name,
        rules: extracted.rules,
        ...(extracted.frontMatterSource ? { frontMatterSource: extracted.frontMatterSource } : {}),
        omitted: extracted.issues.filter((issue: any) => issue.state !== 'source').length,
        unresolvedRequirements: extracted.unresolvedRequirements,
        requirementDetails: extracted.requirementDetails,
        unusableLinkedDirectory: extracted.unusableLinkedDirectory,
      })
      return true
    }

    if (pathname.endsWith('/extract-draft')) {
      sendJson(res, 200, { ...extracted, ...(source ? { source } : {}) })
      return true
    }

    const saved = await templates.save(extracted)
    sendJson(res, 201, { ...extracted, ...saved, ...(source ? { source } : {}) })
    return true
  }

  const templateRoute = pathname.match(/^\/api\/templates\/([^/]+)$/u)
  if (templateRoute) {
    const id = checkTemplateId(templateRoute[1])
    if (req.method === 'PUT') {
      const input = await readRequestJson(req)
      sendJson(res, 200, await templates.save(input, id, input?.version))
      return true
    }
    if (req.method === 'DELETE') {
      await templates.remove(id, Number(url.searchParams.get('version')))
      sendJson(res, 200, { ok: true })
      return true
    }
    throw problem('模板请求方法不支持', 405)
  }

  return false
}
