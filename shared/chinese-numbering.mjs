// Display-only fallback for DOCX Editor 2.33.0's unsupported chineseCounting.
// The editor still owns counters, list identity, restarts and level references.
export function formatChineseCounting(value) {
  if (!Number.isSafeInteger(value) || value < 0 || value > 999999999) return String(value)
  if (value === 0) return '零'
  const digits = '零一二三四五六七八九'
  const section = number => {
    let result = '', zero = false
    for (const [unit, label] of [[1000, '千'], [100, '百'], [10, '十'], [1, '']]) {
      const digit = Math.floor(number / unit) % 10
      if (!digit) { if (result) zero = true; continue }
      if (zero) result += '零'
      result += digits[digit] + label
      zero = false
    }
    return result
  }
  let result = ''
  for (const [unit, label] of [[100000000, '亿'], [10000, '万'], [1, '']]) {
    const group = Math.floor(value / unit)
    value %= unit
    if (!group) continue
    if (result && group < 1000) result += '零'
    result += section(group) + label
  }
  return result.replace(/^一十/u, '十')
}
