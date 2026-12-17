// The on-page editor's content actions (POST /api/edit: draft, drafts, publish, discard, add, add-section, duplicate,
// hide/show, delete, move), checked in the DATABASE ROWS, not just the API's answer (Bobbie, Dec 17, 2026: every feature
// that manages data is tested against the rows). Local dev server + local D1; every row it makes is tagged and removed.
// Publish is only ever called with explicit draft ids (this test's own), never "publish all".
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { sql as rawSql, q, startServer, stopServer, makeEditor, removeEditor, edit } from './helpers/local.mjs';

/** sql() with one retry if a concurrent test run has the local database locked. */
function sql(query) {
  try { return rawSql(query); } catch (e) {
    if (!/locked|SQLITE_BUSY/i.test(String(e.stderr ?? e.message))) throw e;
    return rawSql(query);
  }
}

let ed, me, tag;
const mine = { events: new Set(), pages: new Set(), sponsors: new Set(), tiers: new Set(), sections: new Set() };
const list = (s) => [...s].join(',') || '0';
const t = (s) => `${tag} ${s}`;

before(async () => {
  await startServer();
  ed = makeEditor('editor');
  tag = ed.tag;
  [[{ id: me }]] = sql(`SELECT id FROM users WHERE email = ${q(tag + '@example.com')}`);
});

after(() => {
  if (!ed) return;
  // Anything this test added through the API (found by its _publish drafts) or made directly (tagged).
  const [ev, pg, sp, ti, se] = sql(`
    SELECT id FROM events WHERE slug LIKE ${q(tag + '%')} OR title LIKE ${q(tag + '%')} OR source_uid LIKE ${q(tag + '%')} OR id IN (SELECT entity_id FROM drafts WHERE user_id = ${me} AND entity = 'event');
    SELECT id FROM pages WHERE slug LIKE ${q(tag + '%')} OR title LIKE ${q(tag + '%')} OR id IN (SELECT entity_id FROM drafts WHERE user_id = ${me} AND entity = 'page');
    SELECT id FROM sponsors WHERE name LIKE ${q(tag + '%')} OR id IN (SELECT entity_id FROM drafts WHERE user_id = ${me} AND entity = 'sponsor');
    SELECT id FROM sponsor_tiers WHERE name LIKE ${q(tag + '%')} OR id IN (SELECT entity_id FROM drafts WHERE user_id = ${me} AND entity = 'tier');
    SELECT id FROM page_sections WHERE data LIKE ${q('%' + tag + '%')} OR id IN (SELECT entity_id FROM drafts WHERE user_id = ${me} AND entity = 'section');`);
  ev.forEach((r) => mine.events.add(r.id)); pg.forEach((r) => mine.pages.add(r.id)); sp.forEach((r) => mine.sponsors.add(r.id));
  ti.forEach((r) => mine.tiers.add(r.id)); se.forEach((r) => mine.sections.add(r.id));
  sql(`
    DELETE FROM drafts WHERE (entity = 'event' AND entity_id IN (${list(mine.events)})) OR (entity = 'page' AND entity_id IN (${list(mine.pages)}))
      OR (entity = 'sponsor' AND entity_id IN (${list(mine.sponsors)})) OR (entity = 'tier' AND entity_id IN (${list(mine.tiers)}))
      OR (entity = 'section' AND entity_id IN (${list(mine.sections)}));
    DELETE FROM event_media WHERE event_id IN (${list(mine.events)});
    DELETE FROM page_sections WHERE id IN (${list(mine.sections)}) OR page_id IN (${list(mine.pages)});
    DELETE FROM sponsors WHERE id IN (${list(mine.sponsors)}) OR tier_id IN (${list(mine.tiers)});
    DELETE FROM sponsor_tiers WHERE id IN (${list(mine.tiers)});
    DELETE FROM events WHERE id IN (${list(mine.events)});
    DELETE FROM pages WHERE id IN (${list(mine.pages)});`);
  removeEditor(ed);
  const left = sql(`SELECT COUNT(*) AS n FROM events WHERE slug LIKE ${q(tag + '%')} OR title LIKE ${q(tag + '%')};
    SELECT COUNT(*) AS n FROM pages WHERE slug LIKE ${q(tag + '%')} OR title LIKE ${q(tag + '%')};
    SELECT COUNT(*) AS n FROM sponsors WHERE name LIKE ${q(tag + '%')};
    SELECT COUNT(*) AS n FROM sponsor_tiers WHERE name LIKE ${q(tag + '%')};
    SELECT COUNT(*) AS n FROM event_media WHERE url LIKE ${q('%' + tag + '%')};
    SELECT COUNT(*) AS n FROM users WHERE email LIKE ${q(tag + '%')};`).map((r) => r[0].n);
  stopServer();
  assert.deepEqual(left, [0, 0, 0, 0, 0, 0], 'the test left no rows behind');
});

const api = (body) => edit(ed, body);

