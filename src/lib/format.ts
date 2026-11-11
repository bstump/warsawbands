/** Date/time helpers. Dates are stored as YYYY-MM-DD and shown as Indiana local dates. */
const at = (d: string) => new Date(`${d}T12:00:00Z`);
const fmt = (d: string, o: Intl.DateTimeFormatOptions) => at(d).toLocaleDateString('en-US', { timeZone: 'UTC', ...o });

export const fmtLong = (d: string) => fmt(d, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
export const fmtMonthYear = (d: string) => fmt(d, { month: 'long', year: 'numeric' });
export const fmtMon = (d: string) => fmt(d, { month: 'short' }).toUpperCase();
export const fmtDay = (d: string) => fmt(d, { day: 'numeric' });
export const fmtDow = (d: string) => fmt(d, { weekday: 'short' });
export const fmtShort = (d: string) => fmt(d, { month: 'short', day: 'numeric', year: 'numeric' });

/** "14:00" → "2:00 PM" */
export function fmtTime(t: string | null, tbd: number | boolean) {
  if (tbd || !t) return 'TBD';
  const [h, m] = t.split(':').map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

export function daysUntil(d: string, today: string) {
  return Math.round((at(d).getTime() - at(today).getTime()) / 864e5);
}

/** Plain-text excerpt from editor HTML. */
export function excerpt(html: string, n = 160) {
  const t = html.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&rsquo;/g, '’').replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n).replace(/\s+\S*$/, '').replace(/[\s,;:.–—-]+$/, '') + '…' : t;
}

export function slugify(s: string) {
  return s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'item';
}
