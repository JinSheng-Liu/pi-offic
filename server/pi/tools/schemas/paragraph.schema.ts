import { Type } from '@earendil-works/pi-ai'

export const ALIGNMENT_VALUES = ['Left', 'Centered', 'Right', 'Justified'] as const
export const HORIZONTAL_ALIGNMENT_VALUES = ['Left', 'Centered', 'Right'] as const

export const alignmentSchema = Type.Union(ALIGNMENT_VALUES.map((value) => Type.Literal(value)), {
  description: '居中 Centered；两端对齐 Justified',
})

export const horizontalAlignmentSchema = Type.Union(
  HORIZONTAL_ALIGNMENT_VALUES.map((value) => Type.Literal(value)),
)

export const paragraphSchema = Type.Object(
  {
    keepNext: Type.Optional(Type.Boolean({ description: '与下一段同页，适用于独立标题' })),
    keepLines: Type.Optional(Type.Boolean({ description: '段中不分页；避免对全部长正文开启' })),
    widowControl: Type.Optional(Type.Boolean({ description: '孤行控制' })),
    pageBreakBefore: Type.Optional(Type.Boolean({ description: '段前分页；仅在确定需要时设置或清除' })),
    outlineLevel: Type.Optional(
      Type.Integer({ minimum: 1, maximum: 10, description: '导航标题层级：1–9；10 为正文。仅修改语义层级' }),
    ),
    alignment: Type.Optional(alignmentSchema),
    tocPageTabPosition: Type.Optional(
      Type.Number({
        exclusiveMinimum: 0,
        maximum: 720,
        description: '目录条目右对齐点引导制表位（pt）；明确 indices 且原段无制表位、单 Tab 后为页码',
      }),
    ),
    leadingTabPosition: Type.Optional(
      Type.Number({
        exclusiveMinimum: 0,
        maximum: 720,
        description: '仅明确 indices、单前导 Tab、无已有制表位/缩进/列表的普通段落可用；设 Tab 后文字起点 pt',
      }),
    ),
    leftIndent: Type.Optional(Type.Number()),
    rightIndent: Type.Optional(Type.Number()),
    firstLineIndent: Type.Optional(Type.Number()),
    firstLineIndentChars: Type.Optional(
      Type.Number({ description: '按字符数设置首行缩进，与磅值 firstLineIndent 二选一' }),
    ),
    spaceBefore: Type.Optional(Type.Number()),
    spaceAfter: Type.Optional(Type.Number()),
    lineSpacing: Type.Optional(
      Type.Number({ exclusiveMinimum: 0, maximum: 720, description: '固定行距（pt），必须大于 0' }),
    ),
    lineSpacingMultiple: Type.Optional(
      Type.Number({ minimum: 1, maximum: 10, description: '单倍填 1，1.5 倍填 1.5，双倍填 2' }),
    ),
    lineSpacingAtLeast: Type.Optional(
      Type.Number({ exclusiveMinimum: 0, maximum: 720, description: '最小行距（磅），与固定值或倍数三选一' }),
    ),
  },
  { additionalProperties: false, description: '缩进和间距单位均为 pt' },
)
