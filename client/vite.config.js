import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // Sentry release tag: Vercel exposes the commit SHA at build time; VITE_* is not needed for it.
  // B17: no source maps in production builds (Vite's default, made explicit). Sentry stack traces stay
  // minified until source maps are uploaded privately. E1.16: Vite minifies JS (esbuild) and CSS by default.
  build: { sourcemap: false },
  define: { __APP_RELEASE__: JSON.stringify(process.env.VERCEL_GIT_COMMIT_SHA || '') },
});
