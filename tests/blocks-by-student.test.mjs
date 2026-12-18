// Ticket blocks list one line per student (Bobbie, Dec 17, 2026): a student with several blocks shows their name once,
// with each block (its own numbers and Actions menu) underneath; searching hides or shows the whole student.
// Checked against the database. Local test server + test D1; makes and removes its own data.
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { BASE, sql, startServer, stopServer, makeFixture, cleanup, edit, launchBrowser, checkTicketData } from './helpers/local.mjs';

let f, browser;
before(async () => {
  await startServer();
  f = makeFixture({ types: [['Adult', 1000]], published: true });
  browser = await launchBrowser();
});
after(async () => { await browser?.close(); cleanup(f); stopServer(); });
afterEach(() => checkTicketData(f.event.id));

const panel = async () => {
  const html = await (await fetch(`${BASE}/events/${f.event.slug}`, { headers: { Cookie: f.cookie } })).text();
  return html.slice(html.indexOf('data-panel="blocks"'), html.indexOf('data-panel="orders"'));
};

test('a student’s blocks are grouped under one line with their name once', async () => {
  const [one, two] = f.students;
  for (const ids of [[one.id], [two.id], [one.id]]) assert.equal((await edit(f, { action: 'tix-blocks', event: f.event.id, students: ids, per: 5 })).status, 200);
  const [blocks] = sql(`SELECT id, student_id FROM ticket_blocks WHERE event_id = ${f.event.id} ORDER BY id`);
  assert.deepEqual(blocks.map((b) => b.student_id), [one.id, two.id, one.id], 'three blocks in the database');

  const p = await panel();
  const groups = [...p.matchAll(/<tbody[^>]*data-student-group="([^"]+)"[^>]*>([\s\S]*?)<\/tbody>/g)].map((m) => ({ key: m[1], body: m[2] }));
  assert.deepEqual(groups.map((g) => g.key), [`s${one.id}`, `s${two.id}`], 'one group per student, in block order');
  const rows = (g) => [...g.body.matchAll(/data-block-row="(\d+)"/g)].map((m) => Number(m[1]));
  assert.deepEqual(rows(groups[0]), [blocks[0].id, blocks[2].id], 'both of One’s blocks in their group');
  assert.deepEqual(rows(groups[1]), [blocks[1].id]);
  assert.equal(p.replace(/<tr class="tx-ph-head"[\s\S]*?<\/tr>/g, '').split(one.name).length - 1, 1, 'One’s name shown once (plus the card header shown only on phones)');
  assert.match(groups[0].body, /2 blocks · 0 of 10 sold/);
  assert.doesNotMatch(groups[1].body, /data-student-sum/, 'no summary for a single block');
  for (const b of blocks) assert.match(p, new RegExp(`data-menu="${b.id}"`), 'each block keeps its own Actions menu');
});

test('search hides or shows a student’s whole group', async () => {
  const [one, two] = f.students;
  const ctx = await browser.newContext({ extraHTTPHeaders: { Cookie: f.cookie, 'cf-connecting-ip': `${f.tag}-search` } });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/events/${f.event.slug}`);
  await page.fill('[data-search]', two.code);
  const shown = () => page.$$eval('[data-panel=blocks] tbody[data-student-group]', (els) => els.filter((e) => !e.hidden).map((e) => e.dataset.studentGroup));
  assert.deepEqual(await shown(), [`s${two.id}`]);
  await page.fill('[data-search]', '');
  await page.dispatchEvent('[data-search]', 'input');
  assert.deepEqual(await shown(), [`s${one.id}`, `s${two.id}`]);
  await ctx.close();
});
