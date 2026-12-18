// "Off to GiveButter…" (Bobbie, Dec 17, 2026; mockup "Proposal — Off to GiveButter: countdown with pause", canvas page
// "Tickets"): after checkout the order page explains why GiveButter (two notes; the tip note was left out on purpose)
// and counts down 8 seconds before going to GiveButter, with Pause / Resume so the buyer can read. Pay works any time.
// The page view changes nothing in the database. Local test server + test D1; the browser clock is faked.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { BASE, sql, q, startServer, stopServer, makeFixture, cleanup, launchBrowser, hex32 } from './helpers/local.mjs';

let f, browser, token, gbUrl;
before(async () => {
  await startServer();
  browser = await launchBrowser();
  f = makeFixture({ types: [['Adult', 1200], ['Child', 1000]], published: true, title: 'Handoff Test' });
  token = hex32();
  const [a, c] = f.types;
  sql(`INSERT INTO ticket_orders (event_id, token, name, email, qty, amount, status, items)
    VALUES (${f.event.id}, ${q(token)}, 'Pat Payer', ${q(f.tag + '-pat@example.com')}, 3, 3400, 'pending', ${q(JSON.stringify([{ t: a.id, q: 2, p: 1200 }, { t: c.id, q: 1, p: 1000 }]))})`);
  gbUrl = `https://givebutter.com/${f.tag}`;
});
after(async () => { await browser?.close(); cleanup(f); stopServer(); });

const orderRow = () => sql(`SELECT status, amount, qty, paid_at, gb_tid FROM ticket_orders WHERE token = ${q(token)}`)[0][0];
const html = async (path) => (await fetch(BASE + path)).text();
const text = (h) => h.replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ');

test('the page explains GiveButter (two notes, no tip note); the countdown is only there when arriving from checkout', async () => {
  const back = await html(`/tickets/${token}`);
  const t = text(back);
  assert.match(t, /Waiting for payment/);
  assert.match(t, /Why GiveButter\? The Warsaw Band Boosters use GiveButter for all of our online payments — tickets and donations alike\./);
  assert.match(t, /Your GiveButter receipt will show this as a gift to the Warsaw Band Boosters/);
  assert.doesNotMatch(t, /tip/i, 'the tip note is left out');
  assert.doesNotMatch(back, /data-countdown/, 'no countdown when coming back later');
  const fromCheckout = await html(`/tickets/${token}?go=1`);
  assert.match(text(fromCheckout), /Off to GiveButter…/);
  assert.match(fromCheckout, /data-countdown[^>]*hidden/, 'hidden until the script starts it (no script: no redirect)');
  assert.match(text(fromCheckout), /Already paid\? This page checks every few seconds\./, 'the existing text is kept');
});

test('in the browser: it counts down from 8, Pause stops it for as long as the buyer likes, Resume goes on to GiveButter', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  let reached = null;
  await ctx.route('https://givebutter.com/**', (r) => { reached = r.request().url(); r.fulfill({ status: 200, contentType: 'text/html', body: '<p>GiveButter stand-in</p>' }); });
  await page.clock.install();
  await page.goto(`${BASE}/tickets/${token}?go=1`);
  const box = page.locator('[data-countdown]');
  assert.ok(await box.isVisible());
  assert.equal(await page.locator('[data-count-text]').textContent(), 'Taking you to GiveButter in 8…');
  assert.equal(await page.locator('[data-count-text]').getAttribute('aria-live'), 'polite');
  await page.clock.runFor(2100);
  assert.equal(await page.locator('[data-count-text]').textContent(), 'Taking you to GiveButter in 6…');
  const w = await page.locator('[data-count-bar]').evaluate((el) => parseFloat(el.style.width));
  assert.ok(w > 70 && w < 76, `the bar drains (${w}%)`);

  await page.click('[data-count-pause]');
  assert.equal(await page.locator('[data-count-text]').textContent(), 'Paused — take your time. Tap Pay when you’re ready.');
  assert.ok(await page.locator('[data-count-resume]').isVisible());
  assert.equal(await page.locator('[data-count-pause]').isVisible(), false);
  await page.clock.runFor(60000);
  assert.equal(reached, null, 'paused: a minute later it is still here');
  assert.match(page.url(), new RegExp(`/tickets/${token}\\?go=1$`));

  await page.click('[data-count-resume]');
  assert.equal(await page.locator('[data-count-text]').textContent(), 'Taking you to GiveButter in 6…', 'carries on where it stopped');
  await page.clock.runFor(4000);
  assert.equal(reached, null, 'not yet');
  await page.clock.runFor(2500);
  await page.waitForURL(/givebutter\.com/);
  const u = new URL(reached);
  assert.equal(u.origin + u.pathname, gbUrl);
  assert.equal(u.searchParams.get('amount'), '34');
  assert.equal(u.searchParams.get('utm_content'), token);
  await ctx.close();
  assert.deepEqual(orderRow(), { status: 'pending', amount: 3400, qty: 3, paid_at: null, gb_tid: null }, 'the order is untouched');
});

test('in the browser: Pay works at once during the countdown', async () => {
  const ctx = await browser.newContext({ viewport: { width: 1300, height: 900 } });
  const page = await ctx.newPage();
  await ctx.route('https://givebutter.com/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<p>GiveButter stand-in</p>' }));
  await page.clock.install();
  await page.goto(`${BASE}/tickets/${token}?go=1`);
  await page.click('[data-gb-link]');
  await page.waitForURL(/givebutter\.com/);
  assert.equal(new URL(page.url()).searchParams.get('utm_content'), token);
  await ctx.close();
});
