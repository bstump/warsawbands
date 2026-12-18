// Mark paid (Bobbie, Dec 17, 2026): GiveButter took a payment but the site never heard about it, so an editor marks the
// waiting order paid with the GiveButter transaction ID and the amount. It works like the webhook: the money covers what
// it covers (dearest first; the rest owed, payable with "Pay the rest"), the tickets are issued once, and the ID is kept
// on the order, so a late webhook for the same payment (or one of its sub-transactions) adds nothing and a refund still
// finds it. Anything refused changes nothing. Checked in the database. Local test server + test D1; own data only.
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { BASE, sql, q, startServer, stopServer, makeFixture, cleanup, edit, webhook, checkTicketData, launchBrowser } from './helpers/local.mjs';

let f, adult, child, browser;
before(async () => {
  await startServer();
  browser = await launchBrowser();
  f = makeFixture({ types: [['Adult', 1000], ['Child', 500]], published: true });
  [adult, child] = f.types;
});
after(async () => { await browser?.close(); cleanup(f); stopServer(); });
afterEach(() => checkTicketData(f.event.id));

let n = 0;
async function order(email, mix) {
  const body = new URLSearchParams({ name: 'Pat Payer', email, phone: '', seller: '', donation: '' });
  for (const [t, k] of mix) body.set(`q${t.id}`, String(k));
  const r = await fetch(`${BASE}/events/${f.event.slug}/checkout`, { method: 'POST', redirect: 'manual', body,
    headers: { Origin: BASE, 'cf-connecting-ip': `${f.tag}-mp-${++n}`, 'content-type': 'application/x-www-form-urlencoded' } });
  assert.equal(r.status, 303);
  return sql(`SELECT * FROM ticket_orders WHERE event_id = ${f.event.id} AND email = ${q(email)} ORDER BY id DESC LIMIT 1`)[0][0];
}
const markPaid = (o, gb_id, amount, event = f.event.id) => edit(f, { action: 'tix-order-paid', event, order: o.id, gb_id, amount });
const row = (id) => sql(`SELECT status, qty, amount, items, short, gb_tid FROM ticket_orders WHERE id = ${id}`)[0][0];
const tix = (id) => sql(`SELECT no, code, type_id, price, void FROM tickets WHERE order_id = ${id} ORDER BY no`)[0];
const snap = () => sql(`SELECT id, status, qty, amount, items, short, gb_tid FROM ticket_orders WHERE event_id = ${f.event.id} ORDER BY id;
  SELECT id, order_id, no, code, void FROM tickets WHERE event_id = ${f.event.id} ORDER BY id;
  SELECT gb_id, order_id FROM ticket_gb_ids WHERE order_id IN (SELECT id FROM ticket_orders WHERE event_id = ${f.event.id}) ORDER BY gb_id`);

test('a waiting order has a Mark paid button; marking it paid issues its tickets once, with the GiveButter ID kept', async () => {
  const o = await order(`${f.tag}-full@example.com`, [[adult, 2], [child, 1]]);
  const html = await (await fetch(`${BASE}/events/${f.event.slug}`, { headers: { Cookie: f.cookie } })).text();
  assert.match(html, new RegExp(`<button[^>]*data-order-paid="${o.id}"[^>]*>Mark paid<`));

  const before = sql(`SELECT COALESCE(MAX(no), 0) AS m FROM tickets WHERE event_id = ${f.event.id}`)[0][0].m;
  const r = await markPaid(o, `${f.tag}FULL1`, '25.00');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.issued, r.body.short], [3, 0]);
  const p = row(o.id);
  assert.deepEqual([p.status, p.qty, p.amount, p.short, p.gb_tid], ['paid', 3, 2500, null, `${f.tag}FULL1`]);
  const t = tix(o.id);
  assert.deepEqual(t.map((x) => [x.type_id, x.price, x.void]), [[adult.id, 1000, 0], [adult.id, 1000, 0], [child.id, 500, 0]].sort((a, b) => b[1] - a[1]));
  assert.deepEqual(t.map((x) => x.no), [before + 1, before + 2, before + 3], 'the next numbers, no gaps');
  assert.equal(sql(`SELECT COUNT(*) AS n FROM ticket_gb_ids WHERE gb_id = ${q(f.tag + 'FULL1')} AND order_id = ${o.id}`)[0][0].n, 1);

  // GiveButter's webhook turns up late for the same payment, by its ID or as a sub-transaction: nothing more is issued.
  const s0 = snap();
  assert.equal((await webhook({ event: 'transaction.succeeded', data: { id: `${f.tag}FULL1`, campaign_code: f.event.gb_code, email: o.email, amount: 25, utm_parameters: { utm_content: o.token } } })).text, 'already done');
  assert.equal((await webhook({ event: 'transaction.succeeded', data: { id: `${f.tag}PARENT`, transactions: [{ id: `${f.tag}FULL1` }], campaign_code: f.event.gb_code, email: o.email, amount: 25, utm_parameters: { utm_content: o.token } } })).text, 'already done');
  assert.deepEqual(snap(), s0, 'nothing changed');

  // A GiveButter refund of that payment finds the order and voids its tickets.
  assert.match((await webhook({ event: 'refund.created', data: { id: `${f.tag}-rf`, transaction_id: `${f.tag}FULL1`, amount: 25 } })).text, /voided 3/);
  assert.ok(tix(o.id).every((x) => x.void === 1));
});

