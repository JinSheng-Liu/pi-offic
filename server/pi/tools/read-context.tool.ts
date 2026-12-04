import { Type } from '@earendil-works/pi-ai'
import { defineTool } from '@earendil-works/pi-coding-agent'
import { problem } from '../../engine.ts'
import { taskChecklistPage } from '../../task-coordinator.ts'
import type { ToolRuntimeDeps } from '../pi.types.ts'
import { listDomainSkills, readSkillDocument } from '../prompt-loader.ts'
import { jsonToolResult } from './tool-result.ts'

const readContextParameters = Type.Object(
  {
    action: Type.Union([Type.Literal('request'), Type.Literal('report'), Type.Literal('skill')], {
      description: 'request 读取历史要求与清单分页；report 续读超长核验报告；skill 按白名单读取排版规范与参考模板 JSON',
    }),
    index: Type.Optional(Type.Integer({ minimum: 0, description: 'action=request 时读取第 N 条历史请求' })),
    offset: Type.Optional(Type.Integer({ minimum: 0, description: 'action=request 或 report 的分页偏移' })),
    reportId: Type.Optional(Type.String({ maxLength: 64, description: 'action=report 时传入摘要返回的 reportId' })),
    skill: Type.Optional(Type.String({ minLength: 1, maxLength: 64, description: 'action=skill 时的规范名；省略返回可用列表' })),
    reference: Type.Optional(Type.String({ minLength: 1, maxLength: 80, description: 'action=skill 时的参考资料文件名' })),
  },
  { additionalProperties: false },
)

export function createReadContextTool(deps: ToolRuntimeDeps) {
  return defineTool({
    name: 'read_context',
    label: '读取任务上下文与规范',
    description:
      '【只读上下文与领域规范】读取历史任务原文与清单分页（action="request"）、续读被截断的超长核验报告（action="report" + reportId/offset），或按需查阅 .pi/skills 下的专业排版规范与参考资料（action="skill" + skill/reference）。' +
      '适用：上下文压缩后恢复原始要求、续读超长核验细节，或处理学位论文/公文/报告/合同及复杂参数换算前查阅对应 Skill。不修改文档。',
    parameters: readContextParameters,
    async execute(_callId, params) {
      if (params.action === 'skill') {
        if (!params.skill) {
          return jsonToolResult({
            skills: listDomainSkills().map(({ name, description, references }) => ({
              name,
              description,
              references,
            })),
          })
        }
        return jsonToolResult(await readSkillDocument(params.skill, params.reference))
      }

      const activeTask = deps.getTask()
      if (!activeTask) {
        throw problem('没有运行中的任务', 409)
      }

      if (params.action === 'report') {
        if (!params.reportId) {
          throw problem('读取报告需要提供 reportId', 422)
        }
        return jsonToolResult(activeTask.pages.read(params.reportId, params.offset ?? 0))
      }

      const { requests, checklist, currentRevision: revision } = activeTask
      if (params.index !== undefined) {
        if (params.index >= requests.length) {
          throw problem('任务要求索引无效', 422)
        }
        return jsonToolResult({
          index: params.index,
          requestCount: requests.length,
          request: requests[params.index],
        })
      }

      const offset = params.offset ?? 0
      const items = taskChecklistPage(checklist, offset)
      return jsonToolResult({
        revision,
        requestCount: requests.length,
        total: checklist.items.length,
        offset,
        items,
        nextOffset: items.length && offset + items.length < checklist.items.length ? offset + items.length : null,
      })
    },
  })
}
