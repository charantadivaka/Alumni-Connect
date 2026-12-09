import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:5000',
        changeOrigin: true,
      },
      '/socket.io': {
        target: 'http://localhost:5000',
        ws: true,
        changeOrigin: true,
      },
    },
  },
  // Vitest 1.x bundles Vite 5 (esbuild), whereas @vitejs/plugin-react v6 configures Vite 8's oxc transform.
  // Explicitly enable the automatic JSX runtime during Vitest runs without affecting Vite 8 builds.
  ...(process.env.VITEST ? { esbuild: { jsx: 'automatic' } } : {}),
  // ── Vitest configuration ────────────────────────────────────────────
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: [fileURLToPath(new URL('./tests/setup.js', import.meta.url))],
    include: ['tests/**/*.test.{js,jsx}'],
    css: true,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov', 'json-summary'],
      include: ['src/**/*.{js,jsx}'],
      exclude: ['src/main.jsx', 'src/styles/**'],
    },
  },
});

