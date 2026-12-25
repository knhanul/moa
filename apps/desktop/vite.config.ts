import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: { port: 5183, strictPort: true, host: 'localhost', watch: { ignored: ['**/src-tauri/**'] } },
  build: { outDir: 'dist', target: ['chrome120', 'safari16'], chunkSizeWarningLimit: 1200 },
});
