// ParentSquare calendar events on the site: dismiss, bring back, approve (one or all), delete (synced events keep a
// dismissed stub), and Manage → Calendar (read + save, admins only). Every check reads the rows in the local D1
// database, not just the API's answer (Bobbie, Dec 17, 2026). It never runs `calendar-sync` (that fetches the real feed).
// Runs against the local dev server + local D1; makes and removes its own tagged events, drafts and users. `approve-all`
// and `calendar-save` touch shared rows, so those are snapshotted first and restored exactly.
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

let admin, editor, tag, uid;
const ev = {}; // name -> event row
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Indiana/Indianapolis' }).format(new Date()); // as the site counts days
const post = async (who, body) => {
  const r = await fetch(BASE + '/api/edit', { method: 'POST', headers: { 'content-type': 'application/json', Origin: BASE, Cookie: who.cookie }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const COLS = 'id, slug, title, date, published, source_uid, sync_state, updated_at';
const rowsOf = (...names) => sql(names.map((n) => `SELECT ${COLS} FROM events WHERE slug = ${q(`${tag}-${n}`)};`).join('\n')).map((r) => r[0]);
const draftsOf = (id) => sql(`SELECT entity, entity_id, field, value, user_id FROM drafts WHERE entity = 'event' AND entity_id = ${id} ORDER BY field`)[0];
const SETTINGS = "SELECT key, value FROM settings WHERE key = 'calendar'";

/** Make a tagged event: synced (from the feed) unless uid is null. Each gets a _publish draft and a title draft, like synced events have. */
function insertEvents(list /* [name, { days, state, uid, published }] */) {
  sql(list.map(([n, o]) => `INSERT INTO events (slug, title, date, time, location, published, source_uid, sync_state, sync_kind, feed_title, feed_date, feed_time)
      VALUES (${q(`${tag}-${n}`)}, ${q(`${tag} ${n}`)}, date('now', ${q(`${o.days >= 0 ? '+' : ''}${o.days} days`)}), '18:00', 'Test Hall', ${o.published ?? 0},
        ${o.uid === null ? 'NULL' : q(`${tag}-${n}@feed`)}, ${q(o.uid === null ? null : o.state)}, ${o.uid === null ? 'NULL' : "'concert'"}, ${q(`${tag} ${n}`)}, NULL, '18:00');
    INSERT INTO drafts (entity, entity_id, field, value, user_id) VALUES
      ('event', (SELECT id FROM events WHERE slug = ${q(`${tag}-${n}`)}), '_publish', '1', ${uid}),
      ('event', (SELECT id FROM events WHERE slug = ${q(`${tag}-${n}`)}), 'title', ${q(JSON.stringify(`${tag} ${n} edited`))}, ${uid});`).join('\n'));
  const rows = rowsOf(...list.map(([n]) => n));
  list.forEach(([n], i) => { ev[n] = rows[i]; });
}

before(async () => {
  await startServer();
  admin = makeEditor('admin');
  editor = makeEditor('editor');
  tag = admin.tag;
  [[{ uid }]] = sql(`SELECT id AS uid FROM users WHERE email = ${q(admin.tag + '@example.com')}`);
});
after(() => {
  if (tag) {
    const mine = `(SELECT id FROM events WHERE slug LIKE ${q(tag + '-%')})`;
    sql(`DELETE FROM drafts WHERE entity = 'event' AND entity_id IN ${mine};
      DELETE FROM event_media WHERE event_id IN ${mine};
      DELETE FROM events WHERE slug LIKE ${q(tag + '-%')};`);
    const [[left]] = sql(`SELECT (SELECT COUNT(*) FROM events WHERE slug LIKE ${q(tag + '%')} OR title LIKE ${q(tag + '%')})
      + (SELECT COUNT(*) FROM event_media WHERE url LIKE ${q('/media/' + tag + '%')}) AS n`);
    assert.equal(left.n, 0, 'nothing left behind');
  }
  if (admin) removeEditor(admin);
  if (editor) removeEditor(editor);
  stopServer();
});

test('dismiss: a pending synced event is hidden and dismissed, its drafts discarded; nothing else changes', async () => {
  insertEvents([['dis', { days: 20, state: 'pending', published: 1 }], ['dis-other', { days: 21, state: 'pending' }]]);
  const otherBefore = [rowsOf('dis-other')[0], draftsOf(ev['dis-other'].id)];
  const r = await post(editor, { action: 'dismiss', ref: `event:${ev.dis.id}` });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const [row] = rowsOf('dis');
  assert.deepEqual({ ...row }, { ...ev.dis, published: 0, sync_state: 'dismissed' }, 'only published and sync_state changed');
  assert.deepEqual(draftsOf(ev.dis.id), [], 'its drafts are gone');
  assert.deepEqual([rowsOf('dis-other')[0], draftsOf(ev['dis-other'].id)], otherBefore, 'the other event and its drafts untouched');
});

test('dismiss on a non-event ref is refused and changes nothing', async () => {
  const before = [rowsOf('dis-other')[0], draftsOf(ev['dis-other'].id)];
  const r = await post(editor, { action: 'dismiss', ref: `page:${ev['dis-other'].id}` });
  assert.equal(r.status, 400);
  assert.deepEqual([rowsOf('dis-other')[0], draftsOf(ev['dis-other'].id)], before);
});

// Found by this test (Dec 17, 2026): dismiss used to throw away a site-made event's unpublished edits. Now it's refused.
test('dismiss on an event made on the site is refused and changes nothing: not dismissed, drafts kept', async () => {
  insertEvents([['local-dis', { days: 20, uid: null, published: 1 }]]);
  const before = [rowsOf('local-dis')[0], draftsOf(ev['local-dis'].id)];
  assert.ok(before[1].length > 0, 'the event has drafts to lose');
  const r = await post(editor, { action: 'dismiss', ref: `event:${ev['local-dis'].id}` });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.deepEqual(rowsOf('local-dis')[0], before[0], 'the event row is unchanged');
  assert.deepEqual(draftsOf(ev['local-dis'].id), before[1], 'its drafts are kept');
});

test('undismiss: a dismissed event goes back to pending (still hidden); other states are left alone', async () => {
  insertEvents([['undis-approved', { days: 22, state: 'approved', published: 1 }]]);
  let r = await post(editor, { action: 'undismiss', ref: `event:${ev.dis.id}` });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const [row] = rowsOf('dis');
  assert.deepEqual({ ...row }, { ...ev.dis, published: 0, sync_state: 'pending' }, 'pending again, still hidden');
  const before = rowsOf('undis-approved')[0];
  r = await post(editor, { action: 'undismiss', ref: `event:${ev['undis-approved'].id}` });
  assert.deepEqual(rowsOf('undis-approved')[0], before, 'an approved event is not sent back to pending');
});

test('show on a pending synced event approves it: published, sync_state approved, _publish draft gone, other drafts kept', async () => {
  insertEvents([['show', { days: 23, state: 'pending' }]]);
  const r = await post(editor, { action: 'show', ref: `event:${ev.show.id}` });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual({ ...rowsOf('show')[0] }, { ...ev.show, published: 1, sync_state: 'approved' });
  assert.deepEqual(draftsOf(ev.show.id).map((d) => d.field), ['title'], 'only the _publish draft was removed');
});

test('approve-all: approves exactly the pending events from today on (globally), removes their _publish drafts, nothing else', async () => {
  insertEvents([
    ['all-a', { days: 24, state: 'pending' }], ['all-b', { days: 0, state: 'pending' }],
    ['all-past', { days: -5, state: 'pending' }], ['all-dis', { days: 25, state: 'dismissed' }], ['all-local', { days: 26, uid: null }],
  ]);
  const t = today();
  // Snapshot the shared rows approve-all can touch: every event (state), and every event _publish draft.
  const [allBefore, pubDraftsBefore] = sql(`SELECT ${COLS} FROM events ORDER BY id;
    SELECT id, entity, entity_id, field, value, user_id, updated_at FROM drafts WHERE entity = 'event' AND field = '_publish' ORDER BY id;`);
  const willApprove = allBefore.filter((e) => e.sync_state === 'pending' && e.date >= t);
  const mineSet = new Set(Object.values(ev).map((e) => e.id));
  try {
    const r = await post(editor, { action: 'approve-all' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const [allAfter, pubDraftsAfter] = sql(`SELECT ${COLS} FROM events ORDER BY id;
      SELECT id, entity, entity_id, field, value, user_id, updated_at FROM drafts WHERE entity = 'event' AND field = '_publish' ORDER BY id;`);
    assert.equal(r.body.approved, willApprove.length, 'the count matches the pending upcoming rows');
    const after = new Map(allAfter.map((e) => [e.id, e]));
    for (const e of allBefore) {
      const a = after.get(e.id);
      if (!a) continue; // removed meanwhile by another test's cleanup
      const expect = willApprove.some((w) => w.id === e.id) ? { ...e, published: 1, sync_state: 'approved' } : e;
      if (mineSet.has(e.id) || !/^zz-test-/.test(e.slug)) assert.deepEqual({ ...a }, { ...expect }, `event ${e.id} (${e.slug})`);
    }
    assert.ok(willApprove.some((w) => w.id === ev['all-a'].id) && willApprove.some((w) => w.id === ev['all-b'].id), 'mine (today and later) were approved');
    const approvedNow = new Set(allAfter.filter((e) => e.sync_state === 'approved').map((e) => e.id));
    const expectDrafts = pubDraftsBefore.filter((d) => !approvedNow.has(d.entity_id));
    assert.deepEqual(pubDraftsAfter.filter((d) => pubDraftsBefore.some((b) => b.id === d.id)), expectDrafts, 'only approved events lost their _publish draft');
    assert.deepEqual(draftsOf(ev['all-a'].id).map((d) => d.field), ['title'], 'other drafts kept');
    assert.deepEqual(draftsOf(ev['all-past'].id).map((d) => d.field), ['_publish', 'title'], 'a past pending event keeps its drafts');
  } finally {
    // Put back every event approve-all changed that isn't ours, and any _publish draft it removed that isn't ours.
    const others = willApprove.filter((e) => !mineSet.has(e.id));
    const lost = pubDraftsBefore.filter((d) => !mineSet.has(d.entity_id));
    const stmts = [
      ...others.map((e) => `UPDATE events SET published = ${e.published}, sync_state = ${q(e.sync_state)} WHERE id = ${e.id};`),
      ...lost.map((d) => `INSERT OR IGNORE INTO drafts (id, entity, entity_id, field, value, user_id, updated_at) VALUES (${d.id}, ${q(d.entity)}, ${d.entity_id}, ${q(d.field)}, ${q(d.value)}, ${d.user_id ?? 'NULL'}, ${q(d.updated_at)});`),
    ];
    if (stmts.length) sql(stmts.join('\n'));
  }
  // The restore put every other row back exactly.
  const [allRestored] = sql(`SELECT ${COLS} FROM events ORDER BY id`);
  const restored = new Map(allRestored.map((e) => [e.id, e]));
  for (const e of allBefore) {
    if (mineSet.has(e.id) || /^zz-test-/.test(e.slug) || !restored.has(e.id)) continue;
    assert.deepEqual({ ...restored.get(e.id) }, { ...e }, `event ${e.id} restored`);
  }
});

test('delete: a synced event leaves a dismissed stub (no photos, no drafts); a site-made event is removed with its photos', async () => {
  insertEvents([['del-sync', { days: 27, state: 'approved', published: 1 }], ['del-local', { days: 28, uid: null, published: 1 }]]);
  sql(`INSERT INTO event_media (event_id, url, caption, sort) VALUES
    (${ev['del-sync'].id}, ${q(`/media/${tag}-s1.jpg`)}, 'a', 0), (${ev['del-sync'].id}, ${q(`/media/${tag}-s2.jpg`)}, 'b', 1),
    (${ev['del-local'].id}, ${q(`/media/${tag}-l1.jpg`)}, 'c', 0);`);
  let r = await post(editor, { action: 'delete', ref: `event:${ev['del-sync'].id}` });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  r = await post(editor, { action: 'delete', ref: `event:${ev['del-local'].id}` });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const [stub, local, media, drafts] = sql(`SELECT ${COLS} FROM events WHERE id = ${ev['del-sync'].id};
    SELECT id FROM events WHERE id = ${ev['del-local'].id};
    SELECT event_id FROM event_media WHERE event_id IN (${ev['del-sync'].id}, ${ev['del-local'].id});
    SELECT entity_id FROM drafts WHERE entity = 'event' AND entity_id IN (${ev['del-sync'].id}, ${ev['del-local'].id});`);
  assert.deepEqual({ ...stub[0] }, { ...ev['del-sync'], published: 0, sync_state: 'dismissed' }, 'stub kept, hidden, dismissed, same source_uid');
  assert.equal(local.length, 0, 'the site-made event is gone');
  assert.equal(media.length, 0, 'photos of both are gone');
  assert.equal(drafts.length, 0, 'drafts of both are gone');
});

test('calendar (read): admins only; pending count and dismissed list match the rows', async () => {
  const denied = await post(editor, { action: 'calendar' });
  assert.equal(denied.status, 403);
  const r = await post(admin, { action: 'calendar' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const t = today();
  const [[{ n }], dismissed, [setting]] = sql(`SELECT COUNT(*) AS n FROM events WHERE sync_state = 'pending' AND date >= ${q(t)};
    SELECT id, title, date, time, slug FROM events WHERE sync_state = 'dismissed' AND date >= ${q(t)} ORDER BY date, time;
    ${SETTINGS};`);
  assert.equal(r.body.pending, n);
  assert.deepEqual(r.body.dismissed.map((d) => d.id).sort(), dismissed.map((d) => d.id).sort());
  assert.ok(r.body.dismissed.some((d) => d.id === ev['del-sync'].id && d.slug === ev['del-sync'].slug), 'our dismissed stub is listed');
  assert.ok(r.body.dismissed.some((d) => d.id === ev['all-dis'].id), 'our dismissed event is listed');
  assert.ok(!r.body.dismissed.some((d) => d.id === ev['all-past'].id), 'past events are not listed');
  if (setting) {
    const s = JSON.parse(setting.value);
    assert.equal(r.body.settings.feed_url, s.feed_url ?? '');
    if (s.kinds) assert.deepEqual(r.body.settings.kinds, s.kinds);
  }
  assert.ok(Array.isArray(r.body.kinds) && r.body.kinds.some((k) => k.id === 'concert'));
});

test('calendar-save: editors get 403, bad links are refused (nothing saved); admins save the link (webcal → https) and known kinds only', async () => {
  const [[before]] = sql(SETTINGS);
  try {
    let r = await post(editor, { action: 'calendar-save', feed_url: 'https://calendar.example.com/x.ics', kinds: ['concert'] });
    assert.equal(r.status, 403);
    assert.deepEqual(sql(SETTINGS)[0][0], before, 'editor: settings row unchanged');
    for (const bad of ['ftp://calendar.example.com/x.ics', 'not a link', 'javascript:alert(1)']) {
      r = await post(admin, { action: 'calendar-save', feed_url: bad, kinds: ['concert'] });
      assert.equal(r.status, 400, `${bad} refused`);
      assert.deepEqual(sql(SETTINGS)[0][0], before, `${bad}: settings row unchanged`);
    }
    r = await post(admin, { action: 'calendar-save', feed_url: `  webcal://calendar.example.com/${tag}.ics `, kinds: ['concert', 'bogus', 'game', 'concert'.toUpperCase()] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const [rows] = sql(SETTINGS);
    assert.equal(rows.length, 1, 'one calendar settings row');
    const saved = JSON.parse(rows[0].value);
    const old = before ? JSON.parse(before.value) : {};
    assert.equal(saved.feed_url, `https://calendar.example.com/${tag}.ics`);
    assert.deepEqual(saved.kinds, ['concert', 'game'], 'unknown kinds dropped');
    for (const k of ['last_sync', 'last_error', 'last_result']) assert.deepEqual(saved[k], old[k] ?? null, `${k} kept`);
    const read = await post(admin, { action: 'calendar' });
    assert.deepEqual([read.body.settings.feed_url, read.body.settings.kinds], [saved.feed_url, saved.kinds], 'the read matches the row');
  } finally {
    sql(before ? `UPDATE settings SET value = ${q(before.value)} WHERE key = 'calendar'` : "DELETE FROM settings WHERE key = 'calendar'");
  }
  assert.deepEqual(sql(SETTINGS)[0][0], before, 'settings row restored exactly');
});
