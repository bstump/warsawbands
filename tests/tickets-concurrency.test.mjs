/**
 * Many GiveButter webhooks (and editors making ticket blocks) at the same moment: every request succeeds, no two
 * tickets share a number, every order gets exactly its tickets, and repeated deliveries add nothing.
 * Runs against the local dev server and local database: `npm test`.
 */
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, stopServer, makeFixture, cleanup, sql, q, edit, webhook, hex32, checkTicketData } from './helpers/local.mjs';

let f;
before(async () => { await startServer(); f = makeFixture(); });
after(() => { cleanup(f); stopServer(); });
afterEach(() => { if (f) checkTicketData(f.event.id); }); // the ticket data stays consistent (checked in the database)

const ORDERS = 20;

test('webhooks, duplicate deliveries and new blocks all at once', async () => {
  const [adult, child] = f.types;
  const [one, two] = f.students;
  const items = JSON.stringify([{ t: adult.id, q: 2, p: adult.price }, { t: child.id, q: 1, p: child.price }]);
  const total = 2 * adult.price + child.price;
  // Pending orders, as checkout makes them: 2 Adult + 1 Child; every third one credited to a student.
  const orders = Array.from({ length: ORDERS }, (_, i) => ({ token: hex32(), email: `${f.tag}-${i}@example.com`, seller: i % 3 === 0 ? one.id : null }));
  sql(orders.map((o, i) => `INSERT INTO ticket_orders (event_id, token, name, email, qty, amount, seller_id, items)
    VALUES (${f.event.id}, ${q(o.token)}, ${q('Buyer ' + i)}, ${q(o.email)}, 3, ${total}, ${q(o.seller)}, ${q(items)});`).join('\n'));

  const paid = (id, o) => ({ event: 'transaction.succeeded', data: { id, campaign_code: f.event.gb_code, email: o.email, first_name: 'Test', last_name: 'Buyer', amount: total / 100, utm_parameters: { utm_content: o.token } } });
  const direct = { event: 'transaction.succeeded', data: { id: `${f.tag}-direct`, campaign_code: f.event.gb_code, email: `${f.tag}-direct@example.com`, first_name: 'Direct', last_name: 'Buyer', amount: (2 * adult.price) / 100, line_items: [{ type: 'ticket', quantity: 2 }] } };

  const jobs = [
    ...orders.map((o, i) => () => webhook(paid(`${f.tag}-tx${i}`, o))),
    ...orders.slice(0, ORDERS / 2).map((o, i) => () => webhook(paid(`${f.tag}-tx${i}`, o))),   // the same payments again
    ...[1, 2, 3].map(() => () => webhook(direct)),                                              // bought on GiveButter directly, sent 3 times
    ...[1, 2].map(() => () => edit(f, { action: 'tix-blocks', event: f.event.id, students: [one.id, two.id], per: 5 })),
  ].sort(() => Math.random() - 0.5);
  const results = await Promise.all(jobs.map((j) => j()));
  assert.deepEqual(results.filter((r) => r.status !== 200), [], 'every request succeeds');

  const [dupes, perOrder, [counts], directOrders, blocks] = sql(`
    SELECT no, COUNT(*) c FROM tickets WHERE event_id = ${f.event.id} GROUP BY no HAVING c > 1;
    SELECT o.id, o.status, o.seller_id, COUNT(t.id) n, SUM(t.type_id = ${adult.id}) adult, SUM(t.type_id = ${child.id}) child,
        SUM(t.seller_id IS NOT o.seller_id) wrong_seller, SUM(t.block_id IS NOT NULL) from_block
      FROM ticket_orders o LEFT JOIN tickets t ON t.order_id = o.id WHERE o.token IN (${orders.map((o) => q(o.token)).join(',')}) GROUP BY o.id;
    SELECT COUNT(*) n, COUNT(DISTINCT no) distinct_nos, MIN(no) lo, MAX(no) hi FROM tickets WHERE event_id = ${f.event.id};
    SELECT o.id, COUNT(t.id) n FROM ticket_orders o LEFT JOIN tickets t ON t.order_id = o.id WHERE o.event_id = ${f.event.id} AND o.email = ${q(`${f.tag}-direct@example.com`)} GROUP BY o.id;
    SELECT b.id, b.student_id, b.first_no, b.last_no, COUNT(t.id) n, MIN(t.no) lo, MAX(t.no) hi, SUM(t.seller_id IS NOT b.student_id) wrong
      FROM ticket_blocks b LEFT JOIN tickets t ON t.block_id = b.id WHERE b.event_id = ${f.event.id} GROUP BY b.id;`);

  assert.equal(dupes.length, 0, 'no ticket number is used twice');
  assert.equal(perOrder.length, ORDERS);
  for (const o of perOrder) {
    assert.equal(o.status, 'paid');
    assert.deepEqual([o.n, o.adult, o.child], [3, 2, 1], `order ${o.id} has exactly 2 Adult + 1 Child`);
    assert.equal(o.wrong_seller, 0, 'online tickets are credited to the order’s student');
    assert.equal(o.from_block, 0, 'online tickets never come out of a student’s block');
  }
  assert.deepEqual(directOrders.map((d) => d.n), [2], 'a direct GiveButter buy delivered 3 times makes one order with 2 tickets');
  assert.equal(blocks.length, 4, 'both "make blocks" requests made their 2 blocks');
  for (const b of blocks) {
    assert.deepEqual([b.n, b.lo, b.hi, b.wrong], [5, b.first_no, b.last_no, 0], `block ${b.id} has its 5 numbered tickets for its student`);
    assert.equal(b.last_no - b.first_no, 4);
  }
  const expected = ORDERS * 3 + 2 + 4 * 5;
  assert.deepEqual([counts.n, counts.distinct_nos, counts.lo, counts.hi], [expected, expected, 1, expected], 'tickets are numbered 1…N with no gaps or repeats');
});

test('a payment delivered again later adds nothing', async () => {
  const [adult] = f.types;
  const o = { token: hex32(), email: `${f.tag}-later@example.com` };
  sql(`INSERT INTO ticket_orders (event_id, token, name, email, qty, amount, items) VALUES (${f.event.id}, ${q(o.token)}, 'Later Buyer', ${q(o.email)}, 1, ${adult.price}, ${q(JSON.stringify([{ t: adult.id, q: 1, p: adult.price }]))});`);
  const pay = { event: 'transaction.succeeded', data: { id: `${f.tag}-later`, campaign_code: f.event.gb_code, email: o.email, amount: adult.price / 100, utm_parameters: { utm_content: o.token } } };
  assert.equal((await webhook(pay)).status, 200);
  assert.equal((await webhook(pay)).status, 200);
  const [[r]] = sql(`SELECT COUNT(*) n FROM tickets t JOIN ticket_orders o ON o.id = t.order_id WHERE o.token = ${q(o.token)};`);
  assert.equal(r.n, 1);
});
