import { problem } from './document/package.ts'
import { taskIntent } from './document/tasks/task-intent.ts'
import { applyTemplateDecisions, retiredTemplateItems } from './document/templates/layout-template.ts'
import {
  preservesTemplateDirectory,
  retiredSampleRequest,
  retiredSampleRequestMessage,
  sampleTemplateApplication,
  wantsCaptionListPages,
  wantsFormulaSourceRendering,
  wantsTableCaptionPictureRemoval,
} from './document/templates/sample-template.ts'
import { checkTemplateId } from './layout-templates.ts'

const ALLOWED_CHAT_KEYS = new Set([
  'message',
  'revision',
  'selection',
  'sampleTemplate',
  'resumeTaskId',
  'resumeTemplateTaskId',
  'template',
  'templateDecisions',
  'templatePageDecision',
  'directoryLayout',
])

export function validateChatRequest(input: any): Record<string, any> | undefined {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Object.keys(input).some((key) => !ALLOWED_CHAT_KEYS.has(key))
  ) {
    throw problem('任务请求包含不支持的参数，请刷新页面后重试')
  }
  if (typeof input.message !== 'string' || !input.message.trim() || input.message.length > 4000) {
    throw problem('消息需为 1–4000 个字符')
  }
  if (input.directoryLayout !== undefined && typeof input.directoryLayout !== 'boolean') {
    throw problem('目录布局参数无效')
  }
  if (
    retiredSampleRequest(input.message) &&
    (input.sampleTemplate || input.template || taskIntent(input.message).mode === 'read')
  ) {
    throw problem(retiredSampleRequestMessage, 422)
  }
  if (
    input.sampleTemplate !== undefined &&
    (input.template !== undefined || input.resumeTaskId !== undefined || input.resumeTemplateTaskId !== undefined)
  ) {
    throw problem('本次样板不能与模板库或续做同时提交', 422)
  }

  const selection = input.selection
  if (
    selection !== undefined &&
    (!selection ||
      !Number.isSafeInteger(selection.index) ||
      selection.index < 0 ||
      typeof selection.paragraph !== 'string' ||
      selection.paragraph.length > 12_000 ||
      typeof selection.text !== 'string' ||
      !selection.text.trim() ||
      selection.text.length > 500)
  ) {
    throw problem('选区无法核对，请重新选择')
  }

  return selection
}

export async function resolveChatTask(options: {
  input: Record<string, any>
  id: string
  document: Record<string, any>
  previousTask: Record<string, any> | null
  store: any
}) {
  const { input, id, document, previousTask, store } = options
  const resumeId = input.resumeTaskId ?? input.resumeTemplateTaskId
  const continuing = resumeId !== undefined
  const active = continuing ? document.activeTask : null

  if (
    continuing &&
    (!active ||
      active.id !== checkTemplateId(resumeId) ||
      !previousTask ||
      previousTask.taskId !== active.id ||
      (previousTask.currentRevision !== document.revision && previousTask.conversationState !== 'running') ||
      input.template !== undefined)
  ) {
    throw problem('找不到可继续的任务，或工作稿已变化，请重新定位剩余要求', 409)
  }

  if (!continuing && document.activeTask?.state === 'running') {
    await store.finishTask(id, document.activeTask, {
      conversationState: 'paused',
      currentRevision: document.revision,
    })
  }

  const resumed = continuing ? previousTask : null
  const resumedTableWidth = resumed?.scopedTableWidth
  if (
    resumedTableWidth !== undefined &&
    input.message.trim() !== '继续处理剩余要求' &&
    taskIntent(input.message).mode !== 'read'
  ) {
    throw problem('此任务已绑定原表格。请发起新任务以调整表号或处理其他要求。', 422)
  }

  return { active, continuing, resumed, resumedTableWidth }
}

export async function resolveChatTemplate(
  input: Record<string, any>,
  resumed: Record<string, any> | null,
  templates: any,
): Promise<any> {
  let template = resumed?.templateSnapshot
  if (template) {
    template.results = template.results?.filter((item: Record<string, any>) => !retiredTemplateItems.has(item.id))
    if (taskIntent(input.message).mode === 'read') {
      throw problem('当前是只读请求，请不要以继续套版的方式发起。', 422)
    }
    if (input.templateDecisions !== undefined) {
      applyTemplateDecisions(template, input.templateDecisions)
    }
    if (input.templatePageDecision !== undefined) {
      if (
        !template.pageConflict ||
        !['apply', 'skip'].includes(input.templatePageDecision) ||
        (input.templatePageDecision === 'apply' && !template.pageConflict.canApply)
      ) {
        throw problem('页面设置确认已失效，请重新检查任务结果', 409)
      }
      template.pageDecision = input.templatePageDecision
    }
  } else if (input.sampleTemplate !== undefined) {
    template = sampleTemplateApplication(input.sampleTemplate, input.message)
  } else if (input.template !== undefined) {
    const { id: templateId, version, paragraph } = input.template || {}
    if (
      paragraph !== undefined &&
      (!Number.isInteger(paragraph?.index) ||
        paragraph.index < 0 ||
        typeof paragraph.text !== 'string' ||
        !paragraph.text.trim() ||
        paragraph.text.length > 500)
    ) {
      throw problem('模板选区无效，请重新选择段落')
    }

    const removeTableCaptionPictures = wantsTableCaptionPictureRemoval(input.message)
    const renderFormulaSource = wantsFormulaSourceRendering(input.message)
    const preserveToc = preservesTemplateDirectory(input.message)

    if (paragraph && removeTableCaptionPictures) {
      throw problem('移除表题附带的浮动截图需要对整份文档套版，请清除段落选区。', 422)
    }
    if (paragraph && renderFormulaSource) {
      throw problem('转换 LaTeX 公式需要整份文档范围，请清除段落选区。', 422)
    }

    const savedTemplate = await templates.requireVersion(templateId, version)
    if (!Object.keys(savedTemplate.rules).length) {
      throw problem('此模板只有历史规则，请添加一项当前排版规则后再应用', 422)
    }

    template = {
      template: savedTemplate,
      frontMatterSource: savedTemplate.frontMatterSource,
      skip: preserveToc && savedTemplate.rules.toc ? ['toc'] : [],
      preserveToc,
      captionListPages: wantsCaptionListPages(input.message),
      ...(removeTableCaptionPictures ? { removeTableCaptionPictures: true } : {}),
      ...(renderFormulaSource ? { renderFormulaSource: true } : {}),
      reviewPageLayout: true,
    }

    if (paragraph) {
      template.fixedScope = { kind: 'paragraph', index: paragraph.index, text: paragraph.text }
    } else if (
      input.message.trim() === '按模板排版' ||
      /^(?:全文|整稿)(?:排版|校排)$/u.test(input.message.trim())
    ) {
      template.fixedScope = { kind: 'document' }
    }
  }

  if (template && retiredSampleRequest(input.message)) {
    throw problem(retiredSampleRequestMessage, 422)
  }
  if (template && taskIntent(input.message).mode === 'read') {
    throw problem('当前是只读请求，请不要同时选择套版。', 422)
  }
  return template
}
