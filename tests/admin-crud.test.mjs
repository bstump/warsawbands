// Users, invites, contact-form departments and site settings (Manage panel, admins only), checked in the DATABASE
// (Bobbie, Dec 17, 2026: every feature that manages data is tested by its rows). Create: each row went in once with the
// right values. Read: what the API returns matches the rows. Update: the right rows changed and nothing else did.
// Delete: the rows (and their sessions) are gone. A refused request changes nothing.
// Local dev server + local D1 only. Everything made here is tagged (zz-test-…@example.com) and removed in after();
// the global `site` and `contacts` settings rows are snapshotted first and restored exactly, even if a test fails.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, pbkdf2Sync } from 'node:crypto';
import { BASE, sql, q, startServer, stopServer } from './helpers/local.mjs';

const TAG = 'zz-test-' + randomBytes(4).toString('hex');
const mail = (who) => `${TAG}-${who}@example.com`;
const LIKE = q(`${TAG}-%@example.com`);
const sha = (s) => createHash('sha256').update(s).digest('hex');
const nowS = () => Math.floor(Date.now() / 1000);
const SETTING_KEYS = "('site', 'contacts')";

let admin, editor, settingsBefore;

/** Signed-in test users (one sql call): [{ who, role }] → { who: { id, email, cookie, token } }. */
function makeUsers(list) {
  const made = list.map(({ who, role, name = 'Test ' + who }) => ({ who, role, name, email: mail(who), token: randomBytes(24).toString('hex') }));
  sql(made.map((u) => `INSERT INTO users (email, name, password_hash, role) VALUES (${q(u.email)}, ${q(u.name)}, 'x', ${q(u.role)});
    INSERT INTO sessions (id, user_id, expires_at) VALUES (${q(sha(u.token))}, (SELECT id FROM users WHERE email = ${q(u.email)}), ${nowS() + 3600});`).join('\n'));
  const rows = sql(`SELECT id, email FROM users WHERE email IN (${made.map((u) => q(u.email)).join(', ')})`)[0];
  return Object.fromEntries(made.map((u) => [u.who, { ...u, id: rows.find((r) => r.email === u.email).id, cookie: `wb_session=${u.token}` }]));
}
const api = async (who, body) => {
  const r = await fetch(BASE + '/api/edit', { method: 'POST', headers: { 'content-type': 'application/json', Origin: BASE, Cookie: who.cookie }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
};
/** Everything this file can touch, as rows: our tagged users/sessions/invites, the real (untagged) users, the two settings. */
const SNAP_SQL = `
  SELECT id, email, name, role, password_hash, created_at FROM users WHERE email LIKE ${LIKE} ORDER BY id;
  SELECT id, user_id, expires_at FROM sessions WHERE user_id IN (SELECT id FROM users WHERE email LIKE ${LIKE}) ORDER BY id;
  SELECT token_hash, email, role, invited_by, expires_at, created_at FROM invites WHERE email LIKE ${LIKE} ORDER BY email;
  SELECT id, email, name, role, password_hash, created_at FROM users WHERE email NOT LIKE 'zz-test-%' ORDER BY id;
  SELECT key, value FROM settings WHERE key IN ${SETTING_KEYS} ORDER BY key;`;
const snap = (extra = '') => {
  const [users, sessions, invites, realUsers, settings, ...rest] = sql(SNAP_SQL + extra);
  return { users, sessions, invites, realUsers, settings, rest };
};
const setting = (rows, key) => rows.find((r) => r.key === key)?.value;
/** PBKDF2 check of a stored hash, same format as src/lib/auth.ts (pbkdf2$<iterations>$<salt b64>$<hash b64>). */
function verifyPassword(pw, stored) {
  const [alg, it, salt, hash] = stored.split('$');
  if (alg !== 'pbkdf2') return false;
  return pbkdf2Sync(pw, Buffer.from(salt, 'base64'), Number(it), 32, 'sha256').equals(Buffer.from(hash, 'base64'));
}
/** Accept an invite the way the form on /admin/invite posts it. */
const acceptInvite = (token, fields) => fetch(`${BASE}/admin/invite?token=${encodeURIComponent(token)}`, {
  method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', Origin: BASE }, body: new URLSearchParams(fields),
});

before(async () => {
  await startServer();
  settingsBefore = sql(`SELECT key, value FROM settings WHERE key IN ${SETTING_KEYS} ORDER BY key`)[0];
  ({ admin, editor } = makeUsers([{ who: 'admin', role: 'admin', name: 'Test Admin' }, { who: 'editor', role: 'editor' }]));
});

after(() => {
  try {
    const restore = ['site', 'contacts'].map((k) => {
      const v = setting(settingsBefore, k);
      return v === undefined ? `DELETE FROM settings WHERE key = ${q(k)};` : `INSERT INTO settings (key, value) VALUES (${q(k)}, ${q(v)}) ON CONFLICT(key) DO UPDATE SET value = excluded.value;`;
    }).join('\n');
    sql(`${restore}
      DELETE FROM invites WHERE email LIKE ${LIKE};
      DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE email LIKE ${LIKE});
      DELETE FROM drafts WHERE user_id IN (SELECT id FROM users WHERE email LIKE ${LIKE});
      DELETE FROM users WHERE email LIKE ${LIKE};`);
    const [left, settingsNow] = sql(`SELECT (SELECT COUNT(*) FROM users WHERE email LIKE ${LIKE}) + (SELECT COUNT(*) FROM invites WHERE email LIKE ${LIKE}) AS n;
      SELECT key, value FROM settings WHERE key IN ${SETTING_KEYS} ORDER BY key;`);
    assert.equal(left[0].n, 0, 'test users/invites left behind');
    assert.deepEqual(settingsNow, settingsBefore, 'settings not restored exactly');
  } finally { stopServer(); }
});

/* ---------------- editors can't use any admin action ---------------- */

test('every admin-only action called by an editor is refused with 403 and changes nothing', async () => {
  sql(`INSERT INTO invites (token_hash, email, role, invited_by, expires_at) VALUES (${q(sha(TAG + 'keep'))}, ${q(mail('keep'))}, 'editor', ${admin.id}, ${nowS() + 3600});`);
  const before = snap();
  const calls = [
    { action: 'users' },
    { action: 'invite', email: mail('sneaky'), role: 'admin' },
    { action: 'invite-cancel', email: mail('keep') },
    { action: 'user-role', ref: `user:${editor.id}`, role: 'admin' },
    { action: 'user-remove', ref: `user:${admin.id}` },
    { action: 'contacts' },
    { action: 'contacts-save', contacts: [{ name: 'Hijacked', emails: 'evil@example.com' }] },
    { action: 'settings' },
    { action: 'settings-save', site: { tagline: 'hijacked', facebook: 'https://facebook.com/evil' } },
  ];
  for (const body of calls) {
    const r = await api(editor, body);
    assert.equal(r.status, 403, body.action);
    assert.match(r.body?.error ?? '', /^Only admins/, body.action);
    assert.equal(JSON.stringify(r.body).includes('@'), false, `${body.action} leaked an address`);
  }
  assert.deepEqual(snap(), before);
  sql(`DELETE FROM invites WHERE email = ${q(mail('keep'))}`);
});

/* ---------------- users & invites ---------------- */

test('users: the list matches the users, sessions and live invites rows', async () => {
  sql(`INSERT INTO invites (token_hash, email, role, invited_by, expires_at) VALUES
    (${q(sha(TAG + 'live'))}, ${q(mail('live'))}, 'admin', ${admin.id}, ${nowS() + 3600}),
    (${q(sha(TAG + 'old'))}, ${q(mail('old'))}, 'editor', ${admin.id}, ${nowS() - 60});`);
  const r = await api(admin, { action: 'users' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const [users, invites] = sql(`
    SELECT u.id, u.email, u.name, u.role, u.created_at, (SELECT MAX(expires_at) FROM sessions s WHERE s.user_id = u.id) AS last_seen FROM users u ORDER BY u.created_at, u.id;
    SELECT email, role, expires_at FROM invites WHERE expires_at > ${nowS()} ORDER BY email;`);
  assert.equal(r.body.me, admin.id);
  // Other tests make and remove their own zz-test users meanwhile: compare ours and the real ones exactly.
  const mine = (list) => list.filter((u) => !u.email.startsWith('zz-test-') || u.email.startsWith(TAG)).sort((a, b) => a.id - b.id);
  assert.deepEqual(mine(r.body.users), mine(users));
  assert.ok(r.body.users.every((u) => !('password_hash' in u)), 'password hashes are never sent');
  const myInv = (list) => list.filter((i) => i.email.startsWith(TAG)).sort((a, b) => a.email.localeCompare(b.email));
  assert.deepEqual(myInv(r.body.invites), myInv(invites));
  assert.deepEqual(myInv(r.body.invites).map((i) => i.email), [mail('live')], 'expired invites are left out');
  assert.ok(r.body.invites.every((i) => !('token_hash' in i)));
  sql(`DELETE FROM invites WHERE email IN (${q(mail('live'))}, ${q(mail('old'))})`);
});

test('invite: one row, email lowercased, role, token stored only as its hash, 7 days; again replaces it; bad email refused', async () => {
  const email = mail('new');
  const t0 = nowS();
  const r = await api(admin, { action: 'invite', email: '  ' + email.toUpperCase() + ' ', role: 'admin' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const token = new URL(r.body.link).searchParams.get('token');
  assert.ok(token && token.length >= 40);
  let [rows] = sql(`SELECT token_hash, email, role, invited_by, expires_at FROM invites WHERE email LIKE ${LIKE}`);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].email, email);
  assert.equal(rows[0].role, 'admin');
  assert.equal(rows[0].invited_by, admin.id);
  assert.equal(rows[0].token_hash, sha(token), 'stored as sha256 of the link token');
  assert.notEqual(rows[0].token_hash, token);
  assert.ok(Math.abs(rows[0].expires_at - (t0 + 7 * 86400)) < 60, 'expires in 7 days');

  // Inviting the same address again (any case) replaces the invite; an unknown role becomes editor.
  const r2 = await api(admin, { action: 'invite', email, role: 'superuser' });
  assert.equal(r2.status, 200);
  const token2 = new URL(r2.body.link).searchParams.get('token');
  [rows] = sql(`SELECT token_hash, email, role FROM invites WHERE email LIKE ${LIKE}`);
  assert.deepEqual(rows, [{ token_hash: sha(token2), email, role: 'editor' }]);

  const before = snap();
  for (const bad of ['', 'not-an-email', `${TAG}@nodot`, `two words@example.com`]) {
    const b = await api(admin, { action: 'invite', email: bad, role: 'editor' });
    assert.equal(b.status, 400, bad);
    assert.equal(b.body.error, 'Enter a valid email address.');
  }
  assert.deepEqual(snap(), before, 'a refused invite changes nothing');
});

test('invite-cancel removes exactly that invite', async () => {
  sql(`INSERT INTO invites (token_hash, email, role, invited_by, expires_at) VALUES
    (${q(sha(TAG + 'c1'))}, ${q(mail('cancel'))}, 'editor', ${admin.id}, ${nowS() + 3600}),
    (${q(sha(TAG + 'c2'))}, ${q(mail('stay'))}, 'editor', ${admin.id}, ${nowS() + 3600});`);
  const r = await api(admin, { action: 'invite-cancel', email: mail('cancel').toUpperCase() });
  assert.equal(r.status, 200);
  const [rows] = sql(`SELECT email FROM invites WHERE email IN (${q(mail('cancel'))}, ${q(mail('stay'))})`);
  assert.deepEqual(rows, [{ email: mail('stay') }]);
  sql(`DELETE FROM invites WHERE email = ${q(mail('stay'))}`);
});

test('accepting an invite creates the user with that role and a hashed password, signs in and uses up the invite', async () => {
  const email = mail('joiner');
  const token = randomBytes(24).toString('base64url');
  sql(`INSERT INTO invites (token_hash, email, role, invited_by, expires_at) VALUES (${q(sha(token))}, ${q(email)}, 'admin', ${admin.id}, ${nowS() + 3600});`);

  // Refused first (passwords don't match): nothing is created and the invite stays.
  const before = snap();
  const bad = await acceptInvite(token, { name: 'Joiner', password: 'long-enough-1', confirm: 'long-enough-2' });
  assert.equal(bad.status, 200);
  assert.match(await bad.text(), /The two passwords don’t match/);
  assert.deepEqual(snap(), before);

  const r = await acceptInvite(token, { name: '  New Joiner ', password: 'a-good-password-1', confirm: 'a-good-password-1' });
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('location'), '/');
  const cookie = r.headers.getSetCookie().find((c) => c.startsWith('wb_session='));
  assert.ok(cookie, 'signed in');
  const sessionToken = cookie.split(';')[0].split('=')[1];
  const [users, sessions, invites] = sql(`
    SELECT id, email, name, role, password_hash FROM users WHERE email = ${q(email)};
    SELECT s.id, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE u.email = ${q(email)};
    SELECT COUNT(*) AS n FROM invites WHERE email = ${q(email)};`);
  assert.equal(users.length, 1);
  assert.equal(users[0].name, 'New Joiner');
  assert.equal(users[0].role, 'admin');
  assert.match(users[0].password_hash, /^pbkdf2\$100000\$/);
  assert.ok(!users[0].password_hash.includes('a-good-password-1'));
  assert.ok(verifyPassword('a-good-password-1', users[0].password_hash));
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].id, sha(sessionToken), 'session stored as the cookie token’s hash');
  assert.equal(invites[0].n, 0, 'invite used up');

  // The link can't be used again.
  const again = await acceptInvite(token, { name: 'Again', password: 'another-password', confirm: 'another-password' });
  assert.match(await again.text(), /Link expired/);
  const [[u2]] = sql(`SELECT COUNT(*) AS n, MAX(password_hash) AS h FROM users WHERE email = ${q(email)}`);
  assert.equal(u2.n, 1);
  assert.equal(u2.h, users[0].password_hash);
});

test('accepting an invite for an existing user resets the password, signs out old sessions; an expired link does nothing', async () => {
  const { resetme } = makeUsers([{ who: 'resetme', role: 'editor', name: 'Reset Me' }]);
  const token = randomBytes(24).toString('base64url'), oldToken = randomBytes(24).toString('base64url');
  sql(`INSERT INTO invites (token_hash, email, role, invited_by, expires_at) VALUES
      (${q(sha(token))}, ${q(resetme.email)}, 'admin', ${admin.id}, ${nowS() + 3600}),
      (${q(sha(oldToken))}, ${q(mail('expired'))}, 'editor', ${admin.id}, ${nowS() - 5});`);

  const before = snap();
  const exp = await acceptInvite(oldToken, { name: 'X', password: 'expired-password', confirm: 'expired-password' });
  assert.match(await exp.text(), /Link expired/);
  assert.deepEqual(snap(), before, 'expired invite changes nothing');

  const r = await acceptInvite(token, { name: '', password: 'brand-new-password', confirm: 'brand-new-password' });
  assert.equal(r.status, 302);
  const [[u], sessions, [inv]] = sql(`
    SELECT id, name, role, password_hash FROM users WHERE email = ${q(resetme.email)};
    SELECT id FROM sessions WHERE user_id = ${resetme.id};
    SELECT COUNT(*) AS n FROM invites WHERE email = ${q(resetme.email)};`);
  assert.equal(u.id, resetme.id, 'same user, not a new one');
  assert.equal(u.name, 'Reset Me', 'blank name keeps the old one');
  assert.equal(u.role, 'editor', 'a reset doesn’t change the role');
  assert.ok(verifyPassword('brand-new-password', u.password_hash));
  assert.equal(sessions.length, 1, 'old session gone, one new session');
  assert.notEqual(sessions[0].id, sha(resetme.token));
  assert.equal(inv.n, 0);
  // Nobody else changed.
  const after = snap();
  assert.deepEqual(after.realUsers, before.realUsers);
  assert.deepEqual(after.users.filter((x) => x.id !== resetme.id), before.users.filter((x) => x.id !== resetme.id));
});

test('user-role: editor ↔ admin changes only that user’s role', async () => {
  const { target } = makeUsers([{ who: 'target', role: 'editor' }]);
  const before = snap();
  let r = await api(admin, { action: 'user-role', ref: `user:${target.id}`, role: 'admin' });
  assert.equal(r.status, 200);
  let after = snap();
  assert.deepEqual(after.users, before.users.map((u) => (u.id === target.id ? { ...u, role: 'admin' } : u)));
  assert.deepEqual(after.realUsers, before.realUsers);
  assert.deepEqual(after.sessions, before.sessions);
  r = await api(admin, { action: 'user-role', ref: `user:${target.id}`, role: 'editor' });
  assert.equal(r.status, 200);
  after = snap();
  assert.deepEqual(after.users, before.users);
  assert.deepEqual(after.realUsers, before.realUsers);
  // "The site needs at least one admin" (edit.ts, adminCount() <= 1) can't be reached here without demoting the real
  // admin: our own test admin always counts as a second one. It is checked by reading the code instead.
});

test('user-remove: the user and their sessions are gone, their invites keep going without them; can’t remove yourself', async () => {
  const { gone } = makeUsers([{ who: 'gone', role: 'admin' }]);
  sql(`INSERT INTO sessions (id, user_id, expires_at) VALUES (${q(sha(TAG + 'second'))}, ${gone.id}, ${nowS() + 3600});
    INSERT INTO invites (token_hash, email, role, invited_by, expires_at) VALUES (${q(sha(TAG + 'byGone'))}, ${q(mail('bygone'))}, 'editor', ${gone.id}, ${nowS() + 3600});`);
  const before = snap();
  const r = await api(admin, { action: 'user-remove', ref: `user:${gone.id}` });
  assert.equal(r.status, 200);
  const after = snap(`SELECT COUNT(*) AS n FROM sessions WHERE user_id = ${gone.id};`);
  assert.equal(after.rest[0][0].n, 0, 'their sessions are gone');
  assert.deepEqual(after.users, before.users.filter((u) => u.id !== gone.id));
  assert.deepEqual(after.sessions, before.sessions.filter((s) => s.user_id !== gone.id));
  assert.deepEqual(after.invites, before.invites.map((i) => (i.invited_by === gone.id ? { ...i, invited_by: null } : i)));
  assert.deepEqual(after.realUsers, before.realUsers);
  // The removed user's cookie no longer works.
  assert.equal((await api(gone, { action: 'users' })).status, 401);

  const self = await api(admin, { action: 'user-remove', ref: `user:${admin.id}` });
  assert.equal(self.status, 400);
  assert.equal(self.body.error, 'You can’t remove yourself.');
  assert.deepEqual(snap(), { ...after, rest: [] });
  sql(`DELETE FROM invites WHERE email = ${q(mail('bygone'))}`);
});

/* ---------------- contacts & settings (global rows, restored in after()) ---------------- */

test('contacts: the list matches the contacts setting row', async () => {
  const r = await api(admin, { action: 'contacts' });
  assert.equal(r.status, 200);
  const row = sql(`SELECT value FROM settings WHERE key = 'contacts'`)[0][0];
  if (row) assert.deepEqual(r.body.contacts, JSON.parse(row.value).list);
  else assert.ok(r.body.contacts.length === 7 && r.body.contacts[0].id === 'general', 'no row yet: the default list');
});

test('contacts-save: the row holds the cleaned list; bad input is refused and the row is unchanged', async () => {
  const input = [
    { id: 'general', name: '  General Inquiry  ', emails: 'A@Example.com; b@example.com  c@example.com' },
    { name: '', emails: '' }, // blank rows are dropped
    { name: 'Band Boosters', emails: '' },
    { name: 'Band Boosters', emails: 'boost@example.com' }, // same name → id gets -2
    { name: 'X'.repeat(100), emails: 'x@example.com' },
  ];
  const r = await api(admin, { action: 'contacts-save', contacts: input });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const expected = [
    { id: 'general', name: 'General Inquiry', emails: 'a@example.com, b@example.com, c@example.com' },
    { id: 'band-boosters', name: 'Band Boosters', emails: '' },
    { id: 'band-boosters-2', name: 'Band Boosters', emails: 'boost@example.com' },
    { id: 'x'.repeat(80), name: 'X'.repeat(80), emails: 'x@example.com' },
  ];
  const [rows] = sql(`SELECT value FROM settings WHERE key = 'contacts'`);
  assert.equal(rows.length, 1);
  assert.deepEqual(JSON.parse(rows[0].value), { list: expected });
  assert.deepEqual(r.body.contacts, expected);

  const before = snap();
  for (const [contacts, msg] of [
    [[{ name: 'Website', emails: 'not-an-email' }], /doesn’t look like an email address/],
    [[{ name: 'Fine', emails: 'ok@example.com' }, { name: '', emails: 'orphan@example.com' }], /Every contact needs a name/],
    [[], /Keep at least one contact/],
    [[{ name: '  ', emails: ' ' }], /Keep at least one contact/],
    ['not a list', /Keep at least one contact/],
  ]) {
    const b = await api(admin, { action: 'contacts-save', contacts });
    assert.equal(b.status, 400, JSON.stringify(contacts));
    assert.match(b.body.error, msg);
  }
  assert.deepEqual(snap().settings, before.settings, 'refused saves change nothing');
});

test('settings: what is returned matches the site setting row', async () => {
  const r = await api(admin, { action: 'settings' });
  assert.equal(r.status, 200);
  const row = sql(`SELECT value FROM settings WHERE key = 'site'`)[0][0];
  const DEFAULT_SITE = { name: 'Warsaw Bands', school: 'Warsaw Community High School', tagline: '', address: '', phone: '', facebook: '', general_email: null };
  assert.deepEqual(r.body.site, { ...DEFAULT_SITE, ...(row ? JSON.parse(row.value) : {}) });
});

test('settings-save: tagline, address, phone, facebook saved; other keys kept; a non-web Facebook address is refused', async () => {
  const [[row0]] = sql(`SELECT value FROM settings WHERE key = 'site'`);
  const cur = { name: 'Warsaw Bands', school: 'Warsaw Community High School', tagline: '', address: '', phone: '', facebook: '', general_email: null, ...(row0 ? JSON.parse(row0.value) : {}) };
  const before = snap();
  const r = await api(admin, { action: 'settings-save', site: { tagline: ` ${TAG} tagline `, address: '1 Test St', phone: '555-0100', facebook: 'facebook.com/zz-test', name: 'Hijacked name' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  let after = snap();
  assert.deepEqual(JSON.parse(setting(after.settings, 'site')),
    { ...cur, tagline: `${TAG} tagline`, address: '1 Test St', phone: '555-0100', facebook: 'https://facebook.com/zz-test' }, 'only the four fields change');
  assert.equal(setting(after.settings, 'contacts'), setting(before.settings, 'contacts'), 'contacts row untouched');

  // Only the fields sent change.
  const mid = JSON.parse(setting(after.settings, 'site'));
  assert.equal((await api(admin, { action: 'settings-save', site: { phone: '555-0199' } })).status, 200);
  after = snap();
  assert.deepEqual(JSON.parse(setting(after.settings, 'site')), { ...mid, phone: '555-0199' });

  const frozen = snap();
  for (const fb of ['javascript:alert(1)', 'ftp://facebook.com/x', 'not a url', 'mailto:x@example.com']) {
    const b = await api(admin, { action: 'settings-save', site: { tagline: 'should not save', facebook: fb } });
    assert.equal(b.status, 400, fb);
    assert.match(b.body.error, /Facebook page’s web address/);
  }
  assert.deepEqual(snap().settings, frozen.settings, 'a refused save changes nothing');
});
