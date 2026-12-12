import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Use relative base './' so builds work cleanly on both root domains (Netlify)
// and subpath deployments (GitHub Pages: /mortgage-visualizer/).
export default defineConfig({
  plugins: [react()],
  base: './',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
})