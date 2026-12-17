/**
 * Helpers for tests that run against a LOCAL TEST server with its OWN database (never the real site, and never the
 * data of your own `astro dev`): port 4329, local D1/R2 in `.wrangler/test-state`, set up from the migrations.
 * `npm test` (tests/run.mjs) starts that server once for the whole run; a single file run with `node --test` starts
 * it itself if it isn't up. Each test makes its own data (an event, students, an admin sign-in) with a unique tag and
 * removes exactly that when it's done.
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync, rmSync, mkdirSync, openSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const PORT = 4329;
export const BASE = process.env.TEST_BASE_URL || `http://localhost:${PORT}`;
if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE)) throw new Error(`Tests only run against a local server, not ${BASE}`);
/** The test server's own local state (D1, R2), apart from your dev server's `.wrangler/state`. */
export const STATE = join(ROOT, '.wrangler', 'test-state');
const PIDFILE = join(STATE, 'server.pid');

/** Bring the test database up to date with the migrations (creates it the first time). */
export function migrateTestDb() {
  mkdirSync(STATE, { recursive: true });
  execFileSync('npx', ['wrangler', 'd1', 'migrations', 'apply', 'DB', '--local', '--persist-to', STATE], { cwd: ROOT, stdio: 'ignore', env: { ...process.env, CI: '1' } });
}

let db;
function open() {
  if (db) return db;
  const dir = join(STATE, 'v3', 'd1', 'miniflare-D1DatabaseObject');
  if (!existsSync(dir)) migrateTestDb();
  const file = readdirSync(dir).find((f) => f.endsWith('.sqlite') && f !== 'metadata.sqlite');
  if (!file) throw new Error(`No test database in ${dir}: run \`npm test\` once to set it up.`);
  db = new DatabaseSync(join(dir, file));
  db.exec('PRAGMA busy_timeout = 10000');
  return db;
}
/** Split SQL into statements on the semicolons outside quotes and comments. */
function statements(text) {
  const out = []; let cur = '', i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === "'" || c === '"' || c === '`') { const j = text.indexOf(c, i + 1); const end = j < 0 ? text.length : j + 1; cur += text.slice(i, end); i = end; while (text[i] === c) { const k = text.indexOf(c, i + 1); const e2 = k < 0 ? text.length : k + 1; cur += text.slice(i, e2); i = e2; } continue; }
    if (c === '-' && text[i + 1] === '-') { const j = text.indexOf('\n', i); i = j < 0 ? text.length : j; continue; }
    if (c === '/' && text[i + 1] === '*') { const j = text.indexOf('*/', i + 2); i = j < 0 ? text.length : j + 2; continue; }
    if (c === ';') { if (cur.trim()) out.push(cur.trim()); cur = ''; i++; continue; }
    cur += c; i++;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
/** Run SQL on the test database; returns one result array per statement (rows as plain objects; [] for writes). */
export function sql(query) {
  const d = open();
  return statements(query).map((s) => {
    const st = d.prepare(s);
    if (st.columns().length) return st.all().map((r) => ({ ...r }));
    st.run(); return [];
  });
}
export const q = (v) => (v === null || v === undefined ? 'NULL' : typeof v === 'number' ? String(v) : `'${String(v).replace(/'/g, "''")}'`);

