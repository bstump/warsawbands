// Ticket data, checked in the DATABASE (Bobbie, Dec 17, 2026: every feature that manages data is tested on the rows):
// the event's ticket settings, ticket types, reading / reassigning / taking back / voiding a block, resending an order,
// checkout (a pending order, no tickets until paid) and the door scanner (list and check-in).
// Each create goes in once with the right values, each update changes only the rows it should, a refused request
// changes nothing (rows compared before/after). Local dev server + local D1; makes and removes its own data.
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { BASE, sql, q, startServer, stopServer, makeFixture, cleanup, edit, webhook, checkTicketData } from './helpers/local.mjs';

let f, g; // f: the main test event; g: a second one, to check other events' rows are never touched
before(async () => {
  await startServer();
  f = makeFixture({ types: [['Adult', 1200], ['Child', 600]], limit: 200 });
  g = makeFixture({ types: [], limit: 200 });
});
after(() => {
  cleanup(f); cleanup(g);
  // Wrong seller-code guesses made here were sent from a made-up visitor address (the tag), so only ours go.
  if (f) sql(`DELETE FROM guard_fails WHERE ip IN (${q(f.tag)}, ${q(g.tag)});`);
  stopServer();
});
afterEach(() => { if (f) checkTicketData(f.event.id); if (g) checkTicketData(g.event.id); }); // no overlapping/duplicate tickets

