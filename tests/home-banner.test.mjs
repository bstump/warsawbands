// The black event banner at the very top of every page (Bobbie, Dec 17, 2026; mockup "Phone banner", option 1, 56px; Bobbie:
// "across the entire site, not just the home page"): turned on per event with "Banner at the top of the site" under Selling
// online in the event's Tickets section (events.tix_banner, migration 0013). Phones and desktop. Not on checkout or the
// order page (so buyers aren't pulled away mid-payment). Tickets → the Buy box while online sales are open, else Details →
// the event page. The featured event wins if its banner is on, else the soonest; never for a hidden or past event.
// Checked in the database. Local test server + test D1.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { BASE, sql, q, startServer, stopServer, makeFixture, cleanup, edit, launchBrowser } from './helpers/local.mjs';

let f, g, browser, saved;
before(async () => {
  await startServer();
  browser = await launchBrowser();
  saved = sql("SELECT value FROM settings WHERE key = 'featured'")[0][0]?.value ?? null;
  sql("DELETE FROM settings WHERE key = 'featured'");
  f = makeFixture({ types: [['Adult', 1500]], published: true, title: 'Banner Fish Fry' });
  g = makeFixture({ types: [['Adult', 500]], published: true, title: 'Banner Later Show' });
  sql(`UPDATE events SET date = date('now', '+45 days') WHERE id = ${g.event.id}`);
});
after(async () => {
  await browser?.close();
  if (saved === null) sql("DELETE FROM settings WHERE key = 'featured'"); else sql(`UPDATE settings SET value = ${q(saved)} WHERE key = 'featured'`);
  cleanup(f); cleanup(g); stopServer();
});

const row = (id) => sql(`SELECT tix_banner, tix_on, tix_online, tix_limit, tix_close, tix_note, gb_url FROM events WHERE id = ${id}`)[0][0];
const home = async () => (await fetch(`${BASE}/`)).text();
const strip = (html) => html.match(/<a class="top-strip"[\s\S]*?<\/a>/)?.[0] ?? null;
const text = (h) => h.replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

test('it is off by default; the switch saves tix_banner and nothing else; visitors cannot change it', async () => {
  assert.equal(row(f.event.id).tix_banner, 0, 'off by default');
  assert.equal(strip(await home()), null, 'no strip while it is off');
  const was = row(f.event.id);
  assert.equal((await edit(f, { action: 'tix-settings', event: f.event.id, tix_banner: true })).status, 200);
  assert.deepEqual(row(f.event.id), { ...was, tix_banner: 1 }, 'only tix_banner changed');
  assert.equal(row(g.event.id).tix_banner, 0, 'the other event is untouched');
  const anon = await fetch(BASE + '/api/edit', { method: 'POST', headers: { 'content-type': 'application/json', Origin: BASE }, body: JSON.stringify({ action: 'tix-settings', event: f.event.id, tix_banner: false }) });
  assert.ok(anon.status >= 400);
  assert.equal(row(f.event.id).tix_banner, 1, 'refused: unchanged');
});

test('the strip comes first on the home page too, with the title, day and Tickets → the Buy box', async () => {
  const html = await home();
  const s = strip(html);
  assert.ok(s, 'the strip is there');
  assert.ok(html.indexOf('class="top-strip"') < html.indexOf('class="block b-orange hero'), 'above the hero and header');
  assert.match(s, new RegExp(`data-banner="${f.event.id}"`));
  assert.match(s, new RegExp(`href="/events/${f.event.slug}#buy"`));
  const d = new Date(sql(`SELECT date FROM events WHERE id = ${f.event.id}`)[0][0].date + 'T12:00:00Z');
  const day = d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }).replace(',', '');
  assert.equal(text(s), `Banner Fish Fry · ${day} Tickets`);
});

test('with online sales closed it says Details and goes to the event page', async () => {
  sql(`UPDATE events SET tix_online = 0 WHERE id = ${f.event.id}`);
  try {
    const s = strip(await home());
    assert.match(s, new RegExp(`href="/events/${f.event.slug}"`));
    assert.match(text(s), /Details$/);
  } finally { sql(`UPDATE events SET tix_online = 1 WHERE id = ${f.event.id}`); }
});

