// Many blocks at once (Bobbie, Dec 17, 2026: printing all 112 blocks gave a 500). D1 allows only 100 values in one
// query, so making blocks for 110 students and printing all of them (or 95 picked) must still work. Checked in the
// database: every block made once with its own numbers, every ticket printed once. A block is marked printed when
// the print dialog opens, not when its page is looked at (Bobbie, Dec 17, 2026), and only that page's blocks.
// Local test server + test D1; makes and removes its own data.
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { BASE, sql, q, startServer, stopServer, makeFixture, cleanup, edit, launchBrowser, checkTicketData } from './helpers/local.mjs';

const K = 110;
let f, kids, made;
before(async () => {
  await startServer();
  f = makeFixture({ types: [['Adult', 1000]], published: true, limit: null });
  sql(Array.from({ length: K }, (_, i) => `INSERT INTO students (name, code) VALUES (${q(`${f.tag} Kid ${i}`)}, ${q(String(100000 + ((Number('0x' + f.tag.slice(-4)) * 131 + i * 7919) % 900000)))});`).join('\n'));
  [kids] = sql(`SELECT id FROM students WHERE name LIKE ${q(f.tag + ' Kid %')} ORDER BY id`);
});
after(() => {
  // cleanup() removes the fixture's own two students; these are extra.
  if (f) sql(`DELETE FROM tickets WHERE event_id = ${f.event.id}; DELETE FROM ticket_blocks WHERE event_id = ${f.event.id}; DELETE FROM students WHERE name LIKE ${q(f.tag + ' Kid %')};`);
  cleanup(f); stopServer();
});
afterEach(() => checkTicketData(f.event.id));

test(`making blocks for ${K} students in one go: ${K} blocks, each 5 tickets in its own numbers`, async () => {
  const r = await edit(f, { action: 'tix-blocks', event: f.event.id, students: kids.map((k) => k.id), per: 5 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  made = r.body.blocks;
  const [blocks, tix] = sql(`SELECT id, student_id, first_no, last_no FROM ticket_blocks WHERE event_id = ${f.event.id} ORDER BY id;
    SELECT block_id, no FROM tickets WHERE event_id = ${f.event.id} ORDER BY no`);
  assert.deepEqual(made, blocks.map((b) => b.id), 'the reply lists every new block, once');
  assert.deepEqual(blocks.map((b) => b.student_id), kids.map((k) => k.id));
  assert.deepEqual(tix.map((t) => t.no), Array.from({ length: K * 5 }, (_, i) => i + 1));
  for (const b of blocks) assert.deepEqual(tix.filter((t) => t.block_id === b.id).map((t) => t.no), [0, 1, 2, 3, 4].map((k) => b.first_no + k));
});

test(`printing ${K} blocks together works, prints every ticket once; just looking marks nothing printed`, async () => {
  const r = await fetch(`${BASE}/events/${f.event.slug}/tickets/print?layout=together`, { headers: { Cookie: f.cookie } });
  const html = await r.text();
  assert.equal(r.status, 200, html.match(/"message":"([^"]+)"/)?.[1]);
  const [codes] = sql(`SELECT code FROM tickets WHERE event_id = ${f.event.id}`);
  for (const { code } of codes) assert.equal(html.split(`${code.slice(0, 4)}-${code.slice(4)}`).length - 1, 1, `ticket ${code} printed once`);
  assert.equal(sql(`SELECT COUNT(*) AS n FROM ticket_blocks WHERE event_id = ${f.event.id} AND printed_at IS NOT NULL`)[0][0].n, 0, 'looking at the page marks nothing printed');
});

test('printing 95 picked blocks (?block=…): only those printed, and marked printed when the print dialog opens', async () => {
  const pick = made.slice(0, 95);
  const browser = await launchBrowser();
  const ctx = await browser.newContext({ extraHTTPHeaders: { Cookie: f.cookie, 'cf-connecting-ip': `${f.tag}-print` } });
  const page = await ctx.newPage();
  const res = await page.goto(`${BASE}/events/${f.event.slug}/tickets/print?block=${pick.join(',')}`);
  const html = await page.content();
  assert.equal(res.status(), 200, html.match(/"message":"([^"]+)"/)?.[1]);
  const marked = () => sql(`SELECT COUNT(*) AS n FROM ticket_blocks WHERE event_id = ${f.event.id} AND printed_at IS NOT NULL`)[0][0].n;
  await page.waitForTimeout(500);
  assert.equal(marked(), 0, 'not marked just by opening it');
  // The print dialog opening (Print button or Ctrl/⌘+P) fires beforeprint; twice marks once.
  await page.evaluate(() => { dispatchEvent(new Event('beforeprint')); dispatchEvent(new Event('beforeprint')); });
  for (let i = 0; i < 50 && marked() < pick.length; i++) await page.waitForTimeout(100);
  await browser.close();
  const [rows] = sql(`SELECT t.code, b.id AS block, b.printed_at FROM tickets t JOIN ticket_blocks b ON b.id = t.block_id WHERE t.event_id = ${f.event.id}`);
  for (const t of rows) {
    const inPick = pick.includes(t.block);
    assert.equal(html.includes(`${t.code.slice(0, 4)}-${t.code.slice(4)}`), inPick, `ticket ${t.code} printed only if its block was picked`);
    assert.equal(t.printed_at !== null, inPick, 'only the picked blocks marked printed');
  }
});

test('the printed mark is only for an editor, and only for that event’s blocks', async () => {
  const [one] = made;
  sql(`UPDATE ticket_blocks SET printed_at = NULL WHERE event_id = ${f.event.id}`);
  const anon = await fetch(BASE + '/api/edit', { method: 'POST', headers: { 'content-type': 'application/json', Origin: BASE }, body: JSON.stringify({ action: 'tix-mark-printed', event: f.event.id, blocks: [one] }) });
  assert.ok(anon.status >= 400);
  assert.equal((await edit(f, { action: 'tix-mark-printed', event: f.event.id + 999999, blocks: [one] })).status, 200);
  assert.equal(sql(`SELECT printed_at FROM ticket_blocks WHERE id = ${one}`)[0][0].printed_at, null, 'another event’s id marks nothing');
  assert.equal((await edit(f, { action: 'tix-mark-printed', event: f.event.id, blocks: [one, 'x', -1] })).status, 200);
  const [rows] = sql(`SELECT id, printed_at FROM ticket_blocks WHERE event_id = ${f.event.id}`);
  assert.deepEqual(rows.filter((r) => r.printed_at).map((r) => r.id), [one], 'just that block');
});
