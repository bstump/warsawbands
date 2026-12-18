// The featured event on the home page (Bobbie, Dec 17, 2026; mockup "Proposal A · Ticket band", canvas page "Public site"):
// one event at a time, right under the hero, picked with "Show on the home page" on its event page or Change featured
// event on the home page; only published events that aren't past; it leaves the home page by itself after the event.
// With tickets on sale it shows the prices and Buy tickets; without, Details only. Taking it off asks first.
// Checked in the database (the `featured` setting). Local test server + test D1; the setting is put back afterwards.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { BASE, sql, q, startServer, stopServer, makeFixture, cleanup, edit, launchBrowser } from './helpers/local.mjs';

let f, g, browser, saved;
before(async () => {
  await startServer();
  browser = await launchBrowser();
  saved = sql("SELECT value FROM settings WHERE key = 'featured'")[0][0]?.value ?? null;
  f = makeFixture({ types: [['Adult', 1500], ['Child', 1000]], published: true, title: 'Fish Fry Test' });
  g = makeFixture({ types: [['Adult', 500]], published: false, title: 'Other Test Event' });
  sql(`UPDATE events SET body = ${q('<p>Join us for an all-you-can-eat fish fry. Bring the family!</p>')}, tix_close = date('now', '+29 days') || 'T15:00', time = '16:30' WHERE id = ${f.event.id}`);
});
after(async () => {
  await browser?.close();
  if (saved === null) sql("DELETE FROM settings WHERE key = 'featured'"); else sql(`UPDATE settings SET value = ${q(saved)} WHERE key = 'featured'`);
  cleanup(f); cleanup(g); stopServer();
});

const featured = () => { const v = sql("SELECT value FROM settings WHERE key = 'featured'")[0][0]?.value; return v ? JSON.parse(v).event : null; };
const home = async (cookie) => (await fetch(`${BASE}/`, { headers: cookie ? { Cookie: cookie } : {} })).text();
const block = (html) => { const i = html.indexOf('data-featured='); return i < 0 ? null : html.slice(i, html.indexOf('</section>', i)); };
const text = (h) => h.replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ');

test('featuring an event saves it and the home page shows it right under the hero, with prices and Buy tickets', async () => {
  assert.equal((await edit(f, { action: 'feature', event: f.event.id })).status, 200);
  assert.equal(featured(), f.event.id);
  const html = await home();
  const b = block(html);
  assert.ok(b, 'the featured block is on the home page');
  assert.ok(html.indexOf('data-featured=') > html.indexOf('class="block b-orange hero'), 'after the hero');
  assert.ok(html.indexOf('data-featured=') < html.indexOf('class="wrap words"'), 'before the Tradition / Competition / Pride band');
  const t = text(b);
  const d = new Date(sql(`SELECT date FROM events WHERE id = ${f.event.id}`)[0][0].date + 'T12:00:00Z');
  const mon = d.toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' }), day = String(d.getUTCDate());
  assert.match(t, new RegExp(`${mon} ${day} \\w{3} Featured event Fish Fry Test`));
  assert.match(t, /4:30 PM · Test Hall/);
  assert.match(t, /Join us for an all-you-can-eat fish fry\. (?!Bring)/, 'the first sentence only');
  assert.match(t, /Adult \$15 · Child \$10/);
  assert.match(b, new RegExp(`href="/events/${f.event.slug}#buy"[^>]*>[\\s\\S]*?Buy tickets`));
  assert.match(b, new RegExp(`href="/events/${f.event.slug}"[^>]*>Details`));
  assert.match(t, /Online sales end \w{3} \d+, 3 PM/);
  assert.doesNotMatch(b, /Change featured event/, 'visitors don’t see the editor controls');
});

test('without tickets on sale it shows Details only; editors see Change and Remove', async () => {
  sql(`UPDATE events SET tix_on = 0 WHERE id = ${f.event.id}`);
  const b = block(await home());
  assert.doesNotMatch(b, /Buy tickets|Adult \$15|Online sales end/);
  assert.match(b, />Details</);
  sql(`UPDATE events SET tix_on = 1 WHERE id = ${f.event.id}`);
  const e = block(await home(f.cookie));
  assert.match(e, /data-act="feature-pick"[^>]*>Change featured event</);
  assert.match(e, /data-act="feature-remove"[^>]*>Remove</);
});

