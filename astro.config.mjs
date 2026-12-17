// @ts-check
import { defineConfig } from 'astro/config';
import cloudflare from '@astrojs/cloudflare';

// The test server (tests/helpers/local.mjs) runs with WB_TEST_STATE set: its own local D1/R2 (never your dev data)
// and its own Vite cache, so it can run next to your normal `astro dev`.
const testState = process.env.WB_TEST_STATE;

export default defineConfig({
  site: 'https://warsawbands.org',
  output: 'server',
  adapter: cloudflare({ imageService: 'passthrough', ...(testState ? { persistState: { path: testState } } : {}) }),
  security: { checkOrigin: true },
  // Scripts always go in their own files, never inline in the page: the Content-Security-Policy (src/middleware.ts)
  // allows no inline scripts.
  vite: { build: { assetsInlineLimit: 0 }, ...(testState ? { cacheDir: 'node_modules/.vite-test' } : {}) },
  // Old-site URLs that moved.
  redirects: {
    '/calendar': '/events',
    '/login': '/admin/login',
    '/reset-password': '/admin/login',
  },
});
