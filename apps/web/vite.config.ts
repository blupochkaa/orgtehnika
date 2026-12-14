import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const lanHosts = (process.env.LAN_HOST ?? '')
  .split(',')
  .map((host) => host.trim())
  .filter(Boolean);

export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    allowedHosts: ['localhost', '127.0.0.1', ...lanHosts],
    proxy: {
      '/api': {
        target: process.env.API_PROXY_TARGET ?? 'http://127.0.0.1:3000',
      },
    },
  },
});
