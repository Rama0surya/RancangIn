import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Saat pengembangan, Vite melayani UI dan meneruskan /api ke server Node.
// Saat build, hasilnya jatuh ke web/dist dan disajikan oleh server Node itu sendiri.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5180,
    proxy: {
      '/api': {
        target: process.env.API_TARGET || 'http://127.0.0.1:8710',
        changeOrigin: true,
        // SSE mati kalau proxy ikut mem-buffer.
        configure: (proxy) => {
          proxy.on('proxyRes', (proxyRes) => {
            if (String(proxyRes.headers['content-type'] || '').includes('text/event-stream')) {
              proxyRes.headers['cache-control'] = 'no-cache, no-transform';
            }
          });
        }
      }
    }
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      output: {
        // Mermaid berat dan jarang dipakai; dipisah supaya muat awal tetap ringan.
        manualChunks: {
          vendor: ['react', 'react-dom', 'react-router-dom'],
          flow: ['@xyflow/react']
        }
      }
    }
  }
});
