// Bobbie, Dec 17, 2026: a ticket type with sales can't be removed, and a block whose tickets are all sold or void
// can't be reassigned or taken back (its ⋯ menu greys those two out). Checked in the database (a refused request
// changes no row) and in a real browser. Local dev server + local D1; makes and removes its own data.
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { BASE, sql, q, hex32, startServer, stopServer, makeFixture, cleanup, edit, launchBrowser, checkTicketData } from './helpers/local.mjs';

let f, browser;
before(async () => {
  await startServer();
  f = makeFixture({ types: [['Adult', 1200], ['Child', 600], ['Senior', 800], ['Kids', 400]] });
});
after(async () => { await browser?.close(); cleanup(f); stopServer(); });
afterEach(() => checkTicketData(f.event.id));

const [ADULT, CHILD, SENIOR, KIDS] = [0, 1, 2, 3];
const rows = () => sql(`SELECT * FROM ticket_types WHERE event_id = ${f.event.id} ORDER BY id;
  SELECT * FROM tickets WHERE event_id = ${f.event.id} ORDER BY id;
  SELECT * FROM ticket_blocks WHERE event_id = ${f.event.id} ORDER BY id;
  SELECT * FROM ticket_orders WHERE event_id = ${f.event.id} ORDER BY id;`);
