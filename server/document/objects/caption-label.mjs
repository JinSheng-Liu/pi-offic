export const isNumberedFigureCaption = text => text.trim().length <= 100 &&
  /^(?:图\s*|Fig(?:ure)?\.?\s+)\d+(?:[-－.]\d+)*\s*[:：]\s*\S/iu.test(text.trim())

// A conservative candidate, never proof of association with a particular object.
export function isCaptionLabel(text){
  const value=text.trim()
  if (/^Fig(?:ure)?\.?\s/iu.test(value)) return isNumberedFigureCaption(value)
  return value.length<=100 && /^(?:图|表)\s*\d+(?:[-－.]\d+)*(?:\s+|(?=[^\d.－-]))\S/u.test(value)
    && !/^(?:图|表)\s*\d+(?:[-－.]\d+)*\s*(?:为|是|显示|展示|所示)/u.test(value)
    && !/[。！？；]/u.test(value)
}