/* ---------- making test rows directly (tagged) ---------- */
function makeEvent(name, extra = {}) {
  const slug = `${tag}-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
  const cols = { slug, title: t(name), date: "date('now', '+30 days')", time: '19:00', time_tbd: 0, city: 'Warsaw', state: 'IN', location: 'Test Hall', page_id: null, image: null, body: '<p>Hello</p>', published: 1, ...extra };
  const vals = Object.entries(cols).map(([k, v]) => (k === 'date' && String(v).startsWith('date(') ? v : q(v)));
  const [[row]] = sql(`INSERT INTO events (${Object.keys(cols).join(', ')}) VALUES (${vals.join(', ')}); SELECT * FROM events WHERE slug = ${q(slug)};`).slice(1);
  mine.events.add(row.id);
  return row;
}
function makePage(name, kind = 'about', extra = {}) {
  const slug = `${tag}-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
  const cols = { kind, slug, title: t(name), summary: 'Sum', body: '<p>Page</p>', sort: 900, published: 1, ...extra };
  const [[row]] = sql(`INSERT INTO pages (${Object.keys(cols).join(', ')}) VALUES (${Object.values(cols).map(q).join(', ')}); SELECT * FROM pages WHERE kind = ${q(kind)} AND slug = ${q(slug)};`).slice(1);
  mine.pages.add(row.id);
  return row;
}
function makeTier(name, sponsors = []) {
  const [[tier]] = sql(`INSERT INTO sponsor_tiers (name, sort, published) VALUES (${q(t(name))}, 900, 1); SELECT * FROM sponsor_tiers WHERE name = ${q(t(name))};`).slice(1);
  mine.tiers.add(tier.id);
  const rows = sponsors.length ? sql(`${sponsors.map((s, i) => `INSERT INTO sponsors (tier_id, name, sort, published) VALUES (${tier.id}, ${q(t(s))}, ${i}, 1);`).join('\n')}
    SELECT * FROM sponsors WHERE tier_id = ${tier.id} ORDER BY sort;`).at(-1) : [];
  rows.forEach((r) => mine.sponsors.add(r.id));
  return { tier, sponsors: rows };
}
function makeSections(pageId, n) {
  const rows = sql(`${Array.from({ length: n }, (_, i) => `INSERT INTO page_sections (page_id, type, data, sort, published) VALUES (${pageId}, 'text', ${q(JSON.stringify({ heading: t('S' + i) }))}, ${i}, 1);`).join('\n')}
    SELECT * FROM page_sections WHERE page_id = ${pageId} ORDER BY sort;`).at(-1);
  rows.forEach((r) => mine.sections.add(r.id));
  return rows;
}
const draftsOf = (entity, id) => sql(`SELECT * FROM drafts WHERE entity = ${q(entity)} AND entity_id = ${id} ORDER BY field`)[0];
const parse = (d) => JSON.parse(d.value);

/** Everything this test owns, for "nothing changed" comparisons (one trip to the database). */
function snap() {
  return sql(`
    SELECT * FROM events WHERE id IN (${list(mine.events)}) ORDER BY id;
    SELECT * FROM pages WHERE id IN (${list(mine.pages)}) ORDER BY id;
    SELECT * FROM sponsors WHERE id IN (${list(mine.sponsors)}) OR tier_id IN (${list(mine.tiers)}) ORDER BY id;
    SELECT * FROM sponsor_tiers WHERE id IN (${list(mine.tiers)}) ORDER BY id;
    SELECT * FROM page_sections WHERE id IN (${list(mine.sections)}) OR page_id IN (${list(mine.pages)}) ORDER BY id;
    SELECT * FROM event_media WHERE event_id IN (${list(mine.events)}) ORDER BY id;
    SELECT * FROM drafts WHERE user_id = ${me}
      OR (entity = 'event' AND entity_id IN (${list(mine.events)})) OR (entity = 'page' AND entity_id IN (${list(mine.pages)}))
      OR (entity = 'sponsor' AND entity_id IN (${list(mine.sponsors)})) OR (entity = 'tier' AND entity_id IN (${list(mine.tiers)}))
      OR (entity = 'section' AND entity_id IN (${list(mine.sections)})) ORDER BY id;`);
}

/* ---------- drafts ---------- */

test('draft: saves one drafts row per field (cleaned), overwrites it on a second save, and leaves the real row alone', async () => {
  const ev = makeEvent('Draft Me');
  const page = makePage('Draft Page');
  const edits = [
    ['title', `  ${t('Renamed')}  `, t('Renamed')],
    ['body', '<p>Hi</p><script>alert(1)</script>', null], // sanitized: checked below
    ['state', ' mi ', 'MI'],
    ['time_tbd', true, 1],
    ['page_id', String(page.id), page.id],
    ['date', '2027-05-01', '2027-05-01'],
  ];
  for (const [field, value, want] of edits) {
    const r = await api({ action: 'draft', ref: `event:${ev.id}`, field, value });
    assert.equal(r.status, 200, `${field}: ${JSON.stringify(r.body)}`);
    if (want !== null) assert.deepEqual(r.body.value, want, `${field} answer`);
  }
  // Second save of the same field updates the same row.
  const first = draftsOf('event', ev.id).find((d) => d.field === 'title');
  await api({ action: 'draft', ref: `event:${ev.id}`, field: 'title', value: t('Renamed Again') });
  const [drafts, [row]] = sql(`SELECT * FROM drafts WHERE entity = 'event' AND entity_id = ${ev.id} ORDER BY field;
    SELECT * FROM events WHERE id = ${ev.id};`);
  assert.deepEqual(drafts.map((d) => d.field), ['body', 'date', 'page_id', 'state', 'time_tbd', 'title'], 'exactly one row per field');
  const by = Object.fromEntries(drafts.map((d) => [d.field, parse(d)]));
  assert.equal(by.title, t('Renamed Again'));
  assert.equal(drafts.find((d) => d.field === 'title').id, first.id, 'the second save updated the same drafts row');
  assert.equal(by.state, 'MI'); assert.equal(by.time_tbd, 1); assert.equal(by.page_id, page.id); assert.equal(by.date, '2027-05-01');
  assert.match(by.body, /<p>Hi<\/p>/); assert.doesNotMatch(by.body, /script|alert/, 'rich text is sanitized before it is stored');
  assert.ok(drafts.every((d) => d.user_id === me), 'each draft records who made it');
  assert.deepEqual(row, ev, 'the event row itself is untouched until Publish');
});

