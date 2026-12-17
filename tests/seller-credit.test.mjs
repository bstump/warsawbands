// A sale made through a student's link or code is credited to that student, end to end in a real browser (Bobbie,
// Dec 17, 2026): the sticker link /s/<code> or a typed code shows "This sale counts for <name>" in the buy box and on
// checkout; the order and every ticket the payment issues are credited to that student (checked in the database);
// "Change" or a wrong code credits nobody. Typing the 6th digit looks the code up; wrong codes count as guesses.
// Local test server + test D1; makes and removes its own data.
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { BASE, sql, q, startServer, stopServer, makeFixture, cleanup, webhook, launchBrowser, checkTicketData } from './helpers/local.mjs';

let f, browser, jamie, other;
before(async () => {
  await startServer();
  f = makeFixture({ types: [['Adult', 1200], ['Child', 600]], published: true });
  [jamie, other] = f.students;
  browser = await launchBrowser();
});
after(async () => {
  await browser?.close();
  if (f) sql(`DELETE FROM guard_fails WHERE ip LIKE ${q(f.tag + '%')};`);
  cleanup(f); stopServer();
});
afterEach(() => checkTicketData(f.event.id));

const lookup = (code, ip = f.tag) => fetch(`${BASE}/api/tickets`, { method: 'POST', headers: { 'content-type': 'application/json', Origin: BASE, 'cf-connecting-ip': ip }, body: JSON.stringify({ action: 'seller', code }) }).then(async (r) => ({ status: r.status, body: await r.json() }));
const fails = () => sql(`SELECT COUNT(*) AS n FROM guard_fails WHERE ip = ${q(f.tag)}`)[0][0].n;
const wrongCode = () => { for (;;) { const c = String(100000 + Math.floor(Math.random() * 900000)); if (!sql(`SELECT 1 FROM students WHERE code = ${q(c)}`)[0].length) return c; } };

