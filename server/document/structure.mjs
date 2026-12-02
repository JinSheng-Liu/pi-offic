import { inspectLayoutRisks } from './objects/layout-risks.mjs'
import { readStructure } from './structure-read.mjs'
import { addTemplateRanges } from './templates/inspection-ranges.mjs'

export async function inspect(bytes) {
  const { data, sdkParagraphs, mainDocument } = readStructure(bytes)
  addTemplateRanges(data, sdkParagraphs)
  return Object.assign(data, inspectLayoutRisks(mainDocument))
}
