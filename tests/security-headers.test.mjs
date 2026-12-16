// Security headers and security.txt (local dev server; reads no data).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { BASE, ROOT, startServer, stopServer } from './helpers/local.mjs';

before(startServer);
after(stopServer);
const dirs = (h) => Object.fromEntries(h.split(';').map((d) => d.trim().split(/\s+/)).filter((d) => d[0]).map(([k, ...v]) => [k, v]));

test('every page sends a full Content-Security-Policy', async () => {
  for (const path of ['/', '/contact', '/admin/login', '/nope-404']) {
    const r = await fetch(BASE + path);
    const csp = dirs(r.headers.get('content-security-policy') ?? '');
    assert.deepEqual(csp['default-src'], ["'self'"], path);
    // In dev, Vite and the dev toolbar add 'unsafe-inline' (see the next test); in production scripts come only from our own files + Turnstile.
    assert.deepEqual(csp['script-src'].filter((v) => v !== "'unsafe-inline'"), ["'self'", 'https://challenges.cloudflare.com', 'https://static.cloudflareinsights.com'], path);
    assert.ok(csp['connect-src'].includes('https://cloudflareinsights.com'), `${path}: Web Analytics can report`);
    assert.ok(!csp['script-src'].includes("'unsafe-eval'"), path);
    for (const k of ['frame-ancestors', 'object-src']) assert.deepEqual(csp[k], ["'none'"], `${path} ${k}`);
    assert.deepEqual(csp['base-uri'], ["'self'"], path);
    assert.deepEqual(csp['form-action'], ["'self'"], path);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(r.headers.get('x-frame-options'), 'DENY');
  }
});

test("script 'unsafe-inline' is only ever added in dev", () => {
  const src = readFileSync(join(ROOT, 'src/middleware.ts'), 'utf8');
  const uses = src.split('\n').filter((l) => l.includes("'unsafe-inline'") && l.includes('script-src'));
  assert.equal(uses.length, 1);
  assert.match(uses[0], /import\.meta\.env\.DEV \? " 'unsafe-inline'" : ''/);
});

test('no inline event handlers (onclick= …) anywhere in the site’s code, and scripts are never inlined', () => {
  const walk = (d) => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : [p]; });
  const bad = walk(join(ROOT, 'src')).filter((p) => /\.(astro|ts)$/.test(p)).filter((p) => /\son[a-z]+="/.test(readFileSync(p, 'utf8')));
  assert.deepEqual(bad, []);
  assert.match(readFileSync(join(ROOT, 'astro.config.mjs'), 'utf8'), /assetsInlineLimit: 0/);
});

test('security.txt points to the contact form (no email address) and has an Expires date within a year', async () => {
  const r = await fetch(BASE + '/.well-known/security.txt');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /^text\/plain/);
  const t = await r.text();
  assert.match(t, /^Contact: https:\/\/[^/]+\/contact\?to=website$/m);
  assert.doesNotMatch(t, /@|mailto:/);
  const exp = new Date(t.match(/^Expires: (\S+)$/m)[1]);
  const days = (exp - Date.now()) / 864e5;
  assert.ok(days > 300 && days <= 366, `${days} days`);
  assert.match(t, /^Canonical: https:\/\/[^/]+\/\.well-known\/security\.txt$/m);
});
