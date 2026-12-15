import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const environment = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;

export default defineConfig({
  base: environment?.VITE_BASE_PATH || '/',
  plugins: [react()],
  server: {
    host: '0.0.0.0',
    proxy: {
      '/api': 'http://127.0.0.1:3001',
      '/oauth': 'http://127.0.0.1:3001',
    },
  },
});
