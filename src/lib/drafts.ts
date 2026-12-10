/**
 * Drafts: edits made on the page are saved here first and only reach the real tables on Publish.
 * Signed-in editors see pages with their drafts applied; visitors see the published content.
 */
import { env } from 'cloudflare:workers';
import { slugify } from './format';
import { sanitizeHtml } from './sanitize';

const DB = () => env.DB;
const now = () => new Date().toISOString().replace('T', ' ').slice(0, 19);

export type Entity = 'page' | 'event' | 'sponsor' | 'tier' | 'section' | 'setting';

/** Fields editors may change, per entity. "setting" fields are dotted paths like "home.headline". */
export const FIELDS: Record<Exclude<Entity, 'setting'>, string[]> = {
  page: ['title', 'summary', 'body', 'hero_image', 'contact_email', 'slug'],
  event: ['title', 'date', 'time', 'time_tbd', 'city', 'state', 'location', 'page_id', 'image', 'body'],
  sponsor: ['name', 'url', 'logo', 'tier_id'],
  tier: ['name'],
  section: ['data'],
};
const SETTING_PATH = /^home\.(headline|lineup_intro|join_title|join_body|events_sub|highlights\.[0-2]\.(title|body))$/;
const RICH = new Set(['page.body', 'event.body']);
const TABLE: Record<Exclude<Entity, 'setting'>, string> = { page: 'pages', event: 'events', sponsor: 'sponsors', tier: 'sponsor_tiers', section: 'page_sections' };

export function validField(entity: string, field: string): entity is Entity {
  if (entity === 'setting') return SETTING_PATH.test(field);
  return entity in FIELDS && (FIELDS[entity as keyof typeof FIELDS].includes(field) || field === '_publish');
}

/** Clean a value before it is stored as a draft. */
export async function cleanValue(entity: Entity, field: string, value: unknown): Promise<unknown> {
  if (RICH.has(`${entity}.${field}`)) return sanitizeHtml(String(value ?? ''));
  if (field === 'time_tbd') return value ? 1 : 0;
  if (field === 'page_id' || field === 'tier_id') return value ? Number(value) : null;
  if (field === 'data') return typeof value === 'string' ? value : JSON.stringify(value ?? {});
  if (field === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(String(value))) throw new Error('Pick a date.');
  if (field === 'time' && value && !/^\d{2}:\d{2}$/.test(String(value))) throw new Error('Use a time like 14:00.');
  if (field === 'state') return String(value ?? '').trim().toUpperCase().slice(0, 2);
  if (field === 'slug') return slugify(String(value ?? ''));
  if (field === 'url' || field === 'contact_email') { const s = String(value ?? '').trim(); return s || null; }
  if (typeof value === 'string') return value.trim().slice(0, 20000);
  return value ?? null;
}

export async function saveDraft(entity: Entity, id: number, field: string, value: unknown, userId: number | null) {
  await DB().prepare(`INSERT INTO drafts (entity, entity_id, field, value, user_id, updated_at) VALUES (?,?,?,?,?,?)
    ON CONFLICT(entity, entity_id, field) DO UPDATE SET value = excluded.value, user_id = excluded.user_id, updated_at = excluded.updated_at`)
    .bind(entity, id, field, JSON.stringify(value), userId, now()).run();
}

export interface DraftRow { id: number; entity: Entity; entity_id: number; field: string; value: string; user_id: number | null; updated_at: string; user_name?: string | null }

/** How many items have unpublished changes, leaving out ParentSquare events nobody has approved yet. */
export const DRAFT_COUNT_SQL = `SELECT COUNT(DISTINCT entity || ':' || entity_id) AS n FROM drafts
  WHERE NOT (entity = 'event' AND entity_id IN (SELECT id FROM events WHERE source_uid IS NOT NULL AND sync_state IN ('pending', 'dismissed')))`;

export async function listDraftRows() {
  const { results } = await DB().prepare(`SELECT d.*, u.name AS user_name FROM drafts d LEFT JOIN users u ON u.id = d.user_id ORDER BY d.updated_at DESC`).all<DraftRow>();
  return results;
}

/** All drafts, indexed for quick lookups while rendering a page for an editor. */
export class Drafts {
  private map = new Map<string, Record<string, unknown>>();
  constructor(rows: DraftRow[]) {
    for (const r of rows) {
      const k = `${r.entity}:${r.entity_id}`;
      const o = this.map.get(k) ?? {};
      try { o[r.field] = JSON.parse(r.value); } catch { o[r.field] = r.value; }
      this.map.set(k, o);
    }
  }
  get size() { return [...this.map.values()].reduce((n, o) => n + Object.keys(o).length, 0); }
  fields(entity: Entity, id: number) { return this.map.get(`${entity}:${id}`) ?? {}; }
  /** Return a copy of row with this entity's drafts applied. */
  apply<T extends { id: number }>(entity: Entity, row: T): T {
    const f = this.fields(entity, row.id);
    const out: Record<string, unknown> = { ...row };
    for (const [k, v] of Object.entries(f)) if (k !== '_publish') out[k] = v;
    if ('_publish' in f) out.is_new = true;
    return out as T;
  }
  all<T extends { id: number }>(entity: Entity, rows: T[]): T[] { return rows.map((r) => this.apply(entity, r)); }
  /** Apply "setting" drafts (e.g. home.headline) to a settings object for `key`. */
  setting<T extends object>(key: string, obj: T): T {
    const out = structuredClone(obj) as Record<string, unknown>;
    for (const [path, v] of Object.entries(this.fields('setting', 0))) {
      const parts = path.split('.');
      if (parts.shift() !== key) continue;
      let cur: any = out;
      while (parts.length > 1) { const p = parts.shift()!; cur[p] ??= /^\d+$/.test(parts[0]) ? [] : {}; cur = cur[p]; }
      cur[parts[0]] = v;
    }
    return out as T;
  }
}