test('paying less: the tickets it covers, the rest owed, and "Pay the rest" tops up the same order', async () => {
  const o = await order(`${f.tag}-short@example.com`, [[adult, 2]]);
  const r = await markPaid(o, `${f.tag}SHORT1`, '15');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.issued, r.body.short], [1, 1]);
  const p = row(o.id);
  assert.deepEqual([p.status, p.qty, p.amount], ['paid', 1, 1500]);
  assert.deepEqual(JSON.parse(p.short), [{ t: adult.id, q: 1, p: 1000 }]);
  assert.equal(tix(o.id).length, 1);
  // The rest, paid with the order's "Pay the $5 left" link (same token) — $10 covers the owed Adult.
  assert.equal((await webhook({ event: 'transaction.succeeded', data: { id: `${f.tag}SHORT2`, campaign_code: f.event.gb_code, email: o.email, amount: 10, utm_parameters: { utm_content: o.token } } })).text, 'topped up: 1 more');
  const p2 = row(o.id);
  assert.deepEqual([p2.qty, p2.amount, p2.short], [2, 2500, null]);
  assert.deepEqual(tix(o.id).map((x) => x.type_id), [adult.id, adult.id]);
});

test('refused, and nothing changes: too little, a bad or used ID, a bad amount, a paid order, another event, not signed in', async () => {
  const o = await order(`${f.tag}-no@example.com`, [[adult, 1]]);
  const s0 = snap();
  const cases = [
    [() => markPaid(o, `${f.tag}SMALL`, '4'), /doesn’t cover a ticket/],
    [() => markPaid(o, '', '10'), /transaction ID/],
    [() => markPaid(o, 'ab', '10'), /transaction ID/],
    [() => markPaid(o, 'has space!', '10'), /transaction ID/],
    [() => markPaid(o, `${f.tag}FULL1`, '10'), /already recorded/],
    [() => markPaid(o, `${f.tag}OK`, '0'), /amount/],
    [() => markPaid(o, `${f.tag}OK`, 'abc'), /amount/],
    [() => markPaid(o, `${f.tag}OK`, '10', f.event.id + 100000), /gone/],
    [() => markPaid({ id: 99999999 }, `${f.tag}OK`, '10'), /gone/],
  ];
  for (const [call, msg] of cases) {
    const r = await call();
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.match(r.body.error, msg);
  }
  const paidOrder = sql(`SELECT id FROM ticket_orders WHERE event_id = ${f.event.id} AND status = 'paid' LIMIT 1`)[0][0];
  const r2 = await markPaid(paidOrder, `${f.tag}OK2`, '10');
  assert.equal(r2.status, 400); assert.match(r2.body.error, /already paid/);
  const anon = await fetch(BASE + '/api/edit', { method: 'POST', headers: { 'content-type': 'application/json', Origin: BASE }, body: JSON.stringify({ action: 'tix-order-paid', event: f.event.id, order: o.id, gb_id: `${f.tag}OK3`, amount: 10 }) });
  assert.ok(anon.status >= 400);
  assert.deepEqual(snap(), s0, 'nothing changed');
  assert.equal(row(o.id).status, 'pending');
});

test('in the browser: Mark paid opens a dialog, issues the tickets and the order moves to Paid', async () => {
  const o = await order(`${f.tag}-ui@example.com`, [[adult, 1], [child, 2]]);
  const ctx = await browser.newContext({ extraHTTPHeaders: { Cookie: f.cookie, 'cf-connecting-ip': `${f.tag}-ui` } });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/events/${f.event.slug}`);
  await page.click('[data-tab=orders]');
  await page.click(`[data-order-paid="${o.id}"]`);
  const dlg = page.locator('dialog.tx-dlg');
  await dlg.waitFor();
  assert.equal(await dlg.locator('[name=amt]').inputValue(), '20.00', 'the amount starts as the order total');
  await dlg.locator('[data-go]').click(); // no ID yet: refused in the page
  assert.ok(await dlg.isVisible());
  assert.equal(row(o.id).status, 'pending');
  await dlg.locator('[name=gb]').fill(`${f.tag}UI1`);
  await dlg.locator('[data-go]').click();
  await page.waitForFunction((id) => !document.querySelector(`[data-pending="${id}"]`), o.id);
  const p = row(o.id);
  assert.deepEqual([p.status, p.qty, p.amount, p.gb_tid], ['paid', 3, 2000, `${f.tag}UI1`]);
  assert.deepEqual(tix(o.id).map((x) => x.type_id), [adult.id, child.id, child.id]);
  assert.equal(await page.locator('[data-tab=orders]').getAttribute('aria-selected'), 'true', 'still on the Online orders tab');
  await ctx.close();
});
