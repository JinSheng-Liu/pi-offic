import { shallowRef } from 'vue'
import { AdminRequestError, adminRequest, type Session } from '../api/admin'

export const session = shallowRef<Session | null>(null)
export const sessionMessage = shallowRef('')
let initialCheck: Promise<void> | undefined

export function restoreSession() {
  return initialCheck ??= adminRequest<Session>('me').then(result => { session.value = result }).catch(error => {
    if (!(error instanceof AdminRequestError && error.status === 401)) sessionMessage.value = '暂时无法检查登录状态，请重试登录。'
  })
}

export async function signIn(username: string, password: string) {
  session.value = await adminRequest<Session>('login', 'POST', { username, password })
  sessionMessage.value = ''
}

export async function signOut() {
  await adminRequest('logout', 'POST')
  session.value = null
  sessionMessage.value = ''
}
