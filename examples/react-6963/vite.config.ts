import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { aoriDevProxy } from './dev-proxy';

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  // `''` prefix loads ALL env vars (including non-VITE_ ones like AORI_API_KEY
  // and *_RPC_URL) for use by the server-side proxy plugin. Only VITE_-prefixed
  // vars are ever exposed to client code via import.meta.env.
  const env = loadEnv(mode, process.cwd(), '');

  return {
    plugins: [react(), aoriDevProxy(env)],
    server: { port: 3000 },
    // The example uses a `file:../..` SDK link. Vite would otherwise try to
    // optimize / prebundle the SDK out of the workspace's node_modules and
    // crash on its CJS+ESM dual exports. Excluding it keeps Vite's optimizer
    // out of our way and lets the SDK load through normal node resolution.
    optimizeDeps: { exclude: ['@aori/usdm-bridge-sdk'] },
  };
});
