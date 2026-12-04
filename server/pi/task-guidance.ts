import type { TaskMode } from '../../shared/studio-contract.types.ts'

export interface TaskGuidanceInput {
  mode: TaskMode
  sample?: boolean
  allowAbstractSplit?: boolean
  readOnly?: boolean
  single?: string
}

export function buildTaskGuidance({
  mode,
  sample,
  allowAbstractSplit,
  readOnly,
  single,
}: TaskGuidanceInput): string {
  if (readOnly || mode === 'read') {
    return '本轮只读。按用户范围使用 read_document / read_context 检查当前稿，报告查到的证据。'
  }
  if (mode === 'template') {
    return [
      '按已生成的宿主清单处理选用的模板。仅在范围未锁定或目标不明时定点读取。使用 apply_template(action="template") 应用宿主样板规则，格式值由宿主提供。页面冲突以宿主预检结果和用户决定为准。',
      sample
        ? '一次性样板已锁定全文范围、用户明确的覆盖值和保留项。提交当前修订即可。'
        : '只有范围尚未锁定时才设置 scope。范围仍有实质歧义时传具体 question。',
    ].join('\n')
  }
  if (mode === 'full') {
    return [
      '使用 apply_template(action="full") 提交明确规则。分节设置先读取 sections。目录仅刷新已有且可识别的目录。用户允许保留不明目标时用 skipUncertain=true。仅将工具无法表达的明确要求列为 unresolved。',
      allowAbstractSplit ? '允许用 splitInlineAbstracts=true 分离同段摘要标题与正文，保留原有文字与标点。' : '',
    ]
      .filter(Boolean)
      .join('\n')
  }
  if (mode === 'local') {
    return '先核对现有选区与段落。目标与属性明确时使用 format_content 提交；缺少依据时向用户确认关键参数。'
  }
  if (single === 'update_native_toc') {
    return '先通过 manage_checklist 将刷新现有目录登记为独立清单项，再使用 format_structure(action="update_toc", mode="refresh") 刷新已有目录，沿用现有级数。只报告已回读的结构和链接，不推算实际页码。'
  }
  if (single === 'set_section_page_numbers') {
    return '先通过 manage_checklist 将各分节页码要求登记为独立清单项，再按任务快照中的分节页码规则调用 format_structure(action="page_numbers")，仅修改绑定的起点。规则中的分节无法核实时，说明所缺证据。'
  }
  return '从本次用户原文列出独立排版项，沿用已有宿主待办。缺少定位证据时，使用 read_document 读取必要视图或索引。目标明确后，样式类使用 format_content、结构类使用 format_structure 提交；需要登记新增待办时可随 format_content 的 requirements/batches 或 manage_checklist 绑定。宿主负责核对并更新清单。'
}

export function buildTemplatePromptContext(application: Record<string, any> | undefined) {
  if (!application) return undefined
  return {
    name: application.template.name,
    version: application.template.version,
    rules: Object.keys(application.template.rules),
    scope: application.scope || application.fixedScope,
    skip: application.skip,
    pageDecision: application.pageDecision,
  }
}
