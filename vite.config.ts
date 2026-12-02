import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import { fileURLToPath, URL } from 'node:url'
import { docxEditorPlugins } from './build/docx-editor-plugins.ts'
import { createApiMiddleware, lockDocumentWorkspace } from './server/api.mjs'

export default defineConfig(({ mode }) => ({
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: {
    watch: { ignored: ['**/data/**', '**/output/**', '**/tmp/**'] },
  },
  plugins: [...docxEditorPlugins, vue(), tailwindcss(), {
    name: 'pi-docx-local-api',
    configureServer(server) {
      const release = lockDocumentWorkspace()
      server.httpServer?.once('close', release)
      server.middlewares.use(createApiMiddleware())
    },
  }],
  optimizeDeps: {
    exclude: ['@docx-editor.dev/vue', '@docx-editor.dev/core', '@docx-editor.dev/core/store', '@docx-editor.dev/core/editor', '@docx-editor.dev/core/layout'],
    esbuildOptions: {
      target: 'esnext',
    },
  },
  build: {
    target: 'esnext',
    ...(mode === 'browser-tests' && { rollupOptions: { input: ['index.html', 'test/fixtures/browser-preview.html'] } }),
  },
}))
