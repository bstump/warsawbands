/**
 * Contact form departments: the "Department" dropdown on /contact and where each one's messages go.
 * Kept in the `contacts` setting and edited in Manage → Contacts (admins). Email addresses are
 * private: never shown on the site. `id` is used in links (/contact?to=<id>) and stays the same
 * when a contact is renamed.
 */
import { env } from 'cloudflare:workers';
import { slugify } from './format';
import { getSetting, DEFAULT_SITE } from './db';

export interface Contact { id: string; name: string; emails: string }

const DEFAULTS: [string, string][] = [
  ['general', 'General Inquiry'], ['band-boosters', 'Band Boosters'], ['performances-events', 'Performances/Events'],
  ['corporate-partnership', 'Corporate Partnership'], ['fundraising', 'Fundraising'], ['website', 'Website'], ['raffle', 'Raffle'],
];

export const isEmail = (s: string) => /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/.test(s);
/** "a@x.org, b@x.org" → ['a@x.org', 'b@x.org'] */
export const splitEmails = (s: string) => s.split(/[,;\s]+/).map((e) => e.trim().toLowerCase()).filter(Boolean);

export async function getContacts(): Promise<Contact[]> {
  const row = await env.DB.prepare(`SELECT value FROM settings WHERE key = 'contacts'`).first<{ value: string }>();
  if (row) { try { return JSON.parse(row.value).list as Contact[]; } catch { /* fall through to defaults */ } }
  // First time: start from the list the band asked for, keeping the addresses already set up.
  const site = await getSetting('site', DEFAULT_SITE);
  const boosters = await env.DB.prepare(`SELECT contact_email FROM pages WHERE kind = 'about' AND slug = 'band-boosters'`).first<{ contact_email: string | null }>();
  const known: Record<string, string | null | undefined> = { general: site.general_email, 'band-boosters': boosters?.contact_email };
  return DEFAULTS.map(([id, name]) => ({ id, name, emails: known[id] ?? '' }));
}

/** Check and save the list from Manage → Contacts. Throws a message for the editor when something's wrong. */
export async function saveContacts(input: { id?: string; name?: string; emails?: string }[]) {
  const used = new Set<string>();
  const list: Contact[] = [];
  for (const c of input.slice(0, 50)) {
    const name = String(c.name ?? '').trim().slice(0, 80);
    const emails = splitEmails(String(c.emails ?? ''));
    if (!name && !emails.length) continue;
    if (!name) throw new Error('Every contact needs a name.');
    const bad = emails.find((e) => !isEmail(e));
    if (bad) throw new Error(`“${bad}” (for ${name}) doesn’t look like an email address.`);
    let id = String(c.id ?? '').trim() || slugify(name);
    for (let n = 2; used.has(id); n++) id = `${slugify(name)}-${n}`;
    used.add(id);
    list.push({ id, name, emails: emails.join(', ') });
  }
  if (!list.length) throw new Error('Keep at least one contact so the form has somewhere to send messages.');
  await env.DB.prepare(`INSERT INTO settings (key, value) VALUES ('contacts', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
    .bind(JSON.stringify({ list })).run();
  return list;
}
