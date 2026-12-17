// GiveButter sends the campaign's short code ("UH6JD1") in a payment; the event keeps the last part of the campaign
// link, which for GiveButter's default links is "<name>-<code>" ("fish-fry-2026-test-uh6jd1"). Both forms find the
// event (Dec 17, 2026: a real test payment was ignored as "not a ticket campaign" because only an exact match counted).
// Checked in the database. Local test server + test D1; makes and removes its own data.
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { sql, q, startServer, stopServer, makeFixture, cleanup, webhook, checkTicketData } from './helpers/local.mjs';

let f, adult, code, slug;
before(async () => {
  await startServer();
  f = makeFixture({ types: [['Adult', 1200]] });
  [adult] = f.types;
  code = f.tag.replace(/[^a-z0-9]/g, '').slice(-6); // a made-up short code, unique to this run
  slug = `fish-fry-test-${code}`;
  sql(`UPDATE events SET gb_url = ${q('https://givebutter.com/' + slug)}, gb_code = ${q(slug)} WHERE id = ${f.event.id};`);
});
after(() => { cleanup(f); stopServer(); });
afterEach(() => checkTicketData(f.event.id));

const order = (s) => {
  const token = (f.tag.replace(/[^0-9a-f]/g, '') + s.repeat(32)).slice(0, 32);
  const email = `${f.tag}-${s}@example.com`;
  sql(`INSERT INTO ticket_orders (event_id, token, name, email, qty, amount, items) VALUES (${f.event.id}, ${q(token)}, 'Code Buyer', ${q(email)}, 1, ${adult.price}, ${q(JSON.stringify([{ t: adult.id, q: 1, p: adult.price }]))});`);
  return { token, email };
};
const pay = (o, campaign, id) => webhook({ event: 'transaction.succeeded', data: { id: `${f.tag}-${id}`, campaign_code: campaign, email: o.email, first_name: 'Code', last_name: 'Buyer', amount: adult.price / 100, utm_parameters: { utm_content: o.token } } });
const state = (o) => sql(`SELECT o.status, o.gb_tid, (SELECT COUNT(*) FROM tickets t WHERE t.order_id = o.id AND t.void = 0) AS n FROM ticket_orders o WHERE o.token = ${q(o.token)};`)[0][0];
const all = () => sql(`SELECT * FROM ticket_orders WHERE event_id = ${f.event.id} ORDER BY id; SELECT * FROM tickets WHERE event_id = ${f.event.id} ORDER BY id;`);

test('a code that isn’t this campaign’s (or only part of its last word) is ignored, and nothing changes', async () => {
  const o = order('a');
  const before = all();
  for (const [campaign, id] of [['zzz999', 'x1'], [code.slice(1), 'x2'], [`fish-fry-test-${code}x`, 'x3'], ['', 'x4'], ["x' OR 1=1 --", 'x5']]) {
    const r = await pay(o, campaign, id);
    assert.equal(r.status, 200);
    assert.equal(r.text, 'not a ticket campaign', JSON.stringify(campaign));
  }
  assert.deepEqual(all(), before, 'no order or ticket changed');
});

test('GiveButter’s short code, in capitals, finds the event whose link ends in “-<code>”: the order is paid with its ticket', async () => {
  const o = order('b');
  const r = await pay(o, code.toUpperCase(), 'short');
  assert.equal(r.status, 200, r.text);
  assert.equal(r.text, 'ok');
  assert.deepEqual(state(o), { status: 'paid', gb_tid: `${f.tag}-short`, n: 1 });
  const [[t]] = sql(`SELECT t.type_id, t.price, t.sold_at IS NOT NULL AS sold FROM tickets t JOIN ticket_orders o ON o.id = t.order_id WHERE o.token = ${q(o.token)}`);
  assert.deepEqual(t, { type_id: adult.id, price: adult.price, sold: 1 });
  // Delivered again: nothing more.
  const again = await pay(o, code.toUpperCase(), 'short');
  assert.equal(again.text, 'already done');
  assert.equal(state(o).n, 1);
});

test('the whole link name still works too', async () => {
  const o = order('c');
  const r = await pay(o, slug, 'full');
  assert.equal(r.text, 'ok');
  assert.deepEqual(state(o), { status: 'paid', gb_tid: `${f.tag}-full`, n: 1 });
});
