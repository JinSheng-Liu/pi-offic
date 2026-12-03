import { createApp } from 'vue'
import App from './App.vue'
import { router } from './router'
import './styles/theme.css'
import './styles/admin.css'

createApp(App).use(router).mount('#admin-app')
