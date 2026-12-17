// Load test for online ordering (Bobbie, Dec 17, 2026): many buyers check out at a steady rate (default 5 a second,
// 50 orders), then GiveButter's webhooks arrive at the same rate, without waiting for each other, with the messy parts
// of real life mixed in: deliveries repeated at the same moment, short payments paid off later, overpayments
// (donations), seller codes. Everything is checked in the database: one order per buyer, every order paid with exactly
// the tickets it bought (types, prices, seller), ticket numbers 1…N with no gaps or repeats, codes unique, each
// GiveButter payment counted once, no server errors. In the middle of it, editors make paper ticket blocks for the
// students and record paper sales: an online sale never takes a student's assigned tickets (or their numbers), and
// online sales credited to a student are counted on top of their block.
// Scale it up: LOAD_RATE=20 LOAD_ORDERS=500 npm test -- tests/load-orders.test.mjs
// Local test server + test D1; makes and removes its own data.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { BASE, sql, q, startServer, stopServer, makeFixture, cleanup, edit, webhook, checkTicketData } from './helpers/local.mjs';

const RATE = Number(process.env.LOAD_RATE || 5), N = Number(process.env.LOAD_ORDERS || 50);
let f, adult, child;
before(async () => {
  await startServer();
  f = makeFixture({ types: [['Adult', 1200], ['Child', 600]], limit: null, published: true });
  [adult, child] = f.types;
});
after(() => { cleanup(f); stopServer(); });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Start fn(i) for i = 0…n-1 at `rate` a second, each without waiting for the ones before (like real traffic). */
async function atRate(n, rate, fn) {
  const t0 = Date.now(), runs = [];
  for (let i = 0; i < n; i++) {
    const wait = t0 + (i * 1000) / rate - Date.now();
    if (wait > 0) await sleep(wait);
    const s = Date.now();
    runs.push(Promise.resolve(fn(i)).then((r) => ({ ...r, ms: Date.now() - s }), (e) => ({ error: String(e), ms: Date.now() - s })));
  }
  return Promise.all(runs);
}
const pct = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]; };
const report = (label, rs) => console.log(`  ${label}: ${rs.length} at ${RATE}/s · median ${pct(rs.map((r) => r.ms), 50)} ms · 95% ${pct(rs.map((r) => r.ms), 95)} ms · slowest ${Math.max(...rs.map((r) => r.ms))} ms`);

// Each buyer: 1–4 Adult and 0–3 Child, every 3rd with a seller code, every 4th adds a donation.
const buyers = Array.from({ length: N }, (_, i) => ({
  i, email: `${f?.tag ?? 'x'}-b${i}@example.com`, a: 1 + (i % 4), c: i % 4 === 0 ? 0 : (i * 7) % 4,
  seller: i % 3 === 0 ? i % 2 : null, donation: i % 4 === 1 ? 5 + (i % 3) * 5 : 0,
}));
const due = (b) => b.a * 1200 + b.c * 600;

test(`${N} buyers check out at ${RATE} a second: one pending order each, with the right items, amount and seller`, async () => {
  for (const b of buyers) b.email = `${f.tag}-b${b.i}@example.com`;
  const rs = await atRate(N, RATE, async (i) => {
    const b = buyers[i];
    const r = await fetch(`${BASE}/events/${f.event.slug}/checkout`, {
      method: 'POST', redirect: 'manual',
      headers: { Origin: BASE, 'cf-connecting-ip': `${f.tag}-ip${i}`, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ [`q${adult.id}`]: String(b.a), [`q${child.id}`]: String(b.c), name: `Buyer ${i}`, email: b.email, phone: '',
        seller: b.seller === null ? '' : f.students[b.seller].code, donation: b.donation ? String(b.donation) : '' }),
    });
    b.token = r.headers.get('location')?.match(/\/tickets\/([0-9a-f]{32})/)?.[1];
    return { status: r.status };
  });
  report('checkouts', rs);
  assert.deepEqual(rs.filter((r) => r.status !== 303), [], 'every checkout went through');
  const [orders] = sql(`SELECT * FROM ticket_orders WHERE event_id = ${f.event.id} ORDER BY id`);
  assert.equal(orders.length, N, 'exactly one order per buyer');
  for (const b of buyers) {
    const o = orders.find((x) => x.token === b.token);
    assert.ok(o, `buyer ${b.i} has an order`);
    assert.deepEqual([o.email, o.status, o.qty, o.amount, o.seller_id], [b.email, 'pending', b.a + b.c, due(b) + b.donation * 100, b.seller === null ? null : f.students[b.seller].id], `buyer ${b.i}`);
    assert.deepEqual(JSON.parse(o.items), [{ t: adult.id, q: b.a, p: 1200 }, ...(b.c ? [{ t: child.id, q: b.c, p: 600 }] : [])]);
  }
  assert.equal(sql(`SELECT COUNT(*) AS n FROM tickets WHERE event_id = ${f.event.id}`)[0][0].n, 0, 'no tickets before payment');
});

