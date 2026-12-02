import { ordinalNumber } from './paragraph-scope.mjs'

const fitRequest = /^(?:请\s*)?(?:只|仅)?\s*(?:把|将)\s*第\s*(\d+|[一二两三四五六七八九]|[二三四五六七八九]?十[一二三四五六七八九]?)\s*张表(?:格)?\s*(?:按(?:原有|原)?列宽比例\s*)?(?:适配(?:到)?|缩(?:小|进|放)?到|调整到)\s*(?:所在(?:的)?节(?:的)?|当前(?:页面)?的?)?\s*版心(?:内|以内)?$/u
const preserveRatio = /^保持(?:原有|原)?列宽比例$/u
const preserveOthers = /^(?:其余|其他)(?:的)?表(?:格)?(?:保持原样|不改|不变|不动)$/u

export function scopedTableWidthRequest(request) {
  const clauses = request.normalize('NFKC').split(/[，,。；;！!？?\r\n]+/u).map(clause=>clause.trim()).filter(Boolean)
  const [first,...remaining] = clauses
  const target = first && fitRequest.exec(first)
  if (!target || remaining.some(clause=>!preserveRatio.test(clause)&&!preserveOthers.test(clause))) return undefined
  const ordinal = ordinalNumber(target[1])
  return Number.isSafeInteger(ordinal) && ordinal>0 ? ordinal : undefined
}
