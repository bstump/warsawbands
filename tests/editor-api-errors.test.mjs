// The editor API refuses malformed input with a clear 400 (never reaching the database) and never shows database errors
// (found by the OWASP ZAP scan, Dec 15, 2026). Local dev server + local D1; makes and removes its own sign-in.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BASE, ROOT, sql, startServer, stopServer, makeEditor, removeEditor } from './helpers/local.mjs';

let ed, eventId;
before(async () => {
  await startServer();
  ed = makeEditor();
  [[{ id: eventId }]] = [sql('SELECT id FROM events ORDER BY id LIMIT 1')[0]];
});
after(() => { removeEditor(ed); stopServer(); });
const api = async (body) => {
  const r = await fetch(BASE + '/api/edit', { method: 'POST', headers: { 'content-type': 'application/json', Origin: BASE, Cookie: ed.cookie }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
};

test('a malformed ref (e.g. a quote added, as ZAP sent) gets a 400, not a database error', async () => {
  for (const ref of [`event:${eventId}'`, 'event:1 OR 1=1', 'event:-1', 'event:1.5', 'event:abc']) {
    const r = await api({ action: 'draft', ref, field: 'title', value: 'x' });
    assert.equal(r.status, 400, ref);
    assert.doesNotMatch(JSON.stringify(r.body), /D1_|SQLITE|no such/i, ref);
  }
});

test('entity names must be real ones, not built-in object properties', async () => {
  for (const ref of ['constructor:1', 'toString:1', '__proto__:1', 'users:1']) {
    const r = await api({ action: 'draft', ref, field: 'title', value: 'x' });
    assert.equal(r.status, 400, ref);
    assert.equal(r.body.error, 'That can’t be edited.', ref);
  }
});

test('a good ref still saves a draft', async () => {
  const [[{ title }]] = [sql(`SELECT title FROM events WHERE id = ${eventId}`)[0]];
  const r = await api({ action: 'draft', ref: `event:${eventId}`, field: 'title', value: title });
  assert.equal(r.status, 200, JSON.stringify(r.body));
});

test('database errors are never shown to the browser', () => {
  const src = readFileSync(join(ROOT, 'src/pages/api/edit.ts'), 'utf8');
  assert.match(src, /\/D1_\|SQLITE\|no such \(table\|column\)\|constraint failed\/i\.test\(msg\) \? 'Something went wrong\. Try again\.'/);
});

test('static files get the security headers too (public/_headers)', () => {
  const h = readFileSync(join(ROOT, 'public/_headers'), 'utf8');
  assert.match(h, /^\/\*$/m);
  for (const line of ['X-Content-Type-Options: nosniff', 'X-Frame-Options: DENY', 'Referrer-Policy: strict-origin-when-cross-origin', 'Strict-Transport-Security: max-age=31536000', "Content-Security-Policy: frame-ancestors 'none'; object-src 'none'; base-uri 'self'"])
    assert.match(h, new RegExp(`^  ${line.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm'), line);
});
