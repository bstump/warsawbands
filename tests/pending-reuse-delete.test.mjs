// Waiting (unpaid) online orders (Bobbie, Dec 17, 2026):
// - One per buyer per event: checking out again with the same email (any device) updates the unpaid order (new tickets,
//   amount, name, phone; seller kept if none given) and keeps its token, instead of making another. A payment for the
//   older version still finds it and gets the tickets the money covers.
// - Editors can delete one from "Waiting for payment"; a paid order (or one with tickets) is refused and nothing changes.
// Checked in the database. Local test server + test D1; makes and removes its own data.
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { BASE, sql, q, startServer, stopServer, makeFixture, cleanup, edit, webhook, checkTicketData } from './helpers/local.mjs';

let f, adult, child;
before(async () => {
  await startServer();
  f = makeFixture({ types: [['Adult', 1000], ['Child', 500]], published: true });
  [adult, child] = f.types;
});
after(() => { cleanup(f); stopServer(); });
afterEach(() => checkTicketData(f.event.id));

let n = 0;
const checkout = (fields) => fetch(`${BASE}/events/${f.event.slug}/checkout`, {
  method: 'POST', redirect: 'manual',
  headers: { Origin: BASE, 'cf-connecting-ip': `${f.tag}-${++n}`, 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ name: '', email: '', phone: '', seller: '', donation: '', ...fields }),
});
const ordersOf = (email) => sql(`SELECT * FROM ticket_orders WHERE event_id = ${f.event.id} AND email = ${q(email)} ORDER BY id`)[0];
const others = () => sql(`SELECT id, token, email, qty, amount, items, status, seller_id FROM ticket_orders WHERE event_id = ${f.event.id} AND email NOT LIKE '%-again@example.com' ORDER BY id`)[0];

test('checking out again with the same email updates the waiting order instead of adding one', async () => {
  const email = `${f.tag}-again@example.com`;
  sql(`INSERT INTO ticket_orders (event_id, token, name, email, qty, amount, items) VALUES (${f.event.id}, 'a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1', 'Someone Else', ${q(f.tag + '-other@example.com')}, 1, 1000, ${q(JSON.stringify([{ t: adult.id, q: 1, p: 1000 }]))});`);
  const before = others();
  assert.equal((await checkout({ [`q${adult.id}`]: '2', name: 'Jo Again', email, phone: '574-555-0110', seller: f.students[0].code })).status, 303);
  const [first] = ordersOf(email);
  assert.deepEqual([first.qty, first.amount, first.seller_id], [2, 2000, f.students[0].id]);
  // Back on another device: a different mix, a donation, upper-case email, no seller code this time.
  const r = await checkout({ [`q${adult.id}`]: '1', [`q${child.id}`]: '2', name: 'Jo  Again', email: email.toUpperCase(), phone: '', donation: '5' });
  assert.equal(r.status, 303);
  const rows = ordersOf(email);
  assert.equal(rows.length, 1, 'still one order');
  const o = rows[0];
  assert.deepEqual([o.id, o.token, o.status], [first.id, first.token, 'pending'], 'same order and token');
  assert.deepEqual([o.qty, o.amount, o.name, o.phone, o.seller_id], [3, 2500, 'Jo  Again', '', f.students[0].id], 'new tickets + donation; seller kept');
  assert.deepEqual(JSON.parse(o.items), [{ t: adult.id, q: 1, p: 1000 }, { t: child.id, q: 2, p: 500 }]);
  assert.equal(r.headers.get('location'), `/tickets/${o.token}?go=1`, 'goes on to pay the same order');
  assert.deepEqual(others(), before, 'other orders untouched');

  // GiveButter confirms a payment made from the OLDER version ($20): the tickets the money covers (dearest first).
  assert.equal((await webhook({ event: 'transaction.succeeded', data: { id: `${f.tag}-old`, campaign_code: f.event.gb_code, email, amount: 20, utm_parameters: { utm_content: o.token } } })).text, 'ok');
  const [[paid]] = sql(`SELECT status, amount, qty, items FROM ticket_orders WHERE id = ${o.id}`);
  assert.deepEqual([paid.status, paid.amount, paid.qty], ['paid', 2000, 3]);
  const [tix] = sql(`SELECT type_id, price FROM tickets WHERE order_id = ${o.id} ORDER BY price DESC`);
  assert.deepEqual(tix.map((t) => t.type_id), [adult.id, child.id, child.id]);

  // Now it's paid: a new checkout with the same email makes a new order (the paid one isn't touched).
  await checkout({ [`q${adult.id}`]: '1', name: 'Jo Again', email });
  const after = ordersOf(email);
  assert.equal(after.length, 2);
  assert.deepEqual([after[0].status, after[0].amount, after[1].status, after[1].amount], ['paid', 2000, 'pending', 1000]);
  assert.notEqual(after[1].token, o.token);
});

test('editors delete a waiting order; a paid one, a missing one or a non-editor is refused and nothing changes', async () => {
  const email = `${f.tag}-del@example.com`;
  await checkout({ [`q${adult.id}`]: '1', name: 'Del Me', email });
  const [o] = ordersOf(email);
  // The Delete button is on its Waiting row.
  const html = await (await fetch(`${BASE}/events/${f.event.slug}`, { headers: { Cookie: f.cookie } })).text();
  assert.match(html, new RegExp(`<button[^>]*data-order-delete="${o.id}"`));

  const snap = () => sql(`SELECT id, status, qty, amount FROM ticket_orders WHERE event_id = ${f.event.id} ORDER BY id; SELECT id, order_id, void FROM tickets WHERE event_id = ${f.event.id} ORDER BY id`);
  // Not signed in: refused.
  const anon = await fetch(BASE + '/api/edit', { method: 'POST', headers: { 'content-type': 'application/json', Origin: BASE }, body: JSON.stringify({ action: 'tix-order-delete', order: o.id }) });
  assert.ok(anon.status >= 400);
  // A paid order: refused, nothing changes.
  const [[paid]] = sql(`SELECT id FROM ticket_orders WHERE event_id = ${f.event.id} AND status = 'paid' LIMIT 1`);
  const s0 = snap();
  const r1 = await edit(f, { action: 'tix-order-delete', order: paid.id });
  assert.equal(r1.status, 400);
  assert.match(r1.body.error, /Only an order still waiting for payment/);
  assert.equal((await edit(f, { action: 'tix-order-delete', order: 99999999 })).status, 400);
  assert.deepEqual(snap(), s0, 'refusals change nothing');

  const r = await edit(f, { action: 'tix-order-delete', order: o.id });
  assert.deepEqual([r.status, r.body], [200, { ok: true }]);
  const [after] = snap();
  assert.equal(after.filter((x) => x.id === o.id).length, 0, 'gone');
  assert.deepEqual(after, s0[0].filter((x) => x.id !== o.id), 'nothing else changed');
  // A payment later for the deleted order issues nothing.
  await webhook({ event: 'transaction.succeeded', data: { id: `${f.tag}-late`, campaign_code: f.event.gb_code, email, amount: 10, utm_parameters: { utm_content: o.token } } });
  assert.deepEqual(snap(), [after, s0[1]], 'no order or tickets appear');
});
