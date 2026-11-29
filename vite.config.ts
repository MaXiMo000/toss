import { defineConfig } from 'vite'

export default defineConfig({
  root: 'web',
  server: { proxy: { '/ws': { target: 'ws://localhost:8790', ws: true }, '/config': 'http://localhost:8790' } },
  // Old Android Chrome and iOS 12 Safari still need to run the app.
  build: { outDir: '../dist', emptyOutDir: true, target: ['es2017', 'chrome64', 'safari12'], sourcemap: false },
})
