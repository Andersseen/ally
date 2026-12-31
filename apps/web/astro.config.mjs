// @ts-check
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'astro/config';
import { loadEnv } from 'vite';
import { securityHeaders } from './security-headers.mjs';

// Astro reads `.env` for the pages; this file has to ask for it.
const env = loadEnv(process.env.NODE_ENV ?? 'production', import.meta.dirname, 'PUBLIC_');

export default defineConfig({
  output: 'static',
  integrations: [
    securityHeaders({
      apiBase: env.PUBLIC_ALLY_API_BASE ?? 'http://127.0.0.1:8787',
      analyticsUrl: env.PUBLIC_UMAMI_URL,
    }),
  ],
  devToolbar: { enabled: false },
  vite: {
    plugins: [tailwindcss()],
  },
});
