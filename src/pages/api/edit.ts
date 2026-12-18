/**
 * One endpoint for everything the on-page editor does. POST JSON { action, ...args }.
 * Content changes are saved as drafts; adds create hidden items; Publish makes it all live.
 * Users and site settings are admin-only.
 */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { saveDraft, validField, cleanValue, publishDrafts, discardDrafts, discardEntityDrafts, listDraftRows, DRAFT_COUNT_SQL, type Entity } from '../../lib/drafts';
import { getSetting, DEFAULT_SITE, today } from '../../lib/db';
import { listUsers, setRole, deleteUser, adminCount, saveSetting, addMedia, deleteMedia, copyMedia, nextSort } from '../../lib/admin-db';
import { sha256, randomToken } from '../../lib/auth';
import { sendMail, mailReady } from '../../lib/mail';
import { inviteEmail } from '../../lib/emails';
import { KINDS, getCalendarSettings, saveCalendarSettings, normalizeFeedUrl, syncCalendar, type Kind } from '../../lib/calendar-sync';
import { sanitizeHtml } from '../../lib/sanitize';
import { webUrl } from '../../lib/safe-url';
import { getContacts, saveContacts } from '../../lib/contacts';
import * as T from '../../lib/tickets';
import { setFeatured, featurable } from '../../lib/featured';
import { sendTicketEmail } from '../../lib/ticket-mail';

const DB = () => env.DB;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const fail = (msg: string, status = 400) => json({ error: msg }, status);
const TABLES: Record<string, string> = { page: 'pages', event: 'events', sponsor: 'sponsors', tier: 'sponsor_tiers', section: 'page_sections', media: 'event_media' };
const parseRef = (ref: unknown) => {
  const [entity, id] = String(ref ?? '').split(':');
  return { entity, id: Number(id) };
};
const isEmail = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);

/** Swap an item with its neighbour in sort order, within its group. */
async function move(table: string, id: number, dir: number, groupCol?: string) {
  const row = await DB().prepare(`SELECT * FROM ${table} WHERE id = ?`).bind(id).first<Record<string, number | string>>();
  if (!row) throw new Error('Not found');
  const where = groupCol ? `WHERE ${groupCol} = ?` : '';
  const stmt = DB().prepare(`SELECT id, sort FROM ${table} ${where} ORDER BY sort, id`);
  const { results } = await (groupCol ? stmt.bind(row[groupCol]) : stmt).all<{ id: number; sort: number }>();
  const i = results.findIndex((r) => r.id === id), j = i + Math.sign(dir);
  if (j < 0 || j >= results.length) return;
  [results[i], results[j]] = [results[j], results[i]];
  await DB().batch(results.map((r, n) => DB().prepare(`UPDATE ${table} SET sort = ? WHERE id = ?`).bind(n, r.id)));
}

const LABEL: Record<string, string> = { page: 'Page', event: 'Event', sponsor: 'Sponsor', tier: 'Sponsor tier', section: 'Section', setting: 'Home page' };
async function nameOf(entity: string, id: number) {
  const col = entity === 'sponsor' || entity === 'tier' ? 'name' : 'title';
  if (entity === 'setting') return 'Home page';
  if (entity === 'section') {
    const r = await DB().prepare('SELECT p.title, p.slug FROM page_sections s JOIN pages p ON p.id = s.page_id WHERE s.id = ?').bind(id).first<{ title: string; slug: string }>();
    return r ? `${r.title} (section)` : 'Section';
  }
  const table = TABLES[entity];
  return table ? ((await DB().prepare(`SELECT ${col} AS n FROM ${table} WHERE id = ?`).bind(id).first<{ n: string }>())?.n ?? LABEL[entity]) : entity;
}
async function urlOf(entity: string, id: number) {
  if (entity === 'event') { const e = await DB().prepare('SELECT slug FROM events WHERE id = ?').bind(id).first<{ slug: string }>(); return e ? `/events/${e.slug}` : null; }
  if (entity === 'page') {
    const p = await DB().prepare('SELECT kind, slug FROM pages WHERE id = ?').bind(id).first<{ kind: string; slug: string }>();
    if (!p) return null;
    return p.kind === 'about' ? `/about/${p.slug}` : p.kind === 'volunteer' ? `/volunteers/${p.slug}` : p.kind === 'general' ? `/pages/${p.slug}` : p.slug === 'home' ? '/' : `/${p.slug}`;
  }
  if (entity === 'sponsor' || entity === 'tier') return '/sponsors';
  if (entity === 'section') { const s = await DB().prepare('SELECT p.slug FROM page_sections s JOIN pages p ON p.id = s.page_id WHERE s.id = ?').bind(id).first<{ slug: string }>(); return s ? `/about/${s.slug}` : null; }
  if (entity === 'setting') return '/';
  return null;
}