test('draft: a refused edit (unknown field, bad date/time, unsafe link or picture) changes no rows', async () => {
  const ev = makeEvent('Refuse Me');
  const { sponsors: [sp] } = makeTier('Refuse Tier', ['Refuse Sponsor']);
  const page = makePage('Refuse Page');
  const before = snap();
  const bad = [
    { ref: `event:${ev.id}`, field: 'published', value: 1 },
    { ref: `event:${ev.id}`, field: 'slug', value: 'x' },
    { ref: `event:${ev.id}`, field: 'tix_on', value: 1 },
    { ref: `event:${ev.id}`, field: 'date', value: 'next week' },
    { ref: `event:${ev.id}`, field: 'time', value: '7pm' },
    { ref: `event:${ev.id}`, field: 'image', value: 'javascript:alert(1)' },
    { ref: `sponsor:${sp.id}`, field: 'url', value: 'javascript:alert(1)' },
    { ref: `page:${page.id}`, field: 'hero_image', value: 'data:text/html,<script>alert(1)</script>' },
    { ref: `page:${page.id}`, field: 'kind', value: 'system' },
  ];
  for (const b of bad) {
    const r = await api({ action: 'draft', ...b });
    assert.ok(r.status >= 400, `${b.ref} ${b.field} refused (${r.status})`);
    assert.doesNotMatch(JSON.stringify(r.body), /D1_|SQLITE/);
  }
  assert.deepEqual(snap(), before, 'no row changed and no draft saved');
});

test('drafts (the list): each item matches the drafts rows; hidden items without drafts are listed under hidden', async () => {
  const ev = makeEvent('Listed', { published: 0 });
  const hiddenEv = makeEvent('Hidden No Drafts', { published: 0 });
  const shownEv = makeEvent('Shown No Drafts');
  await api({ action: 'draft', ref: `event:${ev.id}`, field: 'title', value: t('Listed New') });
  await api({ action: 'draft', ref: `event:${ev.id}`, field: 'time_tbd', value: true });
  sql(`INSERT INTO drafts (entity, entity_id, field, value, user_id) VALUES ('event', ${ev.id}, '_publish', '1', ${me})`);
  const r = await api({ action: 'drafts' });
  assert.equal(r.status, 200);
  const [rows] = sql(`SELECT id, field FROM drafts WHERE entity = 'event' AND entity_id = ${ev.id}`);
  const item = r.body.items.filter((i) => i.entity === 'event' && i.id === ev.id);
  assert.equal(item.length, 1, 'one item per edited event');
  assert.deepEqual([...item[0].ids].sort((a, b) => a - b), rows.map((x) => x.id).sort((a, b) => a - b), 'the item carries exactly its drafts rows');
  assert.deepEqual([...item[0].fields].sort(), ['time tbd', 'title']);
  assert.equal(item[0].isNew, true, 'a _publish draft marks it new');
  assert.equal(item[0].who, 'Test Editor');
  assert.equal(item[0].name, ev.title, 'named by the live row');
  assert.equal(item[0].url, `/events/${ev.slug}`);
  assert.ok(r.body.hidden.some((h) => h.ref === `event:${hiddenEv.id}` && h.name === hiddenEv.title), 'a hidden event with no drafts is under hidden');
  assert.ok(!r.body.hidden.some((h) => h.ref === `event:${ev.id}`), 'an item with drafts is not also under hidden');
  assert.ok(!r.body.hidden.some((h) => h.ref === `event:${shownEv.id}`), 'a shown event is not hidden');
  // Every listed item's ids are real drafts rows for that item.
  const all = r.body.items.flatMap((i) => i.ids);
  const [[{ n }]] = sql(`SELECT COUNT(*) AS n FROM drafts WHERE id IN (${all.join(',') || 0})`);
  assert.ok(n <= all.length && item[0].ids.every((id) => rows.some((x) => x.id === id)));
});

test('publish (with ids): only those drafts reach the tables, their rows are deleted, the rest stay drafts', async () => {
  const ev = makeEvent('Pub Event', { published: 0 });
  const other = makeEvent('Pub Other');
  for (const [field, value] of [['title', t('Pub Live')], ['time_tbd', true], ['location', 'New Hall'], ['body', '<p>New <b>body</b></p>']]) {
    assert.equal((await api({ action: 'draft', ref: `event:${ev.id}`, field, value })).status, 200);
  }
  await api({ action: 'draft', ref: `event:${other.id}`, field: 'title', value: t('Other Draft') });
  sql(`INSERT INTO drafts (entity, entity_id, field, value, user_id) VALUES ('event', ${ev.id}, '_publish', '1', ${me}); UPDATE events SET updated_at = '2000-01-01 00:00:00' WHERE id = ${ev.id};`);
  const ds = draftsOf('event', ev.id);
  const keep = ds.find((d) => d.field === 'location');
  const ids = ds.filter((d) => d !== keep).map((d) => d.id);
  const r = await api({ action: 'publish', ids });
  assert.equal(r.status, 200); assert.equal(r.body.published, ids.length);
  const [[row], left, [otherRow], otherDrafts] = sql(`SELECT * FROM events WHERE id = ${ev.id};
    SELECT * FROM drafts WHERE entity = 'event' AND entity_id = ${ev.id};
    SELECT * FROM events WHERE id = ${other.id};
    SELECT * FROM drafts WHERE entity = 'event' AND entity_id = ${other.id};`);
  assert.equal(row.title, t('Pub Live'));
  assert.equal(row.time_tbd, 1); assert.equal(row.time, null, 'time to be announced clears the time');
  assert.equal(row.body, '<p>New <b>body</b></p>');
  assert.equal(row.location, ev.location, 'the draft not picked is not applied');
  assert.equal(row.published, 1, '_publish makes it live');
  assert.equal(row.slug, `${tag}-pub-live-warsaw-in-${ev.date}`, 'a new event gets its name-city-state-date link');
  assert.notEqual(row.updated_at, '2000-01-01 00:00:00', 'updated_at stamped');
  for (const k of ['date', 'city', 'state', 'page_id', 'image', 'tix_on', 'source_uid']) assert.equal(row[k], ev[k], `${k} unchanged`);
  assert.deepEqual(left.map((d) => d.id), [keep.id], 'only the published drafts rows are gone');
  assert.deepEqual(otherRow, other, 'another event is untouched');
  assert.equal(otherDrafts.length, 1, 'and keeps its draft');
});

