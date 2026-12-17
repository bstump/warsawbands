// Additional donation in the buy box (Bobbie, Dec 17, 2026): the buyer can add a donation under the seller code; the
// total and the Check out button include it; checkout ("Your tickets") lists it and charges tickets + donation; the
// order's amount includes it (the tickets stay as ordered) and GiveButter's link asks for the whole amount.
// Checked in the database and in a real browser. Local test server + test D1; makes and removes its own data.
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { BASE, sql, q, startServer, stopServer, makeFixture, cleanup, webhook, launchBrowser, checkTicketData } from './helpers/local.mjs';

let f, browser, adult, child;
before(async () => {
  await startServer();
  f = makeFixture({ types: [['Adult', 1200], ['Child', 600]], published: true });
  [adult, child] = f.types;
  browser = await launchBrowser();
});
after(async () => { await browser?.close(); cleanup(f); stopServer(); });
afterEach(() => checkTicketData(f.event.id));

let visitors = 0;
const page = async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, extraHTTPHeaders: { 'cf-connecting-ip': `${f.tag}-${++visitors}` } });
  return { ctx, p: await ctx.newPage() };
};
const box = (p) => p.evaluate(() => {
  const b = document.querySelector('[data-buy]'), note = b.querySelector('[data-total-note]'), err = b.querySelector('[data-donate-err]');
  return { total: b.querySelector('[data-total]').textContent, button: b.querySelector('[data-go]').textContent.trim(), disabled: b.querySelector('[data-go]').disabled,
    note: note.hidden ? null : note.textContent, error: err.hidden ? null : err.textContent };
});
const typeDonation = (p, v) => p.evaluate((v) => { const d = document.querySelector('[data-buy] input[name=donation]'); d.value = v; d.dispatchEvent(new Event('input')); }, v);
const orderOf = (email) => sql(`SELECT * FROM ticket_orders WHERE email = ${q(email)} ORDER BY id DESC LIMIT 1`)[0][0];

test('the buy box: a donation adds to the total and the Check out button; a bad amount is flagged and stops checkout', async () => {
  const { ctx, p } = await page();
  await p.goto(`${BASE}/events/${f.event.slug}`, { waitUntil: 'load' });
  assert.equal(await p.locator('[data-buy] [data-donate] label').innerText().then((t) => t.split('\n')[0]), 'Additional donation');
  assert.deepEqual(await box(p), { total: '$12.00', button: 'Check out · $12.00', disabled: false, note: null, error: null }, '1 Adult to start');
  await p.evaluate(() => document.querySelectorAll('[data-buy] [data-line]')[1].querySelector('[data-step="1"]').click()); // + 1 Child
  await typeDonation(p, '10');
  assert.deepEqual(await box(p), { total: '$28.00', button: 'Check out · $28.00', disabled: false, note: 'Tickets $18.00 + donation $10.00', error: null });
  await typeDonation(p, '$1,250.5');
  assert.equal((await box(p)).total, '$1,268.50');
  for (const bad of ['abc', '10.555', '-5', '5001']) {
    await typeDonation(p, bad);
    const b = await box(p);
    assert.equal(b.disabled, true, `${bad}: can't check out`);
    assert.match(b.error ?? '', /Type an amount/, `${bad}: told why`);
    assert.equal(b.total, '$18.00', `${bad}: left out of the total`);
  }
  await typeDonation(p, '');
  assert.deepEqual(await box(p), { total: '$18.00', button: 'Check out · $18.00', disabled: false, note: null, error: null });
  await ctx.close();
});

