import { defineConfig } from 'vite';

export default defineConfig({
  // Relative base so the built files work from any path (e.g. GitHub Pages).
  base: './',
  server: {
    port: 5173,
    open: true,
  },
  build: {
    outDir: 'dist',
    target: 'es2022',
    sourcemap: true,
  },
});