test('publish (with ids): page slug drafts get a unique slug within the kind; section data is re-cleaned', async () => {
  const a = makePage('Slug A'), b = makePage('Slug B');
  const [sec] = makeSections(b.id, 1);
  await api({ action: 'draft', ref: `page:${b.id}`, field: 'slug', value: a.slug });
  await api({ action: 'draft', ref: `section:${sec.id}`, field: 'data', value: { heading: t('Sec'), body: '<p>x</p><img src=x onerror=alert(1)>', evil: 1, href: '/contact' } });
  const ds = [...draftsOf('page', b.id), ...draftsOf('section', sec.id)];
  assert.deepEqual(JSON.parse(parse(ds.find((d) => d.entity === 'section'))).evil, undefined, 'unknown section keys are dropped on save');
  await api({ action: 'publish', ids: ds.map((d) => d.id) });
  const [[pa], [pb], [s], left] = sql(`SELECT * FROM pages WHERE id = ${a.id}; SELECT * FROM pages WHERE id = ${b.id};
    SELECT * FROM page_sections WHERE id = ${sec.id};
    SELECT id FROM drafts WHERE (entity = 'page' AND entity_id = ${b.id}) OR (entity = 'section' AND entity_id = ${sec.id});`);
  assert.equal(pa.slug, a.slug, 'the other page keeps its slug');
  assert.equal(pb.slug, `${a.slug}-2`, 'a taken slug gets -2');
  const data = JSON.parse(s.data);
  assert.deepEqual(Object.keys(data).sort(), ['body', 'heading', 'href']);
  assert.equal(data.heading, t('Sec')); assert.equal(data.href, '/contact');
  assert.doesNotMatch(data.body, /onerror|alert/);
  assert.deepEqual(left, []);
});

test('discard: deletes exactly the given drafts rows and nothing else', async () => {
  const ev = makeEvent('Discard Me');
  await api({ action: 'draft', ref: `event:${ev.id}`, field: 'title', value: t('Gone') });
  await api({ action: 'draft', ref: `event:${ev.id}`, field: 'location', value: 'Kept Hall' });
  const ds = draftsOf('event', ev.id);
  const r = await api({ action: 'discard', ids: [ds.find((d) => d.field === 'title').id] });
  assert.equal(r.status, 200);
  const [left, [row]] = sql(`SELECT field FROM drafts WHERE entity = 'event' AND entity_id = ${ev.id}; SELECT * FROM events WHERE id = ${ev.id};`);
  assert.deepEqual(left.map((d) => d.field), ['location']);
  assert.deepEqual(row, ev, 'the event is unchanged');
  const before = snap();
  assert.equal((await api({ action: 'discard', ids: [] })).status, 200);
  assert.deepEqual(snap(), before, 'discarding nothing changes nothing');
});

/* ---------- add ---------- */

test('add event: one hidden row with the defaults (and the page given), plus its _publish draft', async () => {
  const page = makePage('Ensemble');
  const r = await api({ action: 'add', what: 'event', page_id: page.id });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const slug = r.body.url.replace('/events/', '');
  const [rows] = sql(`SELECT * FROM events WHERE slug = ${q(slug)}`);
  assert.equal(rows.length, 1, 'exactly one event made');
  const e = rows[0]; mine.events.add(e.id);
  assert.deepEqual([e.title, e.time, e.time_tbd, e.city, e.state, e.location, e.page_id, e.published, e.tix_on, e.source_uid],
    ['New event', null, 1, 'Warsaw', 'IN', '', page.id, 0, 0, null]);
  assert.match(e.date, /^\d{4}-\d{2}-\d{2}$/);
  const ds = draftsOf('event', e.id);
  assert.deepEqual(ds.map((d) => [d.field, parse(d), d.user_id]), [['_publish', 1, me]]);
});

test('add page: each kind (about, volunteer, general; anything else is about) gets one hidden row at the end of its kind', async () => {
  for (const [kind, want, title] of [['about', 'about', 'New lineup page'], ['volunteer', 'volunteer', 'New volunteer role'], ['general', 'general', 'New page'], ['system', 'about', 'New lineup page']]) {
    const [[{ m }]] = sql(`SELECT MAX(sort) AS m FROM pages WHERE kind = ${q(want)}`);
    const r = await api({ action: 'add', what: 'page', kind });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const slug = r.body.url.split('/').pop();
    const [rows] = sql(`SELECT * FROM pages WHERE slug = ${q(slug)}`);
    assert.equal(rows.length, 1, `${kind}: exactly one page`);
    const p = rows[0]; mine.pages.add(p.id);
    assert.deepEqual([p.kind, p.title, p.summary, p.body, p.published], [want, title, '', '', 0], kind);
    assert.ok(p.sort > m, `${kind}: sorted after the others`);
    assert.equal(r.body.url, { about: `/about/${slug}`, volunteer: `/volunteers/${slug}`, general: `/pages/${slug}` }[want]);
    assert.deepEqual(draftsOf('page', p.id).map((d) => [d.field, d.user_id]), [['_publish', me]]);
  }
});

