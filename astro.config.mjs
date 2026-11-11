// @ts-check
import { defineConfig } from 'astro/config';
import cloudflare from '@astrojs/cloudflare';

export default defineConfig({
  site: 'https://warsawbands.org',
  output: 'server',
  adapter: cloudflare({ imageService: 'passthrough' }),
  security: { checkOrigin: true },
  // Old-site URLs that moved.
  redirects: {
    '/calendar': '/events',
    '/login': '/admin/login',
    '/reset-password': '/admin/login',
  },
});
