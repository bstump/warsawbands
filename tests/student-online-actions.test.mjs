// Ticket blocks list (Bobbie, Dec 17, 2026; mockup row "Proposal — Actions menu per block, and a student’s online sales
// under their blocks"):
// - each block has ONE Actions button; its menu has Print tickets, Sales, Reassign, Take back unsold tickets and Void;
// - the online orders credited to a student show in an Online line under their blocks ("2 orders · 3 tickets · $30",
//   buyers underneath); a student who only sold online gets a group too; voided (refunded) tickets don't count;
// - on phones each student is a card and nothing scrolls sideways;
// - the door list is one table of every ticket by number, ONLINE badge on online orders, Sold by "Z. One".
// Checked against the database. Local test server + test D1; makes and removes its own data.
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BASE, ROOT, sql, q, startServer, stopServer, makeFixture, cleanup, edit, webhook, launchBrowser, checkTicketData } from './helpers/local.mjs';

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
  // The student's whole Sales (mockup "J Stump’s sales"): every block of theirs, then their online orders, read only.
  assert.equal(await dlg.locator('.tx-dlg-head .tx-display').textContent(), `${one.name}’s sales`);
  assert.match(await dlg.locator('.tx-sub').innerText(), new RegExp(`Seller code ${one.code.slice(0, 3)} ${one.code.slice(3)} · 2 blocks \\+ online · 3 of 9 sold`));
  assert.deepEqual(await dlg.locator('[data-sales-block]').evaluateAll((els) => els.map((e) => Number(e.dataset.salesBlock))), blocks);
  assert.deepEqual(await dlg.locator('[data-sales-block] tbody tr').count(), 6);
  const onl = await dlg.locator('[data-sales-online] tbody tr').evaluateAll((els) => els.map((e) => [...e.cells].map((c) => c.textContent.trim()).join(' ')));
  const [ol] = sql(`SELECT o.name, GROUP_CONCAT(t.no) AS nos FROM ticket_orders o JOIN tickets t ON t.order_id = o.id WHERE o.event_id = ${f.event.id} AND o.seller_id = ${one.id} GROUP BY o.id ORDER BY o.id`);
  assert.equal(onl.length, 2);
  assert.match(onl[0], new RegExp(`^Pat Payer .*#${String(ol[0].nos.split(',')[0]).padStart(4, '0')}.* 2 Adult Card \\$20$`));
  assert.match(onl[1], /^Lee Ortiz .* 1 Child Card \$5$/);
  assert.equal(await dlg.locator('[data-sales-online] input').count(), 0, 'online orders are read only');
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

