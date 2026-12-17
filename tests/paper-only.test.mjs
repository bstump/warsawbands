// Paper-only ticket types: Adult sold online, Child only on paper (local dev server + local D1; own data, removed after).
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { BASE, sql, startServer, stopServer, makeFixture, cleanup, edit, webhook, checkTicketData } from './helpers/local.mjs';

let f, adult, child, free;
before(async () => {
  await startServer();
  f = makeFixture({ published: true, types: [['Adult', 1200], ['Child', 600], ['Under 5', 0]] });
  [adult, child, free] = f.types;
});
after(() => { cleanup(f); stopServer(); });
afterEach(() => { if (f) checkTicketData(f.event.id); }); // the ticket data stays consistent (checked in the database)
const text = async (r) => (await r.text()).replace(/ data-astro-source-[a-z]+="[^"]*"/g, '');
const page = async (path, cookie) => text(await fetch(BASE + path, { redirect: 'manual', headers: cookie ? { Cookie: cookie } : {} }));
const setTypes = (rows) => edit(f, { action: 'tix-types', event: f.event.id, types: rows });

test('the Where it’s sold choice is saved; free types stay paper only', async () => {
  const r = await setTypes([
    { id: adult.id, name: 'Adult', note: '', price: 1200 },
    { id: child.id, name: 'Child', note: 'Ages 5–12', price: 600, online: false },
    { id: free.id, name: 'Under 5', note: '', price: 0 },
  ]);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.types.map((t) => [t.name, t.online]), [['Adult', 1], ['Child', 0], ['Under 5', 1]]);
  const [rows] = sql(`SELECT name, online FROM ticket_types WHERE event_id = ${f.event.id} ORDER BY sort`);
  assert.deepEqual(rows.map((t) => t.online), [1, 0, 1]);

  const html = await page(`/events/${f.event.slug}`, f.cookie);
  assert.match(html, /Where it’s sold/);
  assert.match(html, /Sold online<\/strong><span class="on">[\s\S]*?Adult \$12<\/span><span class="paper">Paper only: Child, Under 5<\/span>/);
  // Child shows "Paper only" chosen; Under 5 is locked because it's free.
  const row = (id) => html.slice(html.indexOf(`data-type="${id}"`), html.indexOf('data-remove', html.indexOf(`data-type="${id}"`)));
  assert.match(row(child.id), /aria-checked="true" data-online="0"/);
  assert.match(row(adult.id), /aria-checked="true" data-online="1"/);
  assert.match(row(free.id), /data-locked/);
});

test('visitors: only Adult can be bought online; the paper-only types are named under it', async () => {
  const html = await page(`/events/${f.event.slug}`);
  assert.ok(html.includes(`name="q${adult.id}"`));
  assert.ok(!html.includes(`name="q${child.id}"`), 'no Child line online');
  assert.ok(!html.includes(`name="q${free.id}"`), 'no Under 5 line online');
  assert.match(html, /data-paper-only[\s\S]*?<strong>Child<\/strong> \(\$6 · Ages 5–12\) and <strong>Under 5<\/strong> \(free\) tickets are sold by band students and at the door\./);
});

test('checkout ignores a paper-only type, even when it’s put in the link', async () => {
  const email = `${f.tag}-buyer@example.com`;
  const body = new URLSearchParams({ [`q${adult.id}`]: '1', [`q${child.id}`]: '3', name: 'Test Buyer', email, phone: '', seller: '' });
  const r = await fetch(`${BASE}/events/${f.event.slug}/checkout`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', Origin: BASE }, body });
  assert.equal(r.status, 303);
  const [[o]] = sql(`SELECT qty, amount, items FROM ticket_orders WHERE event_id = ${f.event.id} AND email = '${email}'`);
  assert.equal(o.qty, 1);
  assert.equal(o.amount, 1200);
  assert.deepEqual(JSON.parse(o.items), [{ t: adult.id, q: 1, p: 1200 }]);
});

test('a direct GiveButter purchase gets the type sold online, not a paper-only one', async () => {
  // Child first in the list: the direct buy must still be Adult.
  await setTypes([
    { id: child.id, name: 'Child', note: 'Ages 5–12', price: 600, online: false },
    { id: adult.id, name: 'Adult', note: '', price: 1200 },
    { id: free.id, name: 'Under 5', note: '', price: 0 },
  ]);
  const r = await webhook({ event: 'transaction.succeeded', data: { id: `${f.tag}-direct`, campaign_code: f.event.gb_code, email: `${f.tag}-d@example.com`, first_name: 'Direct', last_name: 'Buyer', amount: 24, line_items: [{ type: 'ticket', quantity: 2 }] } });
  assert.equal(r.status, 200, r.text);
  const [rows] = sql(`SELECT type_id, price FROM tickets WHERE event_id = ${f.event.id} AND order_id = (SELECT id FROM ticket_orders WHERE gb_tid = '${f.tag}-direct')`);
  assert.deepEqual(rows.map((t) => [t.type_id, t.price]), [[adult.id, 1200], [adult.id, 1200]]);
});

test('every type paper only: nothing sold online, and editors and visitors are told', async () => {
  await setTypes([
    { id: adult.id, name: 'Adult', note: '', price: 1200, online: false },
    { id: child.id, name: 'Child', note: 'Ages 5–12', price: 600, online: false },
    { id: free.id, name: 'Under 5', note: '', price: 0 },
  ]);
  const ed = await page(`/events/${f.event.slug}`, f.cookie);
  assert.match(ed, /Every ticket type is paper only, so there’s nothing to sell online\./);
  assert.match(ed, /None: every type is paper only/);
  const pub = await page(`/events/${f.event.slug}`);
  assert.match(pub, /Tickets are sold by band students and at the door\./);
  assert.doesNotMatch(pub, /data-paper-only/);
  // Paper-only types are still made and printed on paper tickets (each ticket shows its type).
  const made = await edit(f, { action: 'tix-blocks', event: f.event.id, students: [f.students[0].id], types: [{ id: adult.id, n: 1 }, { id: child.id, n: 1 }, { id: free.id, n: 1 }] });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  const print = await page(`/events/${f.event.slug}/tickets/print?block=${made.body.blocks[0]}`, f.cookie);
  for (const n of ['Adult', 'Child', 'Under 5']) assert.ok(print.includes(n), `${n} on the printed ticket`);
});
