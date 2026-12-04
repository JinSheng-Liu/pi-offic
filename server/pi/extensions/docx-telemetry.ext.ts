import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ExtensionAPI, ExtensionFactory } from '@earendil-works/pi-coding-agent'
import { inspectModelPayload } from '../context-budget.ts'
import type { DocumentTaskState } from '../pi.types.ts'

export interface DocxTelemetryExtensionOptions {
  agentDir: string
  getTask: () => DocumentTaskState | undefined
  requireToolsWhenActive?: boolean
}

export function createDocxTelemetryExtension(options: DocxTelemetryExtensionOptions): ExtensionFactory {
  const { agentDir, getTask, requireToolsWhenActive = true } = options
  const diagnosticsDir = join(agentDir, 'diagnostics')

  return (pi: ExtensionAPI) => {
    pi.on('before_provider_request', (event) => {
      const payload = event.payload as Record<string, any> | undefined
      if (!payload || typeof payload !== 'object') return undefined

      const stats = inspectModelPayload(payload)
      const task = getTask()

      if (requireToolsWhenActive && task && stats.toolCount === 0) {
        throw new Error('文档会话工具声明缺失，已停止发送；已保存版本保留，请重新加载会话。')
      }

      // 异步写入诊断日志，避免磁盘 I/O 阻塞 Agent 主循环。
      void mkdir(diagnosticsDir, { recursive: true })
        .then(() =>
          writeFile(
            join(diagnosticsDir, 'last-request.json'),
            JSON.stringify({ ...stats, time: new Date().toISOString() }),
            'utf8',
          ),
        )
        .catch(() => {})

      return payload
    })

    pi.on('after_provider_response', () => {
      const task = getTask()
      if (task?.metrics) {
        task.metrics.modelRequests++
      }
    })
  }
}
