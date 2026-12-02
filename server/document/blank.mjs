import { createBlankDocumentBytes } from '../../shared/blank-document.mjs'

export function createBlankDocument() {
  return Buffer.from(createBlankDocumentBytes())
}
