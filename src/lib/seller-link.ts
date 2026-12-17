/**
 * Student seller links and envelope stickers (mockups: canvas page "Tickets", rows "Proposal — envelope stickers" and
 * "Proposal — sticker link with several events on sale"). Plain functions only, so tests can load this file directly.
 */

/** The cookie that remembers a student's seller code for 14 days, so it's filled in on any event's tickets box. */
export const SELLER_COOKIE = 'wb_seller';
export const SELLER_COOKIE_DAYS = 14;

/** A 6-digit seller code from what someone typed or a link ("482 917" → "482917"), or null. */
export function cleanSellerCode(v: unknown): string | null {
  const c = String(v ?? '').replace(/\D/g, '');
  return c.length === 6 ? c : null;
}

/** Where warsawbands.org/s/<code> goes: straight to the one event on sale, a list to pick from, or the Events page. */
export function sellerLinkTarget<E extends { slug: string }>(onSale: E[]): { kind: 'event'; slug: string } | { kind: 'pick'; events: E[] } | { kind: 'none' } {
  if (onSale.length === 1) return { kind: 'event', slug: onSale[0].slug };
  if (onSale.length > 1) return { kind: 'pick', events: onSale };
  return { kind: 'none' };
}

/** The name on a sticker: first initial and full last name ("Maya Rodriguez" → "M. Rodriguez", "Sam Lee Jr." → "S. Lee Jr."). */
export function stickerName(full: string): string {
  const w = String(full ?? '').trim().split(/\s+/).filter(Boolean);
  if (w.length < 2) return w[0] ?? '';
  const suffix = /^(jr|sr|ii|iii|iv|v)\.?$/i.test(w[w.length - 1]) && w.length > 2;
  const last = suffix ? w.slice(-2).join(' ') : w[w.length - 1];
  return `${w[0][0].toUpperCase()}. ${last}`;
}

/** "482917" → "482 917" */
export const spacedCode = (c: string) => `${c.slice(0, 3)} ${c.slice(3)}`;

/** Labels on a sheet: 2″ × 4″, 2 across × 5 down (the template Bobbie sent; same layout as Avery 5163 / 8163). */
export const STICKERS_PER_SHEET = 10;
export function sheets<T>(items: T[], per = STICKERS_PER_SHEET): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += per) out.push(items.slice(i, i + per));
  return out;
}
/** Where label `i` (0–9) sits on the sheet, in inches from the top-left corner of the page. */
export function labelPosition(i: number) {
  const col = i % 2, row = Math.floor(i / 2);
  return { left: 0.15625 + col * (4 + 0.1875), top: 0.5 + row * 2, width: 4, height: 2 };
}
