// Manage → Students (Bobbie, Dec 17, 2026): one way to add students, the list (one name per line) at the top; Enter
// starts a new line; "Assign [− 5 +] tickets to each student" also makes a block for each new student for the event page's
// event; the Students tab is only on event pages
// (API + real browser; local dev server + local D1; makes and removes its own data).
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { BASE, sql, q, startServer, stopServer, makeFixture, cleanup, edit, launchBrowser, checkTicketData } from './helpers/local.mjs';

let f, browser, page;
before(async () => { await startServer(); f = makeFixture({ types: [['Adult', 1200], ['Child', 600]], limit: 60 }); });
after(async () => { await browser?.close(); cleanup(f); stopServer(); });
afterEach(() => { if (f) checkTicketData(f.event.id); }); // the ticket data stays consistent (checked in the database)
const name = (s) => `${f.tag} ${s}`; // cleanup removes students named "<tag> …"
/**
 * Checks the database itself after students are added with blocks: every name went in exactly once, each of those
 * students has exactly one new block holding exactly the asked-for tickets of each type (with the type's price), the
 * block's tickets are its own run of numbers credited to that student, and no ticket number or code repeats, in this
 * batch or against the tickets already there.
 */
function checkAdded(names, mix /* [{ type, n }] */, blockIds) {
  const per = mix.reduce((k, m) => k + m.n, 0);
  // One trip to the database for everything this checks.
  const [studs, blks, tix, [dup], [overlap]] = sql(`
    SELECT id, name FROM students WHERE name IN (${names.map(q).join(',')});
    SELECT id, student_id, first_no, last_no FROM ticket_blocks WHERE id IN (${blockIds.join(',')});
    SELECT block_id, no, type_id, price, seller_id, void, sold_at FROM tickets WHERE block_id IN (${blockIds.join(',')}) ORDER BY no;
    SELECT (SELECT COUNT(*) - COUNT(DISTINCT no) FROM tickets WHERE event_id = ${f.event.id}) AS no_dups,
           (SELECT COUNT(*) - COUNT(DISTINCT code) FROM tickets) AS code_dups;
    SELECT COUNT(*) AS n FROM ticket_blocks a JOIN ticket_blocks b ON a.event_id = b.event_id AND a.id < b.id
      AND a.first_no <= b.last_no AND b.first_no <= a.last_no WHERE a.event_id = ${f.event.id};`);
  assert.equal(blks.length, names.length, 'one new block per student');
  for (const [i, nm] of names.entries()) {
    const st = studs.filter((x) => x.name === nm);
    assert.equal(st.length, 1, `${nm} added exactly once`);
    const b = blks.filter((x) => x.student_id === st[0].id);
    assert.equal(b.length, 1, `${nm} has one new block`);
    assert.equal(b[0].id, blockIds[i], 'blocks come back in the list’s order');
    const t = tix.filter((x) => x.block_id === b[0].id);
    assert.equal(t.length, per, `${nm} has exactly ${per} tickets`);
    for (const m of mix) {
      const mine = t.filter((x) => x.type_id === m.type.id);
      assert.equal(mine.length, m.n, `${nm}: ${m.n} ${m.type.name}`);
      assert.ok(mine.every((x) => x.price === m.type.price), `${nm}: ${m.type.name} tickets priced ${m.type.price}`);
    }
    assert.ok(t.every((x) => x.seller_id === st[0].id && !x.void && !x.sold_at), `${nm}: credited to them, unsold, not void`);
    assert.deepEqual(t.map((x) => x.no), Array.from({ length: per }, (_, k) => b[0].first_no + k), `${nm}: one run of numbers`);
    assert.equal(b[0].last_no, b[0].first_no + per - 1);
  }
  assert.equal(dup.no_dups, 0, 'no ticket number used twice in the event');
  assert.equal(dup.code_dups, 0, 'no ticket code used twice anywhere');
  assert.equal(overlap.n, 0, 'no two blocks share numbers');
}
const blocksOf = () => sql(`SELECT b.id, b.first_no, b.last_no, s.name FROM ticket_blocks b JOIN students s ON s.id = b.student_id WHERE b.event_id = ${f.event.id} ORDER BY b.first_no`)[0];

test('on an event page the Students tab gets that event (if it sells tickets) and its ticket types', async () => {
  const r = await edit(f, { action: 'tix-students', event: f.event.id });
  assert.equal(r.body.event.id, f.event.id);
  assert.deepEqual(r.body.event.types.map((t) => [t.name, t.price]), [['Adult', 1200], ['Child', 600]], 'every ticket type, nothing hard-coded');
  assert.equal((await edit(f, { action: 'tix-students' })).body.event, null);
  sql(`UPDATE events SET tix_on = 0 WHERE id = ${f.event.id}`);
  assert.equal((await edit(f, { action: 'tix-students', event: f.event.id })).body.event, null, 'no tickets, no blocks');
  sql(`UPDATE events SET tix_on = 1 WHERE id = ${f.event.id}`);
});

