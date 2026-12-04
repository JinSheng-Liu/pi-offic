import { inject, onBeforeUnmount, provide } from 'vue'
import { api } from '../lib/api'
import { useStudioAccount } from './useStudioAccount'

const workspaceRequestsKey = Symbol('workspace-requests')

export function provideWorkspaceRequests() {
  const account = useStudioAccount()
  const workspaceId = account.workspaceId.value
  let disposed = false
  onBeforeUnmount(() => {
    disposed = true
  })
  const isWorkspaceActive = () => !disposed && account.canEnter.value && account.workspaceId.value === workspaceId
  const fetchWorkspace: typeof fetch = async (url, options) => {
    if (!isWorkspaceActive()) {
      throw new Error('请重新登录后继续使用工作台。')
    }
    const headers = new Headers(options?.headers)
    if (workspaceId) headers.set('x-studio-workspace', workspaceId)
    const response = await fetch(url, { ...options, headers })
    if (!isWorkspaceActive()) {
      void response.body?.cancel().catch(() => {})
      throw new Error('账号已切换，请重新打开文稿。')
    }
    if (workspaceId && response.status === 401) account.showDetails(401)
    return response
  }
  const requests = {
    fetchWorkspace,
    isWorkspaceActive,
    api: <T>(url: string, options: RequestInit = {}) => api<T>(url, options, fetchWorkspace),
  }
  provide(workspaceRequestsKey, requests)
  return requests
}

export function useWorkspaceRequests() {
  const requests = inject<ReturnType<typeof provideWorkspaceRequests>>(workspaceRequestsKey)
  if (!requests) throw new Error('工作台请求上下文未初始化')
  return requests
}
