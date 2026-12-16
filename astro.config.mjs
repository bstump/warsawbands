// @ts-check
import { defineConfig } from 'astro/config';
import cloudflare from '@astrojs/cloudflare';

export default defineConfig({
  site: 'https://warsawbands.org',
  output: 'server',
  adapter: cloudflare({ imageService: 'passthrough' }),
  security: { checkOrigin: true },
  // Scripts always go in their own files, never inline in the page: the Content-Security-Policy (src/middleware.ts)
  // allows no inline scripts.
  vite: { build: { assetsInlineLimit: 0 } },
  // Old-site URLs that moved.
  redirects: {
    '/calendar': '/events',
    '/login': '/admin/login',
    '/reset-password': '/admin/login',
  },
});