test('adding a list with blocks: each new student gets a block of that many tickets (the first type), numbered on', async () => {
  const r = await edit(f, { action: 'tix-student-import', text: `${name('Ann Lee')}\n\n  ${name('Bo Diaz')}  \n`, blocks: { event: f.event.id, n: 5 } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.n, 2);
  assert.equal(r.body.blocks.length, 2);
  assert.deepEqual(blocksOf().map((b) => [b.name, b.first_no, b.last_no]), [[name('Ann Lee'), 1, 5], [name('Bo Diaz'), 6, 10]]);
  const [[{ n, types }]] = sql(`SELECT COUNT(*) AS n, GROUP_CONCAT(DISTINCT type_id) AS types FROM tickets WHERE event_id = ${f.event.id}`);
  assert.deepEqual([n, Number(types)], [10, f.types[0].id]);
  checkAdded([name('Ann Lee'), name('Bo Diaz')], [{ type: f.types[0], n: 5 }], r.body.blocks);
});

test('a count per ticket type: each block is that mix, numbered by type in the types’ order', async () => {
  const r = await edit(f, { action: 'tix-student-import', text: name('Mix Kid'), blocks: { event: f.event.id, types: [{ id: f.types[1].id, n: 2 }, { id: f.types[0].id, n: 3 }] } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  checkAdded([name('Mix Kid')], [{ type: f.types[0], n: 3 }, { type: f.types[1], n: 2 }], r.body.blocks);
  const [rows] = sql(`SELECT no, type_id, price FROM tickets WHERE block_id = ${r.body.blocks[0]} ORDER BY no`);
  assert.deepEqual(rows.map((t) => [t.no, t.type_id, t.price]), [[11, f.types[0].id, 1200], [12, f.types[0].id, 1200], [13, f.types[0].id, 1200], [14, f.types[1].id, 600], [15, f.types[1].id, 600]]);
  sql(`DELETE FROM tickets WHERE block_id = ${r.body.blocks[0]}; DELETE FROM ticket_blocks WHERE id = ${r.body.blocks[0]};`);
});

test('a bigger list: 12 students × 4 tickets (2 Adult, 2 Child) all go in, none overlapping', async () => {
  const names = Array.from({ length: 12 }, (_, i) => name(`Batch ${String(i + 1).padStart(2, '0')}`));
  const before = sql(`SELECT COUNT(*) AS n FROM tickets WHERE event_id = ${f.event.id}`)[0][0].n;
  const r = await edit(f, { action: 'tix-student-import', text: names.join('\n'), blocks: { event: f.event.id, types: [{ id: f.types[0].id, n: 2 }, { id: f.types[1].id, n: 2 }] } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.n, r.body.blocks.length], [12, 12]);
  checkAdded(names, [{ type: f.types[0], n: 2 }, { type: f.types[1], n: 2 }], r.body.blocks);
  assert.equal(sql(`SELECT COUNT(*) AS n FROM tickets WHERE event_id = ${f.event.id}`)[0][0].n, before + 48, 'exactly 48 new tickets, nothing extra');
  // Leave the numbers as the later tests expect them.
  sql(`DELETE FROM tickets WHERE block_id IN (${r.body.blocks.join(',')}); DELETE FROM ticket_blocks WHERE id IN (${r.body.blocks.join(',')});`);
});

test('a list without blocks only adds the students', async () => {
  const r = await edit(f, { action: 'tix-student-import', text: name('Cy Park') });
  assert.deepEqual([r.status, r.body.n, r.body.blocks.length], [200, 1, 0]);
  assert.equal(blocksOf().length, 2);
});

test('a bad count or going over the ticket limit adds nobody', async () => {
  const tixBefore = sql(`SELECT COUNT(*) AS n FROM tickets`)[0][0].n, blocksBefore = sql(`SELECT COUNT(*) AS n FROM ticket_blocks`)[0][0].n;
  for (const blocks of [{ event: f.event.id, n: 0 }, { event: f.event.id, n: 501 }, { event: f.event.id, n: 30 }, { event: 999999, n: 5 },
    { event: f.event.id, types: [{ id: f.types[0].id, n: 0 }] }, { event: f.event.id, types: [{ id: 999999, n: 2 }] }]) {
    const r = await edit(f, { action: 'tix-student-import', text: `${name('Nope One')}\n${name('Nope Two')}`, blocks });
    assert.equal(r.status, 400, JSON.stringify(blocks));
  }
  const [[{ n }]] = sql(`SELECT COUNT(*) AS n FROM students WHERE name LIKE ${q(name('Nope %'))}`);
  assert.equal(n, 0);
  assert.equal(sql(`SELECT COUNT(*) AS n FROM tickets`)[0][0].n, tixBefore, 'no tickets made');
  assert.equal(sql(`SELECT COUNT(*) AS n FROM ticket_blocks`)[0][0].n, blocksBefore, 'no blocks made');
});

test('there is no single "add a student" any more', async () => {
  assert.equal((await edit(f, { action: 'tix-student-add', name: name('Solo') })).status, 400);
});

test('in the browser: the list is at the top, Enter makes a new line, and a count per ticket type makes the blocks', async () => {
  browser = await launchBrowser();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx.addCookies([{ name: 'wb_session', value: f.token, url: BASE }]);
  page = await ctx.newPage();
  await page.goto(`${BASE}/events/${f.event.slug}`, { waitUntil: 'networkidle' });
  await page.locator('[data-manage]').click();
  await page.locator('.mtabs [data-tab="students"]').click();
  const form = page.locator('[data-import-form]');
  await form.waitFor();
  assert.equal(await page.locator('.mbody [data-add], .mbody [data-import]').count(), 0, 'no single add and no Import list button');
  assert.equal(await form.isVisible(), true);

  const ta = form.locator('textarea');
  await ta.click();
  await page.keyboard.type(name('Dee Fox'));
  await page.keyboard.press('Enter');
  await page.keyboard.type(name('Eli Gray'));
  assert.equal(await ta.inputValue(), `${name('Dee Fox')}\n${name('Eli Gray')}`, 'Enter started a new line');
  const [[{ n: none }]] = sql(`SELECT COUNT(*) AS n FROM students WHERE name LIKE ${q(name('Dee%'))}`);
  assert.equal(none, 0, 'Enter did not send the form');

  const types = form.locator('.mtype');
  assert.deepEqual((await types.allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').replace(/^− \+ /, '')), ['Adult $12', 'Child $6'], 'a line for each ticket type');
  assert.deepEqual(await types.locator('input').evaluateAll((els) => els.map((e) => e.value)), ['0', '0'], 'every type starts at 0');
  assert.equal(await form.locator('[name=blocks]').isChecked(), false);
  assert.equal(await form.locator('[data-go]').isDisabled(), false, 'adding students alone is fine');
  await form.locator('[name=blocks]').check();
  assert.equal(await form.locator('[data-go]').isDisabled(), true, 'Assign ticked with every type at 0: the button is disabled');
  assert.equal(await form.locator('[data-go]').innerText(), 'Add 2 students and 2 blocks');
  await form.locator('[name=blocks]').uncheck();
  assert.equal(await form.locator('[data-go]').isDisabled(), false);
  assert.equal(await form.locator('[name=event], select').count(), 0, 'no event to pick: it’s this page’s event');
  await types.nth(1).locator('[data-d="1"]').click();
  await types.nth(1).locator('[data-d="1"]').click();
  for (let i = 0; i < 3; i++) await types.nth(0).locator('[data-d="1"]').click();
  await types.nth(0).locator('[data-d="-1"]').click();
  await types.nth(0).locator('[data-d="1"]').click();
  assert.equal(await form.locator('[name=blocks]').isChecked(), true, 'using a +/− box ticks Assign');
  assert.equal(await form.locator('[data-go]').innerText(), 'Add 2 students and 2 blocks of 5');

  const sectionBefore = await page.locator('[data-panel=blocks] tbody tr').count();
  await form.locator('[data-go]').click();
  const done = page.locator('.mdone');
  await done.waitFor();
  assert.match(await done.innerText(), /Added 2 students and made 2 blocks of 5 \(3 Adult · 2 Child\) for Test Event\./);
  assert.match(await done.locator('a').getAttribute('href'), new RegExp(`/events/${f.event.slug}/tickets/print\\?block=\\d+,\\d+$`));
  assert.deepEqual(blocksOf().slice(-2).map((b) => [b.name, b.first_no, b.last_no]), [[name('Dee Fox'), 11, 15], [name('Eli Gray'), 16, 20]]);
  const made = blocksOf().slice(-2).map((b) => b.id);
  checkAdded([name('Dee Fox'), name('Eli Gray')], [{ type: f.types[0], n: 3 }, { type: f.types[1], n: 2 }], made);
  // The Tickets section behind the panel shows the new blocks without a reload.
  await page.waitForFunction((k) => document.querySelectorAll('[data-panel=blocks] tbody tr').length === k, sectionBefore + 2);
});

test('the Students tab is only in Manage on an event page', async () => {
  for (const path of ['/', '/events', '/sponsors']) {
    await page.goto(BASE + path, { waitUntil: 'load' });
    await page.locator('[data-manage]').click();
    await page.locator('.mtabs [data-tab="drafts"]').waitFor();
    assert.equal(await page.locator('.mtabs [data-tab="students"]').count(), 0, path);
  }
  await page.goto(`${BASE}/events/${f.event.slug}`, { waitUntil: 'networkidle' });
  await page.locator('[data-manage]').click();
  assert.equal(await page.locator('.mtabs [data-tab="students"]').count(), 1);
});