test('add sponsor and tier: one hidden row each, sorted last, with a _publish draft', async () => {
  const { tier, sponsors } = makeTier('Add Tier', ['A1', 'A2']);
  const r = await api({ action: 'add', what: 'sponsor', tier: tier.id });
  assert.equal(r.status, 200);
  mine.sponsors.add(r.body.id);
  const [inTier] = sql(`SELECT * FROM sponsors WHERE tier_id = ${tier.id} ORDER BY sort`);
  assert.equal(inTier.length, 3, 'exactly one sponsor added');
  const s = inTier.find((x) => x.id === r.body.id);
  assert.deepEqual([s.name, s.sort, s.published, s.url, s.logo], ['New sponsor', 2, 0, null, null]);
  assert.deepEqual(inTier.filter((x) => x.id !== s.id), sponsors, 'the others are untouched');
  assert.deepEqual(draftsOf('sponsor', s.id).map((d) => [d.field, d.user_id]), [['_publish', me]]);

  const [[{ m }]] = sql('SELECT MAX(sort) AS m FROM sponsor_tiers');
  assert.equal((await api({ action: 'add', what: 'tier' })).status, 200);
  const [made] = sql(`SELECT t.* FROM sponsor_tiers t JOIN drafts d ON d.entity = 'tier' AND d.entity_id = t.id AND d.field = '_publish' WHERE d.user_id = ${me}`);
  assert.equal(made.length, 1, 'exactly one tier added');
  mine.tiers.add(made[0].id);
  assert.deepEqual([made[0].name, made[0].published], ['New tier', 0]);
  assert.ok(made[0].sort > m);

  const before = snap();
  assert.equal((await api({ action: 'add', what: 'user' })).status, 400, 'an unknown kind of item is refused');
  assert.deepEqual(snap(), before);
});

test('add-section: each type makes one hidden section at the end of the page (button gets a label and link); only on pages', async () => {
  const page = makePage('Sections');
  makeSections(page.id, 1);
  for (const [type, want] of [['text', 'text'], ['gallery', 'gallery'], ['video', 'video'], ['button', 'button'], ['iframe', 'text']]) {
    const r = await api({ action: 'add-section', ref: `page:${page.id}`, type, heading: t(type) });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  }
  const [secs] = sql(`SELECT * FROM page_sections WHERE page_id = ${page.id} ORDER BY sort`);
  secs.forEach((s) => mine.sections.add(s.id));
  assert.equal(secs.length, 6, 'one row per add');
  assert.deepEqual(secs.map((s) => s.sort), [0, 1, 2, 3, 4, 5]);
  const added = secs.slice(1);
  assert.deepEqual(added.map((s) => s.type), ['text', 'gallery', 'video', 'button', 'text'], 'an unknown type becomes text');
  assert.ok(added.every((s) => s.published === 0));
  assert.deepEqual(JSON.parse(added[3].data), { heading: t('button'), label: 'Get in touch', href: '/contact' });
  assert.deepEqual(JSON.parse(added[0].data), { heading: t('text') });
  const [ds] = sql(`SELECT entity_id, field, user_id FROM drafts WHERE entity = 'section' AND entity_id IN (${added.map((s) => s.id).join(',')}) ORDER BY entity_id`);
  assert.deepEqual(ds, added.map((s) => ({ entity_id: s.id, field: '_publish', user_id: me })));

  const ev = makeEvent('Not A Page');
  const before = snap();
  assert.equal((await api({ action: 'add-section', ref: `event:${ev.id}`, type: 'text' })).status, 400);
  assert.deepEqual(snap(), before, 'refused: nothing added');
});

test('duplicate: a hidden copy of the event with its photos; the original is untouched; only events', async () => {
  const page = makePage('Dup Ensemble');
  const src = makeEvent('Dup Source', { page_id: page.id, image: `/media/${tag}/cover.jpg`, body: '<p>Body</p>', location: 'Dup Hall', tix_on: 1 });
  sql(`INSERT INTO event_media (event_id, url, caption, sort) VALUES (${src.id}, ${q(`/media/${tag}/a.jpg`)}, 'A', 0), (${src.id}, ${q(`/media/${tag}/b.jpg`)}, 'B', 1)`);
  const before = snap();
  const r = await api({ action: 'duplicate', ref: `event:${src.id}` });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const slug = r.body.url.replace('/events/', '');
  const [[copy], copyMedia, srcAfter, srcMedia] = sql(`SELECT * FROM events WHERE slug = ${q(slug)};
    SELECT url, caption, sort FROM event_media WHERE event_id = (SELECT id FROM events WHERE slug = ${q(slug)}) ORDER BY sort;
    SELECT * FROM events WHERE id = ${src.id};
    SELECT * FROM event_media WHERE event_id = ${src.id} ORDER BY id;`);
  mine.events.add(copy.id);
  assert.equal(copy.title, `${src.title} (copy)`);
  for (const k of ['date', 'time', 'time_tbd', 'city', 'state', 'location', 'page_id', 'image', 'body']) assert.equal(copy[k], src[k], `${k} copied`);
  assert.equal(copy.published, 0, 'the copy starts hidden');
  assert.equal(copy.tix_on, 0, 'ticket sales are not copied');
  assert.deepEqual(copyMedia, [{ url: `/media/${tag}/a.jpg`, caption: 'A', sort: 0 }, { url: `/media/${tag}/b.jpg`, caption: 'B', sort: 1 }]);
  assert.deepEqual(draftsOf('event', copy.id).map((d) => [d.field, d.user_id]), [['_publish', me]]);
  assert.deepEqual(srcAfter, before[0].filter((e) => e.id === src.id), 'the original event is unchanged');
  assert.deepEqual(srcMedia, before[5].filter((m) => m.event_id === src.id), 'and keeps its photos');

  const before2 = snap();
  assert.equal((await api({ action: 'duplicate', ref: `page:${page.id}` })).status, 400);
  assert.deepEqual(snap(), before2, 'refused: nothing copied');
});

/* ---------- hide / show ---------- */

