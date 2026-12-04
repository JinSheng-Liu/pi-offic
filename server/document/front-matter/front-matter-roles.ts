const statementTitles = [
  ['declaration', /^(?:(?:[\p{Script=Han}]{2,24}(?:大学|学院))?学位论文)?(?:原创性|独创性)声明$/u],
  ['authorization', /^(?:(?:[\p{Script=Han}]{2,24}(?:大学|学院))?学位论文)?(?:版权使用授权书|著作权使用声明|版权使用声明)$/u],
]

export function statementRole(text) {
  const normalized = text.normalize('NFKC').replace(/\s/g, '')
  return statementTitles.find(([, pattern]) => pattern.test(normalized))?.[0]
}

const panelHeading = /^(?:[\p{Script=Han}\p{Script=Latin}\d·]{0,30}(?:答辩委员会成员名单|评审委员会成员名单)|(?:thesis|dissertation|defen[cs]e)?(?:committee|panel)members)$/iu

export function isFrontPanelHeading(text) {
  return panelHeading.test(text.normalize('NFKC').replace(/\s+/gu, ''))
}

const signatureBoundary = /^(?:以下无正文|以下为签署页|签署页|签字盖章页|signature page)$/iu
const signedField = /^(?:\((?:签字|签名|签章|盖章)\)|(?:法定代表人(?:或授权(?:委托人|代表))?|授权(?:委托人|代表)|签字|签字人|签名|签章|盖章|signature|signed by)\s*:)/iu
const partyOrDate = /^(?:(?:[甲乙丙丁]方|签署日期|签约日期|签约地点|日期|party [a-d]|date)\s*:|[\d_]*年[\d_]*月[\d_]*日$)/iu

export function signatureBlocks(paragraphs) {
  const blocks = []
  const lines = paragraphs.map(({ text }) => text.normalize('NFKC').trim())
  for (const [position, text] of lines.entries()) {
    if (!signatureBoundary.test(text.replace(/^\(|\)$/gu, ''))) continue
    let cursor = position + 1
    let first, last
    let hasSignature = false
    for (; cursor < lines.length; cursor++) {
      const line = lines[cursor]
      if (!line) continue
      if (signedField.test(line)) hasSignature = true
      else if (!partyOrDate.test(line.replace(/\s+/gu, '')) && !partyOrDate.test(line)) break
      first ??= cursor
      last = cursor
    }
    if (!hasSignature) continue
    blocks.push({
      protectedIndices: paragraphs.slice(position, cursor).map(paragraph => paragraph.index),
      indices: paragraphs.slice(first, last + 1).map(paragraph => paragraph.index),
    })
  }
  return blocks
}

export function signatureParagraphs(paragraphs) {
  return new Set(signatureBlocks(paragraphs).flatMap(block => block.protectedIndices))
}
