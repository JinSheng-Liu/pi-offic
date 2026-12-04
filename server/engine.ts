// 兼容门面层：文档写入统一由 DocumentWorkflow 协调执行。
export { compareProtected, digest, MAX_BYTES, problem, unpack } from './document/package.ts'
export { inspect } from './document/structure.ts'
export { validateOperations } from './document/rules.ts'
export { format } from './document/format.ts'
export { insertCaptions } from './document/objects/ooxml-captions.ts'
export { numberEquations } from './document/directory/numbering-operations.ts'
