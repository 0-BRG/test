import { defineConfig } from 'vite';

export default defineConfig({
  // @ffmpeg/ffmpeg creates its worker at runtime; pre-bundling breaks Vite's worker URL.
  optimizeDeps: {
    exclude: ['@ffmpeg/ffmpeg']
  },
  server: {
    allowedHosts: true,
    host: '0.0.0.0',
    port: 5173,
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp'
    }
  },
  preview: {
    host: '0.0.0.0',
    port: 5173,
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp'
    }
  }
});
