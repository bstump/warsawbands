// Event photos (live right away, not drafted): add, caption, reorder, delete, and Duplicate copying an event's photos.
// Every check reads the event_media rows in the local D1 database, not just the API's answer (Bobbie, Dec 17, 2026).
// Runs against the local dev server + local D1; makes and removes its own tagged events, photos and editor.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { BASE, sql as rawSql, q, startServer, stopServer, makeEditor as rawMakeEditor, removeEditor as rawRemoveEditor } from './helpers/local.mjs';

// Other test files may be writing to the same local D1 at the same time: retry a few times on "database is locked".
const retry = (fn) => (...a) => {
  for (let i = 0; ; i++) {
    try { return fn(...a); } catch (e) {
      if (i >= 4 || !/database is locked|SQLITE_BUSY/i.test(String(e.stdout ?? '') + e.message)) throw e;
      execFileSync('sleep', [String(0.5 + i)]);
    }
  }
};
const sql = retry(rawSql), makeEditor = retry(rawMakeEditor), removeEditor = retry(rawRemoveEditor);

let ed, tag, evA, evB;
const post = async (body, cookie = ed.cookie) => {
  const r = await fetch(BASE + '/api/edit', { method: 'POST', headers: { 'content-type': 'application/json', Origin: BASE, Cookie: cookie }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const url = (s) => `/media/${tag}-${s}.jpg`; // made-up R2 keys (the objects don't exist locally; only the rows matter here)
const mediaOf = (...ids) => sql(ids.map((id) => `SELECT id, event_id, url, caption, sort FROM event_media WHERE event_id = ${id} ORDER BY sort, id;`).join('\n'));
const myEvents = () => `(SELECT id FROM events WHERE title LIKE ${q(tag + '%')})`;

before(async () => {
  await startServer();
  ed = makeEditor('editor');
  tag = ed.tag;
  sql(`INSERT INTO events (slug, title, date, time, location, published) VALUES
      (${q(tag + '-a')}, ${q(tag + ' Photos A')}, date('now', '+30 days'), '18:00', 'Test Hall', 1),
      (${q(tag + '-b')}, ${q(tag + ' Photos B')}, date('now', '+31 days'), '19:00', 'Test Hall', 1);`);
  [[evA, evB]] = sql(`SELECT id, slug, title, date, time FROM events WHERE slug IN (${q(tag + '-a')}, ${q(tag + '-b')}) ORDER BY slug`);
});
after(() => {
  if (tag) {
    sql(`DELETE FROM drafts WHERE entity = 'event' AND entity_id IN ${myEvents()};
      DELETE FROM event_media WHERE event_id IN ${myEvents()} OR url LIKE ${q('/media/' + tag + '%')};
      DELETE FROM events WHERE title LIKE ${q(tag + '%')};`);
    const [[left]] = sql(`SELECT (SELECT COUNT(*) FROM events WHERE title LIKE ${q(tag + '%')} OR slug LIKE ${q(tag + '%')})
      + (SELECT COUNT(*) FROM event_media WHERE url LIKE ${q('/media/' + tag + '%')}) AS n`);
    assert.equal(left.n, 0, 'nothing left behind');
  }
  if (ed) removeEditor(ed);
  stopServer();
});

test('media-add: only /media/… urls go in, each exactly once, in order, sorted after the photos already there', async () => {
  let r = await post({ action: 'media-add', ref: `event:${evA.id}`, urls: [url('1'), url('2')] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  r = await post({ action: 'media-add', ref: `event:${evA.id}`, urls: [url('3'), 'https://evil.example.com/x.jpg', '/images/logo.png', 'javascript:alert(1)', `//evil.example.com${url('4')}`, ` ${url('5')}`, 42] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const [a, b] = mediaOf(evA.id, evB.id);
  assert.deepEqual(a.map((m) => [m.event_id, m.url, m.caption, m.sort]), [
    [evA.id, url('1'), '', 0], [evA.id, url('2'), '', 1], [evA.id, url('3'), '', 2],
  ], 'three photos on event A, nothing else got in');
  assert.equal(b.length, 0, 'event B untouched');
  const [[stray]] = sql(`SELECT COUNT(*) AS n FROM event_media WHERE url LIKE '%evil.example.com%' OR url IN ('/images/logo.png', 'javascript:alert(1)')`);
  assert.equal(stray.n, 0, 'refused urls were not stored anywhere');

  await post({ action: 'media-add', ref: `event:${evB.id}`, urls: [url('b1'), url('b2')] });
  const [, b2] = mediaOf(evA.id, evB.id);
  assert.deepEqual(b2.map((m) => [m.url, m.sort]), [[url('b1'), 0], [url('b2'), 1]], 'each event numbers its own photos from 0');
});

test('media-add to an event that does not exist stores nothing', async () => {
  const [[{ m }]] = sql('SELECT MAX(id) + 1000000 AS m FROM events');
  const r = await post({ action: 'media-add', ref: `event:${m}`, urls: [url('ghost')] });
  const [[n]] = sql(`SELECT COUNT(*) AS n FROM event_media WHERE url = ${q(url('ghost'))}`);
  assert.equal(n.n, 0, `no orphan photo row (API answered ${r.status})`);
});

test('media-caption: trimmed, cut to 300 characters, only that photo changes', async () => {
  const [before, bBefore] = mediaOf(evA.id, evB.id);
  const target = before[1];
  let r = await post({ action: 'media-caption', ref: `media:${target.id}`, value: '   Spring concert, front row  ' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  let [after] = mediaOf(evA.id);
  assert.deepEqual(after, before.map((m) => (m.id === target.id ? { ...m, caption: 'Spring concert, front row' } : m)), 'only the caption of that photo changed');

  r = await post({ action: 'media-caption', ref: `media:${target.id}`, value: ' ' + 'x'.repeat(400) });
  [after] = mediaOf(evA.id);
  assert.equal(after.find((m) => m.id === target.id).caption, 'x'.repeat(300), 'max 300 characters');

  await post({ action: 'media-caption', ref: `media:${target.id}`, value: '' });
  [after] = mediaOf(evA.id);
  assert.equal(after.find((m) => m.id === target.id).caption, '', 'a caption can be cleared');
  assert.deepEqual(mediaOf(evB.id)[0], bBefore, 'the other event’s photos untouched');
});

test('move media:<id>: swaps with its neighbour within its own event; the ends stay put', async () => {
  const [a0] = mediaOf(evA.id);
  const bBefore = mediaOf(evB.id)[0];
  const ids = a0.map((m) => m.id);
  let r = await post({ action: 'move', ref: `media:${ids[2]}`, dir: -1 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  let [a] = mediaOf(evA.id);
  assert.deepEqual(a.map((m) => m.id), [ids[0], ids[2], ids[1]]);
  assert.deepEqual(a.map((m) => m.sort), [0, 1, 2], 'sorts renumbered 0..n');
  assert.deepEqual(a.map((m) => [m.url, m.caption, m.event_id]).sort(), a0.map((m) => [m.url, m.caption, m.event_id]).sort(), 'nothing but the order changed');

  await post({ action: 'move', ref: `media:${ids[0]}`, dir: -1 }); // already first
  [a] = mediaOf(evA.id);
  assert.deepEqual(a.map((m) => m.id), [ids[0], ids[2], ids[1]], 'moving the first photo up changes nothing');
  assert.deepEqual(mediaOf(evB.id)[0], bBefore, 'the other event’s photos untouched (no cross-event moves)');

  await post({ action: 'move', ref: `media:${ids[2]}`, dir: 1 });
  [a] = mediaOf(evA.id);
  assert.deepEqual(a.map((m) => m.id), ids, 'back to the original order');
});

test('duplicate: the copy is a hidden new event with a _publish draft and its own copy of every photo', async () => {
  await post({ action: 'media-caption', ref: `media:${mediaOf(evA.id)[0][0].id}`, value: 'First photo' });
  const [orig] = mediaOf(evA.id);
  const r = await post({ action: 'duplicate', ref: `event:${evA.id}` });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const slug = r.body.url.replace('/events/', '');
  const [[copy], [{ uid }]] = sql(`SELECT id, slug, title, date, time, location, published FROM events WHERE slug = ${q(slug)};
    SELECT id AS uid FROM users WHERE email = ${q(tag + '@example.com')};`);
  assert.ok(copy, 'the copy exists');
  assert.notEqual(copy.id, evA.id);
  assert.deepEqual([copy.title, copy.date, copy.time, copy.location, copy.published], [evA.title + ' (copy)', evA.date, evA.time, 'Test Hall', 0]);
  const [cm, om, drafts, [{ n }]] = sql(`SELECT id, event_id, url, caption, sort FROM event_media WHERE event_id = ${copy.id} ORDER BY sort, id;
    SELECT id, event_id, url, caption, sort FROM event_media WHERE event_id = ${evA.id} ORDER BY sort, id;
    SELECT field, value, user_id FROM drafts WHERE entity = 'event' AND entity_id = ${copy.id};
    SELECT COUNT(*) AS n FROM events WHERE title = ${q(evA.title + ' (copy)')};`);
  assert.equal(n, 1, 'exactly one copy made');
  assert.deepEqual(cm.map((m) => [m.event_id, m.url, m.caption, m.sort]), orig.map((m) => [copy.id, m.url, m.caption, m.sort]), 'every photo copied once, same url/caption/order');
  assert.ok(cm.every((m) => !orig.some((o) => o.id === m.id)), 'the copies are new rows');
  assert.deepEqual(om, orig, 'the original’s photos are unchanged');
  assert.deepEqual(drafts.map((d) => [d.field, d.user_id]), [['_publish', uid]], 'one _publish draft by the editor');
});

test('media-delete: removes only that photo, and only when it belongs to the given event', async () => {
  const [a0, b0] = mediaOf(evA.id, evB.id);
  // Wrong event: refused, nothing changes.
  await post({ action: 'media-delete', ref: `media:${a0[1].id}`, event: evB.id });
  let [a, b] = mediaOf(evA.id, evB.id);
  assert.deepEqual([a, b], [a0, b0], 'a photo is not deleted through another event');

  const r = await post({ action: 'media-delete', ref: `media:${a0[1].id}`, event: evA.id });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  [a, b] = mediaOf(evA.id, evB.id);
  assert.deepEqual(a, a0.filter((m) => m.id !== a0[1].id), 'just that row is gone; the rest keep their values');
  assert.deepEqual(b, b0, 'the other event untouched');
  const [[gone]] = sql(`SELECT COUNT(*) AS n FROM event_media WHERE id = ${a0[1].id}`);
  assert.equal(gone.n, 0);

  // Move still works with the gap left by the deleted photo.
  await post({ action: 'move', ref: `media:${a[1].id}`, dir: -1 });
  const [a2] = mediaOf(evA.id);
  assert.deepEqual(a2.map((m) => [m.id, m.sort]), [[a[1].id, 0], [a[0].id, 1]]);
});

test('someone not signed in cannot add, caption or delete photos', async () => {
  const before = mediaOf(evA.id, evB.id);
  const bad = 'wb_session=' + 'f'.repeat(48);
  await post({ action: 'media-add', ref: `event:${evA.id}`, urls: [url('anon')] }, bad);
  await post({ action: 'media-caption', ref: `media:${before[0][0].id}`, value: 'hacked' }, bad);
  await post({ action: 'media-delete', ref: `media:${before[0][0].id}`, event: evA.id }, bad);
  assert.deepEqual(mediaOf(evA.id, evB.id), before, 'nothing changed');
});
