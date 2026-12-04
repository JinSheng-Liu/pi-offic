import { Type } from '@earendil-works/pi-ai'

const UNDERLINE_STYLES = ['None', 'Single', 'Double', 'Dotted', 'Dash', 'Wave'] as const

export const fontSchema = Type.Object(
  {
    name: Type.Optional(Type.String({ description: '统一字体；同时设置 latinName 时，西文使用 latinName' })),
    latinName: Type.Optional(
      Type.String({ description: '仅西文字体，保留中文字体；英文要求 Times New Roman 时用完整名称' }),
    ),
    size: Type.Optional(Type.Number({ minimum: 1, maximum: 200, description: '字号单位 pt：二号 22，三号 16，小四 12' })),
    color: Type.Optional(Type.String({ pattern: '^#?[0-9a-fA-F]{6}$', description: '红色 #FF0000，黑色 #000000' })),
    bold: Type.Optional(Type.Boolean()),
    italic: Type.Optional(Type.Boolean()),
    underline: Type.Optional(Type.Union(UNDERLINE_STYLES.map((style) => Type.Literal(style)))),
    strikeThrough: Type.Optional(Type.Boolean()),
    doubleStrikeThrough: Type.Optional(Type.Boolean()),
    subscript: Type.Optional(Type.Boolean()),
    superscript: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
)

export const headerFooterFontSchema = Type.Object(
  {
    name: Type.Optional(Type.String({ minLength: 1 })),
    size: Type.Optional(Type.Number({ minimum: 1, maximum: 200 })),
    bold: Type.Optional(Type.Boolean()),
    italic: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
)
