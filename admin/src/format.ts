export const defaultTokensPerPoint = 10_000

const points = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 6 })
const tokens = new Intl.NumberFormat('zh-CN')
const date = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' })
export const formatPoints = (value: number, rate: number) => points.format(value / rate)
export const formatTokens = (value: number) => tokens.format(value)
export const formatDate = (value: string | null) => value ? date.format(new Date(value)) : '—'
