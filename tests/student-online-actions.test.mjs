// Ticket blocks list (Bobbie, Dec 17, 2026; mockup row "Proposal — Actions menu per block, and a student’s online sales
// under their blocks"):
// - each block has ONE Actions button; its menu has Print tickets, Sales, Reassign, Take back unsold tickets and Void;
// - the online orders credited to a student show in an Online line under their blocks ("2 orders · 3 tickets · $30",
//   buyers underneath); a student who only sold online gets a group too; voided (refunded) tickets don't count;
// - on phones each student is a card and nothing scrolls sideways;
// - the door list's Sold by is first initial + last name ("Z. One"), with an Online tag for online orders a student sold.
// Checked against the database. Local test server + test D1; makes and removes its own data.
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { BASE, sql, q, startServer, stopServer, makeFixture, cleanup, edit, webhook, launchBrowser, checkTicketData } from './helpers/local.mjs';

let f, adult, child, one, two, browser, blocks;
before(async () => {
  await startServer();
  browser = await launchBrowser();
  f = makeFixture({ types: [['Adult', 1000], ['Child', 500]], published: true });
  [adult, child] = f.types; [one, two] = f.students;
  // Student One: two blocks (3 Adult each). Student Two: no blocks.
  const r = await edit(f, { action: 'tix-blocks', event: f.event.id, students: [one.id], types: [{ id: adult.id, n: 3 }] });
  const r2 = await edit(f, { action: 'tix-blocks', event: f.event.id, students: [one.id], types: [{ id: adult.id, n: 3 }] });
  blocks = [...r.body.blocks, ...r2.body.blocks];
  // Online: two orders credited to One, one to Two, one with no student, one to Two that's refunded later.
  await buy('Pat Payer', [[adult, 2]], one.code);
  await buy('Lee Ortiz', [[child, 1]], one.code);
  await buy('Dana Kim', [[adult, 1], [child, 2]], two.code);
  await buy('No Seller', [[adult, 1]], '');
  const gone = await buy('Refunded Ray', [[adult, 1]], two.code);
  await webhook({ event: 'refund.created', data: { id: `${f.tag}-rf`, transaction_id: `${f.tag}-tx-${gone.id}`, amount: 10 } });
});
after(async () => { await browser?.close(); cleanup(f); stopServer(); });
afterEach(() => checkTicketData(f.event.id));