const types = () => sql(`SELECT id, name, active FROM ticket_types WHERE event_id = ${f.event.id} ORDER BY id`)[0];
/** The editor's list of types with only these kept. */
const keep = (...idx) => idx.map((i) => ({ id: f.types[i].id, name: f.types[i].name, note: '', price: f.types[i].price }));
const saveTypes = (list) => edit(f, { action: 'tix-types', event: f.event.id, types: list });
const block = async (student, mix) => {
  const r = await edit(f, { action: 'tix-blocks', event: f.event.id, students: [student.id], types: mix.map(([i, n]) => ({ id: f.types[i].id, n })) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.blocks[0];
};
const ticketsOf = (b) => sql(`SELECT id, type_id FROM tickets WHERE block_id = ${b} ORDER BY no`)[0];
const sell = (b, list) => edit(f, { action: 'tix-block-sales', block: b, rows: list.map((t) => ({ id: t.id, sold: true, name: 'Pat Buyer', contact: '', paid_by: 'cash' })) });
const addOrder = (status, i) => sql(`INSERT INTO ticket_orders (event_id, token, name, email, qty, amount, status, items) VALUES
  (${f.event.id}, ${q(hex32())}, 'Web Buyer', ${q(f.tag + '-' + status + '@example.com')}, 1, ${f.types[i].price}, ${q(status)}, ${q(JSON.stringify([{ t: f.types[i].id, q: 1, p: f.types[i].price }]))});`);

/* ---------- ticket types with sales ---------- */

test('a type with a sold paper ticket can’t be removed: refused with a message, and no row changes', async () => {
  const b = await block(f.students[0], [[ADULT, 2], [CHILD, 2]]);
  const child = ticketsOf(b).find((t) => t.type_id === f.types[CHILD].id);
  assert.equal((await sell(b, [child])).status, 200);
  const before = rows();
  const r = await saveTypes(keep(ADULT, SENIOR, KIDS)); // Child left out
  assert.ok(r.status >= 400, `refused (${r.status})`);
  assert.equal(r.body.error, 'Child has sales, so it can’t be removed.');
  assert.deepEqual(rows(), before, 'types, tickets, blocks and orders unchanged');
  // Nor can it go along with other changes in the same save: the whole save is refused (Adult isn't renamed).
  const r2 = await saveTypes([{ ...keep(ADULT)[0], name: 'Grown-up' }, ...keep(SENIOR, KIDS)]);
  assert.ok(r2.status >= 400);
  assert.deepEqual(rows(), before);
});

test('a sold ticket voided later still counts as a sale: the type stays', async () => {
  const [[t]] = sql(`SELECT id FROM tickets WHERE event_id = ${f.event.id} AND type_id = ${f.types[CHILD].id} AND sold_at IS NOT NULL`);
  sql(`UPDATE tickets SET void = 1 WHERE id = ${t.id}`);
  const before = rows();
  const r = await saveTypes(keep(ADULT, SENIOR, KIDS));
  assert.equal(r.body?.error, 'Child has sales, so it can’t be removed.');
  assert.deepEqual(rows(), before);
  sql(`UPDATE tickets SET void = 0 WHERE id = ${t.id}`);
});

test('a type in a paid or refunded online order can’t be removed; one only in an unpaid order can (kept hidden)', async () => {
  addOrder('refunded', SENIOR); // a paid order that was refunded: still a sale on the books
  addOrder('pending', KIDS);
  let before = rows();
  let r = await saveTypes(keep(ADULT, CHILD, KIDS)); // Senior left out
  assert.equal(r.body?.error, 'Senior has sales, so it can’t be removed.');
  assert.deepEqual(rows(), before);
  // Kids is only in an unpaid order: removing it is allowed; it's kept (hidden) for that order, which is untouched.
  r = await saveTypes(keep(ADULT, CHILD, SENIOR));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const after = rows();
  assert.deepEqual(types().map((t) => [t.name, t.active]), [['Adult', 1], ['Child', 1], ['Senior', 1], ['Kids', 0]]);
  assert.deepEqual(after.slice(1), before.slice(1), 'tickets, blocks and orders unchanged');
  // Put Kids back for the rest of the file.
  assert.equal((await saveTypes(keep(ADULT, CHILD, SENIOR, KIDS))).status, 200);
  assert.deepEqual(types().map((t) => t.active), [1, 1, 1, 1]);
});

test('a type on printed but unsold tickets can still be removed (kept hidden); an unused one is deleted', async () => {
  // Adult is on the block's two unsold tickets only; Senior has a sale (refunded order), so keep it; Kids only a pending order.
  const r = await saveTypes([...keep(CHILD, SENIOR), { name: 'Unused', note: '', price: 100 }]);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const unused = r.body.types.find((t) => t.name === 'Unused');
  const before = rows();
  const r2 = await saveTypes(keep(CHILD, SENIOR));
  assert.equal(r2.status, 200, JSON.stringify(r2.body));
  const after = rows();
  assert.deepEqual(types().map((t) => [t.name, t.active]), [['Adult', 0], ['Child', 1], ['Senior', 1], ['Kids', 0]], 'Unused deleted; Adult and Kids hidden');
  assert.ok(!after[0].some((t) => t.id === unused.id));
  assert.deepEqual(after.slice(1), before.slice(1), 'no ticket, block or order changed');
  assert.equal((await saveTypes(keep(ADULT, CHILD, SENIOR, KIDS))).status, 200);
});

/* ---------- blocks with every ticket sold or void ---------- */

test('a block with every ticket sold or void can’t be reassigned or taken back; no row changes', async () => {
  const [one, two] = f.students;
  const b = await block(one, [[ADULT, 2], [KIDS, 1]]);
  const [a1, a2, k1] = ticketsOf(b);
  assert.equal((await sell(b, [a1, a2])).status, 200);
  sql(`UPDATE tickets SET void = 1 WHERE id = ${k1.id}`); // 2 sold + 1 void: nothing open
  const before = rows();
  const re = await edit(f, { action: 'tix-block-reassign', block: b, student: two.id });
  assert.ok(re.status >= 400, `reassign refused (${re.status})`);
  assert.match(re.body.error, /^Every ticket in block \S+ is sold or void, so it can’t be reassigned\.$/);
  const tb = await edit(f, { action: 'tix-block-takeback', block: b });
  assert.ok(tb.status >= 400, `take back refused (${tb.status})`);
  assert.match(tb.body.error, /so it can’t be taken back\.$/);
  assert.deepEqual(rows(), before, 'the block still belongs to the first student; no ticket changed');

  // A block that's been voided whole is the same.
  const v = await block(one, [[ADULT, 1]]);
  assert.equal((await edit(f, { action: 'tix-block-void', block: v })).status, 200);
  const before2 = rows();
  assert.ok((await edit(f, { action: 'tix-block-reassign', block: v, student: two.id })).status >= 400);
  assert.ok((await edit(f, { action: 'tix-block-takeback', block: v })).status >= 400);
  assert.deepEqual(rows(), before2);

  // A block that doesn't exist: refused, nothing changes.
  const gone = await edit(f, { action: 'tix-block-takeback', block: 999999999 });
  assert.ok(gone.status >= 400);
  assert.deepEqual(rows(), before2);
});

test('one unsold ticket left: reassign and take back still work', async () => {
  const [one, two] = f.students;
  const b = await block(one, [[ADULT, 2]]);
  const [a1, a2] = ticketsOf(b);
  assert.equal((await sell(b, [a1])).status, 200);
  const r = await edit(f, { action: 'tix-block-reassign', block: b, student: two.id });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const [[row], tix] = sql(`SELECT student_id FROM ticket_blocks WHERE id = ${b}; SELECT id, seller_id, void, sold_at IS NOT NULL AS sold FROM tickets WHERE block_id = ${b} ORDER BY no;`);
  assert.equal(row.student_id, two.id);
  assert.deepEqual(tix.map((t) => [t.id, t.seller_id, t.void, t.sold]), [[a1.id, two.id, 0, 1], [a2.id, two.id, 0, 0]]);
  const t = await edit(f, { action: 'tix-block-takeback', block: b });
  assert.equal(t.status, 200);
  assert.equal(t.body.n, 1);
  assert.deepEqual(sql(`SELECT void FROM tickets WHERE block_id = ${b} ORDER BY no`)[0].map((x) => x.void), [0, 1]);
  // Now it's all sold or void: a second take back is refused.
  assert.ok((await edit(f, { action: 'tix-block-takeback', block: b })).status >= 400);
});

/* ---------- what the editor sees ---------- */

test('in the browser: types with sales have a disabled remove button; finished blocks grey out Reassign and Take back', async () => {
  browser = await launchBrowser();
  const ctx = await browser.newContext();
  await ctx.addCookies([{ name: 'wb_session', value: f.token, url: BASE }]);
  const page = await ctx.newPage();
  await page.goto(`${BASE}/events/${f.event.slug}`, { waitUntil: 'networkidle' });

  // Child, Adult (sold paper tickets) and Senior (refunded order) can't be removed; Kids (unpaid order only) can.
  // Checked against the rows too: disabled exactly for the types with a sold ticket or a paid/refunded order.
  const [withSales] = sql(`SELECT DISTINCT type_id AS id FROM tickets WHERE event_id = ${f.event.id} AND sold_at IS NOT NULL
    UNION SELECT json_extract(j.value, '$.t') FROM ticket_orders o, json_each(o.items) j WHERE o.event_id = ${f.event.id} AND o.status IN ('paid', 'refunded')`);
  const sold = new Set(withSales.map((r) => Number(r.id)));
  assert.deepEqual(f.types.map((t) => sold.has(t.id)), [true, true, true, false]);
  const removable = await page.$$eval('.tx-type-row[data-type]', (els) => els.map((r) => [r.querySelector('[data-f=name]')?.value, r.querySelector('[data-remove]')?.disabled]).filter(([n]) => n));
  assert.deepEqual(removable, [['Adult', true], ['Child', true], ['Senior', true], ['Kids', false]]);

  // The page's open counts match the rows (unsold, not void, per block).
  const [open] = sql(`SELECT b.id, (SELECT COUNT(*) FROM tickets t WHERE t.block_id = b.id AND t.void = 0 AND t.sold_at IS NULL) AS n FROM ticket_blocks b WHERE b.event_id = ${f.event.id} ORDER BY b.id`);
  const shown = await page.$$eval('[data-menu]', (els) => els.map((b) => [Number(b.dataset.menu), Number(b.dataset.open)]));
  assert.deepEqual(shown.sort((x, y) => x[0] - y[0]), open.map((r) => [r.id, r.n]));

  const menuFor = async (id) => {
    await page.evaluate((id) => document.querySelector(`[data-menu="${id}"]`).click(), id);
    const items = await page.$$eval('.tx-menu [data-m]', (els) => els.map((b) => [b.dataset.m, b.disabled]));
    await page.evaluate(() => document.querySelector('.tx-menu')?.remove());
    return items;
  };
  const done = open.find((r) => r.n === 0), live = open.find((r) => r.n > 0);
  assert.ok(done && live, 'the earlier tests left a finished block and an open one');
  // One Actions menu per block: Print tickets and Sales first (Bobbie, Dec 17, 2026).
  assert.deepEqual(await menuFor(done.id), [['print', true], ['sales', false], ['reassign', true], ['takeback', true], ['void', false]]);
  assert.deepEqual(await menuFor(live.id), [['print', false], ['sales', false], ['reassign', false], ['takeback', false], ['void', false]]);

  // Clicking a greyed-out item does nothing: no dialog, no request, no row changes.
  const before = rows();
  let asked = 0; page.on('dialog', (d) => { asked++; d.dismiss(); });
  await page.evaluate((id) => document.querySelector(`[data-menu="${id}"]`).click(), done.id);
  await page.evaluate(() => document.querySelector('.tx-menu [data-m=takeback]').click());
  await page.waitForTimeout(500);
  assert.equal(asked, 0, 'no confirm asked');
  assert.equal(await page.$('dialog[open]'), null, 'no dialog opened');
  assert.deepEqual(rows(), before);
  await ctx.close();
});
