import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { localPrintPlugin } from './server/localPrintPlugin';

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react(), localPrintPlugin()],
  server: {
    port: 3000,
    host: '0.0.0.0',
    open: true,
  },
});
