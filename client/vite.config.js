import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // Sentry release tag: Vercel exposes the commit SHA at build time; VITE_* is not needed for it.
  define: { __APP_RELEASE__: JSON.stringify(process.env.VERCEL_GIT_COMMIT_SHA || '') },
});
