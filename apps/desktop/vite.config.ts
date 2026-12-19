import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Dev: `npm run app -- --no-window --port 4780 --dev http://localhost:5173` in one terminal, `npm run app:dev` in another.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: { '/api': { target: process.env.CMJ_API ?? 'http://127.0.0.1:4780', changeOrigin: true } },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // Fonts and images ship as files: the app's CSP allows nothing inline.
    assetsInlineLimit: 0,
    target: 'es2022',
  },
});
