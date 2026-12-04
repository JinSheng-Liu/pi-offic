import { inspectLayoutRisks } from './objects/layout-risks.ts'
import { readStructure } from './structure-read.ts'
import { keywordRanges, thesisLayout } from './templates/layout-template-roles.ts'

function addTemplateRanges({ paragraphs, sections }, sdkParagraphs) {
  function readRanges(index, entries) {
    const source = sdkParagraphs[index]
    return entries.flatMap(([id, text]) => {
      const start = source.text.indexOf(text)
      if (start < 0 || source.text.indexOf(text, start + 1) !== -1) return []
      const runs = source.runs.filter((run) => run.end > start && run.start < start + text.length)
      if (runs.reduce((sum, run) => sum + Math.min(run.end, start + text.length) - Math.max(run.start, start), 0) !== text.length) return []
      return [{ id, text, fonts: runs.map((run) => ({ ...run.font, slots: run.effectiveFonts })) }]
    })
  }
  for (const p of paragraphs) {
    const ranges = readRanges(p.index, keywordRanges(p))
    if (ranges.length) p.keywordRanges = ranges
  }
  for (const { index, id, text } of thesisLayout({ paragraphs, sections }).titles) {
    paragraphs[index].titleRanges = readRanges(index, [[id, text]])
  }
}

export async function inspect(bytes) {
  const { data, sdkParagraphs, mainDocument } = readStructure(bytes)
  addTemplateRanges(data, sdkParagraphs)
  return Object.assign(data, inspectLayoutRisks(mainDocument))
}
