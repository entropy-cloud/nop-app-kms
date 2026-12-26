import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
// The Node service serves whatever lives here, so the bundle lands in the directory it
// reads. `_`-prefixed per the repo's rule for generated output; gitignored.
const outDir = path.resolve(here, '..', 'public', '_assets');

export default defineConfig(({ command }) => {
  if (command === 'build') rmSync(outDir, { recursive: true, force: true });
  return {
    plugins: [react()],
    root: here,
    base: './',
    build: {
      outDir,
      emptyOutDir: true,
      target: 'es2022',
      sourcemap: false,
      // rolldown's default chunking splits the vendor code; no manualChunks needed
    },
    server: {
      // dev proxy: the console talks to the retrieval service on its own port
      proxy: {
        '/search': 'http://127.0.0.1:8120',
        '/stats': 'http://127.0.0.1:8120',
        '/health': 'http://127.0.0.1:8120',
        '/chapter': 'http://127.0.0.1:8120',
        '/doc-structure': 'http://127.0.0.1:8120',
        '/baseline': 'http://127.0.0.1:8120',
        '/admin': 'http://127.0.0.1:8120',
      },
    },
  };
});
