// Ticket blocks made by type: each paper ticket's type is set when the block is made and printed on it
// (local dev server + local D1; makes and removes its own data).
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BASE, ROOT, sql, startServer, stopServer, makeFixture, cleanup, edit, checkTicketData } from './helpers/local.mjs';

let f, adult, child;
before(async () => {
  await startServer();
  f = makeFixture({ types: [['Adult', 1200], ['Child', 600]] });
  [adult, child] = f.types;
  sql(`UPDATE ticket_types SET online = 0, note = 'Ages 5–12' WHERE id = ${child.id};`); // Child is paper only
});
after(() => { cleanup(f); stopServer(); });
afterEach(() => { if (f) checkTicketData(f.event.id); }); // the ticket data stays consistent (checked in the database)
const text = async (r) => (await r.text()).replace(/ data-astro-source-[a-z]+="[^"]*"| data-astro-cid-[a-z0-9]+/g, '');
const page = async (path) => text(await fetch(BASE + path, { headers: { Cookie: f.cookie } }));
const tickets = (where) => sql(`SELECT id, no, type_id, price, sold_at, block_id FROM tickets WHERE event_id = ${f.event.id} ${where} ORDER BY no`)[0];

test('each student gets the same mix, numbered in one run grouped by type', async () => {
  const [one, two] = f.students;
  const r = await edit(f, { action: 'tix-blocks', event: f.event.id, students: [one.id, two.id], types: [{ id: child.id, n: 2 }, { id: adult.id, n: 3 }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.blocks.length, 2);
  const t = tickets('');
  assert.deepEqual(t.map((x) => x.no), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  // Adult first (the types' order), whatever order the dialog sent them in.
  const kind = (x) => (x.type_id === adult.id ? 'A' : x.type_id === child.id ? 'C' : '?');
  assert.equal(t.map(kind).join(''), 'AAACCAAACC');
  assert.deepEqual([...new Set(t.map((x) => x.price))].sort(), [1200, 600]);
  assert.ok(t.every((x) => x.sold_at === null), 'not sold yet');
  assert.equal(new Set(t.slice(0, 5).map((x) => x.block_id)).size, 1);
});

test('a type at 0 is left out; a round of just Child works (e.g. "I need 4 child tickets")', async () => {
  const r = await edit(f, { action: 'tix-blocks', event: f.event.id, students: [f.students[0].id], types: [{ id: adult.id, n: 0 }, { id: child.id, n: 4 }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const t = tickets(`AND block_id = ${r.body.blocks[0]}`);
  assert.deepEqual(t.map((x) => [x.no, x.type_id]), [[11, child.id], [12, child.id], [13, child.id], [14, child.id]]);
});

test('bad mixes are refused', async () => {
  const none = await edit(f, { action: 'tix-blocks', event: f.event.id, students: [f.students[0].id], types: [{ id: adult.id, n: 0 }, { id: child.id, n: 0 }] });
  assert.ok(none.status >= 400);
  assert.match(none.body.error, /total from 1 to 500/);
  const other = await edit(f, { action: 'tix-blocks', event: f.event.id, students: [f.students[0].id], types: [{ id: 999999, n: 3 }] });
  assert.ok(other.status >= 400);
  assert.match(other.body.error, /ticket type is gone/);
  assert.equal(tickets('').length, 14, 'nothing made');
});

test('the type and price are printed on each ticket, with no tick boxes', async () => {
  const [[b]] = sql(`SELECT id FROM ticket_blocks WHERE event_id = ${f.event.id} ORDER BY id LIMIT 1`);
  const html = await page(`/events/${f.event.slug}/tickets/print?block=${b.id}`);
  assert.equal((html.match(/<div class="kind"><b>Adult<\/b><strong>\$12<\/strong>/g) ?? []).length, 3);
  assert.equal((html.match(/<div class="kind"><b>Child<\/b><strong>\$6<\/strong><span>Ages 5–12<\/span>/g) ?? []).length, 2);
  assert.doesNotMatch(html, /class="kinds/);
  assert.match(html, /#0001–0005 · 3 Adult · 2 Child/);
});

test('the Ticket blocks tab shows each block’s mix and sold by type', async () => {
  const html = await page(`/events/${f.event.slug}`);
  assert.match(html, /#0001–0005<small>3 Adult · 2 Child<\/small>/);
  assert.match(html, /<span class="k">Adult<\/span>[\s\S]*?<strong>0\/3<\/strong>/);
  assert.match(html, /<span class="k">Child<\/span>[\s\S]*?<strong>0\/2<\/strong>/);
});

test('recording a sale keeps the printed type; un-selling keeps it too', async () => {
  const [[b]] = sql(`SELECT id FROM ticket_blocks WHERE event_id = ${f.event.id} ORDER BY id LIMIT 1`);
  const c = tickets(`AND block_id = ${b.id} AND type_id = ${child.id}`)[0];
  // Even if a type is sent, a ticket printed as Child stays Child at $6.
  let r = await edit(f, { action: 'tix-block-sales', block: b.id, rows: [{ id: c.id, sold: true, name: 'Test Buyer', contact: '', paid_by: 'cash', type_id: adult.id }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  let [x] = tickets(`AND id = ${c.id}`);
  assert.equal(x.type_id, child.id); assert.equal(x.price, 600); assert.ok(x.sold_at);
  const sum = await page(`/events/${f.event.slug}`);
  assert.match(sum, /\$6 raised/);
  r = await edit(f, { action: 'tix-block-sales', block: b.id, rows: [{ id: c.id, sold: false, name: '', contact: '', paid_by: 'cash' }] });
  [x] = tickets(`AND id = ${c.id}`);
  assert.equal(x.sold_at, null); assert.equal(x.type_id, child.id); assert.equal(x.price, 600);
});

test('migration 0011: block tickets without a type become Adult', () => {
  const [[b]] = sql(`SELECT id FROM ticket_blocks WHERE event_id = ${f.event.id} ORDER BY id LIMIT 1`);
  sql(`UPDATE tickets SET type_id = NULL, price = NULL WHERE block_id = ${b.id} AND no IN (1, 4);`);
  sql(readFileSync(join(ROOT, 'migrations', '0011_block_ticket_types.sql'), 'utf8'));
  const t = tickets(`AND no IN (1, 4)`);
  assert.deepEqual(t.map((x) => [x.type_id, x.price]), [[adult.id, 1200], [adult.id, 1200]]);
  assert.equal(tickets('AND type_id IS NULL').length, 0);
});
