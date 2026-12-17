/* Small client helpers shared by the on-page editor. */

export async function api<T = any>(action: string, args: Record<string, unknown> = {}): Promise<T> {
  const res = await fetch('/api/edit', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...args }) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Something went wrong. Try again.');
  return data as T;
}

export async function upload(file: File): Promise<string> {
  const fd = new FormData();
  fd.append('file', file);
  const res = await fetch('/api/admin/upload', { method: 'POST', body: fd });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Upload failed. Try again.');
  return data.url as string;
}

/** Open a file picker and resolve with the chosen files (empty if cancelled). */
export function pickFiles(multiple = false): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file'; input.accept = 'image/*'; input.multiple = multiple;
    input.addEventListener('change', () => resolve([...(input.files ?? [])]));
    input.click();
  });
}

export const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/* Reload the page after an edit and come back to the same spot (Bobbie, Dec 17, 2026: edits must not jump to the top).
   The spot is kept in sessionStorage for this page only and restored once the page (and its photos) has loaded. */
const SPOT = 'wb_scroll';
export function reloadInPlace() {
  try { sessionStorage.setItem(SPOT, JSON.stringify({ path: location.pathname + location.search, y: window.scrollY })); } catch { /* private mode */ }
  if (location.hash) history.replaceState(null, '', location.pathname + location.search); // an #anchor would jump there
  location.reload();
}
(() => {
  let s: { path: string; y: number } | null = null;
  try { s = JSON.parse(sessionStorage.getItem(SPOT) || 'null'); sessionStorage.removeItem(SPOT); } catch { return; }
  if (!s || s.path !== location.pathname + location.search) return;
  const y = s.y;
  let moved = false; // stop putting the page back once the editor scrolls on their own
  ['wheel', 'touchstart', 'keydown'].forEach((t) => window.addEventListener(t, () => (moved = true), { once: true, passive: true }));
  const go = () => { if (!moved) window.scrollTo({ top: y, behavior: 'instant' }); }; // not the site's smooth scroll
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
  go();
  if (document.readyState !== 'complete') window.addEventListener('load', go, { once: true });
  setTimeout(go, 400); // late photos and fonts can still shift the page a little
})();