/** A value from .dev.vars (the local secrets file). */
export function devVar(name) {
  const m = readFileSync(join(ROOT, '.dev.vars'), 'utf8').match(new RegExp(`^${name}=(.*)$`, 'm'));
  if (!m) throw new Error(`${name} is not in .dev.vars`);
  return m[1].trim().replace(/^["']|["']$/g, '');
}

let started = false;
/** Make sure the test server is up (starts it if it isn't, and stops it in stopServer). */
// True when a file in migrations/ isn't in the test database yet (cheap: reads the d1_migrations table).
function migrationsPending() {
  try {
    const done = new Set(open().prepare('SELECT name FROM d1_migrations').all().map((r) => r.name));
    return readdirSync(join(ROOT, 'migrations')).some((f) => f.endsWith('.sql') && !done.has(f));
  } catch { return true; }
}

export async function startServer() {
  // A new migration is applied even when the test server is already running (it shares the database file).
  if (await up()) { if (migrationsPending()) migrateTestDb(); return; }
  migrateTestDb();
  const log = openSync(join(STATE, 'server.log'), 'w');
  const child = spawn('npx', ['astro', 'dev', '--port', String(PORT), '--ignore-lock'], {
    cwd: ROOT, detached: true, stdio: ['ignore', log, log], env: { ...process.env, WB_TEST_STATE: STATE },
  });
  child.unref();
  writeFileSync(PIDFILE, String(child.pid));
  started = true;
  for (let i = 0; i < 90; i++) { if (await up()) return; await new Promise((r) => setTimeout(r, 1000)); }
  throw new Error(`The test server didn't start at ${BASE} (see ${join(STATE, 'server.log')})`);
}
/** Stop the test server if this process started it. */
export function stopServer() { if (started) killServer(); }
export function killServer() {
  if (!existsSync(PIDFILE)) return;
  const pid = Number(readFileSync(PIDFILE, 'utf8'));
  try { process.kill(-pid, 'SIGTERM'); } catch {}
  rmSync(PIDFILE, { force: true });
}
async function up() {
  try { return (await fetch(BASE + '/', { redirect: 'manual', signal: AbortSignal.timeout(5000) })).status < 500; } catch { return false; }
}

/**
 * A ticketed test event (hidden unless `published`) with ticket types, two students and a signed-in admin. All tagged, so `cleanup` removes
 * exactly these rows and everything hanging off them.
 */
export function makeFixture({ types = [['Adult', 1200], ['Child', 600]], limit = 1000, published = false, title = 'Test Event' } = {}) {
  const tag = 'zz-test-' + randomBytes(4).toString('hex');
  const token = randomBytes(24).toString('hex');
  const code = () => String(100000 + Math.floor(Math.random() * 900000));
  sql(`
    INSERT INTO events (slug, title, date, time, location, tix_on, tix_online, tix_limit, gb_url, gb_code, published)
      VALUES (${q(tag)}, ${q(title)}, date('now', '+30 days'), '18:00', 'Test Hall', 1, 1, ${limit}, ${q('https://givebutter.com/' + tag)}, ${q(tag)}, ${published ? 1 : 0});
    INSERT INTO users (email, name, password_hash, role) VALUES (${q(tag + '@example.com')}, 'Test Admin', 'x', 'admin');
    INSERT INTO sessions (id, user_id, expires_at) VALUES (${q(createHash('sha256').update(token).digest('hex'))}, (SELECT id FROM users WHERE email = ${q(tag + '@example.com')}), ${Math.floor(Date.now() / 1000) + 3600});
    INSERT INTO students (name, code) VALUES (${q(tag + ' Student One')}, ${q(code())}), (${q(tag + ' Student Two')}, ${q(code())});
    ${types.map(([n, p], i) => `INSERT INTO ticket_types (event_id, name, price, sort) VALUES ((SELECT id FROM events WHERE slug = ${q(tag)}), ${q(n)}, ${p}, ${i});`).join('\n')}
  `);
  const [[ev], typeRows, students] = sql(`
    SELECT id, slug, gb_code FROM events WHERE slug = ${q(tag)};
    SELECT id, name, price FROM ticket_types WHERE event_id = (SELECT id FROM events WHERE slug = ${q(tag)}) ORDER BY sort;
    SELECT id, name, code FROM students WHERE name LIKE ${q(tag + ' %')} ORDER BY id;`);
  return { tag, token, event: ev, types: typeRows, students, cookie: `wb_session=${token}` };
}

/** Remove everything a fixture made (orders, tickets, blocks, types, students, the event, the admin). */
export function cleanup(f) {
  if (!f) return;
  const ev = `(SELECT id FROM events WHERE slug = ${q(f.tag)})`;
  sql(`
    DELETE FROM ticket_gb_ids WHERE order_id IN (SELECT id FROM ticket_orders WHERE event_id = ${ev});
    DELETE FROM tickets WHERE event_id = ${ev};
    DELETE FROM ticket_orders WHERE event_id = ${ev};
    DELETE FROM ticket_blocks WHERE event_id = ${ev};
    DELETE FROM ticket_types WHERE event_id = ${ev};
    DELETE FROM students WHERE name LIKE ${q(f.tag + ' %')};
    DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE email = ${q(f.tag + '@example.com')});
    DELETE FROM users WHERE email = ${q(f.tag + '@example.com')};
    DELETE FROM events WHERE slug = ${q(f.tag)};`);
}

/** POST to /api/edit as the fixture's admin. */
export async function edit(f, body) {
  const r = await fetch(BASE + '/api/edit', { method: 'POST', headers: { 'content-type': 'application/json', Origin: BASE, Cookie: f.cookie }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
}

/** A GiveButter webhook delivery, signed with the local secret. */
export async function webhook(payload) {
  const r = await fetch(BASE + '/api/givebutter', { method: 'POST', headers: { 'content-type': 'application/json', Signature: devVar('GIVEBUTTER_WEBHOOK_SECRET') }, body: JSON.stringify(payload) });
  return { status: r.status, text: await r.text() };
}
export const hex32 = () => randomBytes(16).toString('hex');

/** A signed-in test editor (or admin) and nothing else, for tests that don't need ticket data. Remove with removeEditor(). */
export function makeEditor(role = 'editor') {
  const tag = 'zz-test-' + randomBytes(4).toString('hex');
  const token = randomBytes(24).toString('hex');
  sql(`INSERT INTO users (email, name, password_hash, role) VALUES (${q(tag + '@example.com')}, 'Test Editor', 'x', ${q(role)});
    INSERT INTO sessions (id, user_id, expires_at) VALUES (${q(createHash('sha256').update(token).digest('hex'))}, (SELECT id FROM users WHERE email = ${q(tag + '@example.com')}), ${Math.floor(Date.now() / 1000) + 3600});`);
  return { tag, cookie: `wb_session=${token}` };
}
export function removeEditor(e) {
  sql(`DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE email = ${q(e.tag + '@example.com')});
    DELETE FROM drafts WHERE user_id IN (SELECT id FROM users WHERE email = ${q(e.tag + '@example.com')});
    DELETE FROM users WHERE email = ${q(e.tag + '@example.com')};`);
}

/** A headless Chromium for tests that need a real browser (Playwright). Uses Playwright's own browser if it's
 *  installed (`npx playwright install chromium`), otherwise any Chromium already in Playwright's cache. */
export async function launchBrowser() {
  const { chromium } = await import('playwright');
  const { existsSync, readdirSync } = await import('node:fs');
  const { homedir } = await import('node:os');
  let executablePath;
  if (!existsSync(chromium.executablePath())) {
    const cache = join(homedir(), 'Library/Caches/ms-playwright');
    const shells = existsSync(cache) ? readdirSync(cache).filter((d) => d.startsWith('chromium_headless_shell-')).sort().reverse() : [];
    for (const d of shells) {
      for (const sub of readdirSync(join(cache, d))) {
        const p = join(cache, d, sub, 'chrome-headless-shell');
        if (existsSync(p)) { executablePath = p; break; }
      }
      if (executablePath) break;
    }
    if (!executablePath) throw new Error('No Chromium for the browser tests: run `npx playwright install chromium`.');
  }
  return chromium.launch({ executablePath });
}

/**
 * The ticket data of an event is consistent, checked in the database (Bobbie, Dec 17, 2026: tests check the data):
 * no ticket number used twice in the event and no code used twice anywhere; no two blocks share numbers; every block
 * ticket lies inside its block's range and is credited to the block's student; every paid order has as many live
 * tickets as it was issued, all credited to the order's seller. Returns the counts, for tests that want them.
 */
export function checkTicketData(eventId) {
  const [[d], [o], badBlock, badOrder] = sql(`
    SELECT (SELECT COUNT(*) - COUNT(DISTINCT no) FROM tickets WHERE event_id = ${eventId}) AS no_dups,
           (SELECT COUNT(*) - COUNT(DISTINCT code) FROM tickets) AS code_dups,
           (SELECT COUNT(*) FROM tickets WHERE event_id = ${eventId}) AS tickets;
    SELECT COUNT(*) AS overlaps FROM ticket_blocks a JOIN ticket_blocks b ON a.event_id = b.event_id AND a.id < b.id
      AND a.first_no <= b.last_no AND b.first_no <= a.last_no WHERE a.event_id = ${eventId};
    SELECT t.id, t.no, b.first_no, b.last_no, t.seller_id, b.student_id FROM tickets t JOIN ticket_blocks b ON b.id = t.block_id
      WHERE t.event_id = ${eventId} AND (t.no < b.first_no OR t.no > b.last_no OR t.event_id != b.event_id OR t.seller_id IS NOT b.student_id);
    SELECT o.id, o.qty, o.seller_id, (SELECT COUNT(*) FROM tickets t WHERE t.order_id = o.id) AS n,
           (SELECT COUNT(*) FROM tickets t WHERE t.order_id = o.id AND t.seller_id IS NOT o.seller_id) AS wrong_seller
      FROM ticket_orders o WHERE o.event_id = ${eventId} AND o.status = 'paid';`);
  if (d.no_dups) throw new Error(`Ticket numbers used twice in event ${eventId}: ${d.no_dups}`);
  if (d.code_dups) throw new Error(`Ticket codes used twice: ${d.code_dups}`);
  if (o.overlaps) throw new Error(`Blocks sharing numbers in event ${eventId}: ${o.overlaps}`);
  if (badBlock.length) throw new Error(`Block tickets outside their block or credited to someone else: ${JSON.stringify(badBlock.slice(0, 3))}`);
  const bad = badOrder.filter((x) => x.n < 1 || x.wrong_seller);
  if (bad.length) throw new Error(`Paid orders without tickets or credited wrongly: ${JSON.stringify(bad.slice(0, 3))}`);
  return { tickets: d.tickets };
}
