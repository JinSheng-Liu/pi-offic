import type { ExtensionAPI, ExtensionFactory } from '@earendil-works/pi-coding-agent'
import type { ToolRuntimeDeps } from '../pi.types.ts'
import { createApplyTemplateTool } from '../tools/apply-template.tool.ts'
import { createFormatContentTool } from '../tools/format-content.tool.ts'
import { createFormatStructureTool } from '../tools/format-structure.tool.ts'
import { createManageChecklistTool } from '../tools/manage-checklist.tool.ts'
import { createReadContextTool } from '../tools/read-context.tool.ts'
import { createReadDocumentTool } from '../tools/read-document.tool.ts'
import { createVerifyDocumentTool } from '../tools/verify-document.tool.ts'

export function createDocxToolsExtension(deps: ToolRuntimeDeps): ExtensionFactory {
  return (pi: ExtensionAPI) => {
    const tools = [
      createReadDocumentTool(deps),
      createReadContextTool(deps),
      createFormatContentTool(deps),
      createFormatStructureTool(deps),
      createApplyTemplateTool(deps),
      createManageChecklistTool(deps),
      createVerifyDocumentTool(deps),
    ]

    for (const tool of tools) {
      pi.registerTool(tool as any)
    }
  }
}
