import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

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

export default defineConfig({
  plugins: [react(), bundleLocalOrtWasm()],
  server: {
    host: '127.0.0.1',
    port: 5173,
  },
  worker: {
    format: 'es',
  },
  optimizeDeps: {
    exclude: ['@huggingface/transformers'],
  },
});
