import { createRouter, createWebHistory } from 'vue-router'
import { restoreSession, session } from './composables/session'
import ConsoleLayout from './layouts/ConsoleLayout.vue'
import FeedbackPage from './pages/FeedbackPage.vue'
import LoginPage from './pages/LoginPage.vue'
import OverviewPage from './pages/OverviewPage.vue'
import UserDetailsPage from './pages/UserDetailsPage.vue'
import UsersPage from './pages/UsersPage.vue'

export const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes: [
    { path: '/login', name: 'login', component: LoginPage, meta: { title: '管理员登录' } },
    {
      path: '/', component: ConsoleLayout, meta: { requiresAdmin: true },
      children: [
        { path: '', name: 'overview', component: OverviewPage, meta: { title: '运营概览' } },
        { path: 'users', name: 'users', component: UsersPage, meta: { title: '用户管理' } },
        { path: 'feedback', name: 'feedback', component: FeedbackPage, meta: { title: '用户反馈' } },
        { path: 'users/:id([a-fA-F0-9-]{36})', name: 'user', component: UserDetailsPage, props: true, meta: { title: '用户详情' } },
      ],
    },
    { path: '/:pathMatch(.*)*', redirect: { name: 'overview' } },
  ],
})

router.beforeEach(async to => {
  await restoreSession()
  if (to.meta.requiresAdmin && !session.value) return { name: 'login', query: { next: to.fullPath } }
  if (to.name === 'login' && session.value) return { name: 'overview' }
})

router.afterEach(to => { document.title = String(to.meta.title ?? '管理后台') + ' · 文序' })
