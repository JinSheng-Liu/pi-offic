const templateMarker = '\n[宿主模板任务：'
const resumeMarker = '\n[/宿主继续上下文]\n'

export function parseUserMessage(raw: string, priorTexts: readonly string[] = []) {
  let text = raw
  let template: { name: string; version: number } | undefined
  const marker = raw.lastIndexOf(templateMarker)
  if (marker >= 0) {
    const details = raw.slice(marker + templateMarker.length)
    try {
      const lineEnd = details.indexOf('\n')
      if (lineEnd > 0 && details[lineEnd - 1] === ']') {
        const { name, version } = JSON.parse(details.slice(0, lineEnd - 1))
        if (typeof name === 'string' && Number.isInteger(version)) {
          text = raw.slice(0, marker)
          template = { name, version }
        }
      }
    } catch { /* Ignore malformed historical metadata. */ }
  }

  if (text.startsWith('[继续同一任务；')) {
    const marker = text.indexOf(resumeMarker)
    if (marker >= 0) text = text.slice(marker + resumeMarker.length)
    else {
      text = text.replace(/^\[继续同一任务；[\s\S]*?不重复已提交的操作。\]\n?/, '')
      for (const previous of priorTexts) {
        if (previous && text.startsWith(`${previous}\n`)) text = text.slice(previous.length + 1)
      }
    }
  }
  text = text.replace(/^\[当前编辑器选区提示：[\s\S]*?按全文执行。\]\n?/, '').trim()
  return { text, template }
}
