import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// The interface for pipdo.site/try/: the same screens as the app, with src/try.ts instead of the app server.
export default defineConfig({
  mode: 'site',
  base: './',
  publicDir: false,
  plugins: [
    react(),
    {
      name: 'latin-fonts-only',
      enforce: 'pre',
      // The page needs two font files, not the app's thirty.
      transform: (code, id) => (/fontsource.*\.css/.test(id) ? { code: (code.match(/\/\* [^*]*-latin-[\w-]+ \*\/\s*@font-face \{[^}]*\}/g) ?? []).filter((f) => !f.includes('latin-ext')).join('\n').replace(/, url\([^)]*\.woff\) format\('woff'\)/g, ''), map: null } : null),
    },
  ],
  build: {
    outDir: '../../site/try',
    emptyOutDir: true,
    assetsInlineLimit: 0,
    target: 'es2022',
    modulePreload: false,
    rollupOptions: {
      input: resolve(import.meta.dirname, 'try.html'),
      // Browsers keep these for a year, so every version gets its own names.
      output: { entryFileNames: 'try-[hash].js', chunkFileNames: '[name]-[hash].js', assetFileNames: '[name]-[hash][extname]' },
    },
  },
});
