// Compatibility facade. Document writes are coordinated by DocumentWorkflow.
export { MAX_BYTES, digest, problem, unpack, compareProtected } from './document/package.mjs'
export { inspect } from './document/structure.mjs'
export { validateOperations } from './document/rules.mjs'
export { format } from './document/format.mjs'
export { insertCaptions } from './document/objects/ooxml-captions.mjs'
export { numberEquations } from './document/directory/numbering-operations.mjs'
