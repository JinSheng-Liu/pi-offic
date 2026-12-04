// 仅用于前端展示的兜底实现，补齐 DOCX Editor 2.33.0 未支持的中文编号。
// 计数器、列表标识、编号重启与层级引用仍完全由编辑器内核维护。
export function formatChineseCounting(value: number): string {
  if (!Number.isSafeInteger(value) || value < 0 || value > 999_999_999) return String(value)
  if (value === 0) return '零'
  const digits = '零一二三四五六七八九'
  const sectionUnits: Array<[number, string]> = [
    [1000, '千'],
    [100, '百'],
    [10, '十'],
    [1, ''],
  ]
  const section = (num: number): string => {
    let result = ''
    let zero = false
    for (const [unit, label] of sectionUnits) {
      const digit = Math.floor(num / unit) % 10
      if (!digit) {
        if (result) zero = true
        continue
      }
      if (zero) result += '零'
      result += digits[digit] + label
      zero = false
    }
    return result
  }

  let result = ''
  const groupUnits: Array<[number, string]> = [
    [100_000_000, '亿'],
    [10_000, '万'],
    [1, ''],
  ]
  for (const [unit, label] of groupUnits) {
    const group = Math.floor(value / unit)
    value %= unit
    if (!group) continue
    if (result && group < 1000) result += '零'
    result += section(group) + label
  }
  return result.replace(/^一十/u, '十')
}
