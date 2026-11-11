/** Small helpers shared by the admin pages. */
import type { AstroCookies } from 'astro';

const FLASH = 'wb_flash';

export function setFlash(cookies: AstroCookies, message: string, kind: 'ok' | 'error' = 'ok') {
  cookies.set(FLASH, JSON.stringify({ message, kind }), { path: '/admin', httpOnly: true, sameSite: 'lax', maxAge: 60 });
}

export function takeFlash(cookies: AstroCookies): { message: string; kind: 'ok' | 'error' } | null {
  const raw = cookies.get(FLASH)?.value;
  if (!raw) return null;
  cookies.delete(FLASH, { path: '/admin' });
  try { return JSON.parse(raw); } catch { return null; }
}

export const str = (fd: FormData, k: string) => String(fd.get(k) ?? '').trim();
export const bool = (fd: FormData, k: string) => fd.get(k) === 'on' || fd.get(k) === '1' || fd.get(k) === 'true';
export const int = (fd: FormData, k: string) => { const n = parseInt(str(fd, k), 10); return Number.isFinite(n) ? n : 0; };
export const all = (fd: FormData, k: string) => fd.getAll(k).map((v) => String(v));

export const KIND_LABEL = { about: 'About page', volunteer: 'Volunteer position', general: 'General page', system: 'Main page' } as const;

/** Public URL for a page. */
export function pageUrl(kind: string, slug: string) {
  if (kind === 'about') return `/about/${slug}`;
  if (kind === 'volunteer') return `/volunteers/${slug}`;
  if (kind === 'general') return `/pages/${slug}`;
  return slug === 'home' ? '/' : `/${slug}`;
}

export const isEmail = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