test('hide/show: sets published on exactly that row; show drops only its _publish draft (and approves a waiting ParentSquare event)', async () => {
  const ev = makeEvent('Hide Event');
  const page = makePage('Hide Page');
  const [sec] = makeSections(page.id, 1);
  const { tier, sponsors: [sp] } = makeTier('Hide Tier', ['Hide Sponsor']);
  const other = makeEvent('Hide Other');
  for (const ref of [`event:${ev.id}`, `page:${page.id}`, `section:${sec.id}`, `tier:${tier.id}`, `sponsor:${sp.id}`]) {
    assert.equal((await api({ action: 'hide', ref })).status, 200, ref);
  }
  let [[e], [p], [s], [ti], [so], [o]] = sql(`SELECT published FROM events WHERE id = ${ev.id}; SELECT published FROM pages WHERE id = ${page.id};
    SELECT published FROM page_sections WHERE id = ${sec.id}; SELECT published FROM sponsor_tiers WHERE id = ${tier.id};
    SELECT published FROM sponsors WHERE id = ${sp.id}; SELECT * FROM events WHERE id = ${other.id};`);
  assert.deepEqual([e, p, s, ti, so].map((x) => x.published), [0, 0, 0, 0, 0]);
  assert.deepEqual(o, other, 'another event is untouched');

  await api({ action: 'draft', ref: `event:${ev.id}`, field: 'title', value: t('Hide Draft') });
  sql(`INSERT INTO drafts (entity, entity_id, field, value, user_id) VALUES ('event', ${ev.id}, '_publish', '1', ${me})`);
  assert.equal((await api({ action: 'show', ref: `event:${ev.id}` })).status, 200);
  const [[e2], ds] = sql(`SELECT * FROM events WHERE id = ${ev.id}; SELECT field FROM drafts WHERE entity = 'event' AND entity_id = ${ev.id};`);
  assert.equal(e2.published, 1);
  assert.equal(e2.title, ev.title, 'show does not publish text drafts');
  assert.deepEqual(ds.map((d) => d.field), ['title'], 'only the _publish draft is dropped');

  const synced = makeEvent('Hide Synced', { source_uid: `${tag}-uid-show`, sync_state: 'pending', published: 0 });
  await api({ action: 'show', ref: `event:${synced.id}` });
  const [[sy]] = sql(`SELECT published, sync_state FROM events WHERE id = ${synced.id}`);
  assert.deepEqual(sy, { published: 1, sync_state: 'approved' });
});

test('hide/show: system pages and event photos are refused and nothing changes', async () => {
  const [sys] = sql("SELECT * FROM pages WHERE kind = 'system' ORDER BY id");
  const ev = makeEvent('Hide Refused');
  sql(`INSERT INTO event_media (event_id, url, caption, sort) VALUES (${ev.id}, ${q(`/media/${tag}/h.jpg`)}, '', 0)`);
  const [[m]] = sql(`SELECT id FROM event_media WHERE event_id = ${ev.id}`);
  const before = snap();
  for (const p of sys) {
    assert.equal((await api({ action: 'hide', ref: `page:${p.id}` })).status, 400, p.slug);
  }
  assert.equal((await api({ action: 'hide', ref: `media:${m.id}` })).status, 400);
  assert.equal((await api({ action: 'hide', ref: `user:${me}` })).status, 400);
  const [sysAfter] = sql("SELECT * FROM pages WHERE kind = 'system' ORDER BY id");
  assert.deepEqual(sysAfter, sys, 'every system page is unchanged');
  assert.deepEqual(snap(), before);
});

/* ---------- delete ---------- */

test('delete event: the row, its photos and its drafts are gone; other events keep theirs', async () => {
  const ev = makeEvent('Delete Event');
  const keep = makeEvent('Delete Keep');
  sql(`INSERT INTO event_media (event_id, url, caption, sort) VALUES (${ev.id}, ${q(`/media/${tag}/d1.jpg`)}, '', 0), (${ev.id}, ${q(`/media/${tag}/d2.jpg`)}, '', 1), (${keep.id}, ${q(`/media/${tag}/k.jpg`)}, '', 0)`);
  await api({ action: 'draft', ref: `event:${ev.id}`, field: 'title', value: t('Del Draft') });
  await api({ action: 'draft', ref: `event:${keep.id}`, field: 'title', value: t('Keep Draft') });
  const before = snap();
  assert.equal((await api({ action: 'delete', ref: `event:${ev.id}` })).status, 200);
  const [rows, media, ds, [k], kMedia, kDrafts] = sql(`SELECT id FROM events WHERE id = ${ev.id}; SELECT id FROM event_media WHERE event_id = ${ev.id};
    SELECT id FROM drafts WHERE entity = 'event' AND entity_id = ${ev.id};
    SELECT * FROM events WHERE id = ${keep.id}; SELECT * FROM event_media WHERE event_id = ${keep.id}; SELECT * FROM drafts WHERE entity = 'event' AND entity_id = ${keep.id};`);
  assert.deepEqual([rows, media, ds], [[], [], []]);
  assert.deepEqual(k, keep);
  assert.deepEqual(kMedia, before[5].filter((m) => m.event_id === keep.id));
  assert.deepEqual(kDrafts, before[6].filter((d) => d.entity === 'event' && d.entity_id === keep.id));
});

test('delete a ParentSquare event: a hidden dismissed stub stays (so the sync does not bring it back); photos and drafts go', async () => {
  const ev = makeEvent('Delete Synced', { source_uid: `${tag}-uid-del`, sync_state: 'approved' });
  sql(`INSERT INTO event_media (event_id, url, caption, sort) VALUES (${ev.id}, ${q(`/media/${tag}/s.jpg`)}, '', 0)`);
  await api({ action: 'draft', ref: `event:${ev.id}`, field: 'title', value: t('Synced Draft') });
  assert.equal((await api({ action: 'delete', ref: `event:${ev.id}` })).status, 200);
  const [[row], media, ds] = sql(`SELECT * FROM events WHERE id = ${ev.id}; SELECT id FROM event_media WHERE event_id = ${ev.id};
    SELECT id FROM drafts WHERE entity = 'event' AND entity_id = ${ev.id};`);
  assert.deepEqual({ ...row, published: undefined, sync_state: undefined, updated_at: undefined }, { ...ev, published: undefined, sync_state: undefined, updated_at: undefined }, 'the stub keeps its data');
  assert.deepEqual([row.published, row.sync_state], [0, 'dismissed']);
  assert.deepEqual([media, ds], [[], []]);
});

