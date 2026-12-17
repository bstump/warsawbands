// GiveButter webhooks: a delivery without GiveButter's Signature header (the webhook's signing secret) is refused
// before anything is read or saved (local dev server + local D1; makes and removes its own data).
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { BASE, sql, q, startServer, stopServer, makeFixture, cleanup, webhook, devVar, checkTicketData } from './helpers/local.mjs';

let f, adult, order, pay;
before(async () => {
  await startServer();
  f = makeFixture({ types: [['Adult', 1200]] });
  [adult] = f.types;
  order = { token: `${f.tag}-sig`, email: `${f.tag}-sig@example.com` };
  sql(`INSERT INTO ticket_orders (event_id, token, name, email, qty, amount, items) VALUES (${f.event.id}, ${q(order.token)}, 'Sig Buyer', ${q(order.email)}, 1, ${adult.price}, ${q(JSON.stringify([{ t: adult.id, q: 1, p: adult.price }]))});`);
  pay = { event: 'transaction.succeeded', data: { id: `${f.tag}-sig-tx`, campaign_code: f.event.gb_code, email: order.email, amount: adult.price / 100, utm_parameters: { utm_content: order.token } } };
});
after(() => { cleanup(f); stopServer(); });
afterEach(() => { if (f) checkTicketData(f.event.id); }); // the ticket data stays consistent (checked in the database)
const send = (headers) => fetch(BASE + '/api/givebutter', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(pay) });
const state = () => sql(`SELECT o.status, COUNT(t.id) n FROM ticket_orders o LEFT JOIN tickets t ON t.order_id = o.id WHERE o.token = ${q(order.token)} GROUP BY o.id;`)[0][0];

test('no Signature header: 401, the order stays pending with no tickets', async () => {
  assert.equal((await send({})).status, 401);
  assert.deepEqual([state().status, state().n], ['pending', 0]);
});

test('a wrong Signature (also one that differs only in the last character): 401, nothing changes', async () => {
  const s = devVar('GIVEBUTTER_WEBHOOK_SECRET');
  for (const bad of ['wrong', s.slice(0, -1) + (s.endsWith('x') ? 'y' : 'x'), s + 'x', s.slice(1)]) assert.equal((await send({ Signature: bad })).status, 401, bad.length + ' chars');
  assert.deepEqual([state().status, state().n], ['pending', 0]);
});

test('the right Signature is accepted and the order is paid', async () => {
  const r = await webhook(pay);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([state().status, state().n], ['paid', 1]);
});
