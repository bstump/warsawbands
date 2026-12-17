/**
 * Helpers for tests that run against the LOCAL dev server and the LOCAL D1 database (never the real site).
 * Each test makes its own data (an event, students, an admin sign-in) with a unique tag and removes exactly that
 * when it's done, so it doesn't disturb anything you're working on.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomBytes } from 'node:crypto';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const BASE = process.env.TEST_BASE_URL || 'http://localhost:4321';
if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE)) throw new Error(`Tests only run against a local server, not ${BASE}`);

const tmp = mkdtempSync(join(tmpdir(), 'wb-tests-'));
process.on('exit', () => rmSync(tmp, { recursive: true, force: true }));

/** Run SQL on the local D1 database; returns one result array per statement. */
export function sql(query) {
  const file = join(tmp, `q${Date.now()}${Math.random().toString(36).slice(2)}.sql`);
  writeFileSync(file, query);
  const out = execFileSync('npx', ['wrangler', 'd1', 'execute', 'DB', '--local', '--json', '--file', file], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  return JSON.parse(out.toString()).map((r) => r.results);
}
export const q = (v) => (v === null || v === undefined ? 'NULL' : typeof v === 'number' ? String(v) : `'${String(v).replace(/'/g, "''")}'`);

/** A value from .dev.vars (the local secrets file). */
export function devVar(name) {
  const m = readFileSync(join(ROOT, '.dev.vars'), 'utf8').match(new RegExp(`^${name}=(.*)$`, 'm'));
  if (!m) throw new Error(`${name} is not in .dev.vars`);
  return m[1].trim().replace(/^["']|["']$/g, '');
}

let started = false;
/** Make sure the local dev server is up (starts it in the background if it isn't, and stops it in stopServer). */
export async function startServer() {
  if (await up()) return;
  execFileSync('npx', ['astro', 'dev', '--background'], { cwd: ROOT, stdio: 'ignore' });
  started = true;
  for (let i = 0; i < 60; i++) { if (await up()) return; await new Promise((r) => setTimeout(r, 1000)); }
  throw new Error(`The dev server didn't start at ${BASE}`);
}
export function stopServer() { if (started) execFileSync('npx', ['astro', 'dev', 'stop'], { cwd: ROOT, stdio: 'ignore' }); }
async function up() { try { return (await fetch(BASE + '/', { redirect: 'manual' })).status < 500; } catch { return false; } }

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
