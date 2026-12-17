// A payment smaller than the tickets ordered (Bobbie, Dec 17, 2026): the buyer gets the tickets the money covers, and
// the order keeps the ones still owed; the order page and email say "You paid $15, which covers 3 of your 4 tickets"
// with a "Pay the $5 left" link; that second payment (same order token) issues the rest on the same order, once even
// if GiveButter delivers it twice; editors see "Paid $15 of $20 · 1 ticket short". Checked in the database.
// Local test server + test D1; makes and removes its own data.
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { BASE, sql, q, hex32, startServer, stopServer, makeFixture, cleanup, webhook, checkTicketData } from './helpers/local.mjs';

let f, adult, child, o;
before(async () => {
  await startServer();
  f = makeFixture({ types: [['Adult', 500], ['Child', 300]], published: true });
  [adult, child] = f.types;
  // 4 Adult at $5 = $20.
  o = { token: hex32(), email: `${f.tag}-short@example.com` };
  sql(`INSERT INTO ticket_orders (event_id, token, name, email, qty, amount, seller_id, items) VALUES (${f.event.id}, ${q(o.token)}, 'Short Payer', ${q(o.email)}, 4, 2000, ${f.students[0].id},
    ${q(JSON.stringify([{ t: adult.id, q: 4, p: 500 }]))});`);
});
after(() => { cleanup(f); stopServer(); });
afterEach(() => checkTicketData(f.event.id));

const row = () => sql(`SELECT * FROM ticket_orders WHERE token = ${q(o.token)}`)[0][0];
const tix = () => sql(`SELECT no, type_id, price, seller_id, void, sold_at IS NOT NULL AS sold FROM tickets WHERE order_id = ${row().id} ORDER BY no`)[0];
const pay = (id, dollars, token = o.token) => webhook({ event: 'transaction.succeeded', data: { id: `${f.tag}-${id}`, campaign_code: f.event.gb_code, email: o.email, amount: dollars, utm_parameters: { utm_content: token } } });

test('$15 for 4 × $5: 3 tickets now, 1 kept as owed; the order records what was paid', async () => {
  assert.equal((await pay('p1', 15)).text, 'ok');
  const r = row();
  assert.deepEqual([r.status, r.qty, r.amount], ['paid', 3, 1500]);
  assert.deepEqual(JSON.parse(r.items), [{ t: adult.id, q: 3, p: 500 }]);
  assert.deepEqual(JSON.parse(r.short), [{ t: adult.id, q: 1, p: 500 }], 'the 4th ticket is owed');
  const t = tix();
  assert.equal(t.length, 3);
  assert.ok(t.every((x) => x.type_id === adult.id && x.price === 500 && x.seller_id === f.students[0].id && !x.void && x.sold));
});

test('the order page says what’s owed and links GiveButter for exactly the rest; editors see it short', async () => {
  const html = await (await fetch(`${BASE}/tickets/${o.token}`)).text();
  assert.match(html, /You paid \$15, which covers 3 of your 4 tickets\./);
  assert.match(html, /To get the last one, pay the \$5 left\./);
  const link = html.match(/href="([^"]+)"[^>]*data-pay-rest/)?.[1].replace(/&amp;/g, '&');
  assert.ok(link, 'a Pay the rest link');
  const u = new URL(link);
  assert.deepEqual([u.searchParams.get('amount'), u.searchParams.get('utm_content')], ['5', o.token], '$5, for this order');
  const admin = await (await fetch(`${BASE}/events/${f.event.slug}`, { headers: { Cookie: f.cookie } })).text();
  assert.match(admin, /Paid \$15 of \$20 · 1 ticket short/);
});