test('delete page: the page, its sections and its drafts go; its events stay with no page', async () => {
  const page = makePage('Delete Page');
  const secs = makeSections(page.id, 2);
  const ev = makeEvent('Delete Page Event', { page_id: page.id });
  await api({ action: 'draft', ref: `page:${page.id}`, field: 'title', value: t('Del Page Draft') });
  assert.equal((await api({ action: 'delete', ref: `page:${page.id}` })).status, 200);
  const [p, s, pd, [e]] = sql(`SELECT id FROM pages WHERE id = ${page.id}; SELECT id FROM page_sections WHERE page_id = ${page.id};
    SELECT id FROM drafts WHERE entity = 'page' AND entity_id = ${page.id}; SELECT * FROM events WHERE id = ${ev.id};`);
  assert.deepEqual([p, s, pd], [[], [], []], 'page, sections and page drafts are gone');
  assert.equal(e.page_id, null, 'the event stays, with no page');
  assert.deepEqual({ ...e, page_id: page.id }, ev, 'and is otherwise unchanged');
  secs.forEach((x) => mine.sections.add(x.id));
});

// Found by this test (Dec 17, 2026): deleting a page used to leave its sections' drafts behind (shown in Drafts with no link).
test('delete page: drafts on its sections go too', async () => {
  const page = makePage('Delete Page Sec Drafts');
  const [sec] = makeSections(page.id, 1);
  await api({ action: 'draft', ref: `section:${sec.id}`, field: 'data', value: { heading: t('Orphan') } });
  await api({ action: 'delete', ref: `page:${page.id}` });
  const [sd] = sql(`SELECT id FROM drafts WHERE entity = 'section' AND entity_id = ${sec.id}`);
  assert.deepEqual(sd, [], 'no drafts left for a section that no longer exists');
});

test('delete tier: the tier and its sponsors go, other tiers keep theirs; delete sponsor and section remove just that row and its drafts', async () => {
  const a = makeTier('Del Tier', ['T1', 'T2']);
  const b = makeTier('Keep Tier', ['K1']);
  await api({ action: 'draft', ref: `tier:${a.tier.id}`, field: 'name', value: t('Tier Draft') });
  assert.equal((await api({ action: 'delete', ref: `tier:${a.tier.id}` })).status, 200);
  const [ti, sp, td, keepSp, [keepT]] = sql(`SELECT id FROM sponsor_tiers WHERE id = ${a.tier.id}; SELECT id FROM sponsors WHERE tier_id = ${a.tier.id};
    SELECT id FROM drafts WHERE entity = 'tier' AND entity_id = ${a.tier.id};
    SELECT * FROM sponsors WHERE tier_id = ${b.tier.id}; SELECT * FROM sponsor_tiers WHERE id = ${b.tier.id};`);
  assert.deepEqual([ti, sp, td], [[], [], []]);
  assert.deepEqual(keepSp, b.sponsors); assert.deepEqual(keepT, b.tier);

  const c = makeTier('Del Sponsor Tier', ['S1', 'S2']);
  await api({ action: 'draft', ref: `sponsor:${c.sponsors[0].id}`, field: 'name', value: t('Sp Draft') });
  assert.equal((await api({ action: 'delete', ref: `sponsor:${c.sponsors[0].id}` })).status, 200);
  const page = makePage('Del Section Page');
  const secs = makeSections(page.id, 2);
  await api({ action: 'draft', ref: `section:${secs[0].id}`, field: 'data', value: { heading: t('Sec Draft') } });
  assert.equal((await api({ action: 'delete', ref: `section:${secs[0].id}` })).status, 200);
  const [left, sd, secLeft, secDrafts, [pg]] = sql(`SELECT * FROM sponsors WHERE tier_id = ${c.tier.id};
    SELECT id FROM drafts WHERE entity = 'sponsor' AND entity_id = ${c.sponsors[0].id};
    SELECT * FROM page_sections WHERE page_id = ${page.id}; SELECT id FROM drafts WHERE entity = 'section' AND entity_id = ${secs[0].id};
    SELECT * FROM pages WHERE id = ${page.id};`);
  assert.deepEqual(left, [c.sponsors[1]]); assert.deepEqual(sd, []);
  assert.deepEqual(secLeft, [secs[1]]); assert.deepEqual(secDrafts, []);
  assert.deepEqual(pg, page, 'the page itself is untouched');
});

// Found by this test (Dec 17, 2026): deleting a tier used to leave its sponsors' drafts behind.
test('delete tier: drafts on its sponsors go too', async () => {
  const a = makeTier('Del Tier Sp Drafts', ['O1']);
  await api({ action: 'draft', ref: `sponsor:${a.sponsors[0].id}`, field: 'name', value: t('Orphan Sp') });
  await api({ action: 'delete', ref: `tier:${a.tier.id}` });
  const [sd] = sql(`SELECT id FROM drafts WHERE entity = 'sponsor' AND entity_id = ${a.sponsors[0].id}`);
  assert.deepEqual(sd, [], 'no drafts left for a sponsor that no longer exists');
});

test('delete: system pages, missing pages and unknown kinds are refused and nothing changes', async () => {
  const [sys] = sql("SELECT * FROM pages WHERE kind = 'system' ORDER BY id");
  const [linked] = sql(`SELECT id, page_id FROM events WHERE page_id IN (${sys.map((p) => p.id).join(',')}) ORDER BY id`);
  makePage('Delete Refused');
  const before = snap();
  for (const p of sys) assert.equal((await api({ action: 'delete', ref: `page:${p.id}` })).status, 400, p.slug);
  assert.equal((await api({ action: 'delete', ref: `user:${me}` })).status, 400);
  const [sysAfter, linkedAfter] = sql(`SELECT * FROM pages WHERE kind = 'system' ORDER BY id;
    SELECT id, page_id FROM events WHERE page_id IN (${sys.map((p) => p.id).join(',')}) ORDER BY id;`);
  assert.deepEqual(sysAfter, sys); assert.deepEqual(linkedAfter, linked, 'no event lost its page');
  assert.deepEqual(snap(), before);
});

