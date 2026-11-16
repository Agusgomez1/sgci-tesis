import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { readProxyTarget } from './src/config.ts';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'SGCI_');
  const target = readProxyTarget(env.SGCI_API_PROXY_TARGET ?? 'http://127.0.0.1:3000');
  // This development proxy contains no credentials and never grants API permissions.
  const proxy = { '/api': { target, changeOrigin: false } };
  return {
    plugins: [react()],
    server: { host: '127.0.0.1', port: 5173, strictPort: true, proxy },
    preview: { host: '127.0.0.1', port: 4173, strictPort: true, proxy },
  };
});
