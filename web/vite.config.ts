import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { sitePlugin } from './src/site/plugin';

export default defineConfig({
  plugins: [react(), sitePlugin()],
  server: {
    // The API on its usual port; the browser tests may start theirs on another (E2E_API_PORT).
    proxy: { '/api': `http://localhost:${process.env.E2E_API_PORT || '3000'}` },
  },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./src/test-setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
  },
});
