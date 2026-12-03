import { computed, inject, onMounted, onUnmounted, provide, ref, shallowRef } from 'vue'
import { accountRequest, type AccountSession } from '../lib/studio-account'

function createStudioAccount() {
  const state = ref<'checking' | 'local' | 'managed' | 'unavailable'>('checking')
  const session = shallowRef<AccountSession | null>(null)
  const adminUrl = ref('')
  const entered = ref(false)
  const workspaceId = ref('')
  const workspaceEmail = ref('')
  const sessionHint = ref('')
  const detailsOpen = ref(false)
  const detailsHint = ref('')
  const canEnter = computed(() => state.value === 'local' || (state.value === 'managed' && session.value !== null))
  let version = 0
  let refreshing: Promise<void> | undefined
  let checking = false
  let changing = false
  let channel: BroadcastChannel | undefined

  function accept(data: AccountSession) {
    workspaceId.value = data.user.id
    workspaceEmail.value = data.user.email.toLowerCase()
    session.value = data
    entered.value = true
    sessionHint.value = ''
  }

  function expire(hint = '请重新登录，继续使用工作台。') {
    if (session.value || entered.value) sessionHint.value = hint
    ++version
    session.value = null
    detailsOpen.value = false
  }

  function refresh() {
    if (state.value !== 'managed' || changing) return Promise.resolve()
    if (refreshing) return refreshing
    const expected = version
    refreshing = accountRequest<AccountSession>('me').then(data => {
      if (expected !== version) return
      if (workspaceId.value && data.user.id !== workspaceId.value) {
        expire('另一个窗口已切换账号，请重新登录。')
      } else {
        accept(data)
      }
    }).catch(error => {
      if (expected !== version) return
      if (error.status === 401) expire()
      else if (!session.value) state.value = 'unavailable'
      else throw error
    }).finally(() => { refreshing = undefined })
    return refreshing
  }

  function refreshAfterTask() {
    return refreshing ? refreshing.catch(() => {}).then(refresh) : refresh()
  }

  async function check() {
    if (checking) return
    checking = true
    state.value = 'checking'
    try {
      const config = await accountRequest<{ enabled: boolean; adminUrl?: string }>('config')
      if (typeof config.enabled !== 'boolean') throw new Error('无法识别账户设置')
      adminUrl.value = config.adminUrl ?? ''
      if (config.enabled) {
        try {
          const data = await accountRequest<AccountSession>('me')
          if (workspaceId.value && data.user.id !== workspaceId.value) expire('另一个窗口已切换账号，请重新登录。')
          else accept(data)
        }
        catch (error) { if ((error as { status?: number }).status !== 401) throw error }
        state.value = 'managed'
      } else {
        state.value = 'local'
        entered.value = true
      }
    } catch {
      state.value = 'unavailable'
    } finally {
      checking = false
    }
  }

  async function signIn(mode: 'login' | 'register', email: string, password: string) {
    ++version
    changing = true
    try {
      accept(await accountRequest<AccountSession>(mode, 'POST', { email, password }))
      channel?.postMessage('changed')
    } finally { changing = false }
  }

  async function logOut() {
    ++version
    changing = true
    try {
      await accountRequest('logout', 'POST', undefined, workspaceId.value)
      entered.value = false
      expire()
      workspaceId.value = ''
      workspaceEmail.value = ''
      sessionHint.value = ''
      channel?.postMessage('changed')
    } catch (error) {
      if ((error as { status?: number }).status === 401) expire()
      throw error
    } finally { changing = false }
  }

  function showDetails(status?: number) {
    if (status === 401) {
      // A delayed response may belong to a session that has already been replaced.
      void refreshAfterTask().catch(() => {})
      return
    }
    if (!session.value) return
    detailsHint.value = status === 402 ? '可用积分不足，请联系管理员发放积分。你仍可编辑、保存和导出文稿。' : ''
    detailsOpen.value = true
  }

  function connectSessionUpdates(onChange: () => void) {
    if (typeof BroadcastChannel !== 'function') return
    channel = new BroadcastChannel('studio-account')
    channel.onmessage = onChange
  }

  return { state, session, adminUrl, entered, workspaceId, workspaceEmail, canEnter, sessionHint, detailsOpen, detailsHint, check, refresh, refreshAfterTask, signIn, logOut, showDetails,
    connectSessionUpdates, disconnectSessionUpdates: () => channel?.close() }
}

const accountKey = Symbol('studio-account')

export function provideStudioAccount() {
  const account = createStudioAccount()
  provide(accountKey, account)
  const onFocus = () => { if (account.session.value) void account.refreshAfterTask().catch(() => {}) }
  onMounted(() => {
    account.connectSessionUpdates(onFocus)
    void account.check()
    window.addEventListener('focus', onFocus)
  })
  onUnmounted(() => {
    account.disconnectSessionUpdates()
    window.removeEventListener('focus', onFocus)
  })
  return account
}

export function useStudioAccount() {
  const account = inject<ReturnType<typeof createStudioAccount>>(accountKey)
  if (!account) throw new Error('工作台账户状态未初始化')
  return account
}
