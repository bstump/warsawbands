// Editing doesn't reload the page or jump to the top (Bobbie, Dec 17, 2026). The event page's Tickets section refreshes
// in place after a change, keeping the scroll spot, and still works afterwards; other edits reload back at the same spot
// (real browser + local dev server + local D1; makes and removes its own data).
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BASE, ROOT, sql, startServer, stopServer, makeFixture, cleanup, edit, launchBrowser, checkTicketData } from './helpers/local.mjs';

let f, browser, page, blocks;
before(async () => {
  await startServer();
  f = makeFixture({ types: [['Adult', 1200]] });
  blocks = (await edit(f, { action: 'tix-blocks', event: f.event.id, students: [f.students[0].id, f.students[1].id], types: [{ id: f.types[0].id, n: 3 }] })).body.blocks;
  browser = await launchBrowser();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await ctx.addCookies([{ name: 'wb_session', value: f.token, url: BASE }]);
  page = await ctx.newPage();
  page.on('dialog', (d) => d.accept()); // the "Void every ticket…?" confirm
  await page.goto(`${BASE}/events/${f.event.slug}`, { waitUntil: 'networkidle' });
});
after(async () => { await browser?.close(); cleanup(f); stopServer(); });
afterEach(() => { if (f) checkTicketData(f.event.id); }); // the ticket data stays consistent (checked in the database)

const row = (id) => page.locator(`[data-panel=blocks] tr:has([data-menu="${id}"])`);
async function menu(id, item) {
  await row(id).locator('[data-menu]').click();
  await page.locator(`.tx-menu [data-m="${item}"]`).click();
}

test('voiding a block refreshes the Tickets section in place: no reload, no jump', async () => {
  await row(blocks[1]).scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollBy(0, -120));
  const y = await page.evaluate(() => { window.__sameLoad = true; return window.scrollY; });
  assert.ok(y > 200, `scrolled down the page first (${y})`);
  await menu(blocks[1], 'void');
  await row(blocks[1]).locator('.tx-pill', { hasText: 'Void' }).waitFor();
  assert.equal(await page.evaluate(() => window.__sameLoad), true, 'the page was not reloaded');
  assert.ok(Math.abs((await page.evaluate(() => window.scrollY)) - y) < 5, 'still at the same spot');
  assert.equal(await row(blocks[1]).locator('button.tx-btn:has-text("Print")').isDisabled(), true, 'Print is disabled for the void block');
});

test('the refreshed section still works: a second change also refreshes in place', async () => {
  const y = await page.evaluate(() => window.scrollY);
  await menu(blocks[0], 'takeback');
  await page.waitForFunction((id) => !document.querySelector(`[data-menu="${id}"]`)?.closest('tr')?.querySelector('a[href*="print"]'), blocks[0]);
  assert.equal(await page.evaluate(() => window.__sameLoad), true, 'the page was not reloaded');
  assert.ok(Math.abs((await page.evaluate(() => window.scrollY)) - y) < 5, 'still at the same spot');
  const [[{ n }]] = sql(`SELECT COUNT(*) AS n FROM tickets WHERE block_id = ${blocks[0]} AND void = 0`);
  assert.equal(n, 0, 'the unsold tickets were taken back');
});

test('turning Sell online off and on keeps the open tab and the spot (the Buy box comes and goes, so the page reloads)', async () => {
  await page.locator('[data-tab="all"]').click();
  const y = await page.evaluate(() => window.scrollY);
  assert.ok(y > 300, `scrolled down the page first (${y})`);
  for (const want of ['false', 'true']) {
    await page.evaluate(() => (document.querySelector('[data-tix]').dataset.stale = '1'));
    // Clicked from the page itself: Playwright's own click would scroll to the toggle first.
    await page.evaluate(() => document.querySelector('[data-tix] .tx-toggle[data-set="tix_online"]').click());
    await page.waitForFunction(() => document.querySelector('[data-tix]') && !document.querySelector('[data-tix]').dataset.stale);
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(600);
    assert.equal(await page.locator('[data-tix] .tx-toggle[data-set="tix_online"]').getAttribute('aria-checked'), want);
    assert.equal(await page.locator('[data-tab="all"]').getAttribute('aria-selected'), 'true', 'still on All tickets');
    assert.equal(await page.locator('[data-panel="all"]').isVisible(), true);
    assert.ok(Math.abs((await page.evaluate(() => window.scrollY)) - y) < 5, `still at the same spot (${y} → ${await page.evaluate(() => `${window.scrollY} of max ${document.documentElement.scrollHeight - innerHeight}`)})`);
  }
});

test('other edits reload back at the same spot (never a bare location.reload)', () => {
  for (const file of ['edit.ts', 'manage.ts', 'tickets-admin.ts']) {
    assert.doesNotMatch(readFileSync(join(ROOT, 'src/edit', file), 'utf8'), /location\.reload\(\)/, file);
  }
  const api = readFileSync(join(ROOT, 'src/edit/api.ts'), 'utf8');
  assert.match(api, /export function reloadInPlace\(\)/);
});

test('reloadInPlace comes back to the same spot after the reload', async () => {
  await page.evaluate(() => window.scrollTo(0, 600));
  await Promise.all([page.waitForEvent('load'), page.evaluate(() => import('/src/edit/api.ts').then((m) => m.reloadInPlace()))]);
  await page.waitForTimeout(600);
  assert.equal(await page.evaluate(() => window.__sameLoad), undefined, 'this one did reload');
  assert.ok(Math.abs((await page.evaluate(() => window.scrollY)) - 600) < 5, `back at the same spot (${await page.evaluate(() => window.scrollY)})`);
});
