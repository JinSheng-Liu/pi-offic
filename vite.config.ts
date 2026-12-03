import { defineConfig, normalizePath } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import { fileURLToPath, URL } from 'node:url'
import { resolve } from 'node:path'
import { docxEditorPlugins } from './build/docx-editor-plugins.ts'
import { createApiMiddleware, lockDocumentWorkspace, workspaceStorageRoots } from './server/api.mjs'

const storagePaths = workspaceStorageRoots.map(normalizePath)
const staticPaths = ['public', 'dist'].map(path => normalizePath(resolve(path)))
const within = (path: string, root: string) =>
  path.toLowerCase() === root.toLowerCase() || path.toLowerCase().startsWith(root.toLowerCase() + '/')
if (storagePaths.some(root => staticPaths.some(path => within(root, path) || within(path, root)))) {
  throw new Error('文稿目录必须位于 public 和 dist 静态目录之外。')
}
const privateFiles = storagePaths.map(path => path.replace(/[!*?\[\]{}()]/gu, '\\$&') + '/**')

export default defineConfig(({ mode }) => ({
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: {
    watch: { ignored: ['**/data/**', '**/output/**', '**/tmp/**'] },
    fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', ...privateFiles] },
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