test('paying the $5 left: the 4th ticket on the same order, numbered on; nothing owed; a repeat delivery adds nothing', async () => {
  const before = tix();
  assert.equal((await pay('p2', 5)).text, 'topped up: 1 more');
  const r = row(), t = tix();
  assert.deepEqual([r.status, r.qty, r.amount, r.short], ['paid', 4, 2000, null]);
  assert.deepEqual(JSON.parse(r.items), [{ t: adult.id, q: 4, p: 500 }]);
  assert.equal(t.length, 4);
  assert.deepEqual(t.slice(0, 3), before, 'the first 3 unchanged');
  assert.ok(t[3].no > before[2].no && t[3].price === 500 && t[3].seller_id === f.students[0].id, 'the new one is numbered on, same seller');
  assert.equal(sql(`SELECT COUNT(*) AS n FROM ticket_gb_ids WHERE gb_id = ${q(f.tag + '-p2')} AND order_id = ${r.id}`)[0][0].n, 1, 'the payment is linked (for refunds)');
  // GiveButter sends it again: nothing changes.
  const snap = [row(), tix()];
  assert.equal((await pay('p2', 5)).text, 'already done');
  assert.deepEqual([row(), tix()], snap);
  // Another payment with the token now that nothing is owed: it isn't a top-up (no new tickets on this order).
  await pay('p3', 5);
  assert.deepEqual([row().qty, row().amount, tix().length], [4, 2000, 4]);
  const html = await (await fetch(`${BASE}/tickets/${o.token}`)).text();
  assert.doesNotMatch(html, /data-pay-rest/);
});

test('a top-up that covers only part of what’s owed: those tickets, the rest still owed; two deliveries at once add once', async () => {
  const p = { token: hex32(), email: `${f.tag}-two@example.com` };
  sql(`INSERT INTO ticket_orders (event_id, token, name, email, qty, amount, items) VALUES (${f.event.id}, ${q(p.token)}, 'Two Step', ${q(p.email)}, 3, 1300,
    ${q(JSON.stringify([{ t: adult.id, q: 2, p: 500 }, { t: child.id, q: 1, p: 300 }]))});`);
  const prow = () => sql(`SELECT * FROM ticket_orders WHERE token = ${q(p.token)}`)[0][0];
  const n = () => sql(`SELECT COUNT(*) AS n FROM tickets WHERE order_id = ${prow().id} AND void = 0`)[0][0].n;
  // $5: one Adult (dearest first); owed: 1 Adult + 1 Child.
  await webhook({ event: 'transaction.succeeded', data: { id: `${f.tag}-q1`, campaign_code: f.event.gb_code, email: p.email, amount: 5, utm_parameters: { utm_content: p.token } } });
  assert.deepEqual(JSON.parse(prow().short).sort((a, b) => b.p - a.p), [{ t: adult.id, q: 1, p: 500 }, { t: child.id, q: 1, p: 300 }]);
  assert.equal(n(), 1);
  // $3 twice at the same moment (one payment, delivered twice): covers the Child only, once.
  const pay3 = { event: 'transaction.succeeded', data: { id: `${f.tag}-q2`, campaign_code: f.event.gb_code, email: p.email, amount: 3, utm_parameters: { utm_content: p.token } } };
  await Promise.all([webhook(pay3), webhook(pay3)]);
  assert.equal(n(), 2);
  assert.deepEqual([prow().amount, JSON.parse(prow().short)], [800, [{ t: adult.id, q: 1, p: 500 }]], 'still owes 1 Adult');
  // The last $5.
  assert.equal((await webhook({ event: 'transaction.succeeded', data: { id: `${f.tag}-q3`, campaign_code: f.event.gb_code, email: p.email, amount: 5, utm_parameters: { utm_content: p.token } } })).text, 'topped up: 1 more');
  assert.deepEqual([n(), prow().amount, prow().short, prow().qty], [3, 1300, null, 3]);
});

test('a full payment owes nothing, and paying tickets + part of a donation owes nothing either', async () => {
  const p = { token: hex32(), email: `${f.tag}-full@example.com` };
  // $10 of tickets + a $10 donation = $20; paying $14 covers the tickets.
  sql(`INSERT INTO ticket_orders (event_id, token, name, email, qty, amount, items) VALUES (${f.event.id}, ${q(p.token)}, 'Full Payer', ${q(p.email)}, 2, 2000, ${q(JSON.stringify([{ t: adult.id, q: 2, p: 500 }]))});`);
  await webhook({ event: 'transaction.succeeded', data: { id: `${f.tag}-full`, campaign_code: f.event.gb_code, email: p.email, amount: 14, utm_parameters: { utm_content: p.token } } });
  const [[r]] = sql(`SELECT status, qty, amount, short FROM ticket_orders WHERE token = ${q(p.token)}`);
  assert.deepEqual(r, { status: 'paid', qty: 2, amount: 1400, short: null });
});
