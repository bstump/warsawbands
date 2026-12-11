/**
 * Checks for URLs that editors type in (sponsor links, button links, photos) so a link can never be `javascript:` or
 * similar. Used when saving (cleanValue in drafts.ts, settings) and again when rendering.
 */

const CTRL = /[\u0000- \u007f-\u009f]/g;

/** A link editors type: "example.com" → "https://example.com". Only http(s) web addresses; null when empty. */
export function webUrl(raw: unknown): string | null {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  const u = /^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s.replace(/^\/+/, '')}`;
  if (!/^https?:\/\/[^\s/?#\\]+\.[^\s/?#\\]+/i.test(u) || /\s/.test(u)) throw new Error('Use a web address like https://example.com.');
  return u;
}

/** A button or menu link: a path on this site (/contact), a #anchor, a web address, mailto: or tel:. */
export function isSafeHref(raw: unknown) {
  const s = String(raw ?? '').replace(CTRL, '');
  if (!s) return false;
  if (s.startsWith('#')) return true;
  if (s.startsWith('/')) return !/^\/[\/\\]/.test(s); // not //host or /\host (another site)
  return /^(https?:\/\/|mailto:|tel:)/i.test(s);
}
/** The link to render: `raw` when it's safe, otherwise `fallback`. */
export const safeHref = (raw: unknown, fallback = '/') => (isSafeHref(raw) ? String(raw).trim() : fallback);

/** A picture: one of our uploads or files (/media/…, /images/…) or an https address. */
export function isSafeImage(raw: unknown) {
  const s = String(raw ?? '').replace(CTRL, '');
  if (s.startsWith('/')) return !/^\/[\/\\]/.test(s);
  return /^https:\/\/[^\s"'<>]+$/i.test(s);
}
