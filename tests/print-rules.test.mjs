// Ticket blocks and printing (Bobbie, Dec 17, 2026): blocks always take the next free numbers (no "Numbers start at");
// sold, checked-in and void tickets are never reprinted; a block's Print button is disabled when it's void or sold out;
// the code cards page is gone (local dev server + local D1; makes and removes its own data).
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { BASE, ROOT, sql, startServer, stopServer, makeFixture, cleanup, edit, checkTicketData } from './helpers/local.mjs';

let f, a, b, c;
before(async () => {
  await startServer();
  f = makeFixture({ types: [['Adult', 1200]] });
  const r = await edit(f, { action: 'tix-blocks', event: f.event.id, students: [f.students[0].id, f.students[1].id], types: [{ id: f.types[0].id, n: 3 }] });
  [a, b] = r.body.blocks;
});
after(() => { cleanup(f); stopServer(); });
afterEach(() => { if (f) checkTicketData(f.event.id); }); // the ticket data stays consistent (checked in the database)
const get = async (path) => (await (await fetch(BASE + path, { headers: { Cookie: f.cookie } })).text())
  .replace(/ data-astro-source-[a-z]+="[^"]*"| data-astro-cid-[a-z0-9]+/g, '');
const printed = (html) => [...html.matchAll(/<div class="no">No\. (\d{4})<\/div>/g)].map((m) => Number(m[1]));
const print = (q = '') => get(`/events/${f.event.slug}/tickets/print${q}`);

test('a starting number sent to the server is ignored: new blocks take the next free numbers', async () => {
  const r = await edit(f, { action: 'tix-blocks', event: f.event.id, students: [f.students[0].id], types: [{ id: f.types[0].id, n: 3 }], start: 2 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  c = r.body.blocks[0];
  const [[blk]] = sql(`SELECT first_no, last_no FROM ticket_blocks WHERE id = ${c}`);
  assert.deepEqual([blk.first_no, blk.last_no], [7, 9]);
  const [[{ n }]] = sql(`SELECT COUNT(*) - COUNT(DISTINCT no) AS n FROM tickets WHERE event_id = ${f.event.id}`);
  assert.equal(n, 0, 'no ticket number used twice');
});

test('the Make ticket blocks dialog has no "Numbers start at" field', () => {
  const src = readFileSync(join(ROOT, 'src/edit/tickets-admin.ts'), 'utf8');
  assert.doesNotMatch(src, /Numbers start at|name="start"/);
  assert.doesNotMatch(readFileSync(join(ROOT, 'src/pages/api/edit.ts'), 'utf8'), /b\.start/);
});

test('sold and checked-in tickets are not reprinted', async () => {
  sql(`UPDATE tickets SET sold_at = datetime('now'), buyer_name = 'Pat Buyer' WHERE block_id = ${a} AND no = 1;
       UPDATE tickets SET checked_in_at = datetime('now') WHERE block_id = ${a} AND no = 2;`);
  assert.deepEqual(printed(await print(`?block=${a}`)), [3]);
  const all = await print();
  assert.deepEqual(printed(all), [3, 4, 5, 6, 7, 8, 9]);
  assert.match(all, /2 sold tickets left out/);
});

test('a void or sold-out block prints nothing, and its Print tickets is greyed out', async () => {
  await edit(f, { action: 'tix-block-void', block: b });
  sql(`UPDATE tickets SET sold_at = datetime('now') WHERE block_id = ${c};`);
  for (const id of [b, c]) {
    const html = await print(`?block=${id}`);
    assert.deepEqual(printed(html), []);
    assert.match(html, /Nothing to print: every ticket in this block is sold or void\./);
  }
  // A block voided before it was ever printed isn't marked printed by opening its sheet (nor is any block: only the print dialog marks).
  const d = (await edit(f, { action: 'tix-blocks', event: f.event.id, students: [f.students[1].id], types: [{ id: f.types[0].id, n: 1 }] })).body.blocks[0];
  await edit(f, { action: 'tix-block-void', block: d });
  await print(`?block=${d}`);
  const [[{ printed_at }]] = sql(`SELECT printed_at FROM ticket_blocks WHERE id = ${d}`);
  assert.equal(printed_at, null, 'a block with nothing printed is not marked printed');
  const page = await get(`/events/${f.event.slug}`);
  // Print tickets is in the block's Actions menu: greyed out (with the reason) when there's nothing to print.
  assert.match(page, new RegExp(`data-menu="${a}"[^>]*data-print="[^"]*/tickets/print\\?block=${a}" data-print-off[ >]`), 'block A still has tickets to print');
  for (const id of [b, c, d]) assert.doesNotMatch(page, new RegExp(`/tickets/print\\?block=${id}"`));
  for (const id of [b, d]) assert.match(page, new RegExp(`data-menu="${id}"[^>]*data-print(?:="")? data-print-off="This block is void"`));
  assert.match(page, new RegExp(`data-menu="${c}"[^>]*data-print(?:="")? data-print-off="Every ticket in this block is sold"`));
});

test('the code cards page and its Manage → Students button are gone', async () => {
  assert.doesNotMatch(readFileSync(join(ROOT, 'src/edit/manage.ts'), 'utf8'), /student-cards|Print code cards/);
  assert.equal(existsSync(join(ROOT, 'src/pages/admin/student-cards.astro')), false);
  const r = await fetch(`${BASE}/admin/student-cards`, { headers: { Cookie: f.cookie }, redirect: 'manual' });
  assert.equal(r.status, 404);
});
