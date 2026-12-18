// Online orders waiting for payment (Bobbie, Dec 17, 2026): editors see every pending order of the event in the
// Online orders tab ("Waiting for payment"), with the buyer's contact, what they ordered and the amount, so they can
// reach out if a payment never comes through. Checked against the database rows. Local test server + test D1.
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { BASE, sql, q, hex32, startServer, stopServer, makeFixture, cleanup, webhook, checkTicketData } from './helpers/local.mjs';

let f, g, adult, child;
before(async () => {
  await startServer();
  f = makeFixture({ types: [['Adult', 1200], ['Child', 600]] });
  g = makeFixture({ types: [['Adult', 1000]] });
  [adult, child] = f.types;
});
after(() => { cleanup(f); cleanup(g); stopServer(); });
afterEach(() => { checkTicketData(f.event.id); checkTicketData(g.event.id); });

const addOrder = (fx, { name, items, seller = null, phone = '', ago = 0 }) => {
  const token = hex32(), amount = items.reduce((k, i) => k + i.q * i.p, 0), qty = items.reduce((k, i) => k + i.q, 0);
  sql(`INSERT INTO ticket_orders (event_id, token, name, email, phone, qty, amount, seller_id, items, created_at) VALUES
    (${fx.event.id}, ${q(token)}, ${q(name)}, ${q(`${fx.tag}-${name.split(' ')[0].toLowerCase()}@example.com`)}, ${q(phone)}, ${qty}, ${amount}, ${seller ?? 'NULL'}, ${q(JSON.stringify(items))}, datetime('now', ${q(`-${ago} minutes`)}));`);
  return { token, amount, email: `${fx.tag}-${name.split(' ')[0].toLowerCase()}@example.com` };
};
const page = async (fx, cookie = fx.cookie) => (await fetch(`${BASE}/events/${fx.event.slug}`, { headers: cookie ? { Cookie: cookie } : {} })).text();
const pendingIds = (html) => [...html.matchAll(/data-pending="(\d+)"/g)].map((m) => Number(m[1]));
const rowOf = (html, id) => html.slice(html.indexOf(`data-pending="${id}"`), html.indexOf('</tr>', html.indexOf(`data-pending="${id}"`)));
const amp = (s) => s.replace(/&/g, '&amp;');

test('no pending orders: no Waiting list, no note, the tab just counts paid orders', async () => {
  const html = await page(f);
  assert.deepEqual(pendingIds(html), []);
  assert.ok(!html.includes('data-waiting'), 'no Waiting for payment list or note');
  assert.ok(html.includes('No online orders yet.'));
  assert.match(html, /data-tab="orders"[^>]*>Online orders · 0<\/button>/);
});

test('every pending order of the event is listed once, newest first, with contact, items, seller and amount', async () => {
  const [one] = f.students;
  addOrder(f, { name: 'Pat Early', items: [{ t: adult.id, q: 2, p: 1200 }], ago: 30 });
  addOrder(f, { name: 'Lee Later', items: [{ t: adult.id, q: 1, p: 1200 }, { t: child.id, q: 2, p: 600 }], seller: one.id, phone: '574-555-0101', ago: 5 });
  addOrder(g, { name: 'Other Event', items: [{ t: g.types[0].id, q: 1, p: 1000 }] }); // another event's order
  const [rows] = sql(`SELECT id, name, email, phone, amount FROM ticket_orders WHERE event_id = ${f.event.id} AND status = 'pending' ORDER BY created_at DESC, id DESC`);
  assert.equal(rows.length, 2);
  const html = await page(f);
  assert.deepEqual(pendingIds(html), rows.map((r) => r.id), 'exactly the pending rows, newest first');
  const later = rowOf(html, rows[0].id), early = rowOf(html, rows[1].id);
  for (const s of ['Lee Later', rows[0].email, '574-555-0101', '1 × Adult · 2 × Child', amp(one.name), '$24']) assert.ok(later.includes(s), `Lee's row shows ${s}`);
  for (const s of ['Pat Early', rows[1].email, '2 × Adult', '$24']) assert.ok(early.includes(s), `Pat's row shows ${s}`);
  assert.match(early, /<td data-credit-cell[^>]*>—<button[^>]*data-credit="\d+"[^>]*>Credit a student<\/button><\/td>/, 'no seller: a dash, and Credit a student');
  assert.match(later, /<td data-credit-cell[^>]*>[^<]+<button[^>]*>Change<\/button><\/td>/, 'a seller: their name, and Change');
  assert.match(html, /data-tab="orders"[^>]*>Online orders · 0 · 2 waiting<\/button>/);
  assert.match(html, /2 orders are waiting for GiveButter to confirm the payment/);
  assert.ok(html.includes('No paid online orders yet.') && !html.includes('No online orders yet.'), 'the empty paid list doesn’t say there are no orders');
  // Visitors never see it.
  const pub = await page(f, null);
  assert.deepEqual(pendingIds(pub), []);
  assert.ok(!pub.includes('Lee Later') && !pub.includes(rows[0].email));
});

test('when GiveButter confirms one, it moves from Waiting to Paid; the other stays waiting', async () => {
  const [[o]] = sql(`SELECT id, token, email, amount FROM ticket_orders WHERE event_id = ${f.event.id} AND name = 'Pat Early'`);
  const r = await webhook({ event: 'transaction.succeeded', data: { id: `${f.tag}-pat`, campaign_code: f.event.gb_code, email: o.email, amount: o.amount / 100, utm_parameters: { utm_content: o.token } } });
  assert.equal(r.text, 'ok');
  const [[row]] = sql(`SELECT status, (SELECT COUNT(*) FROM tickets t WHERE t.order_id = ${o.id}) AS n FROM ticket_orders WHERE id = ${o.id}`);
  assert.deepEqual(row, { status: 'paid', n: 2 });
  const [still] = sql(`SELECT id FROM ticket_orders WHERE event_id = ${f.event.id} AND status = 'pending'`);
  const html = await page(f);
  assert.deepEqual(pendingIds(html), still.map((x) => x.id));
  assert.match(html, /data-tab="orders"[^>]*>Online orders · 1 · 1 waiting<\/button>/);
  assert.match(html, /1 order is waiting for GiveButter/);
});