test('only a published, upcoming event can be featured; refusals change nothing', async () => {
  const before = sql("SELECT value FROM settings WHERE key = 'featured'")[0];
  const r1 = await edit(f, { action: 'feature', event: g.event.id });
  assert.equal(r1.status, 400); assert.match(r1.body.error, /Publish the event first/);
  sql(`UPDATE events SET published = 1, date = date('now', '-3 days') WHERE id = ${g.event.id}`);
  const r2 = await edit(f, { action: 'feature', event: g.event.id });
  assert.equal(r2.status, 400); assert.match(r2.body.error, /over/);
  const r3 = await edit(f, { action: 'feature', event: 99999999 });
  assert.equal(r3.status, 400); assert.match(r3.body.error, /gone/);
  assert.equal((await edit(f, { action: 'feature', event: 'abc' })).status, 400);
  const anon = await fetch(BASE + '/api/edit', { method: 'POST', headers: { 'content-type': 'application/json', Origin: BASE }, body: JSON.stringify({ action: 'feature', event: null }) });
  assert.ok(anon.status >= 400);
  assert.deepEqual(sql("SELECT value FROM settings WHERE key = 'featured'")[0], before, 'nothing changed');
  sql(`UPDATE events SET published = 1, date = date('now', '+40 days') WHERE id = ${g.event.id}`);
});

test('it leaves the home page by itself after the event, or when the event is hidden', async () => {
  sql(`UPDATE events SET date = date('now', '-2 days') WHERE id = ${f.event.id}`);
  assert.equal(block(await home()), null, 'past: not shown');
  sql(`UPDATE events SET date = date('now', '+30 days'), published = 0 WHERE id = ${f.event.id}`);
  assert.equal(block(await home()), null, 'hidden: not shown');
  sql(`UPDATE events SET published = 1 WHERE id = ${f.event.id}`);
  assert.ok(block(await home()), 'back once it’s published and upcoming');
  assert.equal(featured(), f.event.id, 'the setting itself is untouched');
});

test('in the browser: the event page switch, Change featured event, and Remove (which asks first)', async () => {
  const ctx = await browser.newContext({ viewport: { width: 1300, height: 900 }, extraHTTPHeaders: { Cookie: f.cookie } });
  const page = await ctx.newPage();
  const answer = (ok) => new Promise((done) => page.once('dialog', async (d) => { const m = d.message(); ok ? await d.accept() : await d.dismiss(); done(m); }));
  // On the other event's page: Show on the home page names the one featured now; Cancel changes nothing, OK switches.
  await page.goto(`${BASE}/events/${g.event.slug}`);
  const sw = page.locator('[data-act="feature"]');
  assert.equal(await sw.innerText(), 'Show on the home page');
  let asked = answer(false); await sw.click();
  assert.match(await asked, /Fish Fry Test is on the home page now\. Show this event there instead\?/);
  assert.equal(featured(), f.event.id);
  asked = answer(true); await sw.click(); await asked;
  await page.waitForFunction(() => document.querySelector('[data-act="feature"]')?.textContent?.includes('On the home page'));
  assert.equal(featured(), g.event.id);

  // On the home page in edit mode: Change featured event picks another; Remove asks first.
  await page.goto(`${BASE}/`);
  await page.click('[data-act="feature-pick"]');
  await page.locator('dialog select[name=event]').selectOption(String(f.event.id));
  await page.locator('dialog button[type=submit]').click();
  await page.waitForFunction((id) => document.querySelector('[data-featured]')?.getAttribute('data-featured') === String(id), f.event.id);
  assert.equal(featured(), f.event.id);
  asked = answer(false); await page.click('[data-act="feature-remove"]');
  assert.match(await asked, /^Take Fish Fry Test off the home page\? It stays on the Events page\./);
  assert.equal(featured(), f.event.id, 'Cancel: still featured');
  asked = answer(true); await page.click('[data-act="feature-remove"]'); await asked;
  await page.waitForFunction(() => !document.querySelector('[data-featured]'));
  assert.equal(featured(), null);
  assert.ok(await page.locator('[data-act="feature-pick"]').isVisible(), 'editors can feature one again from the home page');
  await ctx.close();
});

test('on a phone the featured block fits the screen', async () => {
  await edit(f, { action: 'feature', event: f.event.id });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/`);
  const box = await page.locator('[data-featured]').evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth, doc: document.documentElement.scrollWidth }));
  assert.ok(box.sw <= box.cw + 1 && box.doc <= 391, `nothing overflows: ${JSON.stringify(box)}`);
  for (const sel of ['.feat-buy', '.feat-details']) {
    const r = await page.locator(`[data-featured] ${sel}`).boundingBox();
    assert.ok(r && r.x >= 0 && r.x + r.width <= 390 && r.width > 300, `${sel} is full width on the phone`);
  }
  await ctx.close();
});