let n = 0;
async function buy(name, mix, seller) {
  const email = `${f.tag}-${++n}@example.com`;
  const body = new URLSearchParams({ name, email, phone: '', seller, donation: '' });
  for (const [t, k] of mix) body.set(`q${t.id}`, String(k));
  const r = await fetch(`${BASE}/events/${f.event.slug}/checkout`, { method: 'POST', redirect: 'manual', body,
    headers: { Origin: BASE, 'cf-connecting-ip': `${f.tag}-so-${n}`, 'content-type': 'application/x-www-form-urlencoded' } });
  assert.equal(r.status, 303);
  const [[o]] = sql(`SELECT * FROM ticket_orders WHERE event_id = ${f.event.id} AND email = ${q(email)}`);
  assert.equal((await webhook({ event: 'transaction.succeeded', data: { id: `${f.tag}-tx-${o.id}`, campaign_code: f.event.gb_code, email, amount: o.amount / 100, utm_parameters: { utm_content: o.token } } })).text, 'ok');
  return o;
}
const panel = async () => {
  const html = await (await fetch(`${BASE}/events/${f.event.slug}`, { headers: { Cookie: f.cookie } })).text();
  const at = html.indexOf('data-panel="blocks"');
  return html.slice(at, html.indexOf('</table>', at)); // the Ticket blocks table only
};
const groupsOf = (p) => Object.fromEntries([...p.matchAll(/<tbody[^>]*data-student-group="([^"]+)"[^>]*>([\s\S]*?)<\/tbody>/g)].map((m) => [m[1], m[2]]));
const text = (h) => h.replace(/<[^>]+>/g, ' ').replace(/&#39;|&amp;/g, (c) => (c === '&amp;' ? '&' : "'")).replace(/\s+/g, ' ');

test('the database has what the page will show: credited online tickets per student', () => {
  const [rows] = sql(`SELECT seller_id, COUNT(*) AS n, SUM(price) AS amt, COUNT(DISTINCT order_id) AS orders FROM tickets
    WHERE event_id = ${f.event.id} AND order_id IS NOT NULL AND void = 0 GROUP BY seller_id ORDER BY seller_id`);
  assert.deepEqual(rows.map((r) => [r.seller_id, r.n, r.amt, r.orders]), [[null, 1, 1000, 1], [one.id, 3, 2500, 2], [two.id, 3, 2000, 1]]);
  const [[{ v }]] = sql(`SELECT COUNT(*) AS v FROM tickets t JOIN ticket_orders o ON o.id = t.order_id WHERE o.event_id = ${f.event.id} AND o.name = 'Refunded Ray' AND t.void = 1`);
  assert.equal(v, 1, 'the refunded order’s ticket is void');
});

test('an Online line under each student’s blocks; online-only students get a group; others and refunds left out', async () => {
  const p = await panel();
  const g = groupsOf(p);
  assert.deepEqual(Object.keys(g), [`s${one.id}`, `s${two.id}`], 'One (with blocks) first, then Two (online only)');
  // One: both blocks, then the Online line.
  const rowsIn = (h) => [...h.matchAll(/<tr class="(tx-block-row|tx-online-row)"/g)].map((m) => m[1]);
  assert.deepEqual(rowsIn(g[`s${one.id}`]), ['tx-block-row', 'tx-block-row', 'tx-online-row']);
  const t1 = text(g[`s${one.id}`]);
  assert.match(t1, /2 blocks · 0 of 6 sold · 3 online/);
  assert.match(t1, /2 orders · 3 tickets · \$25/);
  assert.match(t1, /Pat Payer · 2 Adult/);
  assert.match(t1, /Lee Ortiz · 1 Child/);
  // Two: only the Online line (the refunded order isn't counted).
  assert.deepEqual(rowsIn(g[`s${two.id}`]), ['tx-online-row']);
  const t2 = text(g[`s${two.id}`]);
  assert.match(t2, /1 order · 3 tickets · \$20/);
  assert.match(t2, /Dana Kim · 1 Adult · 2 Child/);
  assert.doesNotMatch(p, /Refunded Ray|No Seller/);
  assert.match(g[`s${two.id}`], new RegExp(`Seller code ${two.code.slice(0, 3)} ${two.code.slice(3)}`));
  // One Actions button per block, nothing else: no separate Print / Sales buttons, no ⋯.
  assert.equal([...p.matchAll(/data-menu="(\d+)"/g)].length, blocks.length);
  assert.doesNotMatch(p, /data-sales=|class="tx-more"/);
  for (const id of blocks) assert.match(p, new RegExp(`data-menu="${id}"[^>]*data-print="/events/${f.event.slug}/tickets/print\\?block=${id}" data-print-off[ >][^>]*>Actions`));
  // Searching a buyer's name finds the student.
  assert.match(p, new RegExp(`data-student-group="s${one.id}" data-q="[^"]*pat payer`));
});

test('in the browser: the Actions menu prints and opens Sales; saving a sale updates the block', async () => {
  const ctx = await browser.newContext({ extraHTTPHeaders: { Cookie: f.cookie, 'cf-connecting-ip': `${f.tag}-act` } });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/events/${f.event.slug}`);
  await page.click(`[data-menu="${blocks[0]}"]`);
  assert.deepEqual(await page.$$eval('.tx-menu [data-m]', (els) => els.map((b) => b.textContent.trim())),
    ['Print tickets', 'Sales', 'Reassign to another student', 'Take back unsold tickets', `Void block ${sql(`SELECT letter FROM ticket_blocks WHERE id = ${blocks[0]}`)[0][0].letter}`]);
  const [popup] = await Promise.all([ctx.waitForEvent('page'), page.click('.tx-menu [data-m=print]')]);
  assert.match(popup.url(), new RegExp(`/tickets/print\\?block=${blocks[0]}$`));
  await popup.close();
  assert.equal(await page.$('.tx-menu'), null, 'the menu closed');

  await page.click(`[data-menu="${blocks[0]}"]`);
  await page.click('.tx-menu [data-m=sales]');
  const dlg = page.locator('dialog.tx-dlg');
  await dlg.waitFor();
  const first = dlg.locator('tbody tr').first();
  await first.locator('[data-name]').fill('Paper Buyer');
  await dlg.locator('[data-go]').click();
  await page.waitForFunction(() => !document.querySelector('dialog.tx-dlg'));
  const [[t]] = sql(`SELECT buyer_name, sold_at IS NOT NULL AS sold FROM tickets WHERE block_id = ${blocks[0]} ORDER BY no LIMIT 1`);
  assert.deepEqual([t.buyer_name, t.sold], ['Paper Buyer', 1]);
  const [[{ others }]] = sql(`SELECT COUNT(*) AS others FROM tickets WHERE block_id IN (${blocks.join(',')}) AND sold_at IS NOT NULL`);
  assert.equal(others, 1, 'only that ticket was sold');
  await ctx.close();
});

test('on a phone each student is a card and nothing scrolls sideways', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, extraHTTPHeaders: { Cookie: f.cookie, 'cf-connecting-ip': `${f.tag}-ph` } });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/events/${f.event.slug}`);
  const wrap = page.locator('.tx-blocks-wrap');
  assert.ok(await wrap.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), 'the blocks list fits the screen');
  assert.equal(await page.locator('.tx-blocks thead').isVisible(), false);
  assert.equal(await page.locator(`[data-student-group="s${one.id}"] .tx-ph-head`).isVisible(), true, 'the card header shows the student');
  assert.equal(await page.locator(`[data-student-group="s${one.id}"] .tx-student-cell`).isVisible(), false);
  for (const id of blocks) {
    const box = await page.locator(`[data-menu="${id}"]`).boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= 390, 'each Actions button is on screen');
  }
  await ctx.close();
});

test('the door list: Sold by is first initial + last name, with an Online tag for a student’s online order', async () => {
  const html = await (await fetch(`${BASE}/events/${f.event.slug}/tickets/door-list`, { headers: { Cookie: f.cookie } })).text();
  const soldBy = Object.fromEntries([...html.matchAll(/<tr[^>]*>(?:(?!<\/tr>)[\s\S])*?<td style="font-weight:700"[^>]*>([^<]+)<\/td>(?:(?!<\/tr>)[\s\S])*?<td data-sold-by[^>]*>([\s\S]*?)<\/td>\s*<\/tr>/g)].map((m) => [m[1], text(m[2]).trim()]));
  assert.deepEqual(soldBy, {
    'Buyer, Paper': 'Z. One', 'Payer, Pat': 'Z. One Online', 'Ortiz, Lee': 'Z. One Online', 'Kim, Dana': 'Z. Two Online', 'Seller, No': 'Online',
  });
  assert.doesNotMatch(html, /Z\. O\.|One O\./, 'never the old first name + last initial');
  assert.match(html, /Block [A-Z]+ · Z\. One/, 'tickets with no buyer on file use the same name style');
});
