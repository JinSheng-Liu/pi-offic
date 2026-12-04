import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'

export default defineConfig({
  base: '/admin/',
  plugins: [vue()],
  server: {
    host: '127.0.0.1',
    port: 5181,
    strictPort: true,
    proxy: {
      '^/api/admin(?:/|$)': {
        target: 'http://127.0.0.1:5180',
        configure(proxy) {
          proxy.on('proxyReq', (upstream, request) => {
            // 仅本地开发页面允许使用该同源代理
            if (request.headers.host === '127.0.0.1:5181' && request.headers.origin === 'http://127.0.0.1:5181') {
              upstream.removeHeader('origin')
            }
          })
        },
      },
    },
  },
})
