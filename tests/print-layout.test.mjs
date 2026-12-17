// Printing tickets: all blocks run on together to save paper (default), or one block per page; the choice is remembered
// (local dev server + local D1; makes and removes its own data).
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { BASE, startServer, stopServer, makeFixture, cleanup, edit, checkTicketData } from './helpers/local.mjs';

let f, blocks;
before(async () => {
  await startServer();
  f = makeFixture({ types: [['Adult', 1200]] });
  // Three blocks of 4: two for Student One, one for Student Two.
  const one = await edit(f, { action: 'tix-blocks', event: f.event.id, students: [f.students[0].id, f.students[1].id], types: [{ id: f.types[0].id, n: 4 }] });
  const two = await edit(f, { action: 'tix-blocks', event: f.event.id, students: [f.students[0].id], types: [{ id: f.types[0].id, n: 4 }] });
  blocks = [...one.body.blocks, ...two.body.blocks];
  assert.equal(blocks.length, 3);
});
after(() => { cleanup(f); stopServer(); });
afterEach(() => { if (f) checkTicketData(f.event.id); }); // the ticket data stays consistent (checked in the database)
const get = async (path, cookie = f.cookie) => {
  const r = await fetch(BASE + path, { headers: { Cookie: cookie } });
  return { html: (await r.text()).replace(/ data-astro-source-[a-z]+="[^"]*"| data-astro-cid-[a-z0-9]+/g, ''), setCookie: r.headers.get('set-cookie') ?? '' };
};
const sheets = (html) => (html.match(/<div class="sheet">/g) ?? []).length;
const heads = (html) => [...html.matchAll(/<div class="head"><span>([^<]*)<\/span>/g)].map((m) => m[1]);
const sellers = (html) => [...html.matchAll(/>Sold by [^<]*(Student One|Student Two)</g)].map((m) => m[1].split(' ')[1]);
const url = `/events/${'SLUG'}/tickets/print`;
const p = (q = '') => url.replace('SLUG', f.event.slug) + q;

test('all blocks together is the default (Bobbie, Dec 17, 2026)', async () => {
  const { html } = await get(p());
  assert.equal(sheets(html), 2);
  assert.match(html, /<a href="[^"]*layout=together" aria-current="true">All blocks together<\/a>/);
});

test('one block per page: each block starts a new sheet', async () => {
  const { html, setCookie } = await get(p('?layout=blocks'));
  assert.equal(sheets(html), 3);
  assert.match(heads(html)[0], /Block A · .*Student One .*#0001–0004/);
  assert.match(html, /<a href="[^"]*layout=blocks" aria-current="true">One block per page<\/a>/);
  assert.match(setCookie, /wb_print_layout=blocks/);
});

test('all blocks together runs the tickets on, 10 a sheet, each still saying who sells it', async () => {
  const { html, setCookie } = await get(p('?layout=together'));
  assert.equal(sheets(html), 2);
  assert.deepEqual(heads(html).map((h) => h.replace(/^.*? · /, '')), ['Blocks A, B, C · #0001–0010', 'Block C · #0011–0012']);
  assert.deepEqual(sellers(html), ['One', 'One', 'One', 'One', 'Two', 'Two', 'Two', 'Two', 'One', 'One', 'One', 'One']);
  assert.match(html, /<a href="[^"]*layout=together" aria-current="true">All blocks together<\/a>/);
  assert.match(setCookie, /wb_print_layout=together/);
});

test('the choice is remembered for the next print', async () => {
  const { html } = await get(p(), `${f.cookie}; wb_print_layout=blocks`);
  assert.equal(sheets(html), 3);
  const back = await get(p('?layout=together'), `${f.cookie}; wb_print_layout=blocks`);
  assert.equal(sheets(back.html), 2);
  assert.match(back.setCookie, /wb_print_layout=together/);
});

test('printing one block shows no layout choice', async () => {
  const { html } = await get(p(`?block=${blocks[0]}`));
  assert.equal(sheets(html), 1);
  assert.doesNotMatch(html, /class="lay"/);
});
