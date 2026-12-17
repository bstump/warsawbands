// Many blocks at once (Bobbie, Dec 17, 2026: printing all 112 blocks gave a 500). D1 allows only 100 values in one
// query, so making blocks for 110 students and printing all of them (or 95 picked) must still work. Checked in the
// database: every block made once with its own numbers, every ticket printed once, every block marked printed.
// Local test server + test D1; makes and removes its own data.
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { BASE, sql, q, startServer, stopServer, makeFixture, cleanup, edit, checkTicketData } from './helpers/local.mjs';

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

test(`printing ${K} blocks together works, prints every ticket once and marks every block printed`, async () => {
  const r = await fetch(`${BASE}/events/${f.event.slug}/tickets/print?layout=together`, { headers: { Cookie: f.cookie } });
  const html = await r.text();
  assert.equal(r.status, 200, html.match(/"message":"([^"]+)"/)?.[1]);
  const [codes] = sql(`SELECT code FROM tickets WHERE event_id = ${f.event.id}`);
  for (const { code } of codes) assert.equal(html.split(`${code.slice(0, 4)}-${code.slice(4)}`).length - 1, 1, `ticket ${code} printed once`);
  assert.equal(sql(`SELECT COUNT(*) AS n FROM ticket_blocks WHERE event_id = ${f.event.id} AND printed_at IS NULL`)[0][0].n, 0, 'all marked printed');
});

test('printing 95 picked blocks (?block=…) works and prints only those', async () => {
  const pick = made.slice(0, 95);
  sql(`UPDATE ticket_blocks SET printed_at = NULL WHERE event_id = ${f.event.id}`);
  const r = await fetch(`${BASE}/events/${f.event.slug}/tickets/print?block=${pick.join(',')}`, { headers: { Cookie: f.cookie } });
  const html = await r.text();
  assert.equal(r.status, 200, html.match(/"message":"([^"]+)"/)?.[1]);
  const [rows] = sql(`SELECT t.code, b.id AS block, b.printed_at FROM tickets t JOIN ticket_blocks b ON b.id = t.block_id WHERE t.event_id = ${f.event.id}`);
  for (const t of rows) {
    const inPick = pick.includes(t.block);
    assert.equal(html.includes(`${t.code.slice(0, 4)}-${t.code.slice(4)}`), inPick, `ticket ${t.code} printed only if its block was picked`);
    assert.equal(t.printed_at !== null, inPick, 'only the picked blocks marked printed');
  }
});
