import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const target = process.env.ADMIN_BACKEND_URL || env.ADMIN_BACKEND_URL || 'http://127.0.0.1:18080';
  const tlsDir = process.env.ADMIN_TLS_DIR || env.ADMIN_TLS_DIR;
  const https = tlsDir ? {
    key: readFileSync(join(tlsDir, 'admin-private.pem')),
    cert: readFileSync(join(tlsDir, 'admin-public.pem')),
  } : undefined;
  const proxy = { '/api/': {
    target, rewrite: (path: string) => path.slice(4),
    headers: { 'x-fitplan-admin-https': https ? '1' : '0' },
  } };
  return {
    plugins: [react()],
    server: { host: '127.0.0.1', port: 5173, strictPort: true, proxy },
    preview: { host: '127.0.0.1', port: 4173, strictPort: true, proxy, https },
  };
});
