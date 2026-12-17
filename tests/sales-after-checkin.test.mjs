// A paper ticket scanned at the door before its sale was recorded can still be credited in the block's Sales dialog;
// a checked-in ticket that's sold can't be un-sold (local dev server + local D1; makes and removes its own data).
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, sql, startServer, stopServer, makeFixture, cleanup, edit, checkTicketData } from './helpers/local.mjs';

let f, block, t1, t2;
before(async () => {
  await startServer();
  f = makeFixture({ types: [['Adult', 1200], ['Child', 600]] });
  const r = await edit(f, { action: 'tix-blocks', event: f.event.id, students: [f.students[0].id], types: [{ id: f.types[0].id, n: 2 }] });
  block = r.body.blocks[0];
  [[t1, t2]] = sql(`SELECT id FROM tickets WHERE block_id = ${block} ORDER BY no`);
  sql(`UPDATE tickets SET checked_in_at = datetime('now') WHERE block_id = ${block};`); // both scanned, neither recorded as sold
});
after(() => { cleanup(f); stopServer(); });
afterEach(() => { if (f) checkTicketData(f.event.id); }); // the ticket data stays consistent (checked in the database)
const row = (id) => sql(`SELECT sold_at, buyer_name, checked_in_at, type_id, price FROM tickets WHERE id = ${id}`)[0][0];
const save = (rows) => edit(f, { action: 'tix-block-sales', block, rows });

test('a checked-in ticket that was never recorded can be marked sold, and stays checked in', async () => {
  const r = await save([{ id: t1.id, sold: true, name: 'Karen Ortiz', contact: '', paid_by: 'cash' }]);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const x = row(t1.id);
  assert.ok(x.sold_at, 'sold');
  assert.equal(x.buyer_name, 'Karen Ortiz');
  assert.ok(x.checked_in_at, 'still checked in');
  assert.deepEqual([x.type_id, x.price], [f.types[0].id, 1200], 'printed type and price kept');
});

test('a checked-in ticket that is sold cannot be un-sold', async () => {
  await save([{ id: t1.id, sold: false, name: '', contact: '', paid_by: 'cash' }]);
  assert.ok(row(t1.id).sold_at, 'still sold');
});

test('the Sales dialog locks the checkbox only for void tickets or checked-in tickets already sold', () => {
  const src = readFileSync(join(ROOT, 'src/edit/tickets-admin.ts'), 'utf8');
  assert.match(src, /data-sold [^\n]*\$\{t\.void \|\| \(t\.checked_in_at && t\.sold_at\) \? 'disabled' : ''\}/);
  assert.equal(row(t2.id).sold_at, null);
});
