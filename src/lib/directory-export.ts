import { readExportedDirectoryLabels } from './directory-page-labels'

type DirectoryPlan = {
  kind: 'none' | 'unsupported' | 'native' | 'linked'
  anchors: string[]
  captionAnchors: string[]
  reason?: string
  captionReason?: string
  prepared: boolean
  sourceHash?: string
}

export async function exportDirectoryPages(id: string, revision: number) {
  const base = `/api/documents/${id}`
  const query = `?revision=${revision}`
  const endpoint = `${base}/directory-pages${query}`
  const originalFile = `${base}/file${query}`
  const readFile = async (url: string) => {
    const response = await fetch(url)
    if (response.status === 409) throw new Error('工作稿刚刚更新，请等待预览同步后再下载')
    if (!response.ok || Number(response.headers.get('x-document-revision')) !== revision)
      throw new Error('无法读取待导出的已保存文档')
    return response.arrayBuffer()
  }
  try {
    const response = await fetch(endpoint)
    if (!response.ok) throw new Error('当前服务无法重算目录页码')
    const plan: DirectoryPlan = await response.json()
    const warning = [plan.reason && `主目录：${plan.reason}`, plan.captionReason && `图表清单：${plan.captionReason}`]
      .filter(Boolean).join(' ')
    const anchors = [...plan.anchors, ...plan.captionAnchors]
    if (!anchors.length || !plan.sourceHash) return { bytes: await readFile(originalFile), warning }
    const decimalOnly = new Set(plan.kind === 'linked' ? plan.anchors : [])
    const draft = await readFile(plan.prepared ? `${endpoint}&prepared=1` : originalFile)
    let labels = await readExportedDirectoryLabels(draft, anchors, decimalOnly)
    for (let pass = 0; pass < 3; pass++) {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sourceHash: plan.sourceHash, labels }),
      })
      if (response.status === 409) throw new Error('工作稿刚刚更新，请等待预览同步后再下载')
      if (!response.ok || Number(response.headers.get('x-document-revision')) !== revision)
        throw new Error('目录页码无法安全写入')
      if (response.headers.get('x-directory-pages-changed') === '0' && !plan.prepared) {
        void response.body?.cancel()
        return { bytes: draft, warning }
      }
      const candidate = await response.arrayBuffer()
      const result = await readExportedDirectoryLabels(candidate, anchors, decimalOnly)
      if (anchors.every(anchor => result[anchor] === labels[anchor])) return { bytes: candidate, warning }
      labels = result
    }
    throw new Error('目录调整后分页未稳定')
  } catch (error) {
    return { bytes: await readFile(originalFile), warning: error instanceof Error ? error.message : '分页计算失败' }
  }
}
