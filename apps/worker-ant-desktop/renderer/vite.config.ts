import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'path';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  base: './', // Electron file:// 协议需要相对路径
  root: '.',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      output: {
        // zx_20261202_5 S8：交付物类型词表是**跨页共享唯一真源**——固定成独立 chunk，
        // 避免按需页与主包各内联一份（rr_zx_20260913 的“全 dist 恰一份副本”判据）。
        manualChunks(id) {
          if (id.includes('/src/main/core/deliverable-types.ts')) return 'deliverable-types';
          return undefined;
        },
      },
    },
  },
  server: {
    port: 5173,
    strictPort: true,
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
  },
});