const [ADULT, CHILD] = [0, 1];
const evRow = (id) => `SELECT * FROM events WHERE id = ${id};`;
const tixOf = (ids = [f.event.id, g.event.id]) => `SELECT * FROM tickets WHERE event_id IN (${ids.join(',')}) ORDER BY id;`;
const blocksOf = (ids = [f.event.id, g.event.id]) => `SELECT * FROM ticket_blocks WHERE event_id IN (${ids.join(',')}) ORDER BY id;`;
const typesOf = (id) => `SELECT * FROM ticket_types WHERE event_id = ${id} ORDER BY id;`;
const ordersOf = (id) => `SELECT * FROM ticket_orders WHERE event_id = ${id} ORDER BY id;`;
/** Rows, with the given ids' fields changed: what a table should look like after an update that touches only those. */
const changed = (rows, ids, fields) => rows.map((r) => (ids.includes(r.id) ? { ...r, ...(typeof fields === 'function' ? fields(r) : fields) } : r));
/** A type row as the editor sends it back. */
const typeIn = (t) => ({ id: t.id, name: t.name, note: t.note, price: t.price, online: !!t.online });
const block = async (fx, student, mix) => {
  const r = await edit(fx, { action: 'tix-blocks', event: fx.event.id, students: [student.id], types: mix.map(([t, n]) => ({ id: t.id, n })) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.blocks[0];
};
const sell = (fx, blockId, rows) => edit(fx, { action: 'tix-block-sales', block: blockId, rows: rows.map((t) => ({ id: t.id, sold: true, name: t.name ?? 'Test Buyer', contact: '', paid_by: 'cash' })) });
// Requests from a made-up visitor (cf-connecting-ip = the tag), so rate limits and wrong-guess counts are ours alone.
const visitor = (fx) => ({ Origin: BASE, 'cf-connecting-ip': fx.tag });
const checkout = (fx, fields) => fetch(`${BASE}/events/${fx.event.slug}/checkout`, { method: 'POST', redirect: 'manual', headers: { ...visitor(fx), 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields) });
const scan = (fx, body, cookie = fx.cookie) => fetch(`${BASE}/api/scan`, { method: 'POST', headers: { 'content-type': 'application/json', Origin: BASE, ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() }));

/* ---------- tix-settings ---------- */

test('tix-settings: each setting is saved on the event row, cleaned, and nothing else on the row changes', async () => {
  const [[before]] = sql(evRow(f.event.id));
  let r = await edit(f, { action: 'tix-settings', event: f.event.id, tix_limit: 150.4, tix_online: false, tix_close: '2027-01-05T17:00', tix_note: '  Kids under 5 free  ', gb_url: 'www.givebutter.com/zz-other/?x=1' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const [[a], [b], [{ n }]] = sql(evRow(f.event.id) + `SELECT * FROM events WHERE id = ${g.event.id}; SELECT COUNT(*) AS n FROM ticket_types WHERE event_id = ${f.event.id};`);
  assert.deepEqual(a, { ...before, tix_limit: 150, tix_online: 0, tix_close: '2027-01-05T17:00', tix_note: 'Kids under 5 free', gb_url: 'https://givebutter.com/zz-other', gb_code: 'zz-other' });
  assert.equal(n, 2, 'an event that has types gets no extra one');

  // One setting at a time: only that column changes; blank means "none".
  r = await edit(f, { action: 'tix-settings', event: f.event.id, tix_note: '' });
  assert.equal(r.status, 200);
  r = await edit(f, { action: 'tix-settings', event: f.event.id, tix_limit: '' });
  assert.equal(r.status, 200);
  r = await edit(f, { action: 'tix-settings', event: f.event.id, tix_close: '' });
  assert.equal(r.status, 200);
  // Keys that aren't ticket settings are ignored (title, published, the old tix_price / tix_name).
  r = await edit(f, { action: 'tix-settings', event: f.event.id, title: 'Hacked', published: 1, tix_price: 999, tix_name: 'x', tix_on: false });
  assert.equal(r.status, 200);
  const [[c], [b2]] = sql(evRow(f.event.id) + `SELECT * FROM events WHERE id = ${g.event.id};`);
  assert.deepEqual(c, { ...a, tix_note: null, tix_limit: null, tix_close: null, tix_on: 0 });
  assert.deepEqual(b2, b, 'the other event is untouched');

  // Back as the fixture made it (the webhook later matches on gb_code = the tag).
  r = await edit(f, { action: 'tix-settings', event: f.event.id, tix_on: true, tix_online: true, tix_limit: 200, gb_url: `https://givebutter.com/${f.tag}` });
  assert.equal(r.status, 200);
  const [[d]] = sql(evRow(f.event.id));
  assert.deepEqual(d, before);
});

test('tix-settings: turning tickets on for an event with no types adds one "General admission" type (once)', async () => {
  let r = await edit(g, { action: 'tix-settings', event: g.event.id, tix_on: false });
  assert.equal(r.status, 200);
  assert.equal(sql(typesOf(g.event.id))[0].length, 0, 'turning off adds nothing');
  r = await edit(g, { action: 'tix-settings', event: g.event.id, tix_on: true });
  assert.equal(r.status, 200);
  r = await edit(g, { action: 'tix-settings', event: g.event.id, tix_on: true, tix_note: 'again' });
  assert.equal(r.status, 200);
  const [types, [e]] = sql(typesOf(g.event.id) + evRow(g.event.id));
  assert.deepEqual(types.map((t) => [t.name, t.price, t.active, t.online, t.event_id]), [['General admission', 0, 1, 1, g.event.id]], 'exactly one, with no price yet');
  assert.deepEqual([e.tix_on, e.tix_note], [1, 'again']);
});

test('tix-settings: bad values are refused and change nothing', async () => {
  await block(f, f.students[0], [[f.types[ADULT], 3], [f.types[CHILD], 2]]); // 5 tickets made, for the limit check
  const snap = () => sql(evRow(f.event.id) + evRow(g.event.id) + typesOf(f.event.id) + tixOf());
  const before = snap();
  const bad = [
    { gb_url: 'https://example.com/fishfry' }, // not GiveButter
    { gb_url: 'givebutter.com/' }, // no campaign
    { gb_url: 'javascript:alert(1)' },
    { tix_limit: 4, tix_note: 'not saved either' }, // fewer than the 5 tickets already made
    { tix_limit: -3 }, // not a whole number of tickets
    { tix_limit: 'abc' }, // used to quietly remove the limit (Dec 17, 2026)
    { tix_close: 'garbage' }, // used to be saved, so sales never closed (Dec 17, 2026)
    { tix_close: '2027-02-30T18:00' }, // no such day
    { tix_close: '2027-01-29 18:00' }, // not the form's format
  ];
  for (const s of bad) {
    const r = await edit(f, { action: 'tix-settings', event: f.event.id, ...s });
    assert.ok(r.status >= 400, `${JSON.stringify(s)} refused (${r.status})`);
    assert.ok(r.body?.error, 'with a message');
  }
  const r = await edit(f, { action: 'tix-settings', event: 999999999, tix_on: true });
  assert.ok(r.status >= 400, 'an unknown event is refused');
  // Signed out: refused before anything runs.
  const anon = await fetch(BASE + '/api/edit', { method: 'POST', headers: { 'content-type': 'application/json', Origin: BASE }, body: JSON.stringify({ action: 'tix-settings', event: f.event.id, tix_on: false }) });
  assert.equal(anon.status, 401);
  assert.deepEqual(snap(), before, 'event rows, types and tickets unchanged');
});

/* ---------- tix-types ---------- */

test('tix-types: create, rename/reprice, reorder; the response is the rows; tickets keep the price they were made with', async () => {
  const [[ga]] = sql(typesOf(g.event.id));
  const gb = await block(g, g.students[0], [[ga, 2]]); // tickets using General admission
  const tixBefore = sql(tixOf())[0];

  // Create: two new types, each inserted once, in order.
  let r = await edit(g, { action: 'tix-types', event: g.event.id, types: [
    { id: ga.id, name: 'Adult', note: '', price: 1000 },
    { name: '  Senior  ', note: ' 65+ ', price: 800.4, online: false },
    { name: 'Student', price: 500 },
  ] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  let [rows] = sql(typesOf(g.event.id));
  assert.equal(rows.length, 3, 'two new rows, the old one renamed in place');
  const [adult, senior, student] = rows;
  assert.deepEqual(rows.map((t) => [t.id, t.event_id, t.name, t.note, t.price, t.online, t.sort, t.active]), [
    [ga.id, g.event.id, 'Adult', '', 1000, 1, 0, 1],
    [senior.id, g.event.id, 'Senior', '65+', 800, 0, 1, 1],
    [student.id, g.event.id, 'Student', '', 500, 1, 2, 1],
  ]);
  assert.deepEqual(r.body.types, rows, 'the response is exactly the saved rows');
  assert.deepEqual(sql(tixOf())[0], tixBefore, 'tickets keep the type and price they were made with');

  // Rename + reprice + reorder: only those columns change; ids stay.
  r = await edit(g, { action: 'tix-types', event: g.event.id, types: [
    { id: student.id, name: 'Student', price: 500 },
    { id: senior.id, name: 'Seniors', note: 'Ages 65+', price: 700, online: false },
    { id: adult.id, name: 'Adult', price: 1000 },
  ] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  [rows] = sql(typesOf(g.event.id));
  assert.deepEqual(rows, [{ ...adult, sort: 2 }, { ...senior, name: 'Seniors', note: 'Ages 65+', price: 700, sort: 1 }, { ...student, sort: 0 }]);
  assert.deepEqual(r.body.types.map((t) => t.id), [student.id, senior.id, adult.id], 'listed in the new order');
  // Taken out of the list: a type no ticket or order uses is deleted; one that tickets use is kept, hidden.
  r = await edit(g, { action: 'tix-types', event: g.event.id, types: [{ id: senior.id, name: 'Seniors', note: 'Ages 65+', price: 700, online: false }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  [rows] = sql(typesOf(g.event.id));
  assert.deepEqual(rows, [{ ...adult, sort: 2, active: 0 }, { ...senior, name: 'Seniors', note: 'Ages 65+', price: 700, sort: 0 }], 'Student deleted; Adult (on 2 tickets) kept inactive');
  assert.deepEqual(r.body.types.map((t) => t.id), [senior.id], 'only active types come back');
  assert.deepEqual(sql(tixOf())[0], tixBefore, 'its tickets are untouched');
  // Putting the hidden type back (by id) makes it active again, not a copy.
  r = await edit(g, { action: 'tix-types', event: g.event.id, types: [{ id: adult.id, name: 'Adult', price: 1000 }, { id: senior.id, name: 'Seniors', note: 'Ages 65+', price: 700, online: false }] });
  assert.equal(r.status, 200);
  [rows] = sql(typesOf(g.event.id));
  assert.deepEqual(rows.map((t) => [t.id, t.active, t.sort]), [[adult.id, 1, 0], [senior.id, 1, 1]]);
  assert.ok(gb);
});

test('tix-types: a type only a pending order uses is kept (hidden), and its order is untouched', async () => {
  let r = await edit(g, { action: 'tix-types', event: g.event.id, types: [...sql(typesOf(g.event.id))[0].map(typeIn), { name: 'Family', price: 3000 }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const fam = r.body.types.find((t) => t.name === 'Family');
  sql(`INSERT INTO ticket_orders (event_id, token, name, email, qty, amount, items) VALUES (${g.event.id}, ${q(g.tag + 'fam')}, 'Fam Buyer', ${q(g.tag + '-fam@example.com')}, 1, 3000, ${q(JSON.stringify([{ t: fam.id, q: 1, p: 3000 }]))});`);
  const [types, orders] = sql(typesOf(g.event.id) + ordersOf(g.event.id));
  r = await edit(g, { action: 'tix-types', event: g.event.id, types: types.filter((t) => t.id !== fam.id).map(typeIn) });
  assert.equal(r.status, 200);
  const [types2, orders2] = sql(typesOf(g.event.id) + ordersOf(g.event.id));
  assert.deepEqual(types2, changed(types, [fam.id], { active: 0 }));
  assert.deepEqual(orders2, orders);
});

test('tix-types: up to 6 types; too many, none, blank names, duplicate names, bad prices are refused and change nothing', async () => {
  const six = Array.from({ length: 6 }, (_, i) => ({ name: `T${i}`, price: 100 * i }));
  const snap = () => sql(typesOf(f.event.id) + typesOf(g.event.id) + tixOf());
  const before = snap();
  const keep = before[0].map((t) => ({ id: t.id, name: t.name, price: t.price }));
  const bad = [
    [...keep, ...six].slice(0, 7), // 7
    [],
    [...keep, { name: '   ', price: 500 }],
    [...keep, { name: 'adult', price: 500 }], // same name as Adult
    [...keep, { name: 'Neg', price: -1 }],
    [...keep, { name: 'NaN', price: 'abc' }],
    [...keep, { name: 'Huge', price: 100001 }],
  ];
  for (const types of bad) {
    const r = await edit(f, { action: 'tix-types', event: f.event.id, types });
    assert.ok(r.status >= 400, `${JSON.stringify(types).slice(0, 80)} refused (${r.status})`);
    assert.ok(r.body?.error);
  }
  assert.deepEqual(snap(), before, 'no type rows changed');

  // Six fit: 4 new rows for f, the 2 old ones kept as they are.
  const r = await edit(f, { action: 'tix-types', event: f.event.id, types: [...keep, ...six.slice(0, 4)] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const [[...rows]] = sql(typesOf(f.event.id));
  assert.equal(rows.length, 6);
  assert.deepEqual(rows.slice(0, 2), before[0], 'Adult and Child unchanged');
  assert.deepEqual(rows.slice(2).map((t) => [t.name, t.price, t.sort, t.active]), [['T0', 0, 2, 1], ['T1', 100, 3, 1], ['T2', 200, 4, 1], ['T3', 300, 5, 1]]);
  // Another event's type id in this event's list doesn't touch that type (it's added here as a new one).
  const [[gType]] = sql(typesOf(g.event.id));
  const r2 = await edit(f, { action: 'tix-types', event: f.event.id, types: [...keep, { id: gType.id, name: 'Stolen', price: 1 }] });
  assert.equal(r2.status, 200);
  const [fRows, gRows] = sql(typesOf(f.event.id) + typesOf(g.event.id));
  assert.deepEqual(gRows, before[1], "the other event's types are untouched");
  assert.deepEqual(fRows.map((t) => [t.name, t.price]), [['Adult', 1200], ['Child', 600], ['Stolen', 1]], 'the 4 unused types were deleted; Stolen is new here');
  assert.notEqual(fRows[2].id, gType.id);
  // Back to Adult + Child.
  await edit(f, { action: 'tix-types', event: f.event.id, types: keep });
  assert.deepEqual(sql(typesOf(f.event.id))[0], before[0]);
});

/* ---------- blocks ---------- */

test('tix-block: what it returns is the block row and its ticket rows', async () => {
  const id = await block(f, f.students[1], [[f.types[ADULT], 2], [f.types[CHILD], 1]]);
  const [[row], tix] = sql(`SELECT b.*, s.name AS student FROM ticket_blocks b LEFT JOIN students s ON s.id = b.student_id WHERE b.id = ${id};
    SELECT t.*, y.name AS type_name FROM tickets t LEFT JOIN ticket_types y ON y.id = t.type_id WHERE t.block_id = ${id} ORDER BY t.no;`);
  const r = await edit(f, { action: 'tix-block', block: id });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.block, row);
  assert.deepEqual(r.body.tickets, tix);
  assert.deepEqual(tix.map((t) => t.type_name), ['Adult', 'Adult', 'Child']);
  assert.equal((await edit(f, { action: 'tix-block', block: 999999999 })).status, 404);
});

test('tix-block-reassign: the block and its tickets move to the new student; recorded sales kept; other blocks untouched', async () => {
  const [one, two] = f.students;
  const id = await block(f, one, [[f.types[ADULT], 4]]);
  const [mine] = sql(`SELECT id FROM tickets WHERE block_id = ${id} ORDER BY no`);
  assert.equal((await sell(f, id, [{ ...mine[0], name: 'Kept Buyer' }, mine[1]])).status, 200);
  const [blocks, tix] = sql(blocksOf() + tixOf());
  const r = await edit(f, { action: 'tix-block-reassign', block: id, student: two.id });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const [blocks2, tix2] = sql(blocksOf() + tixOf());
  assert.deepEqual(blocks2, changed(blocks, [id], { student_id: two.id }), 'only this block changed, only its student');
  assert.deepEqual(tix2, changed(tix, mine.map((t) => t.id), { seller_id: two.id }), 'only its tickets changed, only the seller');
  assert.equal(tix2.filter((t) => t.block_id === id && t.sold_at).length, 2, 'the two recorded sales are kept');
  assert.equal(tix2.find((t) => t.id === mine[0].id).buyer_name, 'Kept Buyer');

  // Refused: a student who doesn't exist, or a block that doesn't exist: nothing changes.
  // (Expected: refused. If this fails with the block pointing at student 999999999, reassignBlock in src/lib/tickets.ts
  // doesn't check the student exists and the database isn't enforcing the foreign key.)
  const bad = await edit(f, { action: 'tix-block-reassign', block: id, student: 999999999 });
  assert.ok(bad.status >= 400, `unknown student refused (${bad.status})`);
  await edit(f, { action: 'tix-block-reassign', block: 999999999, student: one.id });
  const [blocks3, tix3] = sql(blocksOf() + tixOf());
  assert.deepEqual([blocks3, tix3], [blocks2, tix2]);
  // Back to the first student, for the rest of the file.
  await edit(f, { action: 'tix-block-reassign', block: id, student: one.id });
});

test('tix-block-takeback: only unsold, unscanned, live tickets are voided, and the count it returns is how many', async () => {
  const id = await block(f, f.students[1], [[f.types[ADULT], 3], [f.types[CHILD], 2]]);
  const [mine] = sql(`SELECT id FROM tickets WHERE block_id = ${id} ORDER BY no`);
  assert.equal((await sell(f, id, [mine[0], mine[3]])).status, 200);
  // Scanned at the door before its sale was recorded: it was used, so it isn't taken back (Dec 17, 2026).
  sql(`UPDATE tickets SET checked_in_at = datetime('now') WHERE id = ${mine[4].id};`);
  const [blocks, tix] = sql(blocksOf() + tixOf());
  const r = await edit(f, { action: 'tix-block-takeback', block: id });
  assert.equal(r.status, 200);
  assert.equal(r.body.n, 2);
  const unsold = [mine[1], mine[2]].map((t) => t.id);
  const [blocks2, tix2] = sql(blocksOf() + tixOf());
  assert.deepEqual(tix2, changed(tix, unsold, { void: 1 }), 'the 2 unsold, unscanned tickets voided; sold, scanned and every other ticket unchanged');
  assert.deepEqual(blocks2, blocks, 'the block row is kept');
  const again = await edit(f, { action: 'tix-block-takeback', block: id });
  assert.equal(again.body.n, 0, 'nothing left to take back');
  assert.deepEqual(sql(tixOf())[0], tix2);
});

test('tix-block-void: every ticket in the block is voided (sold ones too); the block row and other tickets stay', async () => {
  const id = await block(f, f.students[0], [[f.types[ADULT], 2]]);
  const [mine] = sql(`SELECT id FROM tickets WHERE block_id = ${id} ORDER BY no`);
  await sell(f, id, [mine[0]]);
  const [blocks, tix] = sql(blocksOf() + tixOf());
  const r = await edit(f, { action: 'tix-block-void', block: id });
  assert.equal(r.status, 200);
  const [blocks2, tix2] = sql(blocksOf() + tixOf());
  assert.deepEqual(tix2, changed(tix, mine.map((t) => t.id), { void: 1 }));
  assert.deepEqual(blocks2, blocks);
});

/* ---------- checkout and orders ---------- */

let order; // the pending order checkout makes, paid in the resend test
test('checkout: a pending order with the right count, amount, items, buyer and seller; no tickets until it is paid', async () => {
  const [adult, child] = f.types, seller = f.students[0];
  const email = `${f.tag}-Buyer@Example.com`;
  const [ordersBefore, tixBefore] = sql(ordersOf(f.event.id) + tixOf());
  const r = await checkout(f, { [`q${adult.id}`]: '2', [`q${child.id}`]: '1', name: '  Pat Buyer  ', email, phone: '574-555-0100', seller: seller.code });
  assert.equal(r.status, 303);
  const token = r.headers.get('location').match(/^\/tickets\/([0-9a-f]{32})\?go=1$/)?.[1];
  assert.ok(token, r.headers.get('location'));
  assert.ok((r.headers.getSetCookie?.() ?? []).some((c) => c.startsWith(`wb_order=${token};`)), 'the buyer keeps the order link');
  const [orders, tix] = sql(ordersOf(f.event.id) + tixOf());
  assert.equal(orders.length, ordersBefore.length + 1, 'exactly one order made');
  order = orders.find((o) => o.token === token);
  assert.deepEqual({ ...order, id: 0, created_at: 0 }, {
    id: 0, event_id: f.event.id, token, name: 'Pat Buyer', email: email.toLowerCase(), phone: '574-555-0100', qty: 3, amount: 3000,
    seller_id: seller.id, status: 'pending', gb_tid: null, created_at: 0, paid_at: null, refunded: 0,
    short: null,
    items: JSON.stringify([{ t: adult.id, q: 2, p: 1200 }, { t: child.id, q: 1, p: 600 }]),
  });
  assert.deepEqual(tix, tixBefore, 'no tickets yet');

  // The public status check reads the row.
  const st = await fetch(BASE + '/api/tickets', { method: 'POST', headers: { ...visitor(f), 'content-type': 'application/json' }, body: JSON.stringify({ action: 'status', token }) }).then((x) => x.json());
  assert.deepEqual(st, { status: 'pending' });
});

test('checkout: a wrong seller code credits nobody; a missing name, no tickets, or sales off make no order', async () => {
  const [adult] = f.types;
  let r = await checkout(f, { [`q${adult.id}`]: '1', name: 'No Credit', email: `${f.tag}-nc@example.com`, phone: '', seller: '000001' });
  assert.equal(r.status, 303);
  const [[o]] = sql(`SELECT seller_id, qty, amount FROM ticket_orders WHERE email = ${q(f.tag + '-nc@example.com')}`);
  assert.deepEqual(o, { seller_id: null, qty: 1, amount: 1200 });

  const [ordersBefore, tixBefore] = sql(ordersOf(f.event.id) + tixOf());
  for (const fields of [
    { [`q${adult.id}`]: '1', name: '  ', email: `${f.tag}-x@example.com` },
    { [`q${adult.id}`]: '0', name: 'Zero', email: `${f.tag}-x@example.com` },
    { [`q${adult.id}`]: '1', name: 'Bad Email', email: 'not-an-email' },
  ]) {
    r = await checkout(f, { phone: '', seller: '', ...fields });
    assert.equal(r.status, 200, `${JSON.stringify(fields)}: the form comes back with an error`);
    assert.match(await r.text(), /class="tx-err"/);
  }
  sql(`UPDATE events SET tix_online = 0 WHERE id = ${f.event.id};`);
  r = await checkout(f, { [`q${adult.id}`]: '1', name: 'Closed', email: `${f.tag}-x@example.com`, phone: '', seller: '' });
  sql(`UPDATE events SET tix_online = 1 WHERE id = ${f.event.id};`);
  assert.equal(r.status, 200);
  assert.deepEqual(sql(ordersOf(f.event.id) + tixOf()), [ordersBefore, tixBefore], 'no order or ticket made');
});

test('tix-resend: refused while the order is pending; once paid it sends and changes no data', async () => {
  const snap = () => sql(ordersOf(f.event.id) + tixOf());
  let before = snap();
  let r = await edit(f, { action: 'tix-resend', order: order.id });
  assert.equal(r.status, 400, 'a pending order has no tickets to send');
  assert.equal((await edit(f, { action: 'tix-resend', order: 999999999 })).status, 404);
  const pub = await fetch(BASE + '/api/tickets', { method: 'POST', headers: { ...visitor(f), 'content-type': 'application/json' }, body: JSON.stringify({ action: 'resend', token: order.token }) });
  assert.equal(pub.status, 400, 'the buyer can’t resend before paying either');
  assert.deepEqual(snap(), before);

  // Paid (GiveButter's webhook): the order's tickets go in once, with its types, prices, buyer and seller.
  const w = await webhook({ event: 'transaction.succeeded', data: { id: `${f.tag}-pay`, campaign_code: f.event.gb_code, email: order.email, first_name: 'Pat', last_name: 'Buyer', amount: 30, utm_parameters: { utm_content: order.token } } });
  assert.equal(w.status, 200, w.text);
  const [[paid], tix] = sql(`SELECT * FROM ticket_orders WHERE id = ${order.id};` + `SELECT * FROM tickets WHERE order_id = ${order.id} ORDER BY no;`);
  assert.deepEqual({ ...paid, paid_at: 0 }, { ...order, status: 'paid', gb_tid: `${f.tag}-pay`, paid_at: 0 });
  assert.deepEqual(tix.map((t) => [t.type_id, t.price, t.seller_id, t.buyer_name, t.paid_by, !!t.sold_at, t.void, t.block_id]),
    [[f.types[ADULT].id, 1200, f.students[0].id, 'Pat Buyer', 'card', true, 0, null], [f.types[ADULT].id, 1200, f.students[0].id, 'Pat Buyer', 'card', true, 0, null], [f.types[CHILD].id, 600, f.students[0].id, 'Pat Buyer', 'card', true, 0, null]]);

  before = snap();
  r = await edit(f, { action: 'tix-resend', order: order.id });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(snap(), before, 'resending changes no order or ticket');
});

/* ---------- the door ---------- */

test('scanner list (GET /api/scan): every ticket of the event, matching the rows; editors only', async () => {
  const r = await fetch(`${BASE}/api/scan?event=${f.event.id}`, { headers: { Cookie: f.cookie } });
  assert.equal(r.status, 200);
  const body = await r.json();
  const [rows, types] = sql(`SELECT t.*, s.name AS seller_name, b.letter, y.name AS type_name FROM tickets t LEFT JOIN students s ON s.id = t.seller_id
      LEFT JOIN ticket_blocks b ON b.id = t.block_id LEFT JOIN ticket_types y ON y.id = t.type_id WHERE t.event_id = ${f.event.id} ORDER BY t.no;
    SELECT id, name FROM ticket_types WHERE event_id = ${f.event.id} AND active = 1 ORDER BY sort, id;`);
  assert.ok(rows.length > 10);
  assert.deepEqual(body.tickets.map(({ part, ...t }) => t), rows.map((t) => ({
    code: t.code, no: t.no, name: t.buyer_name, seller: t.seller_name ?? '', source: t.order_id ? 'online' : 'block', block: t.letter,
    sold: !!t.sold_at, issued: t.issued_at, in: t.checked_in_at, void: !!t.void, type: t.type_name ?? '',
  })));
  const online = body.tickets.filter((t) => t.source === 'online').map((t) => t.part);
  assert.deepEqual(online, ['Ticket 1 of 3', 'Ticket 2 of 3', 'Ticket 3 of 3']);
  assert.deepEqual(body.types, types);
  assert.equal(body.tickets.filter((t) => t.code === sql(`SELECT code FROM tickets WHERE event_id = ${g.event.id} LIMIT 1`)[0][0]?.code).length, 0, 'no other event’s tickets');
  assert.equal((await fetch(`${BASE}/api/scan?event=${f.event.id}`)).status, 401, 'signed out: no list');
});

test('check-in (POST /api/scan): a ticket is checked in once; again, void, unknown or other-event codes change nothing', async () => {
  const [live] = sql(`SELECT id, code FROM tickets WHERE event_id = ${f.event.id} AND void = 0 AND checked_in_at IS NULL ORDER BY no`);
  const [[dead]] = sql(`SELECT id, code FROM tickets WHERE event_id = ${f.event.id} AND void = 1 LIMIT 1`);
  const [[other]] = sql(`SELECT id, code FROM tickets WHERE event_id = ${g.event.id} LIMIT 1`);
  const [t, t2] = live;
  let before = sql(tixOf())[0];
  // Typed as the volunteer might: lower case with the dash.
  let r = await scan(f, { event: f.event.id, code: `${t.code.slice(0, 4)}-${t.code.slice(4)}`.toLowerCase() });
  assert.equal(r.body.status, 'admitted');
  let after = sql(tixOf())[0];
  const at = after.find((x) => x.id === t.id).checked_in_at;
  assert.match(at, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
  assert.deepEqual(after, changed(before, [t.id], { checked_in_at: at }), 'only that ticket, only checked_in_at');
  assert.equal(r.body.ticket.in, at, 'the answer shows the saved time');

  before = after;
  r = await scan(f, { event: f.event.id, code: t.code });
  assert.deepEqual([r.body.status, r.body.at], ['already', at]);
  assert.equal((await scan(f, { event: f.event.id, code: dead.code })).body.status, 'void');
  assert.equal((await scan(f, { event: f.event.id, code: 'ZZZZZZZZ' })).body.status, 'invalid');
  assert.equal((await scan(f, { event: f.event.id, code: other.code })).body.status, 'invalid', 'a ticket for another event');
  assert.equal((await scan(f, { event: f.event.id, code: t2.code }, null)).status, 401, 'signed out');
  // The door can't change a ticket's printed type.
  assert.equal((await scan(f, { event: f.event.id, code: t2.code, type: f.types[CHILD].id })).body.ok, false);
  assert.deepEqual(sql(tixOf())[0], before, 'none of those changed any ticket');

  // A check-in queued offline syncs with the time it happened.
  r = await scan(f, { event: f.event.id, code: t2.code, at: '2026-12-20T19:05:00.000Z' });
  assert.equal(r.body.status, 'admitted');
  assert.deepEqual(sql(tixOf())[0], changed(before, [t2.id], { checked_in_at: '2026-12-20 19:05:00' }));
});