test('the soonest event with the banner on shows, unless the featured one has it on; never hidden or past ones', async () => {
  sql(`UPDATE events SET tix_banner = 1 WHERE id = ${g.event.id}`);
  assert.match(strip(await home()), new RegExp(`data-banner="${f.event.id}"`), 'soonest first');
  sql(`INSERT INTO settings (key, value) VALUES ('featured', ${q(JSON.stringify({ event: g.event.id }))}) ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
  assert.match(strip(await home()), new RegExp(`data-banner="${g.event.id}"`), 'the featured event wins');
  sql("DELETE FROM settings WHERE key = 'featured'");
  sql(`UPDATE events SET published = 0 WHERE id = ${f.event.id}`);
  assert.match(strip(await home()), new RegExp(`data-banner="${g.event.id}"`), 'hidden: skipped');
  sql(`UPDATE events SET published = 1, date = date('now', '-2 days') WHERE id = ${f.event.id}`);
  assert.match(strip(await home()), new RegExp(`data-banner="${g.event.id}"`), 'past: skipped');
  sql(`UPDATE events SET tix_banner = 0 WHERE id = ${g.event.id}`);
  assert.equal(strip(await home()), null, 'none left with the banner on: no strip');
  sql(`UPDATE events SET date = date('now', '+30 days') WHERE id = ${f.event.id}`);
  assert.ok(strip(await home()), 'back');
});

test('every public page has it at the top; checkout and the order page do not', async () => {
  for (const path of ['/events', `/events/${g.event.slug}`, '/contact', '/sponsors', '/volunteers', '/this-page-does-not-exist']) {
    const html = await (await fetch(BASE + path)).text();
    const s = strip(html);
    assert.ok(s, `${path}: the strip is there`);
    assert.match(s, new RegExp(`data-banner="${f.event.id}"`), path);
    assert.ok(html.indexOf('class="top-strip"') < html.indexOf('class="site-head"'), `${path}: above the header`);
  }
  assert.equal(strip(await (await fetch(`${BASE}/events/${f.event.slug}/checkout`)).text()), null, 'checkout: none');
  const token = 'bannertest' + f.tag.replace(/\W/g, '');
  sql(`INSERT INTO ticket_orders (event_id, token, name, email, qty, amount, status, items) VALUES (${f.event.id}, ${q(token)}, 'Pat', ${q(f.tag + '@example.com')}, 1, 1500, 'pending', '[]')`);
  assert.equal(strip(await (await fetch(`${BASE}/tickets/${token}`)).text()), null, 'order page: none');
});

test('in the browser: 56px tall, one line, nothing overflows, on phones and desktop', async () => {
  for (const width of [390, 320]) { // also checked on desktop below
    const ctx = await browser.newContext({ viewport: { width, height: 844 } });
    const page = await ctx.newPage();
    await page.goto(`${BASE}/`);
    const box = await page.locator('.top-strip').evaluate((el) => {
      const r = el.getBoundingClientRect(), go = el.querySelector('.ts-go').getBoundingClientRect();
      return { top: r.top, h: r.height, go: go.right, doc: document.documentElement.scrollWidth };
    });
    assert.equal(box.top, 0, 'at the very top');
    assert.equal(box.h, 56);
    assert.ok(box.go <= width && box.doc <= width + 1, `fits at ${width}px: ${JSON.stringify(box)}`);
    await ctx.close();
  }
  const ctx = await browser.newContext({ viewport: { width: 1300, height: 900 } });
  const page = await ctx.newPage();
  for (const path of ['/', '/events']) {
    await page.goto(BASE + path);
    const box = await page.locator('.top-strip').boundingBox();
    assert.ok(box && box.y === 0 && box.height === 56 && box.width === 1300, `desktop ${path}: across the top (${JSON.stringify(box)})`);
  }
  await ctx.close();
});

test('in the browser: the switch under Selling online turns it off and on, saved in the database', async () => {
  const ctx = await browser.newContext({ viewport: { width: 1300, height: 900 }, extraHTTPHeaders: { Cookie: f.cookie } });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/events/${f.event.slug}`);
  // Bobbie (Dec 17, 2026): the "Payments go to the Band Boosters account…" note under Selling online is gone.
  assert.doesNotMatch(await page.locator('.tx-set-online').innerText(), /Payments go to/);
  assert.match(await page.locator('.tx-set-online').innerText(), /Banner at the top of the site/);
  const sw = page.locator('.tx-set-online .tx-toggle[data-set="tix_banner"]');
  assert.equal(await sw.getAttribute('aria-checked'), 'true');
  await sw.click();
  await page.waitForFunction(() => document.querySelector('.tx-toggle[data-set="tix_banner"]')?.closest('.tx-switch')?.textContent?.includes('Off'));
  assert.equal(row(f.event.id).tix_banner, 0);
  await page.locator('.tx-toggle[data-set="tix_banner"]').click();
  await page.waitForFunction(() => document.querySelector('.tx-toggle[data-set="tix_banner"]')?.closest('.tx-switch')?.textContent?.includes('On'));
  assert.equal(row(f.event.id).tix_banner, 1);
  await ctx.close();
});
