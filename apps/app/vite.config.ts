import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import { routes } from './runner/platforms.mjs';

export default defineConfig({
  plugins: [vue()],
  define: { __CRAWLER_ROUTES__: JSON.stringify(routes) },
  server: { host: '127.0.0.1', port: 1420, strictPort: true },
});
