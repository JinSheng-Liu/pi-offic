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
            // Only the local dev page can use this same-origin proxy.
            if (request.headers.host === '127.0.0.1:5181' && request.headers.origin === 'http://127.0.0.1:5181') {
              upstream.removeHeader('origin')
            }
          })
        },
      },
    },
  },
})