export const emptyDrafts = new Drafts([]);
export async function loadDrafts(enabled: boolean) { return enabled ? new Drafts(await listDraftRows()) : emptyDrafts; }

async function uniquePageSlug(kind: string, base: string, id: number) {
  let slug = base || 'page', n = 1;
  while (await DB().prepare('SELECT id FROM pages WHERE kind = ? AND slug = ? AND id <> ?').bind(kind, slug, id).first()) slug = `${base}-${++n}`;
  return slug;
}
async function uniqueEventSlug(base: string, id: number) {
  let slug = base, n = 1;
  while (await DB().prepare('SELECT id FROM events WHERE slug = ? AND id <> ?').bind(slug, id).first()) slug = `${base}-${++n}`;
  return slug;
}

/** Copy drafts into the live tables. Pass ids to publish only some of them. Returns how many were applied. */
export async function publishDrafts(ids?: number[]) {
  let rows = await listDraftRows();
  if (ids) rows = rows.filter((r) => ids.includes(r.id));
  const settings = new Map<string, Record<string, unknown>>();
  const newEvents = new Set<number>();
  for (const r of rows) {
    const value = (() => { try { return JSON.parse(r.value); } catch { return r.value; } })();
    if (r.entity === 'setting') {
      const [key] = r.field.split('.');
      if (!settings.has(key)) {
        const row = await DB().prepare('SELECT value FROM settings WHERE key = ?').bind(key).first<{ value: string }>();
        settings.set(key, row ? JSON.parse(row.value) : {});
      }
      const d = new Drafts([r]);
      settings.set(key, d.setting(key, settings.get(key)!));
      continue;
    }
    const table = TABLE[r.entity as keyof typeof TABLE];
    if (!table) continue;
    if (r.field === '_publish') {
      await DB().prepare(`UPDATE ${table} SET published = 1 WHERE id = ?`).bind(r.entity_id).run();
      if (r.entity === 'event') newEvents.add(r.entity_id);
      continue;
    }
    if (!FIELDS[r.entity as keyof typeof FIELDS].includes(r.field)) continue;
    let v = value;
    if (r.entity === 'page' && r.field === 'slug') {
      const p = await DB().prepare('SELECT kind FROM pages WHERE id = ?').bind(r.entity_id).first<{ kind: string }>();
      if (!p || p.kind === 'system') continue;
      v = await uniquePageSlug(p.kind, String(value), r.entity_id);
    }
    const stamp = r.entity === 'page' || r.entity === 'event' ? ', updated_at = ?' : '';
    const stmt = DB().prepare(`UPDATE ${table} SET ${r.field} = ?${stamp} WHERE id = ?`);
    await (stamp ? stmt.bind(v, now(), r.entity_id) : stmt.bind(v, r.entity_id)).run();
    if (r.entity === 'event' && r.field === 'time_tbd' && v) await DB().prepare('UPDATE events SET time = NULL WHERE id = ?').bind(r.entity_id).run();
  }
  for (const [key, value] of settings) {
    await DB().prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(key, JSON.stringify(value)).run();
  }
  // New events get a proper link (name-city-date) the first time they go live.
  for (const id of newEvents) {
    const e = await DB().prepare('SELECT title, city, state, date FROM events WHERE id = ?').bind(id).first<{ title: string; city: string; state: string; date: string }>();
    if (e) await DB().prepare('UPDATE events SET slug = ? WHERE id = ?')
      .bind(await uniqueEventSlug(`${slugify(e.title)}-${slugify(e.city)}-${e.state.toLowerCase()}-${e.date}`, id), id).run();
  }
  if (rows.length) await DB().batch(rows.map((r) => DB().prepare('DELETE FROM drafts WHERE id = ?').bind(r.id)));
  return rows.length;
}

export async function discardDrafts(ids: number[]) {
  if (!ids.length) return;
  await DB().batch(ids.map((id) => DB().prepare('DELETE FROM drafts WHERE id = ?').bind(id)));
}
export async function discardEntityDrafts(entity: Entity, id: number) {
  await DB().prepare('DELETE FROM drafts WHERE entity = ? AND entity_id = ?').bind(entity, id).run();
}