export const POST: APIRoute = async ({ request, locals, url }) => {
  const user = locals.user!;
  const isAdmin = user.role === 'admin';
  let b: Record<string, any>;
  try { b = await request.json(); } catch { return fail('Bad request'); }
  const { entity, id } = parseRef(b.ref);
  // A ref is "entity:id" (e.g. event:12, setting:0); anything else is refused before it reaches the database.
  if (b.ref !== undefined && !(Number.isInteger(id) && id >= 0)) return fail('That item is gone. Reload the page and try again.');

  try {
    switch (b.action) {
      /* ---------- drafts ---------- */
      case 'draft': {
        if (!validField(entity, b.field)) return fail('That can’t be edited.');
        const value = await cleanValue(entity as Entity, b.field, b.value);
        await saveDraft(entity as Entity, entity === 'setting' ? 0 : id, b.field, value, user.id);
        return json({ ok: true, value, drafts: await draftCount() });
      }
      case 'publish': {
        let ids: number[] | undefined = Array.isArray(b.ids) ? b.ids.map(Number) : undefined;
        if (!ids) { // Publish all: everything in the Drafts list (not ParentSquare events still waiting)
          const skip = await syncedWaiting();
          ids = (await listDraftRows()).filter((r) => !(r.entity === 'event' && skip.has(r.entity_id))).map((r) => r.id);
        }
        const n = await publishDrafts(ids);
        return json({ ok: true, published: n });
      }
      case 'discard': {
        await discardDrafts((b.ids ?? []).map(Number));
        return json({ ok: true, drafts: await draftCount() });
      }
      case 'drafts': {
        // ParentSquare events that haven't been approved are handled on the Events page, not here.
        const skip = await syncedWaiting();
        const rows = (await listDraftRows()).filter((r) => !(r.entity === 'event' && skip.has(r.entity_id)));
        const groups = new Map<string, { entity: string; id: number; ids: number[]; fields: string[]; who: string; when: string; isNew: boolean }>();
        for (const r of rows) {
          const k = `${r.entity}:${r.entity_id}`;
          const g = groups.get(k) ?? { entity: r.entity, id: r.entity_id, ids: [], fields: [], who: r.user_name || 'Someone', when: r.updated_at, isNew: false };
          g.ids.push(r.id);
          if (r.field === '_publish') g.isNew = true; else g.fields.push(r.field.replace(/^home\./, '').replace(/_/g, ' '));
          groups.set(k, g);
        }
        const items = await Promise.all([...groups.values()].map(async (g) => ({
          ...g, label: LABEL[g.entity] ?? g.entity, name: await nameOf(g.entity, g.id), url: await urlOf(g.entity, g.id),
        })));
        const hidden: { ref: string; label: string; name: string; url: string | null }[] = [];
        for (const [ent, table, col] of [['event', 'events', 'title'], ['page', 'pages', 'title'], ['sponsor', 'sponsors', 'name'], ['tier', 'sponsor_tiers', 'name']] as const) {
          const { results } = await DB().prepare(`SELECT id, ${col} AS n FROM ${table} WHERE published = 0 ${ent === 'event' ? 'AND date >= ? AND source_uid IS NULL' : ''} ORDER BY id DESC LIMIT 50`)
            .bind(...(ent === 'event' ? [today()] : [])).all<{ id: number; n: string }>();
          for (const r of results) if (!groups.has(`${ent}:${r.id}`)) hidden.push({ ref: `${ent}:${r.id}`, label: LABEL[ent], name: r.n, url: await urlOf(ent, r.id) });
        }
        return json({ items, hidden });
      }

      /* ---------- tickets (src/lib/tickets.ts) ---------- */
      case 'tix-settings': {
        const { event: ev, action: _a, ...rest } = b;
        await T.saveTicketSettings(Number(ev), rest);
        return json({ ok: true });
      }
      case 'tix-types': {
        const types = await T.saveTypes(Number(b.event), (Array.isArray(b.types) ? b.types : []).map((r: any) => ({ id: r?.id ? Number(r.id) : null, name: String(r?.name ?? ''), note: String(r?.note ?? ''), price: Number(r?.price), online: r?.online !== false })));
        return json({ ok: true, types });
      }
      case 'tix-blocks': {
        // types: [{id, n}] = how many of each type per student (the older per: n = that many of the first type).
        const mix = Array.isArray(b.types) ? b.types.map((m: any) => ({ type_id: Number(m?.id), n: Number(m?.n) })) : Number(b.per);
        const ids = await T.makeBlocks(Number(b.event), (b.students ?? []).map(Number), mix);
        return json({ ok: true, blocks: ids });
      }
      case 'tix-mark-printed': await T.markPrinted(Number(b.event), Array.isArray(b.blocks) ? b.blocks : []); return json({ ok: true });
      case 'tix-block': {
        const block = await DB().prepare('SELECT b.*, s.name AS student FROM ticket_blocks b LEFT JOIN students s ON s.id = b.student_id WHERE b.id = ?').bind(Number(b.block)).first();
        if (!block) return fail('That block is gone.', 404);
        return json({ block, tickets: await T.blockTickets(Number(b.block)) });
      }
      case 'tix-block-sales': {
        await T.saveBlockSales(Number(b.block), (b.rows ?? []).map((r: any) => ({ id: Number(r.id), sold: !!r.sold, name: String(r.name ?? ''), contact: String(r.contact ?? ''), paid_by: String(r.paid_by ?? 'cash'), type_id: r.type_id ? Number(r.type_id) : null })));
        return json({ ok: true });
      }
      case 'tix-student-sales': try { return json(await T.studentSales(Number(b.block))); } catch (x) { return fail((x as Error).message, 404); }
      case 'tix-sales-save': { // a student's Sales: every block's rows in one batch
        const clean = (r: any) => ({ id: Number(r.id), sold: !!r.sold, name: String(r.name ?? ''), contact: String(r.contact ?? ''), paid_by: String(r.paid_by ?? 'cash'), type_id: r.type_id ? Number(r.type_id) : null });
        const groups = (Array.isArray(b.blocks) ? b.blocks : []).slice(0, 200).map((g: any) => ({ block: Number(g.block), rows: (Array.isArray(g.rows) ? g.rows : []).slice(0, 500).map(clean) }));
        try { await T.saveSales(groups); } catch (x) { return fail((x as Error).message); }
        return json({ ok: true });
      }
      case 'tix-block-reassign': await T.reassignBlock(Number(b.block), Number(b.student)); return json({ ok: true });
      case 'tix-block-takeback': return json({ ok: true, n: await T.takeBackUnsold(Number(b.block)) });
      case 'tix-block-void': await T.voidBlock(Number(b.block)); return json({ ok: true });
      case 'tix-order-delete': try { await T.deletePendingOrder(Number(b.order)); } catch (x) { return fail((x as Error).message); } return json({ ok: true });
      case 'tix-order-paid': { // a GiveButter payment the webhook missed, recorded by an editor (Bobbie, Dec 17, 2026)
        let r;
        try { r = await T.markOrderPaid(Number(b.event), Number(b.order), b.gb_id, Math.round(Number(b.amount) * 100)); } catch (x) { return fail((x as Error).message); }
        const emailed = r.email ? await sendTicketEmail(r.token, url.origin) : false;
        return json({ ok: true, issued: r.issued, short: r.short, emailed });
      }
      // The featured event on the home page (Bobbie, Dec 17, 2026): one at a time, live at once.
      case 'feature': {
        const ev = b.event === null || b.event === undefined || b.event === '' ? null : Number(b.event);
        if (ev !== null && !(Number.isInteger(ev) && ev > 0)) return fail('Pick an event.');
        try { await setFeatured(ev); } catch (x) { return fail((x as Error).message); }
        return json({ ok: true });
      }
      case 'featurable': return json({ events: await featurable() });
      case 'tix-order-credit': { // credit an online order to a student after the sale (Bobbie, Dec 17, 2026)
        const sid = b.student === null || b.student === undefined || b.student === '' ? null : Number(b.student);
        if (sid !== null && !(Number.isInteger(sid) && sid > 0)) return fail('Pick a student.');
        try { await T.creditOrder(Number(b.event), Number(b.order), sid); } catch (x) { return fail((x as Error).message); }
        return json({ ok: true });
      }
      case 'tix-resend': {
        const o = await DB().prepare('SELECT token FROM ticket_orders WHERE id = ?').bind(Number(b.order)).first<{ token: string }>();
        if (!o) return fail('That order is gone.', 404);
        if (!(await sendTicketEmail(o.token, url.origin))) return fail('The email couldn’t be sent. Check that email sending is set up.');
        return json({ ok: true });
      }
      case 'tix-students': return json({ students: await T.listStudents(), event: b.event ? await T.blockEventInfo(Number(b.event)) : null });
      case 'tix-student-import': {
        // One name per line; with `blocks: { event, n }` each new student also gets a block of n tickets for that event.
        // A paste from a spreadsheet joins its columns with spaces ("A⇥Adams" is "A Adams", Bobbie Dec 17, 2026: keeping
        // only the first column made 224 one-letter students); empty cells are dropped.
        const lines = String(b.text ?? '').split(/\r?\n/).map((l) => l.split('\t').map((c) => c.trim()).filter(Boolean).join(' ')).filter(Boolean).slice(0, 300);
        if (!lines.length) return fail('Type at least one name, one per line.');
        // blocks.types: [{ id, n }] per ticket type (a plain blocks.n is that many of the first type).
        const want = b.blocks ? { event: Number(b.blocks.event), mix: Array.isArray(b.blocks.types) ? b.blocks.types.map((m: any) => ({ type_id: Number(m.id), n: Number(m.n) })) : Number(b.blocks.n) } : null;
        // A name already on the list, or listed twice, adds nobody (Bobbie, Dec 17, 2026).
        try { await T.checkStudentNames(lines); } catch (x) { return fail((x as Error).message); }
        if (want) { // checked before adding anyone, so a bad number adds nobody
          try { await T.checkBlocks(want.event, lines.length, want.mix); } catch (x) { return fail((x as Error).message); }
        }
        const ids: number[] = [];
        for (const l of lines) ids.push((await T.addStudent(l)).id);
        const blocks = want ? await T.makeBlocks(want.event, ids, want.mix) : [];
        return json({ ok: true, n: lines.length, blocks });
      }
      case 'tix-student-update': try { await T.updateStudent(Number(b.id), String(b.name ?? '')); } catch (x) { return fail((x as Error).message); } return json({ ok: true });
      case 'tix-student-code': return json({ ok: true, code: await T.newCodeFor(Number(b.id)) });
      case 'tix-student-remove': await T.removeStudent(Number(b.id)); return json({ ok: true });

      /* ---------- add ---------- */
      case 'add': {
        const what = String(b.what);
        if (what === 'event') {
          const r = await DB().prepare(`INSERT INTO events (slug, title, date, time, time_tbd, city, state, location, page_id, published) VALUES (?, 'New event', ?, NULL, 1, 'Warsaw', 'IN', '', ?, 0)`)
            .bind(`new-event-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, today(), b.page_id ? Number(b.page_id) : null).run();
          const nid = Number(r.meta.last_row_id);
          await saveDraft('event', nid, '_publish', 1, user.id);
          return json({ ok: true, url: await urlOf('event', nid) });
        }
        if (what === 'page') {
          const kind = ['about', 'volunteer', 'general'].includes(b.kind) ? b.kind : 'about';
          const title = { about: 'New lineup page', volunteer: 'New volunteer role', general: 'New page' }[kind as 'about'];
          let slug = `new-${kind}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
          const r = await DB().prepare(`INSERT INTO pages (kind, slug, title, summary, body, sort, published) VALUES (?, ?, ?, '', '', ?, 0)`)
            .bind(kind, slug, title, await nextSort(kind)).run();
          const nid = Number(r.meta.last_row_id);
          await saveDraft('page', nid, '_publish', 1, user.id);
          return json({ ok: true, url: await urlOf('page', nid) });
        }
        if (what === 'sponsor') {
          const tier = Number(b.tier);
          const m = (await DB().prepare('SELECT MAX(sort) AS m FROM sponsors WHERE tier_id = ?').bind(tier).first<{ m: number | null }>())?.m ?? -1;
          const r = await DB().prepare(`INSERT INTO sponsors (tier_id, name, sort, published) VALUES (?, 'New sponsor', ?, 0)`).bind(tier, m + 1).run();
          const nid = Number(r.meta.last_row_id);
          await saveDraft('sponsor', nid, '_publish', 1, user.id);
          return json({ ok: true, id: nid });
        }
        if (what === 'tier') {
          const m = (await DB().prepare('SELECT MAX(sort) AS m FROM sponsor_tiers').first<{ m: number | null }>())?.m ?? -1;
          const r = await DB().prepare(`INSERT INTO sponsor_tiers (name, sort, published) VALUES ('New tier', ?, 0)`).bind(m + 1).run();
          await saveDraft('tier', Number(r.meta.last_row_id), '_publish', 1, user.id);
          return json({ ok: true });
        }
        return fail('Unknown item');
      }
      case 'add-section': {
        if (entity !== 'page') return fail('Bad page');
        const type = ['text', 'gallery', 'video', 'button'].includes(b.type) ? b.type : 'text';
        const data = { heading: String(b.heading ?? ''), ...(type === 'button' ? { label: 'Get in touch', href: '/contact' } : {}) };
        const m = (await DB().prepare('SELECT MAX(sort) AS m FROM page_sections WHERE page_id = ?').bind(id).first<{ m: number | null }>())?.m ?? -1;
        const r = await DB().prepare('INSERT INTO page_sections (page_id, type, data, sort, published) VALUES (?, ?, ?, ?, 0)').bind(id, type, JSON.stringify(data), m + 1).run();
        await saveDraft('section', Number(r.meta.last_row_id), '_publish', 1, user.id);
        return json({ ok: true });
      }
      case 'duplicate': {
        if (entity !== 'event') return fail('Only events can be duplicated.');
        const r = await DB().prepare(`INSERT INTO events (slug, title, date, time, time_tbd, city, state, location, page_id, image, body, published)
          SELECT ?, title || ' (copy)', date, time, time_tbd, city, state, location, page_id, image, body, 0 FROM events WHERE id = ?`).bind(`new-event-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, id).run();
        const nid = Number(r.meta.last_row_id);
        await copyMedia(id, nid);
        await saveDraft('event', nid, '_publish', 1, user.id);
        return json({ ok: true, url: await urlOf('event', nid) });
      }

      /* ---------- show / hide / delete / reorder ---------- */
      case 'hide': case 'show': {
        const table = TABLES[entity];
        if (!table || entity === 'media') return fail('Can’t hide that.');
        if (entity === 'page' && (await DB().prepare('SELECT kind FROM pages WHERE id = ?').bind(id).first<{ kind: string }>())?.kind === 'system') return fail('This page can’t be hidden.');
        await DB().prepare(`UPDATE ${table} SET published = ? WHERE id = ?`).bind(b.action === 'show' ? 1 : 0, id).run();
        if (b.action === 'show') await DB().prepare("DELETE FROM drafts WHERE entity = ? AND entity_id = ? AND field = '_publish'").bind(entity, id).run();
        if (b.action === 'show' && entity === 'event') await DB().prepare("UPDATE events SET sync_state = 'approved' WHERE id = ? AND sync_state IN ('pending', 'removed')").bind(id).run();
        return json({ ok: true });
      }
      /* ---------- ParentSquare calendar ---------- */
      case 'dismiss': {
        if (entity !== 'event') return fail('Only calendar events can be dismissed.');
        // Only ParentSquare events can be dismissed; anything else is refused and keeps its drafts.
        const r = await DB().prepare("UPDATE events SET published = 0, sync_state = 'dismissed' WHERE id = ? AND source_uid IS NOT NULL").bind(id).run();
        if (!r.meta.changes) return fail('Only calendar events can be dismissed.');
        await discardEntityDrafts('event', id);
        return json({ ok: true });
      }
      case 'undismiss': {
        if (entity !== 'event') return fail('Only calendar events can be brought back.');
        await DB().prepare("UPDATE events SET sync_state = 'pending' WHERE id = ? AND sync_state = 'dismissed'").bind(id).run();
        return json({ ok: true });
      }
      case 'approve-all': {
        const r = await DB().prepare("UPDATE events SET published = 1, sync_state = 'approved' WHERE sync_state = 'pending' AND date >= ?").bind(today()).run();
        await DB().prepare("DELETE FROM drafts WHERE entity = 'event' AND field = '_publish' AND entity_id IN (SELECT id FROM events WHERE sync_state = 'approved')").run();
        return json({ ok: true, approved: r.meta.changes });
      }
      case 'calendar-sync': {
        const r = await syncCalendar();
        return json({ ok: true, ...r });
      }
      case 'calendar': {
        if (!isAdmin) return fail('Only admins can see calendar settings.', 403);
        const s = await getCalendarSettings();
        const pending = (await DB().prepare("SELECT COUNT(*) AS n FROM events WHERE sync_state = 'pending' AND date >= ?").bind(today()).first<{ n: number }>())?.n ?? 0;
        const { results: dismissed } = await DB().prepare("SELECT id, title, date, time, slug FROM events WHERE sync_state = 'dismissed' AND date >= ? ORDER BY date, time").bind(today()).all();
        return json({ settings: s, kinds: KINDS, pending, dismissed });
      }
      case 'calendar-save': {
        if (!isAdmin) return fail('Only admins can change calendar settings.', 403);
        const cur = await getCalendarSettings();
        const ids = new Set<string>(KINDS.map((k) => k.id));
        const kinds = (Array.isArray(b.kinds) ? b.kinds : []).filter((k: string) => ids.has(k)) as Kind[];
        let feed_url: string;
        try { feed_url = normalizeFeedUrl(String(b.feed_url ?? '')); } catch (x) { return fail((x as Error).message); }
        await saveCalendarSettings({ ...cur, feed_url, kinds });
        return json({ ok: true });
      }
      case 'delete': {
        const table = TABLES[entity];
        if (!table) return fail('Can’t delete that.');
        if (entity === 'page') {
          const p = await DB().prepare('SELECT kind FROM pages WHERE id = ?').bind(id).first<{ kind: string }>();
          if (!p || p.kind === 'system') return fail('This page can’t be deleted.');
          await DB().prepare('UPDATE events SET page_id = NULL WHERE page_id = ?').bind(id).run();
          // Its sections go with it (cascade), and so do their drafts.
          await DB().prepare("DELETE FROM drafts WHERE entity = 'section' AND entity_id IN (SELECT id FROM page_sections WHERE page_id = ?)").bind(id).run();
        }
        if (entity === 'event' && (await DB().prepare('SELECT source_uid FROM events WHERE id = ?').bind(id).first<{ source_uid: string | null }>())?.source_uid) {
          // From ParentSquare: keep a dismissed stub so the next sync doesn't bring it back.
          await DB().prepare("UPDATE events SET published = 0, sync_state = 'dismissed' WHERE id = ?").bind(id).run();
          await DB().prepare('DELETE FROM event_media WHERE event_id = ?').bind(id).run();
          await discardEntityDrafts('event', id);
          return json({ ok: true });
        }
        if (entity === 'event') await DB().prepare('DELETE FROM event_media WHERE event_id = ?').bind(id).run();
        if (entity === 'tier') { // its sponsors go with it, and so do their drafts
          await DB().prepare("DELETE FROM drafts WHERE entity = 'sponsor' AND entity_id IN (SELECT id FROM sponsors WHERE tier_id = ?)").bind(id).run();
          await DB().prepare('DELETE FROM sponsors WHERE tier_id = ?').bind(id).run();
        }
        await DB().prepare(`DELETE FROM ${table} WHERE id = ?`).bind(id).run();
        if (entity !== 'media') await discardEntityDrafts(entity as Entity, id);
        return json({ ok: true });
      }
      case 'move': {
        const group: Record<string, [string, string | undefined]> = {
          page: ['pages', 'kind'], sponsor: ['sponsors', 'tier_id'], tier: ['sponsor_tiers', undefined],
          section: ['page_sections', 'page_id'], media: ['event_media', 'event_id'],
        };
        if (!group[entity]) return fail('Can’t reorder that.');
        await move(group[entity][0], id, Number(b.dir), group[entity][1]);
        return json({ ok: true });
      }

      /* ---------- event photos (live right away) ---------- */
      case 'media-add': {
        for (const u of (b.urls ?? []) as string[]) if (/^\/media\//.test(u)) await addMedia(id, u);
        return json({ ok: true });
      }
      case 'media-caption': {
        await DB().prepare('UPDATE event_media SET caption = ? WHERE id = ?').bind(String(b.value ?? '').trim().slice(0, 300), id).run();
        return json({ ok: true });
      }
      case 'media-delete': {
        await deleteMedia(Number(b.event), id);
        return json({ ok: true });
      }

      /* ---------- users (admins) ---------- */
      case 'users': {
        if (!isAdmin) return fail('Only admins can manage users.', 403);
        const { results: invites } = await DB().prepare('SELECT email, role, expires_at FROM invites WHERE expires_at > ? ORDER BY created_at DESC').bind(Math.floor(Date.now() / 1000)).all();
        return json({ users: await listUsers(), invites, me: user.id, mail: mailReady() });
      }
      case 'invite': {
        if (!isAdmin) return fail('Only admins can invite people.', 403);
        const email = String(b.email ?? '').trim().toLowerCase();
        const role = b.role === 'admin' ? 'admin' : 'editor';
        if (!isEmail(email)) return fail('Enter a valid email address.');
        const token = randomToken();
        await DB().prepare('DELETE FROM invites WHERE email = ?').bind(email).run();
        await DB().prepare('INSERT INTO invites (token_hash, email, role, invited_by, expires_at) VALUES (?, ?, ?, ?, ?)')
          .bind(await sha256(token), email, role, user.id, Math.floor(Date.now() / 1000) + 7 * 86400).run();
        const link = `${url.origin}/admin/invite?token=${token}`;
        const existing = await DB().prepare('SELECT id FROM users WHERE email = ?').bind(email).first();
        const sent = await sendMail({
          to: email,
          ...inviteEmail({ reset: !!existing, role, inviter: user.name || '', link, origin: url.origin }),
        });
        return json({ ok: true, link, sent });
      }
      case 'invite-cancel': {
        if (!isAdmin) return fail('Only admins can do that.', 403);
        await DB().prepare('DELETE FROM invites WHERE email = ?').bind(String(b.email ?? '')).run();
        return json({ ok: true });
      }
      case 'user-role': {
        if (!isAdmin) return fail('Only admins can change roles.', 403);
        const role = b.role === 'admin' ? 'admin' : 'editor';
        if (role === 'editor' && (await adminCount()) <= 1) {
          const target = await DB().prepare('SELECT role FROM users WHERE id = ?').bind(id).first<{ role: string }>();
          if (target?.role === 'admin') return fail('The site needs at least one admin.');
        }
        await setRole(id, role);
        return json({ ok: true });
      }
      case 'user-remove': {
        if (!isAdmin) return fail('Only admins can remove people.', 403);
        if (id === user.id) return fail('You can’t remove yourself.');
        await deleteUser(id);
        return json({ ok: true });
      }

      /* ---------- contact form departments (admins, saved immediately) ---------- */
      case 'contacts': {
        if (!isAdmin) return fail('Only admins can see contacts.', 403);
        return json({ contacts: await getContacts(), mail: mailReady() });
      }
      case 'contacts-save': {
        if (!isAdmin) return fail('Only admins can change contacts.', 403);
        try { return json({ ok: true, contacts: await saveContacts(Array.isArray(b.contacts) ? b.contacts : []) }); }
        catch (x) { return fail((x as Error).message); }
      }

      /* ---------- site settings (admins, saved immediately) ---------- */
      case 'settings': {
        if (!isAdmin) return fail('Only admins can see settings.', 403);
        return json({ site: await getSetting('site', DEFAULT_SITE) });
      }
      case 'settings-save': {
        if (!isAdmin) return fail('Only admins can change settings.', 403);
        const cur = await getSetting('site', DEFAULT_SITE);
        const s = b.site ?? {};
        const pick = (k: keyof typeof cur) => (k in s ? String(s[k] ?? '').trim() : cur[k]);
        let facebook: string;
        try { facebook = webUrl(pick('facebook')) ?? ''; } catch { return fail('Use the Facebook page’s web address, like https://facebook.com/warsawbands.'); }
        await saveSetting('site', { ...cur, tagline: pick('tagline'), address: pick('address'), phone: pick('phone'), facebook });
        return json({ ok: true });
      }
      case 'html': return json({ html: await sanitizeHtml(String(b.html ?? '')) });
      default: return fail('Unknown action');
    }
  } catch (e) {
    console.error(e);
    // Messages we throw for editors are shown as they are; database errors (table and column names) are not.
    const msg = (e as Error).message || '';
    return fail(!msg || /D1_|SQLITE|no such (table|column)|constraint failed/i.test(msg) ? 'Something went wrong. Try again.' : msg, 500);
  }
};

async function draftCount() {
  return (await DB().prepare(DRAFT_COUNT_SQL).first<{ n: number }>())?.n ?? 0;
}
/** Ids of ParentSquare events not approved yet (waiting or dismissed): their drafts stay out of the Drafts list. */
async function syncedWaiting() {
  const { results } = await DB().prepare("SELECT id FROM events WHERE source_uid IS NOT NULL AND sync_state IN ('pending', 'dismissed')").all<{ id: number }>();
  return new Set(results.map((r) => r.id));
}
