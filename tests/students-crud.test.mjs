// Manage → Students, checked in the DATABASE (Bobbie, Dec 17, 2026: every feature that manages data is tested on the rows):
// the list (with sold counts) matches the rows, renaming changes only that student's name, a new seller code replaces
// the old one (which then credits nobody), and removing deletes a student with no tickets but keeps one with tickets
// (hidden) with their tickets and orders untouched. Local dev server + local D1; makes and removes its own data.
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { BASE, sql, q, startServer, stopServer, makeFixture, cleanup, edit, webhook, hex32, checkTicketData } from './helpers/local.mjs';

let f;
before(async () => { await startServer(); f = makeFixture({ types: [['Adult', 1200], ['Child', 600]], limit: 200 }); });
after(() => {
  cleanup(f); // also removes every student named "<tag> …" (the ones added here too)
  // Wrong seller codes tried here came from a made-up visitor address (the tag), so only our guesses go.
  if (f) sql(`DELETE FROM guard_fails WHERE ip = ${q(f.tag)};`);
  stopServer();
});
afterEach(() => { if (f) checkTicketData(f.event.id); }); // no overlapping/duplicate tickets

const name = (s) => `${f.tag} ${s}`;
const studs = () => `SELECT * FROM students WHERE name LIKE ${q(f.tag + ' %')} ORDER BY id;`;
const tix = () => `SELECT * FROM tickets WHERE event_id = ${f.event.id} ORDER BY id;`;
const orders = () => `SELECT * FROM ticket_orders WHERE event_id = ${f.event.id} ORDER BY id;`;
const blocks = () => `SELECT * FROM ticket_blocks WHERE event_id = ${f.event.id} ORDER BY id;`;
const changed = (rows, ids, fields) => rows.map((r) => (ids.includes(r.id) ? { ...r, ...fields } : r));
// Requests from a made-up visitor (cf-connecting-ip = the tag), so rate limits and wrong-guess counts are ours alone.
const get = (path) => fetch(BASE + path, { redirect: 'manual', headers: { 'cf-connecting-ip': f.tag } });
const sellerCookie = (r) => (r.headers.getSetCookie?.() ?? []).find((c) => c.startsWith('wb_seller='));
const checkout = (fields) => fetch(`${BASE}/events/${f.event.slug}/checkout`, { method: 'POST', redirect: 'manual', headers: { Origin: BASE, 'cf-connecting-ip': f.tag, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields) });
const block = async (student, n) => {
  const r = await edit(f, { action: 'tix-blocks', event: f.event.id, students: [student.id], types: [{ id: f.types[0].id, n }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.blocks[0];
};
/** A paid online order of `n` Adult tickets credited to `student` (pending order + GiveButter's webhook). */
async function paidOrder(student, n) {
  const token = hex32(), email = `${f.tag}-${token.slice(0, 6)}@example.com`;
  sql(`INSERT INTO ticket_orders (event_id, token, name, email, qty, amount, seller_id, items) VALUES (${f.event.id}, ${q(token)}, 'Online Buyer', ${q(email)}, ${n}, ${n * 1200}, ${student.id}, ${q(JSON.stringify([{ t: f.types[0].id, q: n, p: 1200 }]))});`);
  const w = await webhook({ event: 'transaction.succeeded', data: { id: `${f.tag}-${token.slice(0, 8)}`, campaign_code: f.event.gb_code, email, first_name: 'Online', last_name: 'Buyer', amount: n * 12, utm_parameters: { utm_content: token } } });
  assert.equal(w.status, 200, w.text);
  return token;
}

test('tix-students: the list is the active students’ rows, with this year’s sold tickets counted from the tickets', async () => {
  const [one, two] = f.students;
  const b = await block(one, 5);
  const [bt] = sql(`SELECT id FROM tickets WHERE block_id = ${b} ORDER BY no`);
  const sales = await edit(f, { action: 'tix-block-sales', block: b, rows: bt.slice(0, 3).map((t) => ({ id: t.id, sold: true, name: 'Paper Buyer', contact: '', paid_by: 'cash' })) });
  assert.equal(sales.status, 200);
  await paidOrder(two, 2);
  // A sold ticket that was later voided (e.g. refunded) doesn't count.
  sql(`UPDATE tickets SET void = 1 WHERE id = ${bt[0].id};`);
  // A removed (hidden) student isn't listed.
  const imp = await edit(f, { action: 'tix-student-import', text: `${name('Aaa Hidden')}\n${name('Zed Shown')}` });
  assert.equal(imp.status, 200);
  sql(`UPDATE students SET active = 0 WHERE name = ${q(name('Aaa Hidden'))};`);

  const r = await edit(f, { action: 'tix-students' });
  assert.equal(r.status, 200);
  const [rows, [{ y }]] = sql(studs() + `SELECT strftime('%Y','now') AS y;`);
  const sold = sql(rows.map((s) => `SELECT COUNT(*) AS n FROM tickets WHERE seller_id = ${s.id} AND sold_at IS NOT NULL AND void = 0 AND substr(sold_at, 1, 4) = ${q(y)};`).join('\n')).map(([x]) => x.n);
  const expected = rows.map((s, i) => ({ ...s, sold: sold[i] })).filter((s) => s.active === 1);
  const listed = r.body.students.filter((s) => s.name.startsWith(f.tag + ' '));
  assert.deepEqual([...listed].sort((a, b) => a.id - b.id), expected, 'every active student of ours, exactly as in the database');
  assert.deepEqual(expected.map((s) => [s.name, s.sold]), [[one.name, 2], [two.name, 2], [name('Zed Shown'), 0]]);
  assert.deepEqual(listed.map((s) => s.name), [one.name, two.name, name('Zed Shown')].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' })), 'sorted by name');
  assert.ok(!r.body.students.some((s) => s.active !== 1), 'no hidden students anywhere in the list');
  const ids = r.body.students.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length, 'each student once');
});

test('tix-student-update: only that student’s name changes (trimmed, at most 80 characters); a blank name is refused', async () => {
  const [one] = f.students;
  const snap = () => sql(studs() + tix() + orders() + blocks());
  const before = snap();
  let r = await edit(f, { action: 'tix-student-update', id: one.id, name: `   ${name('Renamed Person')}   ` });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const after = snap();
  assert.deepEqual(after, [changed(before[0], [one.id], { name: name('Renamed Person') }), ...before.slice(1)], 'only the name of that student');

  const long = name('L'.repeat(100));
  r = await edit(f, { action: 'tix-student-update', id: one.id, name: long });
  assert.equal(r.status, 200);
  const [rows] = sql(studs());
  assert.equal(rows.find((s) => s.id === one.id).name, long.slice(0, 80));

  const mid = snap();
  for (const bad of ['', '    ', undefined]) {
    r = await edit(f, { action: 'tix-student-update', id: one.id, name: bad });
    assert.ok(r.status >= 400, `${JSON.stringify(bad)} refused (${r.status})`);
    assert.match(r.body.error, /name/);
  }
  assert.deepEqual(snap(), mid, 'nothing changed');
  r = await edit(f, { action: 'tix-student-update', id: one.id, name: one.name }); // back
  assert.equal(r.status, 200);
  assert.deepEqual(snap(), before);
});

test('tix-student-update: renaming to another student’s name (any case or spacing) is refused and changes nothing', async () => {
  const [one, two] = f.students;
  const snap = () => sql(studs() + tix() + orders() + blocks());
  const before = snap();
  for (const nm of [two.name, two.name.toLowerCase(), `  ${two.name.replace(' ', '   ')} `]) {
    const r = await edit(f, { action: 'tix-student-update', id: one.id, name: nm });
    assert.equal(r.status, 400, nm);
    assert.equal(r.body.error, `${two.name} is already a student. If they’re different people, add a middle initial.`);
  }
  assert.deepEqual(snap(), before, 'nothing changed');
  // Their own name in another case is fine (it's them), and only their row changes.
  let r = await edit(f, { action: 'tix-student-update', id: one.id, name: one.name.toUpperCase() });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(snap(), [changed(before[0], [one.id], { name: one.name.toUpperCase() }), ...before.slice(1)]);
  // A hidden student's name can be used.
  sql(`UPDATE students SET active = 0 WHERE id = ${two.id}`);
  r = await edit(f, { action: 'tix-student-update', id: one.id, name: two.name });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  sql(`UPDATE students SET active = 1 WHERE id = ${two.id}`);
  r = await edit(f, { action: 'tix-student-update', id: one.id, name: one.name });
  assert.equal(r.status, 200);
  assert.deepEqual(snap(), before);
});

test('tix-student-code: a new unique 6-digit code; the old one no longer credits sales, the new one does', async () => {
  const [one] = f.students;
  const [[{ code: old }]] = sql(`SELECT code FROM students WHERE id = ${one.id}`);
  const before = sql(studs() + tix() + orders());
  const r = await edit(f, { action: 'tix-student-code', id: one.id });
  assert.equal(r.status, 200);
  const code = r.body.code;
  assert.match(code, /^\d{6}$/);
  assert.notEqual(code, old);
  const [rows, t2, o2, [{ n }]] = sql(studs() + tix() + orders() + `SELECT COUNT(*) AS n FROM students WHERE code IN (${q(code)}, ${q(old)});`);
  assert.deepEqual(rows, changed(before[0], [one.id], { code }), 'only that student’s code changed');
  assert.equal(n, 1, 'the new code belongs to nobody else, and the old one to nobody at all');
  assert.deepEqual([t2, o2], [before[1], before[2]], 'their tickets and orders still point at them');

  // The sticker link: the old code saves nothing, the new one is saved.
  let s = await get(`/s/${old}`);
  assert.equal(s.status, 303);
  assert.equal(sellerCookie(s), undefined, 'old code: not saved');
  s = await get(`/s/${code}`);
  assert.ok(sellerCookie(s)?.startsWith(`wb_seller=${code};`), 'new code: saved');

  // Checkout: the old code credits nobody, the new code credits the student.
  const adult = f.types[0];
  for (const [c, email] of [[old, `${f.tag}-old@example.com`], [code, `${f.tag}-new@example.com`]]) {
    const x = await checkout({ [`q${adult.id}`]: '1', name: 'Code Buyer', email, phone: '', seller: c });
    assert.equal(x.status, 303);
  }
  const [got] = sql(`SELECT email, seller_id FROM ticket_orders WHERE event_id = ${f.event.id} AND email IN (${q(f.tag + '-new@example.com')}, ${q(f.tag + '-old@example.com')}) ORDER BY email`);
  assert.deepEqual(got, [{ email: `${f.tag}-new@example.com`, seller_id: one.id }, { email: `${f.tag}-old@example.com`, seller_id: null }]);
  f.students[0] = { ...one, code };
});

test('tix-student-remove: a student with no tickets is deleted; with a block or sales they are kept hidden, tickets and orders untouched', async () => {
  const [one, two] = f.students;
  const imp = await edit(f, { action: 'tix-student-import', text: `${name('No Tickets')}\n${name('Block Only')}\n${name('Pending Only')}` });
  assert.equal(imp.status, 200);
  const [[none], [blockOnly], [pendingOnly]] = sql(['No Tickets', 'Block Only', 'Pending Only'].map((n) => `SELECT * FROM students WHERE name = ${q(name(n))};`).join('\n'));
  await block(blockOnly, 2);
  // Credited on an order that hasn't been paid yet (no tickets).
  sql(`INSERT INTO ticket_orders (event_id, token, name, email, qty, amount, seller_id, items) VALUES (${f.event.id}, ${q(hex32())}, 'Waiting Buyer', ${q(f.tag + '-wait@example.com')}, 1, 1200, ${pendingOnly.id}, ${q(JSON.stringify([{ t: f.types[0].id, q: 1, p: 1200 }]))});`);
  const snap = () => sql(studs() + tix() + orders() + blocks());
  const before = snap();

  for (const s of [none, blockOnly, two]) {
    const r = await edit(f, { action: 'tix-student-remove', id: s.id });
    assert.equal(r.status, 200, `${s.name}: ${JSON.stringify(r.body)}`);
  }
  const after = snap();
  assert.deepEqual(after, [changed(before[0].filter((s) => s.id !== none.id), [blockOnly.id, two.id], { active: 0 }), ...before.slice(1)],
    'no-tickets student deleted; the others kept with active = 0; every ticket, order and block unchanged');

  // Hidden students: not listed, and their code no longer credits anyone.
  const list = (await edit(f, { action: 'tix-students' })).body.students.map((s) => s.id);
  assert.ok(![blockOnly.id, two.id, none.id].some((id) => list.includes(id)));
  assert.ok(list.includes(one.id));
  const s = await get(`/s/${two.code}`);
  assert.equal(sellerCookie(s), undefined, 'a removed student’s sticker link saves nothing');

  // An unknown id changes nothing.
  const mid = snap();
  await edit(f, { action: 'tix-student-remove', id: 999999999 });
  assert.deepEqual(snap(), mid);

  // Credited only on a pending order: removing must not fail, and the order keeps its seller.
  // Found by this test (Dec 17, 2026): removeStudent used to try to delete them (a 500), as only tickets and blocks counted.
  const r = await edit(f, { action: 'tix-student-remove', id: pendingOnly.id });
  assert.equal(r.status, 200, `pending-only student: ${JSON.stringify(r.body)}`);
  const [rows, , ords] = snap();
  assert.equal(rows.find((s) => s.id === pendingOnly.id)?.active, 0, 'kept, hidden');
  assert.deepEqual(ords, before[2], 'orders untouched');
});
