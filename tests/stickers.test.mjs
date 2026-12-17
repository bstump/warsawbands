// Envelope stickers and the sticker link /s/<code> (local dev server + local D1; makes and removes its own data).
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { BASE, sql, q, startServer, stopServer, makeFixture, cleanup, edit, checkTicketData } from './helpers/local.mjs';

let a, b;
const start = Math.floor(Date.now() / 1000);
before(async () => {
  await startServer();
  a = makeFixture({ published: true, title: 'Sticker Test Concert' });
  b = makeFixture({ published: true, title: 'Sticker Test Game' });
});
after(() => {
  cleanup(a); cleanup(b);
  sql(`DELETE FROM guard_fails WHERE kind = 'seller' AND at >= ${start};`); // the wrong-code test's guesses
  stopServer();
});
afterEach(() => { if (a) checkTicketData(a.event.id); if (b) checkTicketData(b.event.id); }); // the ticket data stays consistent
const get = (path, cookie) => fetch(BASE + path, { redirect: 'manual', headers: cookie ? { Cookie: cookie } : {} });
// The dev server tags elements with data-astro-source-* attributes; drop them so tests read like the built site.
const text = async (r) => (await r.text()).replace(/ data-astro-source-[a-z]+="[^"]*"/g, '');
const sellerCookie = (r) => (r.headers.getSetCookie?.() ?? []).find((c) => c.startsWith('wb_seller='));

test('sticker page: editors only, one sticker per student with blocks', async () => {
  const anon = await get(`/events/${a.event.slug}/tickets/stickers`);
  assert.equal(anon.status, 302);
  assert.match(anon.headers.get('location'), /^\/admin\/login/);

  const empty = await text(await get(`/events/${a.event.slug}/tickets/stickers`, a.cookie));
  assert.match(empty, /No students have ticket blocks/);

  const [one, two] = a.students;
  const r = await edit(a, { action: 'tix-blocks', event: a.event.id, students: [one.id, two.id], per: 5 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await edit(a, { action: 'tix-blocks', event: a.event.id, students: [one.id], per: 5 }); // a 2nd block: still one sticker

  const html = await text(await get(`/events/${a.event.slug}/tickets/stickers`, a.cookie));
  const codes = [...html.matchAll(/data-sticker="(\d{6})"/g)].map((m) => m[1]);
  assert.deepEqual(codes, [one.code, two.code]);
  for (const s of [one, two]) {
    assert.ok(html.includes(`${s.code.slice(0, 3)} ${s.code.slice(3)}`), 'spaced code in the box');
    assert.ok(html.includes(`/s/${s.code}`), 'printed link');
  }
  assert.match(html, /Z\. One/); // first initial + last name ("zz-test-… Student One")
  assert.match(html, /Sticker Test Concert/);
  assert.match(html, /Buy tickets from/);
  assert.match(html, /Scan to buy/);
  assert.equal((html.match(/<svg[^>]*aria-label="Ticket QR code"/g) ?? []).length, 2);
  assert.doesNotMatch(html, /Block [A-Z]/);
  assert.equal((html.match(/class="sheet"/g) ?? []).length, 1);
});

test('the event Tickets section links to the sticker page', async () => {
  const html = await text(await get(`/events/${a.event.slug}`, a.cookie));
  assert.ok(html.includes(`href="/events/${a.event.slug}/tickets/stickers"`));
  assert.ok(html.indexOf('Make ticket blocks') < html.indexOf('Print envelope stickers'));
});

test('/s/<code> with several events on sale: saves the code 14 days and lists the events', async () => {
  const s = a.students[0];
  const r = await get(`/s/${s.code}`);
  assert.equal(r.status, 200);
  const c = sellerCookie(r);
  assert.ok(c, 'sets wb_seller');
  assert.match(c, new RegExp(`^wb_seller=${s.code};`));
  assert.match(c, /Max-Age=1209600/);
  assert.match(c, /HttpOnly/i);
  const html = await text(r);
  assert.match(html, /Pick an event/);
  assert.ok(html.includes(`data-pick="${a.event.slug}"`) && html.includes(`data-pick="${b.event.slug}"`));
  assert.ok(html.includes(s.name));
  assert.ok(html.includes('href="/s/remove"'));
});

test('/s/<wrong code> goes to the Events page without saving anything', async () => {
  const [[taken]] = sql(`SELECT COUNT(*) AS n FROM students WHERE code = '000001';`);
  assert.equal(taken.n, 0);
  for (const path of ['/s/000001', '/s/12', '/s/abcdef']) {
    const r = await get(path);
    assert.equal(r.status, 303, path);
    assert.equal(r.headers.get('location'), '/events');
    assert.equal(sellerCookie(r), undefined);
  }
});

test('/s/remove forgets the code', async () => {
  const r = await get('/s/remove', `wb_seller=${a.students[0].code}`);
  assert.equal(r.status, 303);
  assert.equal(r.headers.get('location'), '/events');
  assert.match(sellerCookie(r) ?? '', /^wb_seller=;|Max-Age=0|Expires=Thu, 01 Jan 1970/);
});

test('buy box: the saved code is filled in, with the student and Change', async () => {
  const s = a.students[0];
  const html = await text(await get(`/events/${b.event.slug}`, `wb_seller=${s.code}`));
  assert.ok(html.includes(`value="${s.code.slice(0, 3)} ${s.code.slice(3)}"`), 'prefilled');
  assert.match(html, /data-change[^>]*>Change</);
  assert.match(html, new RegExp(`This sale counts for <strong[^>]*>${s.name}</strong>\\.`), '“This sale counts for <name>.”');
  assert.doesNotMatch(html, /data-seller-ok[^>]*hidden/, 'shown');

  const plain = await text(await get(`/events/${b.event.slug}`));
  assert.match(plain, /Buying from a student\? Their seller code/);
  assert.match(plain, /data-seller-ok[^>]*hidden/, 'no student: the line is there (for a typed code) but hidden');
  assert.match(plain, /<strong[^>]*data-seller-name[^>]*><\/strong>/, 'with no name in it');

  // A ?seller= share link wins over the cookie and refreshes it.
  const other = a.students[1];
  const r = await get(`/events/${b.event.slug}?seller=${other.code}`, `wb_seller=${s.code}`);
  assert.match(await text(r), new RegExp(`This sale counts for <strong[^>]*>${other.name}</strong>`));
  assert.match(sellerCookie(r) ?? '', new RegExp(`^wb_seller=${other.code};`));

  // A saved code that no longer works is cleared.
  const gone = await get(`/events/${b.event.slug}`, 'wb_seller=000001');
  assert.match(sellerCookie(gone) ?? '', /^wb_seller=;|Max-Age=0|Expires=Thu, 01 Jan 1970/);
});