/** A browser page as a buyer from a made-up address (so wrong-guess counts are this test's own). */
let visitors = 0;
async function buyer() {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, extraHTTPHeaders: { 'cf-connecting-ip': `${f.tag}-${++visitors}` } });
  return { ctx, page: await ctx.newPage() };
}
/** Fill checkout and send it; returns the new order row. */
async function checkOut(page, name, onCheckout) {
  const email = `${f.tag}-${name.split(' ')[0].toLowerCase()}@example.com`;
  await page.evaluate(() => document.querySelector('[data-buy] [data-go]').click());
  await page.waitForURL(/\/checkout/);
  if (onCheckout) await onCheckout();
  await page.fill('input[name=name]', name);
  await page.fill('input[name=email]', email);
  await Promise.all([page.waitForURL(/\/tickets\//), page.evaluate(() => document.querySelector('form.tx-stack button[type=submit]').click())]);
  const [[o]] = sql(`SELECT * FROM ticket_orders WHERE email = ${q(email)} ORDER BY id DESC LIMIT 1`);
  return o;
}
const pay = (o) => webhook({ event: 'transaction.succeeded', data: { id: `${f.tag}-${o.id}`, campaign_code: f.event.gb_code, email: o.email, amount: o.amount / 100, utm_parameters: { utm_content: o.token } } });
const sellerLine = (page) => page.evaluate(() => { const ok = document.querySelector('[data-seller-ok]'); return ok && !ok.hidden ? ok.textContent.replace(/\s+/g, ' ').trim() : null; });
const badLine = (page) => page.evaluate(() => { const b = document.querySelector('[data-seller-bad]'); return b && !b.hidden ? b.textContent.trim() : null; });

test('looking up a code: a right one gives the name and is no wrong guess; a wrong one gives none and counts as one', async () => {
  const before = fails();
  assert.deepEqual(await lookup(jamie.code), { status: 200, body: { name: jamie.name } });
  assert.deepEqual(await lookup(`${jamie.code.slice(0, 3)} ${jamie.code.slice(3)}`), { status: 200, body: { name: jamie.name } }, 'spaces are fine');
  assert.equal(fails(), before);
  assert.deepEqual(await lookup(wrongCode()), { status: 200, body: { name: null } });
  assert.equal(fails(), before + 1, 'one wrong guess recorded');
  assert.equal((await lookup('12345')).status, 400, 'not 6 digits');
  assert.equal(fails(), before + 1);
  // A hidden (removed) student's code isn't theirs any more.
  sql(`UPDATE students SET active = 0 WHERE id = ${other.id}`);
  assert.equal((await lookup(other.code)).body.name, null);
  sql(`UPDATE students SET active = 1 WHERE id = ${other.id}`);
  sql(`DELETE FROM guard_fails WHERE ip = ${q(f.tag)}`);
});

test('sticker link: the buy box and checkout say "This sale counts for <name>"; the order and every ticket are credited to them', async () => {
  const { ctx, page } = await buyer();
  await page.goto(`${BASE}/s/${jamie.code}`, { waitUntil: 'load' });
  assert.ok(page.url().includes(`/events/${f.event.slug}`), 'the sticker link goes to the event on sale');
  assert.equal(await sellerLine(page), `This sale counts for ${jamie.name}.`);
  // 2 Adult + 1 Child.
  await page.evaluate(() => { const [a, c] = document.querySelectorAll('[data-buy] [data-line]'); a.querySelector('[data-step="1"]').click(); c.querySelector('[data-step="1"]').click(); });
  const o = await checkOut(page, 'Sticker Buyer', async () => {
    assert.equal(await sellerLine(page), `This sale counts for ${jamie.name}.`, 'checkout shows the same green line');
    assert.ok(!(await page.locator('.tx-card').first().innerText()).includes('Counts for'), 'not inside the order box any more');
  });
  assert.equal(o.seller_id, jamie.id, 'the order is credited to the student');
  assert.equal(o.status, 'pending');
  assert.equal((await pay(o)).text, 'ok');
  const [tix] = sql(`SELECT type_id, price, seller_id, sold_at IS NOT NULL AS sold FROM tickets WHERE order_id = ${o.id} ORDER BY no`);
  assert.equal(tix.length, 3);
  assert.ok(tix.every((t) => t.seller_id === jamie.id && t.sold), 'every ticket credited to the student, sold');
  assert.deepEqual(tix.map((t) => [t.type_id, t.price]).sort(), [[f.types[0].id, 1200], [f.types[0].id, 1200], [f.types[1].id, 600]].sort());
  assert.equal(sql(`SELECT COUNT(*) AS n FROM tickets WHERE order_id = ${o.id} AND seller_id IS NOT ${jamie.id}`)[0][0].n, 0);
  await ctx.close();
});

test('typing a code: the 6th digit shows whose it is; a wrong one says so; the typed code credits the sale', async () => {
  const { ctx, page } = await buyer();
  await page.goto(`${BASE}/events/${f.event.slug}`, { waitUntil: 'load' });
  const box = page.locator('[data-buy] input[name=seller]');
  assert.equal(await sellerLine(page), null, 'nothing shown before a code is typed');
  await box.pressSequentially(other.code.slice(0, 5));
  await page.waitForTimeout(300);
  assert.equal(await sellerLine(page), null, '5 digits: nothing yet');
  await box.pressSequentially(other.code.slice(5));
  await page.waitForFunction(() => !document.querySelector('[data-seller-ok]').hidden);
  assert.equal(await sellerLine(page), `This sale counts for ${other.name}.`);
  assert.equal(await badLine(page), null);
  // A wrong code: told so, and the name goes away.
  await box.fill(''); await box.pressSequentially(wrongCode());
  await page.waitForFunction(() => !document.querySelector('[data-seller-bad]').hidden);
  assert.equal(await badLine(page), 'No student has that code. Check it, or leave it blank.');
  assert.equal(await sellerLine(page), null);
  // Back to the right one (already looked up: shown at once) and buy.
  await box.fill(''); await box.pressSequentially(other.code);
  await page.waitForFunction(() => !document.querySelector('[data-seller-ok]').hidden);
  const o = await checkOut(page, 'Typed Buyer');
  assert.equal(o.seller_id, other.id);
  assert.equal((await pay(o)).text, 'ok');
  assert.deepEqual(sql(`SELECT DISTINCT seller_id FROM tickets WHERE order_id = ${o.id}`)[0], [{ seller_id: other.id }]);
  await ctx.close();
});

test('Change clears the saved student: that sale credits nobody', async () => {
  const { ctx, page } = await buyer();
  await page.goto(`${BASE}/s/${jamie.code}`, { waitUntil: 'load' });
  assert.equal(await sellerLine(page), `This sale counts for ${jamie.name}.`);
  await page.evaluate(() => document.querySelector('[data-change]').click());
  assert.equal(await sellerLine(page), null);
  assert.equal(await page.locator('[data-buy] input[name=seller]').inputValue(), '');
  const o = await checkOut(page, 'Nobody Buyer');
  assert.equal(o.seller_id, null);
  assert.equal((await pay(o)).text, 'ok');
  assert.deepEqual(sql(`SELECT DISTINCT seller_id FROM tickets WHERE order_id = ${o.id}`)[0], [{ seller_id: null }]);
  await ctx.close();
});