test('buying with a donation: checkout lists it; the order is tickets + donation; GiveButter is asked for the whole amount', async () => {
  const { ctx, p } = await page();
  await p.goto(`${BASE}/events/${f.event.slug}`, { waitUntil: 'load' });
  await p.evaluate(() => document.querySelectorAll('[data-buy] [data-line]')[0].querySelector('[data-step="1"]').click()); // 2 Adult
  await typeDonation(p, '10');
  await p.evaluate(() => document.querySelector('[data-buy] [data-go]').click());
  await p.waitForURL(/\/checkout/);
  assert.match(p.url(), /[?&]donation=10\.00(&|$)/);
  const card = (await p.locator('.tx-card').first().innerText()).replace(/\s+/g, ' ');
  assert.match(card, /2 × Adult \$24 Additional donation \$10 Total \$34/);
  assert.equal((await p.locator('form.tx-stack button[type=submit]').first().innerText()).trim(), 'Pay $34 with card');
  const email = `${f.tag}-gift@example.com`;
  await p.fill('input[name=name]', 'Gift Buyer'); await p.fill('input[name=email]', email);
  await Promise.all([p.waitForURL(/\/tickets\//), p.evaluate(() => document.querySelector('form.tx-stack button[type=submit]').click())]);
  const o = orderOf(email);
  assert.deepEqual([o.status, o.qty, o.amount], ['pending', 2, 3400], 'amount = $24 tickets + $10 donation');
  assert.deepEqual(JSON.parse(o.items), [{ t: adult.id, q: 2, p: 1200 }], 'the items are only the tickets');
  // The order page asks GiveButter for $34 and says what it's for.
  const gb = await p.evaluate(() => document.querySelector('[data-order]').dataset.gb);
  assert.match(gb, /[?&]amount=34(&|$)/);
  assert.match(await p.locator('.tx-card').first().innerText(), /2 × Adult · \$10 donation · \$34/);
  // Paid: exactly the 2 tickets; the order page thanks them for the donation.
  assert.equal((await webhook({ event: 'transaction.succeeded', data: { id: `${f.tag}-gift`, campaign_code: f.event.gb_code, email, amount: 34, utm_parameters: { utm_content: o.token } } })).text, 'ok');
  const [tix] = sql(`SELECT type_id, price FROM tickets WHERE order_id = ${o.id} AND void = 0`);
  assert.deepEqual(tix, [{ type_id: adult.id, price: 1200 }, { type_id: adult.id, price: 1200 }]);
  assert.deepEqual([orderOf(email).status, orderOf(email).amount], ['paid', 3400]);
  const html = await (await fetch(`${BASE}/tickets/${o.token}`)).text();
  assert.match(html, /\$34 paid \(includes a \$10 donation, thank you!\)/);
  // Editors see it in the order list.
  const admin = await (await fetch(`${BASE}/events/${f.event.slug}`, { headers: { Cookie: f.cookie } })).text();
  assert.match(admin, /incl\. \$10 donation/);
  await ctx.close();
});

test('checkout links: a bad donation is left off and said so; one over $5,000 too; a POSTed bad one counts as none', async () => {
  for (const bad of ['abc', '5000.01', '-1']) {
    const html = await (await fetch(`${BASE}/events/${f.event.slug}/checkout?q${adult.id}=1&donation=${encodeURIComponent(bad)}`, { headers: { 'cf-connecting-ip': `${f.tag}-link` } })).text();
    assert.match(html, /That donation amount didn’t work, so it was left off/, bad);
    assert.doesNotMatch(html, /data-donation-line/);
    assert.match(html, /Pay \$12 with card/);
  }
  const ok = await (await fetch(`${BASE}/events/${f.event.slug}/checkout?q${adult.id}=1&donation=5000`, { headers: { 'cf-connecting-ip': `${f.tag}-link` } })).text();
  assert.match(ok, /Pay \$5,?012 with card/, '$5,000 is the most');
  // A form sent with a bad donation: the order is just the tickets.
  const email = `${f.tag}-post@example.com`;
  const r = await fetch(`${BASE}/events/${f.event.slug}/checkout`, { method: 'POST', redirect: 'manual', headers: { Origin: BASE, 'cf-connecting-ip': `${f.tag}-post`, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ [`q${child.id}`]: '1', name: 'Post Buyer', email, phone: '', seller: '', donation: 'lots' }) });
  assert.equal(r.status, 303);
  assert.deepEqual([orderOf(email).amount, JSON.parse(orderOf(email).items)], [600, [{ t: child.id, q: 1, p: 600 }]]);
});

test('paying less than tickets + donation: the tickets come first, the rest is the donation', async () => {
  const email = `${f.tag}-short@example.com`;
  const r = await fetch(`${BASE}/events/${f.event.slug}/checkout`, { method: 'POST', redirect: 'manual', headers: { Origin: BASE, 'cf-connecting-ip': `${f.tag}-short`, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ [`q${adult.id}`]: '1', [`q${child.id}`]: '1', name: 'Short Giver', email, phone: '', seller: '', donation: '20' }) });
  assert.equal(r.status, 303);
  const o = orderOf(email);
  assert.equal(o.amount, 3800, '$18 tickets + $20 donation');
  assert.equal((await webhook({ event: 'transaction.succeeded', data: { id: `${f.tag}-short`, campaign_code: f.event.gb_code, email, amount: 25, utm_parameters: { utm_content: o.token } } })).text, 'ok');
  const [tix] = sql(`SELECT type_id FROM tickets WHERE order_id = ${o.id} AND void = 0 ORDER BY price DESC`);
  assert.deepEqual(tix.map((t) => t.type_id), [adult.id, child.id], 'both tickets');
  assert.deepEqual([orderOf(email).status, orderOf(email).amount], ['paid', 2500], 'the $7 over the tickets is the donation');
});