test('the door list: one table of every ticket by number; ONLINE badge on online orders; Sold by is "Z. One"', async () => {
  // Bobbie, Dec 17, 2026 (mockup "Door list · Sold by “J. Stump”"): Ticket # first (ONLINE badge right-aligned in it),
  // then In, Buyer, Phone / email, Qty, Kind, Sold by. One row per run of consecutive numbers of the same record; block
  // tickets with no buyer on file have an empty Buyer. Checked against the tickets in the database.
  const html = await (await fetch(`${BASE}/events/${f.event.slug}/tickets/door-list`, { headers: { Cookie: f.cookie } })).text();
  assert.equal((html.match(/<table/g) ?? []).length, 1, 'one table');
  assert.doesNotMatch(html, /data-online-by-no|no buyer on file|<h2/i, 'no separate sections or note box');
  const tbl = html.slice(html.indexOf('data-door-list'));
  const head = [...tbl.slice(0, tbl.indexOf('</thead>')).matchAll(/<th[^>]*>([^<]*)<\/th>/g)].map((m) => m[1]);
  assert.deepEqual(head, ['Ticket #', 'In', 'Buyer', 'Phone / email', 'Qty', 'Kind', 'Sold by']);
  const rows = [...tbl.slice(tbl.indexOf('<tbody'), tbl.indexOf('</tbody>')).matchAll(/<tr([^>]*)>([\s\S]*?)<\/tr>/g)].map((m) => {
    const c = [...m[2].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((x) => x[1]);
    return { online: /data-online/.test(m[1]), tag: /class="tag"/.test(c[0]), nos: text(c[0].replace(/<span class="tag"[\s\S]*?<\/span>/, '')).trim(), buyer: text(c[2]).trim(), qty: Number(text(c[4])), sold: text(c[6]).trim() };
  });
  const expand = (r) => r.split(', ').flatMap((p) => { const [x, y] = p.split('–').map(Number); return y ? Array.from({ length: y - x + 1 }, (_, i) => x + i) : [x]; });
  const [tix] = sql(`SELECT t.no, t.order_id, t.buyer_name, t.sold_at FROM tickets t WHERE t.event_id = ${f.event.id} AND t.void = 0 ORDER BY t.no`);
  const listed = rows.flatMap((r) => expand(r.nos));
  assert.deepEqual(listed, tix.map((t) => t.no), 'every good ticket once, in ticket-number order');
  rows.forEach((r) => assert.equal(r.qty, expand(r.nos).length, `Qty matches the numbers (${r.nos})`));
  const byNo = new Map(tix.map((t) => [t.no, t]));
  for (const r of rows) {
    const ts = expand(r.nos).map((n) => byNo.get(n));
    const online = ts.every((t) => t.order_id);
    assert.equal(r.online && r.tag, online, `ONLINE badge exactly on online tickets (${r.nos})`);
    assert.ok(ts.every((t) => !!t.order_id === online), 'a row never mixes online and paper');
    if (!online && !ts[0].buyer_name) assert.equal(r.buyer, '', 'no buyer on file: Buyer is empty');
  }
  const soldBy = Object.fromEntries(rows.filter((r) => r.buyer).map((r) => [r.buyer, r.sold]));
  assert.deepEqual(soldBy, { 'Buyer, Paper': 'Z. One', 'Payer, Pat': 'Z. One', 'Ortiz, Lee': 'Z. One', 'Kim, Dana': 'Z. Two', 'Seller, No': '' });
  assert.ok(rows.some((r) => !r.buyer && r.sold === 'Z. One'), 'unsold block tickets show their student');
  assert.doesNotMatch(html, /Z\. O\.|One O\.|Block [A-Z]+ ·/, 'no first name + last initial, no block letters');
});

// Crediting an online order to a student after the sale (Bobbie, Dec 17, 2026): set, change or remove who it counts
// for. The order and all its tickets change together; refusals change nothing.
const credit = (order, student, event = f.event.id) => edit(f, { action: 'tix-order-credit', event, order, student });
const sellersOf = (orderId) => {
  const [[o], tix] = sql(`SELECT seller_id FROM ticket_orders WHERE id = ${orderId}; SELECT DISTINCT seller_id FROM tickets WHERE order_id = ${orderId}`);
  return [o.seller_id, tix.map((t) => t.seller_id)];
};
const everything = () => sql(`SELECT id, seller_id FROM ticket_orders WHERE event_id = ${f.event.id} ORDER BY id; SELECT id, seller_id FROM tickets WHERE event_id = ${f.event.id} ORDER BY id`);

test('an online order with no student can be credited later; changed; removed; only that order changes', async () => {
  const [[o]] = sql(`SELECT id FROM ticket_orders WHERE event_id = ${f.event.id} AND name = 'No Seller'`);
  assert.deepEqual(sellersOf(o.id), [null, [null]]);
  const [orders0, tickets0] = everything();
  assert.equal((await credit(o.id, two.id)).status, 200);
  assert.deepEqual(sellersOf(o.id), [two.id, [two.id]]);
  const [orders1, tickets1] = everything();
  const ids = new Set(sql(`SELECT id FROM tickets WHERE order_id = ${o.id}`)[0].map((t) => t.id));
  assert.deepEqual(orders1.filter((r) => r.id !== o.id), orders0.filter((r) => r.id !== o.id), 'no other order changed');
  assert.deepEqual(tickets1.filter((t) => !ids.has(t.id)), tickets0.filter((t) => !ids.has(t.id)), 'no other ticket changed');
  // It now shows in Two's Online line, and on the door list under Two.
  assert.match(text(groupsOf(await panel())[`s${two.id}`]), /2 orders · 4 tickets · \$30/);
  assert.match(await (await fetch(`${BASE}/events/${f.event.slug}/tickets/door-list`, { headers: { Cookie: f.cookie } })).text(), /Seller, No<\/td>[\s\S]*?Z\. Two/);
  // Change it, then remove it.
  assert.equal((await credit(o.id, one.id)).status, 200);
  assert.deepEqual(sellersOf(o.id), [one.id, [one.id]]);
  assert.equal((await credit(o.id, null)).status, 200);
  assert.deepEqual(sellersOf(o.id), [null, [null]]);
  assert.deepEqual(everything(), [orders0, tickets0], 'back where it started');
});

test('crediting is refused, and nothing changes, for a hidden or unknown student, another event, or a visitor', async () => {
  const [[o]] = sql(`SELECT id FROM ticket_orders WHERE event_id = ${f.event.id} AND name = 'No Seller'`);
  sql(`INSERT INTO students (name, code, active) VALUES (${q(f.tag + ' Hidden Kid')}, '999001', 0)`);
  const [[hidden]] = sql(`SELECT id FROM students WHERE name = ${q(f.tag + ' Hidden Kid')}`);
  const s0 = everything();
  for (const [r, msg] of [
    [await credit(o.id, hidden.id), /isn’t on the students list/],
    [await credit(o.id, 99999999), /isn’t on the students list/],
    [await credit(o.id, 'abc'), /Pick a student/],
    [await credit(o.id, two.id, f.event.id + 100000), /gone/],
    [await credit(99999999, two.id), /gone/],
  ]) { assert.equal(r.status, 400, JSON.stringify(r.body)); assert.match(r.body.error, msg); }
  const anon = await fetch(BASE + '/api/edit', { method: 'POST', headers: { 'content-type': 'application/json', Origin: BASE }, body: JSON.stringify({ action: 'tix-order-credit', event: f.event.id, order: o.id, student: two.id }) });
  assert.ok(anon.status >= 400);
  assert.deepEqual(everything(), s0, 'nothing changed');
});

test('in the browser: Credit a student on an online order, and the GiveButter note lines up with the Actions buttons', async () => {
  const [[o]] = sql(`SELECT id FROM ticket_orders WHERE event_id = ${f.event.id} AND name = 'No Seller'`);
  const ctx = await browser.newContext({ viewport: { width: 1300, height: 900 }, extraHTTPHeaders: { Cookie: f.cookie, 'cf-connecting-ip': `${f.tag}-cr` } });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/events/${f.event.slug}`);
  // Alignment: every Actions button is one line, and "Paid on GiveButter" is centred under them.
  const centres = await page.$$eval('.tx-blocks td.acts > *', (els) => els.map((e) => { const r = e.getBoundingClientRect(); return { c: Math.round(r.left + r.width / 2), h: Math.round(r.height), btn: e.matches('[data-menu]') }; }));
  assert.ok(centres.filter((x) => x.btn).every((x) => x.h < 45), 'Actions buttons are one line');
  assert.ok(centres.length > 2 && centres.every((x) => Math.abs(x.c - centres[0].c) <= 2), `all centred alike: ${JSON.stringify(centres)}`);

  await page.click('[data-tab=orders]');
  await page.click(`[data-panel=orders] [data-credit="${o.id}"]`);
  const dlg = page.locator('dialog.tx-dlg');
  await dlg.waitFor();
  assert.equal(await dlg.locator('[data-go]').isDisabled(), true, 'nothing picked yet');
  await dlg.locator('[data-students] input').fill('Student Two');
  await dlg.locator(`.tx-suggest [data-id="${two.id}"]`).click();
  await dlg.locator('[data-go]').click();
  await page.waitForFunction(() => !document.querySelector('dialog.tx-dlg'));
  assert.deepEqual(sellersOf(o.id), [two.id, [two.id]]);
  await page.waitForFunction((id) => document.querySelector(`[data-panel=orders] [data-credit="${id}"]`)?.textContent === 'Change', o.id);
  assert.equal(await page.locator('[data-tab=orders]').getAttribute('aria-selected'), 'true', 'still on the Online orders tab');
  await ctx.close();
});

// A student's Sales on the server: what it returns matches the rows; saving several blocks is one batch (all or nothing).
test('tix-student-sales returns every block of the student and their online orders, as in the database', async () => {
  const r = await edit(f, { action: 'tix-student-sales', block: blocks[1] });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.student, { id: one.id, name: one.name, code: one.code });
  assert.deepEqual(r.body.blocks.map((b) => b.id), blocks);
  for (const b of r.body.blocks) {
    const [rows] = sql(`SELECT id, no, buyer_name FROM tickets WHERE block_id = ${b.id} ORDER BY no`);
    assert.deepEqual(b.tickets.map((t) => [t.id, t.no, t.buyer_name]), rows.map((t) => [t.id, t.no, t.buyer_name]));
  }
  const [orders] = sql(`SELECT o.id, o.name, COUNT(t.id) AS n, SUM(t.price) AS amt FROM ticket_orders o JOIN tickets t ON t.order_id = o.id AND t.void = 0
    WHERE o.event_id = ${f.event.id} AND t.seller_id = ${one.id} GROUP BY o.id ORDER BY o.paid_at, o.id`);
  assert.deepEqual(r.body.online.map((o) => [o.order, o.name, o.qty, o.amount]), orders.map((o) => [o.id, o.name, o.n, o.amt]));
  assert.equal((await edit(f, { action: 'tix-student-sales', block: 99999999 })).status, 404);
});

test('tix-sales-save saves rows of several blocks together; a bad block refuses the lot and nothing changes', async () => {
  const [[a]] = sql(`SELECT id FROM tickets WHERE block_id = ${blocks[0]} AND sold_at IS NULL ORDER BY no LIMIT 1`);
  const [[b]] = sql(`SELECT id FROM tickets WHERE block_id = ${blocks[1]} AND sold_at IS NULL ORDER BY no LIMIT 1`);
  const row = (id, name) => ({ id, sold: true, name, contact: '574-555-0199', paid_by: 'check', type_id: adult.id });
  const snap = () => sql(`SELECT id, buyer_name, buyer_contact, paid_by, sold_at IS NOT NULL AS sold FROM tickets WHERE event_id = ${f.event.id} ORDER BY id`)[0];
  const s0 = snap();
  const bad = await edit(f, { action: 'tix-sales-save', blocks: [{ block: blocks[0], rows: [row(a.id, 'Should Not')] }, { block: 99999999, rows: [] }] });
  assert.equal(bad.status, 400); assert.match(bad.body.error, /gone/);
  assert.deepEqual(snap(), s0, 'nothing changed');
  // A ticket id sent under the wrong block isn't touched.
  assert.equal((await edit(f, { action: 'tix-sales-save', blocks: [{ block: blocks[0], rows: [row(b.id, 'Wrong Block')] }] })).status, 200);
  assert.deepEqual(snap(), s0, 'a ticket of another block is left alone');
  assert.equal((await edit(f, { action: 'tix-sales-save', blocks: [{ block: blocks[0], rows: [row(a.id, 'Block One Buyer')] }, { block: blocks[1], rows: [row(b.id, 'Block Two Buyer')] }] })).status, 200);
  const s1 = snap();
  const changed = s1.filter((t, i) => JSON.stringify(t) !== JSON.stringify(s0[i]));
  assert.deepEqual(changed.map((t) => [t.id, t.buyer_name, t.buyer_contact, t.paid_by, t.sold]), [[a.id, 'Block One Buyer', '574-555-0199', 'check', 1], [b.id, 'Block Two Buyer', '574-555-0199', 'check', 1]].sort((x, y) => x[0] - y[0]));
});

// Nothing destructive without confirming (Bobbie, Dec 17, 2026): Cancel on the confirm changes nothing; OK goes ahead.
test('in the browser: Reassign, unselling a ticket and removing a credit ask first; Cancel changes nothing', async () => {
  const ctx = await browser.newContext({ viewport: { width: 1300, height: 900 }, extraHTTPHeaders: { Cookie: f.cookie, 'cf-connecting-ip': `${f.tag}-cf` } });
  const page = await ctx.newPage();
  const answer = (ok) => new Promise((done) => page.once('dialog', async (d) => { const m = d.message(); ok ? await d.accept() : await d.dismiss(); done(m); }));
  await page.goto(`${BASE}/events/${f.event.slug}`);
  const all = () => sql(`SELECT id, student_id FROM ticket_blocks WHERE event_id = ${f.event.id} ORDER BY id; SELECT id, buyer_name, sold_at IS NOT NULL AS sold, seller_id FROM tickets WHERE event_id = ${f.event.id} ORDER BY id; SELECT id, seller_id FROM ticket_orders WHERE event_id = ${f.event.id} ORDER BY id`);

  // Reassign: Cancel, then OK.
  const reassignTo = async (ok) => {
    await page.click(`[data-menu="${blocks[1]}"]`);
    await page.click('.tx-menu [data-m=reassign]');
    const dlg = page.locator('dialog.tx-dlg');
    await dlg.locator('[data-students] input').fill('Student Two');
    await dlg.locator(`.tx-suggest [data-id="${two.id}"]`).click();
    const asked = answer(ok);
    await dlg.locator('[data-go]').click();
    return asked;
  };
  let s0 = all();
  assert.match(await reassignTo(false), /^Move block [A-Z]+ to .*Student Two\?/);
  await page.locator('dialog.tx-dlg [data-close]').first().click();
  assert.deepEqual(all(), s0, 'Cancel: nothing changed');
  await reassignTo(true);
  await page.waitForFunction(() => !document.querySelector('dialog.tx-dlg'));
  assert.equal(sql(`SELECT student_id FROM ticket_blocks WHERE id = ${blocks[1]}`)[0][0].student_id, two.id);
  await edit(f, { action: 'tix-block-reassign', block: blocks[1], student: one.id }); // back for the other tests
  await page.reload();

  // Unticking a sold ticket in Sales: Cancel keeps the sale.
  const [[sold]] = sql(`SELECT id FROM tickets WHERE block_id = ${blocks[0]} AND buyer_name = 'Paper Buyer'`);
  await page.click(`[data-menu="${blocks[0]}"]`);
  await page.click('.tx-menu [data-m=sales]');
  const sales = page.locator('dialog.tx-dlg');
  const tr = sales.locator(`tr[data-id="${sold.id}"]`);
  await tr.locator('[data-name]').fill('');
  await tr.locator('[data-sold]').uncheck();
  s0 = all();
  let asked = answer(false);
  await sales.locator('[data-go]').click();
  assert.match(await asked, /^Mark 1 ticket unsold\? Its buyer is cleared\./);
  assert.deepEqual(all(), s0, 'Cancel: still sold');
  await sales.locator('[data-close]').first().click();

  // Removing an order's credit: Cancel keeps it.
  const [[o]] = sql(`SELECT id, seller_id FROM ticket_orders WHERE event_id = ${f.event.id} AND name = 'Pat Payer'`);
  await page.click('[data-tab=orders]');
  await page.click(`[data-panel=orders] [data-credit="${o.id}"]`);
  asked = answer(false);
  await page.locator('dialog.tx-dlg [data-clear]').click();
  assert.match(await asked, /^Remove the credit\? Pat Payer’s order won’t count for .*Student One any more\./);
  assert.deepEqual(all(), s0, 'Cancel: still credited');
  assert.equal(sql(`SELECT seller_id FROM ticket_orders WHERE id = ${o.id}`)[0][0].seller_id, one.id);
  await ctx.close();
});

test('every destructive editor action asks first (confirm before the request)', () => {
  const src = ['src/edit/tickets-admin.ts', 'src/edit/manage.ts', 'src/edit/edit.ts'].map((p) => readFileSync(join(ROOT, p), 'utf8')).join('\n');
  // For each action, the 1,200 characters of code before its request must contain a confirm(.
  for (const action of ['tix-block-reassign', 'tix-block-takeback', 'tix-block-void', 'tix-order-delete', 'tix-order-credit', 'tix-sales-save', 'tix-student-remove', 'tix-student-code', 'invite-cancel', 'user-remove', 'discard', 'media-delete']) {
    const at = src.indexOf(`'${action}'`);
    assert.ok(at > 0, `${action} is sent somewhere`);
    assert.match(src.slice(Math.max(0, at - 1200), at), /confirm\(/, `${action} asks first`);
  }
  assert.match(src, /if \(!confirm\(label\)\) return;\s*await api\('delete'/, 'Delete asks first');
});
