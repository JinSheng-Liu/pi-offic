import { Type } from '@earendil-works/pi-ai'
import { columnLimits } from '../../../document/sections/section-columns.ts'
import { sectionNumberFormats } from '../../../document/sections/section-page-numbers.ts'

export const pageSizeSchema = Type.Object({
  widthTwips: Type.Optional(Type.Integer({ minimum: 1000, maximum: 31680 })),
  heightTwips: Type.Optional(Type.Integer({ minimum: 1000, maximum: 31680 })),
  orientation: Type.Optional(Type.Union([Type.Literal('portrait'), Type.Literal('landscape')])),
})

export const marginsSchema = Type.Object({
  top: Type.Optional(Type.Integer({ minimum: 0, maximum: 31680 })),
  right: Type.Optional(Type.Integer({ minimum: 0, maximum: 31680 })),
  bottom: Type.Optional(Type.Integer({ minimum: 0, maximum: 31680 })),
  left: Type.Optional(Type.Integer({ minimum: 0, maximum: 31680 })),
  gutter: Type.Optional(Type.Integer({ minimum: 0, maximum: 31680 })),
})

export const columnsSchema = Type.Object(
  {
    count: Type.Optional(Type.Integer({ minimum: 1, maximum: columnLimits.count })),
    spacingTwips: Type.Optional(Type.Integer({ minimum: 0, maximum: columnLimits.spacingTwips })),
    separator: Type.Optional(Type.Boolean()),
    items: Type.Optional(
      Type.Array(
        Type.Object(
          {
            widthTwips: Type.Integer({ minimum: 1, maximum: columnLimits.spacingTwips }),
            spacingTwips: Type.Optional(Type.Integer({ minimum: 0, maximum: columnLimits.spacingTwips })),
          },
          { additionalProperties: false },
        ),
        {
          minItems: 2,
          maxItems: columnLimits.count,
          description: '不等宽的完整逐栏尺寸；非末栏必传栏后间距，末栏不传。不得与 count/统一 spacingTwips 同传。',
        },
      ),
    ),
  },
  {
    additionalProperties: false,
    minProperties: 1,
    description: '现有节或授权拆节后的新节分栏；单位 twips。',
  },
)

export const splitSectionBoundaryFields = {
  paragraphIndex: Type.Integer({ minimum: 1 }),
  expectedText: Type.String({ minLength: 1, maxLength: 500 }),
  columns: Type.Optional(columnsSchema),
}

export const sectionNumberRulesSchema = Type.Array(
  Type.Object(
    {
      index: Type.Integer({ minimum: 0 }),
      format: Type.Union(sectionNumberFormats.map((value: string) => Type.Literal(value))),
      start: Type.Optional(Type.Integer({ minimum: 1, maximum: 32767 })),
      alignment: Type.Optional(Type.Literal('center')),
    },
    { additionalProperties: false },
  ),
  { minItems: 1, maxItems: 100 },
)
