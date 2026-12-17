import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  envDir: false,
  plugins: [react()],
  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: true,
    // Quick Tunnel requests arrive with a trycloudflare.com Host header.
    // Vite otherwise rejects the public preview with HTTP 403.
    allowedHosts: true,
    proxy: {
      '/api/v1/buyin-plugin-desktop': {
        target: 'http://127.0.0.1:4000',
        ws: true,
      },
      '/api': {
        target: 'http://127.0.0.1:4000',
        changeOrigin: true,
      },
    },
  },
  test: {
    environment: 'jsdom',
    env: {
      VITE_API_MODE: 'mock',
    },
    setupFiles: './src/test/setup.ts',
    include: ['src/**/*.test.{ts,tsx}'],
    globals: true,
  },
});