/* ---------- move ---------- */

test('move: sponsors within their tier and sections within their page swap with the neighbour; the ends do nothing', async () => {
  const a = makeTier('Move Tier', ['M0', 'M1', 'M2']);
  const b = makeTier('Move Other', ['O0', 'O1']);
  const order = (tid) => sql(`SELECT id FROM sponsors WHERE tier_id = ${tid} ORDER BY sort, id`)[0].map((r) => r.id);
  const [s0, s1, s2] = a.sponsors.map((s) => s.id);
  await api({ action: 'move', ref: `sponsor:${s2}`, dir: -1 });
  assert.deepEqual(order(a.tier.id), [s0, s2, s1]);
  await api({ action: 'move', ref: `sponsor:${s0}`, dir: -1 });
  assert.deepEqual(order(a.tier.id), [s0, s2, s1], 'the first one cannot go further up');
  await api({ action: 'move', ref: `sponsor:${s0}`, dir: 1 });
  assert.deepEqual(order(a.tier.id), [s2, s0, s1]);
  const [rows, other] = sql(`SELECT * FROM sponsors WHERE tier_id = ${a.tier.id} ORDER BY id; SELECT * FROM sponsors WHERE tier_id = ${b.tier.id} ORDER BY id;`);
  assert.deepEqual(rows.map((r) => ({ ...r, sort: 0 })), a.sponsors.map((r) => ({ ...r, sort: 0 })), 'only sort changed');
  assert.deepEqual(other, b.sponsors, 'the other tier is untouched');

  const page = makePage('Move Sections');
  const secs = makeSections(page.id, 3);
  await api({ action: 'move', ref: `section:${secs[0].id}`, dir: 1 });
  const [secRows] = sql(`SELECT * FROM page_sections WHERE page_id = ${page.id} ORDER BY sort, id`);
  assert.deepEqual(secRows.map((s) => s.id), [secs[1].id, secs[0].id, secs[2].id]);
  assert.deepEqual(secRows.map((s) => s.sort), [0, 1, 2]);
  assert.deepEqual(secRows.map((s) => ({ ...s, sort: 0 })).sort((x, y) => x.id - y.id), secs.map((s) => ({ ...s, sort: 0 })), 'only sort changed');

  const ev = makeEvent('Move Refused');
  const before = snap();
  assert.equal((await api({ action: 'move', ref: `event:${ev.id}`, dir: 1 })).status, 400, 'events have no order');
  assert.deepEqual(snap(), before);
});

test('move: pages within their kind and tiers swap with the neighbour, other rows keep their order (shared rows restored)', async () => {
  const [pagesBefore, tiersBefore] = sql("SELECT id, sort FROM pages WHERE kind = 'general' ORDER BY id; SELECT id, sort FROM sponsor_tiers ORDER BY id;");
  try {
    const p1 = makePage('Move P1', 'general', { sort: 9990 }), p2 = makePage('Move P2', 'general', { sort: 9991 });
    const ab = makePage('Move About', 'about', { sort: 950 });
    const ids = () => sql("SELECT id FROM pages WHERE kind = 'general' ORDER BY sort, id")[0].map((r) => r.id);
    const was = ids();
    await api({ action: 'move', ref: `page:${p2.id}`, dir: -1 });
    const now = ids();
    const want = [...was]; const i = want.indexOf(p2.id); [want[i - 1], want[i]] = [want[i], want[i - 1]];
    assert.deepEqual(now, want, 'the page swapped with the one above, the rest keep their order');
    assert.equal(now.indexOf(p1.id), now.indexOf(p2.id) + 1);
    const [[abAfter]] = sql(`SELECT * FROM pages WHERE id = ${ab.id}`);
    assert.deepEqual(abAfter, ab, 'a page of another kind is untouched');

    const x = makeTier('Move T1'), y = makeTier('Move T2');
    sql(`UPDATE sponsor_tiers SET sort = 9990 WHERE id = ${x.tier.id}; UPDATE sponsor_tiers SET sort = 9991 WHERE id = ${y.tier.id};`);
    const tids = () => sql('SELECT id FROM sponsor_tiers ORDER BY sort, id')[0].map((r) => r.id);
    const tw = tids();
    await api({ action: 'move', ref: `tier:${y.tier.id}`, dir: -1 });
    const tn = tids();
    const twant = [...tw]; const j = twant.indexOf(y.tier.id); [twant[j - 1], twant[j]] = [twant[j], twant[j - 1]];
    assert.deepEqual(tn, twant);
    assert.equal(tn.indexOf(x.tier.id), tn.indexOf(y.tier.id) + 1);
  } finally {
    // move renumbers the whole group: put the site's own rows back exactly as they were.
    sql([...pagesBefore.map((r) => `UPDATE pages SET sort = ${r.sort} WHERE id = ${r.id};`), ...tiersBefore.map((r) => `UPDATE sponsor_tiers SET sort = ${r.sort} WHERE id = ${r.id};`)].join('\n'));
    const [pa, ta] = sql(`SELECT id, sort FROM pages WHERE kind = 'general' AND id IN (${pagesBefore.map((r) => r.id).join(',') || 0}) ORDER BY id;
      SELECT id, sort FROM sponsor_tiers WHERE id IN (${tiersBefore.map((r) => r.id).join(',') || 0}) ORDER BY id;`);
    assert.deepEqual([pa, ta], [pagesBefore, tiersBefore], 'shared rows restored');
  }
});
