// 旧版 Studio 样式在显示名中编码了版本号，绝不单纯按显示名
// 将任意导入样式强行归为同一族。
export function studioStyleFamily(
  id: string,
  name: string,
  type: string,
  aliases: string,
): string | undefined {
  const pattern =
    type === 'paragraph' ? /^PiStyle[0-9a-f]{24}$/u : type === 'character' ? /^PiChar[0-9a-f]{24}$/u : null
  const marker = type === 'paragraph' ? /^Pi(?:Format|Updated)_[0-9a-f]{16}$/u : /^[0-9a-f]{24}$/u
  if (!pattern?.test(id) || !marker.test(aliases) || !name) return undefined
  const suffix = ` · ${id.slice(-6)}`
  return name.endsWith(suffix) ? name.slice(0, -suffix.length) : name
}

const ROLES = [
  '正文',
  '标题',
  '副标题',
  '一级标题',
  '二级标题',
  '三级标题',
  '四级标题',
  '五级标题',
  '六级标题',
  '七级标题',
  '八级标题',
  '九级标题',
  '图题',
  '表题',
  '题注',
]

function roleRank(id: string, name: string): number {
  if (id === 'Normal') return 0
  if (id === 'Title') return 1
  if (id === 'Subtitle') return 2
  if (/^Heading[1-9]$/u.test(id)) return Number(id.at(-1)) + 2
  if (id === 'Caption') return 14
  const suffix = name.split('·').at(-1)?.trim() ?? ''
  const index = ROLES.indexOf(suffix)
  return index < 0 ? ROLES.length : index
}

export function organizeStyleOptions<T extends { styleId: string }>(
  options: readonly T[],
  catalog: ReadonlyMap<string, { family?: string; quick?: boolean }>,
  currentId?: string | null,
): { common: T[]; other: T[]; current: T[] } {
  const available = new Set(options.map((option) => option.styleId))
  const newest = new Map<string, string>()
  for (const [id, entry] of catalog) {
    if (entry.family && available.has(id)) newest.set(entry.family, id)
  }

  const common: Array<{ option: T; rank: number }> = []
  const other: T[] = []
  const current: T[] = []

  for (const option of options) {
    const id = option.styleId
    const entry = catalog.get(id)
    if (entry?.family && newest.get(entry.family) !== id) {
      if (id === currentId) current.push(option)
      continue
    }
    const rank = roleRank(id, entry?.family ?? '')
    if (entry?.family || entry?.quick || rank < ROLES.length) {
      common.push({ option, rank })
    } else {
      other.push(option)
    }
  }

  common.sort((left, right) => left.rank - right.rank)
  return { common: common.map(({ option }) => option), other, current }
}