test(`GiveButter confirms all ${N} at ${RATE} a second, with repeats, short payments and extra gifts: exactly the right tickets`, async () => {
  // Every 5th is delivered twice at the same moment; every 7th (with 2+ tickets) pays $6 short and pays the rest later; every 6th gives $3 extra.
  const deliveries = buyers.map((b) => {
    const full = due(b) + b.donation * 100;
    const paid = b.i % 7 === 3 && b.a + b.c > 1 ? full - 600 : b.i % 6 === 5 ? full + 300 : full;
    return { b, paid, body: { event: 'transaction.succeeded', data: { id: `${f.tag}-tx${b.i}`, campaign_code: f.event.gb_code, email: b.email, amount: paid / 100, utm_parameters: { utm_content: b.token } } } };
  });
  // While the webhooks arrive: a third of the way in, each student gets a block (8 Adult + 4 Child); two thirds in,
  // Student One gets a second block and the editors record 5 paper sales in Student One's first block.
  const span = (N / RATE) * 1000;
  const paper = (async () => {
    await sleep(span / 3);
    const r1 = await edit(f, { action: 'tix-blocks', event: f.event.id, students: f.students.map((s) => s.id), types: [{ id: adult.id, n: 8 }, { id: child.id, n: 4 }] });
    assert.equal(r1.status, 200, JSON.stringify(r1.body));
    await sleep(span / 3);
    const r2 = await edit(f, { action: 'tix-blocks', event: f.event.id, students: [f.students[0].id], types: [{ id: adult.id, n: 8 }, { id: child.id, n: 4 }] });
    assert.equal(r2.status, 200, JSON.stringify(r2.body));
    const [mine] = sql(`SELECT id, type_id FROM tickets WHERE block_id = ${r1.body.blocks[0]} ORDER BY no LIMIT 5`);
    const r3 = await edit(f, { action: 'tix-block-sales', block: r1.body.blocks[0], rows: mine.map((t, k) => ({ id: t.id, sold: true, name: `Paper ${k}`, contact: '', paid_by: 'cash', type_id: t.type_id })) });
    assert.equal(r3.status, 200, JSON.stringify(r3.body));
    return { blocks: [...r1.body.blocks, ...r2.body.blocks], paperSold: mine.map((t) => t.id) };
  })();
  const [rs, made] = await Promise.all([atRate(N, RATE, async (i) => {
    const d = deliveries[i];
    const rr = await Promise.all(Array.from({ length: d.b.i % 5 === 2 ? 2 : 1 }, () => webhook(d.body)));
    return { status: Math.max(...rr.map((r) => r.status)), texts: rr.map((r) => r.text) };
  }), paper]);
  report('webhooks', rs);
  assert.deepEqual(rs.filter((r) => r.status !== 200 || r.error), [], 'no webhook failed');

  // The short ones pay what's left (their "Pay the rest" link), all at once.
  const shorts = deliveries.filter((d) => d.paid < due(d.b) + d.b.donation * 100);
  const short = sql(`SELECT token, short FROM ticket_orders WHERE event_id = ${f.event.id} AND short IS NOT NULL`)[0];
  // $6 short of tickets + donation: when the donation covers it, nothing is owed.
  assert.deepEqual(short.map((s) => s.token).sort(), shorts.filter((d) => d.b.donation < 6).map((d) => d.b.token).sort(), 'owed tickets only where the money ran out before the tickets');
  const top = await Promise.all(short.map((s) => {
    const owe = JSON.parse(s.short).reduce((n, x) => n + x.q * x.p, 0);
    const d = deliveries.find((x) => x.b.token === s.token);
    d.topUp = owe;
    return webhook({ event: 'transaction.succeeded', data: { id: `${f.tag}-top${d.b.i}`, campaign_code: f.event.gb_code, email: d.b.email, amount: owe / 100, utm_parameters: { utm_content: d.b.token } } });
  }));
  assert.ok(top.every((r) => r.status === 200 && /^topped up: \d+ more$/.test(r.text)), JSON.stringify(top.map((r) => r.text)));

  // Every order: paid, every ticket it bought, right types/prices/seller; amount = what GiveButter sent.
  const [orders, tickets, gb] = sql(`SELECT * FROM ticket_orders WHERE event_id = ${f.event.id} ORDER BY id;
    SELECT * FROM tickets WHERE event_id = ${f.event.id} ORDER BY no;
    SELECT g.gb_id, g.order_id FROM ticket_gb_ids g JOIN ticket_orders o ON o.id = g.order_id WHERE o.event_id = ${f.event.id}`);
  assert.equal(orders.length, N, 'no extra orders (repeats and top-ups made none)');
  for (const d of deliveries) {
    const o = orders.find((x) => x.token === d.b.token);
    const t = tickets.filter((x) => x.order_id === o.id);
    assert.deepEqual([o.status, o.short, o.qty, t.length], ['paid', null, d.b.a + d.b.c, d.b.a + d.b.c], `buyer ${d.b.i}: paid, all tickets, nothing owed`);
    assert.equal(o.amount, d.paid + (d.topUp ?? 0), `buyer ${d.b.i}: amount is what was paid`);
    assert.deepEqual([t.filter((x) => x.type_id === adult.id && x.price === 1200).length, t.filter((x) => x.type_id === child.id && x.price === 600).length], [d.b.a, d.b.c]);
    assert.ok(t.every((x) => x.seller_id === o.seller_id && !x.void && x.sold_at && x.paid_by === 'card'), `buyer ${d.b.i}: tickets credited and sold`);
  }
  const online = buyers.reduce((n, b) => n + b.a + b.c, 0), total = online + 3 * 12;
  assert.deepEqual(tickets.map((t) => t.no), Array.from({ length: total }, (_, i) => i + 1), `ticket numbers 1–${total}, no gaps or repeats`);
  // Paper blocks: each exactly its 12 tickets (8 Adult then 4 Child) in its own number run, for its student; online
  // sales never landed in a block; only the 5 paper sales are sold in Student One's first block.
  const [blocks] = sql(`SELECT * FROM ticket_blocks WHERE event_id = ${f.event.id} ORDER BY id`);
  assert.deepEqual(blocks.map((b) => b.id), made.blocks);
  assert.deepEqual(blocks.map((b) => b.student_id), [f.students[0].id, f.students[1].id, f.students[0].id]);
  for (const b of blocks) {
    const bt = tickets.filter((t) => t.block_id === b.id);
    assert.equal(bt.length, 12, `block ${b.letter}: 12 tickets`);
    assert.deepEqual(bt.map((t) => t.no), Array.from({ length: 12 }, (_, k) => b.first_no + k), `block ${b.letter}: numbers ${b.first_no}–${b.last_no} in one run`);
    assert.equal(b.last_no, b.first_no + 11);
    assert.deepEqual(bt.map((t) => t.type_id), [...Array(8).fill(adult.id), ...Array(4).fill(child.id)]);
    assert.ok(bt.every((t) => t.seller_id === b.student_id && t.order_id === null && !t.void), `block ${b.letter}: the student's, no online order`);
    const sold = bt.filter((t) => t.sold_at).map((t) => t.id);
    assert.deepEqual(sold, b.id === made.blocks[0] ? made.paperSold : [], `block ${b.letter}: only the paper sales are sold`);
    assert.equal(tickets.filter((t) => t.order_id !== null && t.no >= b.first_no && t.no <= b.last_no).length, 0, `no online ticket inside block ${b.letter}'s numbers`);
  }
  assert.equal(tickets.filter((t) => t.order_id !== null).length, online, 'online tickets: exactly what was bought');
  assert.ok(tickets.filter((t) => t.order_id !== null).every((t) => t.block_id === null));
  // A student's credit: their block tickets plus the online tickets bought with their code, counted apart.
  for (const [k, st] of f.students.entries()) {
    const viaCode = buyers.filter((b) => b.seller === k).reduce((n, b) => n + b.a + b.c, 0);
    assert.equal(tickets.filter((t) => t.order_id !== null && t.seller_id === st.id).length, viaCode, `${st.name}: online tickets credited`);
    assert.equal(tickets.filter((t) => t.block_id !== null && t.seller_id === st.id).length, k === 0 ? 24 : 12, `${st.name}: block tickets untouched`);
  }
  assert.equal(new Set(tickets.map((t) => t.code)).size, total, 'ticket codes unique');
  assert.equal(new Set(gb.map((g) => g.gb_id)).size, gb.length, 'each GiveButter payment linked once');
  checkTicketData(f.event.id);
  console.log(`  ${N} orders, ${online} online + 36 paper tickets, ${shorts.length} short (${short.length} topped up), ${deliveries.filter((d) => d.b.i % 5 === 2).length} delivered twice`);
});

test('many buyers on one internet connection (school Wi-Fi, a phone carrier): how many can check out in a minute', async () => {
  // Checkout allows 6 orders a minute from one address (RL_FORM). Locally that binding is the same as on Cloudflare.
  const rs = [];
  for (let i = 0; i < 10; i++) {
    const r = await fetch(`${BASE}/events/${f.event.slug}/checkout`, { method: 'POST', redirect: 'manual',
      headers: { Origin: BASE, 'cf-connecting-ip': `${f.tag}-shared`, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ [`q${adult.id}`]: '1', name: `Wifi ${i}`, email: `${f.tag}-wifi${i}@example.com`, phone: '', seller: '', donation: '' }) });
    rs.push(r.status);
  }
  const ok = rs.filter((s) => s === 303).length;
  console.log(`  one shared address: ${ok} of 10 checkouts went through in a few seconds`);
  assert.equal(sql(`SELECT COUNT(*) AS n FROM ticket_orders WHERE event_id = ${f.event.id} AND email LIKE '%-wifi%'`)[0][0].n, ok, 'a refused checkout makes no order');
});
