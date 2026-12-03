import { ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { AdminRequestError } from '../api/admin'
import { session, sessionMessage } from './session'

export function useAdminAction() {
  const route = useRoute()
  const router = useRouter()
  const busy = ref(false)
  const error = ref('')
  const notice = ref('')

  async function run(action: () => Promise<void>) {
    if (busy.value) return
    busy.value = true
    error.value = ''
    notice.value = ''
    try {
      await action()
    } catch (cause) {
      if (cause instanceof AdminRequestError && [401, 403].includes(cause.status)) {
        session.value = null
        sessionMessage.value = '管理员登录已过期，请重新登录。'
        await router.replace({ name: 'login', query: { next: route.fullPath } })
      } else {
        error.value = cause instanceof Error ? cause.message : '操作失败，请重试。'
      }
    } finally {
      busy.value = false
    }
  }
  return { busy, error, notice, run }
}
