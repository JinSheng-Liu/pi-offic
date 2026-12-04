// 部分模型会把思考放进正文标签，同一个标签也可能跨流式分片。
export function createPublicReplyText() {
  let pending = ''
  let hidden = false

  return {
    push(delta: string): string {
      pending += delta
      let visible = ''
      while (pending) {
        const tag = hidden ? '</think>' : '<think>'
        const lower = pending.toLowerCase()
        const index = lower.indexOf(tag)
        if (index >= 0) {
          if (!hidden) visible += pending.slice(0, index)
          pending = pending.slice(index + tag.length)
          hidden = !hidden
          continue
        }

        let retained = Math.min(pending.length, tag.length - 1)
        while (retained && !lower.endsWith(tag.slice(0, retained))) {
          retained--
        }
        const end = pending.length - retained
        if (!hidden) visible += pending.slice(0, end)
        pending = pending.slice(end)
        break
      }
      return visible
    },

    finish(): string {
      const rest = hidden ? '' : pending
      pending = ''
      hidden = false
      return rest
    },
  }
}

export function publicReplyText(text: string): string {
  const filter = createPublicReplyText()
  return (filter.push(text) + filter.finish())
    .replace(
      /需在 WPS 打开或下载副本后进行实际分页与域更新核验[。.]?|导出时，Studio 会尝试按自身分页重算可定位的目录页码[。.]?/gu,
      '',
    )
    .trim()
}
