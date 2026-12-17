// A buyer who gives more than the order costs (an extra donation, or GiveButter's "cover the fees") gets exactly the
// tickets they ordered, each at its own price; the order keeps what was paid. Refunding only the extra keeps every
// ticket; refunding into the ticket money voids what's no longer covered. Checked in the database (Dec 17, 2026).
// Local test server + test D1; makes and removes its own data.
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { sql, q, hex32, startServer, stopServer, makeFixture, cleanup, webhook, checkTicketData } from './helpers/local.mjs';

let f, adult, child, o;
before(async () => {
  await startServer();
  f = makeFixture({ types: [['Adult', 1200], ['Child', 600]] });
  [adult, child] = f.types;
  o = { token: hex32(), email: `${f.tag}-extra@example.com` };
  // 2 Adult + 1 Child = $30.
  sql(`INSERT INTO ticket_orders (event_id, token, name, email, qty, amount, items) VALUES (${f.event.id}, ${q(o.token)}, 'Extra Giver', ${q(o.email)}, 3, 3000,
    ${q(JSON.stringify([{ t: adult.id, q: 2, p: 1200 }, { t: child.id, q: 1, p: 600 }]))});`);
});
after(() => { cleanup(f); stopServer(); });
afterEach(() => checkTicketData(f.event.id));

const row = () => sql(`SELECT id, status, qty, amount, refunded, items FROM ticket_orders WHERE token = ${q(o.token)}`)[0][0];
const live = () => sql(`SELECT type_id, price FROM tickets WHERE order_id = (SELECT id FROM ticket_orders WHERE token = ${q(o.token)}) AND void = 0 ORDER BY price DESC, id`)[0];
const refund = (id, dollars) => webhook({ event: 'refund.created', data: { id: `${f.tag}-${id}`, transaction_id: `${f.tag}-tx`, amount: dollars } });

test('paying $40 for a $30 order: exactly the 3 tickets ordered, at their own prices; the order keeps $40', async () => {
  const r = await webhook({ event: 'transaction.succeeded', data: { id: `${f.tag}-tx`, campaign_code: f.event.gb_code, email: o.email, amount: 40, utm_parameters: { utm_content: o.token } } });
  assert.equal(r.text, 'ok');
  const x = row();
  assert.deepEqual([x.status, x.qty, x.amount, x.refunded], ['paid', 3, 4000, 0]);
  assert.deepEqual(JSON.parse(x.items).sort((a, b) => b.p - a.p), [{ t: adult.id, q: 2, p: 1200 }, { t: child.id, q: 1, p: 600 }], 'the items are what was ordered');
  assert.deepEqual(live(), [{ type_id: adult.id, price: 1200 }, { type_id: adult.id, price: 1200 }, { type_id: child.id, price: 600 }]);
  assert.equal(sql(`SELECT COUNT(*) AS n FROM tickets WHERE order_id = ${x.id}`)[0][0].n, 3, 'no extra ticket for the extra money');
});

test('refunding only the extra $10 keeps every ticket', async () => {
  const r = await refund('r1', 10);
  assert.equal(r.text, 'voided 0, kept 3');
  assert.deepEqual([row().status, row().refunded], ['paid', 1000]);
  assert.equal(live().length, 3);
});

test('refunding $6 more ($24 left) voids the Child ticket only; the rest voids the Adults', async () => {
  assert.equal((await refund('r2', 6)).text, 'voided 1, kept 2');
  assert.deepEqual(live(), [{ type_id: adult.id, price: 1200 }, { type_id: adult.id, price: 1200 }]);
  assert.equal((await refund('r3', 24)).text, 'voided 2, kept 0');
  assert.deepEqual([row().status, row().refunded, live().length], ['refunded', 4000, 0]);
});
