import { Type } from '@earendil-works/pi-ai'
import { numberingFormats } from './native-numbering.mjs'

export function nativeNumberingTool(store, id) {
  return {
    name: 'apply_native_numbering',
    label: '设置原生自动编号',
    description: '使用 DOCX Editor 原生列表能力，为明确的标题或条款段落建立真正自动编号。每组独立重启；正文和附件分组，items按文档顺序指定当前段落index及0–8层level。levels按层顺序定义，formatString用数字引用层级，如[0,"、"]、["（",0,"）"]、[0,".",1]。ChineseCounting仅补充中文numFmt。可提供准确removePrefix去除已有手工编号，不猜测或删除正文，不改变段落或字符样式；同段标题与正文保持同段。已有原生列表必须完整选择，复用列表重设格式；不能隐式合并多个列表。完成后重新读取当前版本及列表关系。',
    executionMode: 'sequential',
    parameters: Type.Object({
      revision: Type.Integer({ minimum: 1 }),
      groups: Type.Array(Type.Object({
        levels: Type.Array(Type.Object({
          numbering: Type.Union(numberingFormats.map(v => Type.Literal(v))),
          formatString: Type.Array(Type.Union([Type.String({ maxLength: 20 }), Type.Integer({ minimum: 0, maximum: 8 })]), { minItems: 1, maxItems: 20 }),
          startingNumber: Type.Optional(Type.Integer({ minimum: 1, maximum: 32767 })),
          textIndent: Type.Optional(Type.Number({ minimum: 0, maximum: 720 })),
          bulletNumberPictureIndent: Type.Optional(Type.Number({ minimum: 0, maximum: 720 })),
        }, { additionalProperties: false }), { minItems: 1, maxItems: 9 }),
        items: Type.Array(Type.Object({
          index: Type.Integer({ minimum: 0 }),
          level: Type.Integer({ minimum: 0, maximum: 8 }),
          removePrefix: Type.Optional(Type.String({ minLength: 1, maxLength: 50 })),
        }, { additionalProperties: false }), { minItems: 1, maxItems: 500 }),
      }, { additionalProperties: false }), { minItems: 1, maxItems: 30 }),
    }, { additionalProperties: false }),
    async execute(_call, args, signal) {
      const result = await store.apply(id, args.revision, [{ scope: 'nativeNumbering', groups: args.groups }], signal)
      const value = { revision: result.document.revision, affected: result.affected, validation: result.validation, visualVerified: false }
      return { content: [{ type: 'text', text: JSON.stringify(value) }], details: value }
    },
  }
}
