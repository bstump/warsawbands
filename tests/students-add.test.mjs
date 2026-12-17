// Manage → Students (Bobbie, Dec 17, 2026): one way to add students, the list (one name per line) at the top; Enter
// starts a new line; "Assign [− 5 +] tickets to each student" also makes a block for each new student for the event page's
// event; the Students tab is only on event pages
// (API + real browser; local dev server + local D1; makes and removes its own data).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { BASE, sql, q, startServer, stopServer, makeFixture, cleanup, edit, launchBrowser } from './helpers/local.mjs';

let f, browser, page;
before(async () => { await startServer(); f = makeFixture({ types: [['Adult', 1200], ['Child', 600]], limit: 60 }); });
after(async () => { await browser?.close(); cleanup(f); stopServer(); });
const name = (s) => `${f.tag} ${s}`; // cleanup removes students named "<tag> …"
const blocksOf = () => sql(`SELECT b.id, b.first_no, b.last_no, s.name FROM ticket_blocks b JOIN students s ON s.id = b.student_id WHERE b.event_id = ${f.event.id} ORDER BY b.first_no`)[0];

test('on an event page the Students tab gets that event (if it sells tickets) and the type blocks are made of', async () => {
  const r = await edit(f, { action: 'tix-students', event: f.event.id });
  assert.deepEqual([r.body.event.id, r.body.event.type_name, r.body.event.types], [f.event.id, 'Adult', 2]);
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
});

test('a list without blocks only adds the students', async () => {
  const r = await edit(f, { action: 'tix-student-import', text: name('Cy Park') });
  assert.deepEqual([r.status, r.body.n, r.body.blocks.length], [200, 1, 0]);
  assert.equal(blocksOf().length, 2);
});

test('a bad count or going over the ticket limit adds nobody', async () => {
  for (const blocks of [{ event: f.event.id, n: 0 }, { event: f.event.id, n: 501 }, { event: f.event.id, n: 30 }, { event: 999999, n: 5 }]) {
    const r = await edit(f, { action: 'tix-student-import', text: `${name('Nope One')}\n${name('Nope Two')}`, blocks });
    assert.equal(r.status, 400, JSON.stringify(blocks));
  }
  const [[{ n }]] = sql(`SELECT COUNT(*) AS n FROM students WHERE name LIKE ${q(name('Nope %'))}`);
  assert.equal(n, 0);
});

test('there is no single "add a student" any more', async () => {
  assert.equal((await edit(f, { action: 'tix-student-add', name: name('Solo') })).status, 400);
});

test('in the browser: the list is at the top, Enter makes a new line, and Assign 5 tickets makes the blocks', async () => {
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

  assert.equal(await form.locator('[name=n]').inputValue(), '5', 'defaults to 5');
  assert.equal(await form.locator('[name=blocks]').isChecked(), false);
  assert.equal(await form.locator('[name=event], select').count(), 0, 'no event to pick: it’s this page’s event');
  assert.match((await form.locator('.mblocks').innerText()).replace(/\s+/g, ' '), /^Assign − \+ Adult tickets to each student$/);
  await form.locator('.mstep [data-d="1"]').click();
  await form.locator('.mstep [data-d="-1"]').click();
  assert.equal(await form.locator('[name=blocks]').isChecked(), true, 'using the +/− box ticks Assign');
  assert.equal(await form.locator('[data-go]').innerText(), 'Add 2 students and 2 blocks');

  const sectionBefore = await page.locator('[data-panel=blocks] tbody tr').count();
  await form.locator('[data-go]').click();
  const done = page.locator('.mdone');
  await done.waitFor();
  assert.match(await done.innerText(), /Added 2 students and made 2 blocks of 5 for Test Event\./);
  assert.match(await done.locator('a').getAttribute('href'), new RegExp(`/events/${f.event.slug}/tickets/print\\?block=\\d+,\\d+$`));
  assert.deepEqual(blocksOf().slice(-2).map((b) => [b.name, b.first_no, b.last_no]), [[name('Dee Fox'), 11, 15], [name('Eli Gray'), 16, 20]]);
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
