import { Type } from '@earendil-works/pi-ai'
import { tableEdges, tableLineStyles } from '../../../document/tables/native-table-borders.ts'

export const borderLineSchema = Type.Object(
  {
    style: Type.Optional(Type.Union(tableLineStyles.map((style: string) => Type.Literal(style)))),
    widthPt: Type.Optional(Type.Number({ minimum: 0.25, maximum: 12, multipleOf: 0.125 })),
    color: Type.Optional(Type.String({ pattern: '^#?[0-9a-fA-F]{6}$' })),
  },
  { additionalProperties: false },
)

export const tableAppearanceSchema = Type.Object(
  {
    preset: Type.Optional(Type.Literal('threeLine')),
    borders: Type.Optional(
      Type.Object(
        Object.fromEntries(tableEdges.map((edge: string) => [edge, Type.Optional(borderLineSchema)])),
        {
          additionalProperties: false,
          description: '全网格设置四条外边及 insideH、insideV；外框加粗用更大的 widthPt。未指定边保留。',
        },
      ),
    ),
    headerFill: Type.Optional(Type.Union([Type.String({ pattern: '^#?[0-9a-fA-F]{6}$' }), Type.Null()])),
    headerRows: Type.Optional(Type.Integer({ minimum: 1, maximum: 100, description: '从首行起的表头行数，默认 1' })),
    includeMergedHeaderCells: Type.Optional(
      Type.Boolean({ description: '用户明确要求包含完整的跨行合并表头单元格时，给这些单元格整体应用底纹。' }),
    ),
  },
  { additionalProperties: false },
)

export const tableSelectionFields = {
  tableIndex: Type.Integer({ minimum: 0 }),
  appearance: tableAppearanceSchema,
}

export const tableRowPropertiesSchema = Type.Object(
  {
    repeatHeader: Type.Optional(Type.Boolean()),
    cantSplit: Type.Optional(Type.Boolean()),
    autoHeight: Type.Optional(Type.Boolean()),
    verticalAlignment: Type.Optional(
      Type.Union([Type.Literal('Top'), Type.Literal('Center'), Type.Literal('Bottom')]),
    ),
  },
  { additionalProperties: false },
)
