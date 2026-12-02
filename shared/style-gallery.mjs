// Older Studio definitions encode a version in the display name. Never group
// arbitrary imported styles by their display name alone.
export function studioStyleFamily(id, name, type, aliases) {
  const pattern = type === 'paragraph' ? /^PiStyle[0-9a-f]{24}$/u : type === 'character' ? /^PiChar[0-9a-f]{24}$/u : null
  const marker = type === 'paragraph' ? /^Pi(?:Format|Updated)_[0-9a-f]{16}$/u : /^[0-9a-f]{24}$/u
  if (!pattern?.test(id) || !marker.test(aliases) || !name) return undefined
  const suffix = ` · ${id.slice(-6)}`
  return name.endsWith(suffix) ? name.slice(0, -suffix.length) : name
}

const roles = ['正文','标题','副标题','一级标题','二级标题','三级标题','四级标题','五级标题','六级标题','七级标题','八级标题','九级标题','图题','表题','题注']
function roleRank(id, name) {
  if (id === 'Normal') return 0
  if (id === 'Title') return 1
  if (id === 'Subtitle') return 2
  if (/^Heading[1-9]$/u.test(id)) return Number(id.at(-1)) + 2
  if (id === 'Caption') return 14
  const index = roles.indexOf(name.split('·').at(-1)?.trim())
  return index < 0 ? roles.length : index
}

export function organizeStyleOptions(options, catalog, currentId) {
  const available = new Set(options.map(option => option.styleId))
  const newest = new Map()
  for (const [id, entry] of catalog) if (entry.family && available.has(id)) newest.set(entry.family, id)
  const common = [], other = [], current = []
  for (const option of options) {
    const {styleId:id} = option
    const entry = catalog.get(id)
    if (entry?.family && newest.get(entry.family) !== id) {
      if (id === currentId) current.push(option)
      continue
    }
    const rank = roleRank(id,entry?.family ?? '')
    if (entry?.family || entry?.quick || rank < roles.length) common.push({option,rank})
    else other.push(option)
  }
  common.sort((a,b)=>a.rank-b.rank)
  return {common:common.map(({option})=>option),other,current}
}
