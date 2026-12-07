import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const require = createRequire(import.meta.url);

const ORT_FILES = [
  'ort-wasm-simd-threaded.asyncify.mjs',
  'ort-wasm-simd-threaded.asyncify.wasm',
] as const;

/** Serves and bundles ONNX Runtime WASM assets locally under /ort/ so offline STT needs no CDN. */
function bundleLocalOrtWasm(): Plugin {
  const ortDist = resolve(import.meta.dirname, 'node_modules/onnxruntime-web/dist');
  return {
    name: 'pong-local-ort-wasm',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const cleanPath = (req.url ?? '').split('?')[0];
        const match = ORT_FILES.find((f) => cleanPath === `/ort/${f}`);
        if (!match) return next();
        const body = readFileSync(resolve(ortDist, match));
        res.setHeader('Content-Type', match.endsWith('.wasm') ? 'application/wasm' : 'text/javascript; charset=utf-8');
        res.end(body);
      });
    },
    generateBundle() {
      for (const file of ORT_FILES) {
        this.emitFile({
          type: 'asset',
          fileName: `ort/${file}`,
          source: readFileSync(resolve(ortDist, file)),
        });
      }
    },
  };
}

/**
 * Starts pongd in standalone localhost dev mode and injects its loopback URL & per-launch token.
 * Skipped when `PONG_NO_DEV_DAEMON=1` (Electron dev mode supplies its own daemon via preload IPC).
 */
function pongLocalDaemonDev(): Plugin {
  const skipDaemon = process.env.PONG_NO_DEV_DAEMON === '1';
  let daemon: { url: string; token: string; close: () => Promise<void> } | null = null;
  let starting: Promise<{ url: string; token: string; close: () => Promise<void> }> | null = null;
  let boundPort = 5173;

  const ensureDaemon = async () => {
    if (skipDaemon) return null;
    if (daemon) return daemon;
    if (!starting) {
      const { startPongDaemon } = require('./daemon/server.cjs');
      starting = startPongDaemon({
        port: 0,
        allowedOrigins: [`http://127.0.0.1:${boundPort}`, `http://localhost:${boundPort}`],
      }).then((d: { url: string; token: string; close: () => Promise<void> }) => {
        daemon = d;
        return d;
      });
    }
    return starting;
  };

  return {
    name: 'pong-local-daemon-dev',
    apply: 'serve',
    configureServer(server) {
      if (skipDaemon) return;
      server.httpServer?.once('listening', () => {
        const addr = server.httpServer?.address();
        if (addr && typeof addr === 'object' && addr.port) {
          boundPort = addr.port;
        }
        void ensureDaemon();
      });
      server.httpServer?.once('close', () => {
        if (daemon) {
          const d = daemon;
          daemon = null;
          void d.close();
        }
      });
    },
    async transformIndexHtml(html) {
      if (skipDaemon) return html;
      const d = await ensureDaemon();
      if (!d) return html;
      const script = `<script>window.__PONG_DEV_DAEMON__=${JSON.stringify({ url: d.url, token: d.token })};</script>`;
      return html.replace('</head>', `${script}</head>`);
    },
  };
}

export default defineConfig({
  plugins: [react(), bundleLocalOrtWasm(), pongLocalDaemonDev()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    cors: false,
  },
  worker: {
    format: 'es',
  },
  optimizeDeps: {
    exclude: ['@huggingface/transformers', 'onnxruntime-web'],
  },
});
