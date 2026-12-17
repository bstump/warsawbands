// Printed tickets: each ticket's stub (the sheet's perforated side margin) shows its type and number sideways,
// and the left column is printed upside down so its stubs land in the left margin
// (local dev server + local D1; makes and removes its own data).
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { BASE, sql, startServer, stopServer, makeFixture, cleanup, edit, checkTicketData } from './helpers/local.mjs';

let two, one;
before(async () => {
  await startServer();
  two = makeFixture({ types: [['Adult', 1200], ['Child', 600]] });
  one = makeFixture({ types: [['General admission', 500]] });
});
after(() => { cleanup(two); cleanup(one); stopServer(); });
afterEach(() => { if (one) checkTicketData(one.event.id); if (two) checkTicketData(two.event.id); }); // the ticket data stays consistent (checked in the database)
const page = async (f, path) => (await (await fetch(BASE + path, { headers: { Cookie: f.cookie } })).text()).replace(/ data-astro-source-[a-z]+="[^"]*"| data-astro-cid-[a-z0-9]+/g, '');
const block = async (f, types) => {
  const r = await edit(f, { action: 'tix-blocks', event: f.event.id, students: [f.students[0].id], types: types.map(([t, n]) => ({ id: t.id, n })) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.blocks[0];
};
const stubs = (html) => [...html.matchAll(/<div class="s"><div><b(?: class="long")?>([^<]*)<\/b><span>No\. (\d{4})<\/span><\/div><\/div>/g)].map((m) => `${m[1]} ${m[2]}`);

test('each ticket has a stub with its type and number', async () => {
  const [adult, child] = two.types;
  const b = await block(two, [[adult, 3], [child, 2]]);
  const html = await page(two, `/events/${two.event.slug}/tickets/print?block=${b}`);
  assert.deepEqual(stubs(html), ['Adult 0001', 'Adult 0002', 'Adult 0003', 'Child 0004', 'Child 0005']);
});

test('the left column (every other ticket, starting with the first) is turned upside down', async () => {
  const html = await page(two, `/events/${two.event.slug}/tickets/print`);
  const units = [...html.matchAll(/<div class="(u(?: flip)?)">/g)].map((m) => m[1]);
  assert.deepEqual(units, ['u flip', 'u', 'u flip', 'u', 'u flip']);
  assert.match(html, /\.u[^{]*\.flip\s*\{\s*transform: rotate\(180deg\)/);
});

test('the dashed tear line inside the card is gone', async () => {
  const html = await page(two, `/events/${two.event.slug}/tickets/print`);
  assert.doesNotMatch(html, /border-left: 2px dashed/);
});

test('with one ticket type the stub says Ticket', async () => {
  const b = await block(one, [[one.types[0], 2]]);
  const html = await page(one, `/events/${one.event.slug}/tickets/print?block=${b}`);
  assert.deepEqual(stubs(html), ['Ticket 0001', 'Ticket 0002']);
});
