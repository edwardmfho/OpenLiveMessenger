import { resolve } from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'

export default defineConfig({
  main: { plugins: [externalizeDepsPlugin()] },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: { rollupOptions: {
      input: {
        index: resolve(import.meta.dirname, 'src/preload/index.ts'),
        session: resolve(import.meta.dirname, 'src/preload/session.ts')
      },
      output: { format: 'cjs', entryFileNames: '[name].cjs' }
    } }
  },
  renderer: {
    root: resolve(import.meta.dirname),
    plugins: [react(), tailwindcss()],
    build: {
      rollupOptions: {
        input: {
          index: resolve(import.meta.dirname, 'index.html'),
          session: resolve(import.meta.dirname, 'session.html')
        }
      }
    }
  }
})
