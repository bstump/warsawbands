/* On-page editor. Loaded only for signed-in editors (see EditBar.astro).
   Markup hooks rendered by the pages:
     data-e="entity:id:field"        single-line text, edited in place
     data-e-rich="entity:id:field"   rich text (Tiptap)
     data-e-img="entity:id:field"    photo with Replace / Remove
     data-e-input="entity:id:field"  form input in an editor-only panel
     data-section + data-sf / data-sf-rich / data-sf-input   fields inside a lineup page section (JSON)
     data-act="…"                    buttons: add, hide, show, delete, move, details…  */
import { api, upload, pickFiles, esc, reloadInPlace } from './api';
import { syncSummary } from './sync-summary';
import { mountInline } from './rte';
import { openManage } from './manage';

const $$ = <T extends Element = HTMLElement>(sel: string, root: ParentNode = document) => [...root.querySelectorAll<T>(sel)];
const toastEl = document.querySelector<HTMLElement>('.etoast')!;
let toastTimer = 0;
export function toast(msg: string, err = false) {
  toastEl.textContent = msg; toastEl.classList.toggle('err', err); toastEl.hidden = false;
  clearTimeout(toastTimer); toastTimer = window.setTimeout(() => (toastEl.hidden = true), err ? 6000 : 2600);
}
const statusEl = document.querySelector<HTMLElement>('[data-status]')!;
const dot = document.querySelector<HTMLElement>('.ebar-status .dot')!;
const setCount = (n: number) => {
  dot.classList.toggle('on', n > 0);
  statusEl.textContent = n ? `${n} ${n === 1 ? 'change' : 'changes'} not published` : 'Everything is published';
};
setCount(Number(dot.dataset.drafts || 0));

let pending = 0;
window.addEventListener('beforeunload', (e) => { if (pending) e.preventDefault(); });
const reload = () => reloadInPlace();

async function draft(ref: string, field: string, value: unknown) {
  const [entity, id] = ref.split(':');
  pending++; statusEl.textContent = 'Saving draft…';
  try {
    const r = await api<{ drafts: number }>('draft', { ref: `${entity}:${id}`, field, value });
    setCount(r.drafts);
    return true;
  } catch (e) { toast((e as Error).message, true); setCount(Number(dot.dataset.drafts || 0)); return false; }
  finally { pending--; }
}
const splitRef = (s: string) => { const [entity, id, ...rest] = s.split(':'); return { ref: `${entity}:${id}`, field: rest.join(':') }; };

/* ---------- single-line text ---------- */
/** The text as typed. innerText would apply CSS text-transform (uppercase headings), so read the DOM instead. */
function textOf(el: HTMLElement) {
  const c = el.cloneNode(true) as HTMLElement;
  c.querySelectorAll('br').forEach((br) => br.replaceWith(' '));
  c.querySelectorAll('div, p').forEach((d) => d.prepend(' '));
  return (c.textContent ?? '').replace(/\s+/g, ' ').trim();
}
function plain(el: HTMLElement, save: (v: string) => void) {
  try { el.contentEditable = 'plaintext-only'; } catch { el.contentEditable = 'true'; }
  if (el.contentEditable !== 'plaintext-only') el.contentEditable = 'true';
  el.spellcheck = true;
  el.setAttribute('role', 'textbox');
  let before = '';
  el.addEventListener('focus', () => (before = textOf(el)));
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); el.blur(); }
    if (e.key === 'Escape') { el.textContent = before; el.blur(); }
  });
  el.addEventListener('paste', (e) => { e.preventDefault(); document.execCommand('insertText', false, e.clipboardData?.getData('text/plain') ?? ''); });
  el.addEventListener('blur', () => {
    const v = textOf(el);
    if (v !== before) save(v);
  });
  // Don't follow links while editing text inside them.
  el.closest('a')?.addEventListener('click', (e) => { if (!document.body.classList.contains('preview') && el.contains(e.target as Node)) e.preventDefault(); });
}
$$('[data-e]').forEach((el) => { const { ref, field } = splitRef(el.dataset.e!); plain(el, (v) => draft(ref, field, v)); });

/* ---------- inputs in editor-only panels ---------- */
$$<HTMLInputElement>('[data-e-input]').forEach((el) => {
  const { ref, field } = splitRef(el.dataset.eInput!);
  el.addEventListener('change', async () => { if (await draft(ref, field, el.value)) toast(field === 'slug' ? 'New address saved as a draft. Publish to use it.' : 'Saved as a draft'); });
});

/* ---------- rich text ---------- */
function richOnClick(el: HTMLElement, save: (html: string) => void) {
  const start = () => {
    if (document.body.classList.contains('preview') || el.classList.contains('rte-host')) return;
    mountInline(el, save); // only calls back when the text really changed
  };
  el.addEventListener('click', start);
  el.tabIndex = 0;
  el.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !el.classList.contains('rte-host')) { e.preventDefault(); start(); } });
}
$$('[data-e-rich]').forEach((el) => { const { ref, field } = splitRef(el.dataset.eRich!); richOnClick(el, (html) => draft(ref, field, html)); });

/* ---------- photos ---------- */
$$('[data-e-img]').forEach((wrap) => {
  const { ref, field } = splitRef(wrap.dataset.eImg!);
  const tools = document.createElement('div');
  tools.className = 'e-img-tools';
  const has = !!wrap.querySelector('img:not(.cutout)');
  tools.innerHTML = `<button type="button" class="e-pill" data-replace>${has ? 'Replace photo' : 'Add photo'}</button>${has ? '<button type="button" class="e-pill" data-remove>Remove</button>' : ''}`;
  wrap.append(tools);
  tools.querySelector('[data-replace]')!.addEventListener('click', async () => {
    const [f] = await pickFiles(); if (!f) return;
    toast('Uploading photo…');
    try { const url = await upload(f); if (await draft(ref, field, url)) reload(); } catch (e) { toast((e as Error).message, true); }
  });
  tools.querySelector('[data-remove]')?.addEventListener('click', async () => { if (await draft(ref, field, null)) reload(); });
});

/* ---------- lineup page sections (JSON data) ---------- */
$$('[data-section]').forEach((sec) => {
  const ref = `section:${sec.dataset.section}`;
  let data: Record<string, any> = {};
  try { data = JSON.parse(sec.dataset.json || '{}'); } catch { /* empty */ }
  const save = async (patch: Record<string, unknown>, again = false) => { data = { ...data, ...patch }; if (await draft(ref, 'data', JSON.stringify(data)) && again) reload(); };
  $$('[data-sf]', sec).forEach((el) => plain(el, (v) => save({ [el.dataset.sf!]: v })));
  $$('[data-sf-rich]', sec).forEach((el) => richOnClick(el, async (html) => {
    try { const { html: clean } = await api<{ html: string }>('html', { html }); save({ [el.dataset.sfRich!]: clean }); } catch (e) { toast((e as Error).message, true); }
  }));
  $$<HTMLInputElement>('[data-sf-input]', sec).forEach((el) => el.addEventListener('change', () => save({ [el.dataset.sfInput!]: el.value.trim() }, true)));
  sec.addEventListener('click', async (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-act]'); if (!b) return;
    if (b.dataset.act === 'section-photo-add') {
      e.stopPropagation();
      const files = await pickFiles(true); if (!files.length) return;
      toast(`Uploading ${files.length} photo${files.length > 1 ? 's' : ''}…`);
      try { const urls = await Promise.all(files.map(upload)); save({ images: [...(data.images ?? []), ...urls.map((url) => ({ url, caption: '' }))] }, true); }
      catch (x) { toast((x as Error).message, true); }
    }
    if (b.dataset.act === 'section-photo-remove') {
      e.stopPropagation();
      const imgs = [...(data.images ?? [])]; imgs.splice(Number(b.dataset.index), 1); save({ images: imgs }, true);
    }
  });
});

/* ---------- event photo captions (live right away) ---------- */
$$<HTMLInputElement>('[data-media]').forEach((el) => el.addEventListener('change', async () => {
  try { await api('media-caption', { ref: `media:${el.dataset.media}`, value: el.value }); toast('Caption saved'); } catch (e) { toast((e as Error).message, true); }
}));

/* ---------- dialogs ---------- */
function dialog(html: string, onSubmit: (fd: FormData, d: HTMLDialogElement) => Promise<boolean | void>) {
  const d = document.createElement('dialog');
  d.className = 'edlg';
  d.innerHTML = `<form method="dialog">${html}</form>`;
  document.body.append(d);
  const form = d.querySelector('form')!;
  form.addEventListener('submit', async (e) => {
    const btn = (e as SubmitEvent).submitter as HTMLButtonElement | null;
    if (btn?.value === 'cancel') return;
    e.preventDefault();
    if ((await onSubmit(new FormData(form), d)) !== false) d.close();
  });
  d.addEventListener('close', () => d.remove());
  d.showModal();
  return d;
}

/** Pick the featured event from the upcoming published events. */
async function featurePick(current: number | null) {
  const { events } = await api<{ events: { id: number; title: string; date: string }[] }>('featurable');
  if (!events.length) { toast('There are no upcoming published events to feature.', true); return; }
  const day = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
  dialog(`
    <h2>Featured event</h2>
    <label class="field">Show on the home page<select name="event">${events.map((e) => `<option value="${e.id}" ${e.id === current ? 'selected' : ''}>${esc(e.title)} · ${esc(day(e.date))}</option>`).join('')}</select><small>One event at a time. It comes off the home page by itself after the event.</small></label>
    <div class="acts"><button class="btn btn-cream btn-sm" value="cancel" formnovalidate>Cancel</button><button class="btn btn-ink btn-sm" type="submit">Feature it</button></div>`,
  async (fd) => {
    try { await api('feature', { event: Number(fd.get('event')) }); } catch (e) { toast((e as Error).message, true); return false; }
    reload();
  });
}
function eventDetails(info: any) {
  const ens = (info.ensembles as { id: number; title: string }[]).map((p) => `<option value="${p.id}" ${p.id === info.page_id ? 'selected' : ''}>${esc(p.title)}</option>`).join('');
  dialog(`
    <h2>Date, time &amp; place</h2>
    <label class="field">Date<input type="date" name="date" value="${esc(info.date)}" required></label>
    <div class="row">
      <label class="field">Start time<input type="time" name="time" value="${esc(info.time ?? '')}"></label>
      <label class="check" style="align-self:flex-end;padding-bottom:12px"><input type="checkbox" name="time_tbd" ${info.time_tbd ? 'checked' : ''}> Time TBD</label>
    </div>
    <label class="field">Venue or address<input name="location" value="${esc(info.location)}" placeholder="e.g. Warsaw Community High School Auditorium"></label>
    <div class="row">
      <label class="field">City<input name="city" value="${esc(info.city)}" required></label>
      <label class="field" style="flex:0 1 100px">State<input name="state" value="${esc(info.state)}" maxlength="2" required></label>
    </div>
    <label class="field">Ensemble<select name="page_id"><option value="">None</option>${ens}</select><small>The event shows on that ensemble’s page.</small></label>
    <div class="acts"><button class="btn btn-cream btn-sm" value="cancel" formnovalidate>Cancel</button><button class="btn btn-ink btn-sm" type="submit">Save draft</button></div>`,
  async (fd) => {
    const tbd = fd.get('time_tbd') === 'on';
    const time = String(fd.get('time') || '');
    if (!tbd && !time) { toast('Add a start time, or tick Time TBD.', true); return false; }
    const ref = `event:${info.id}`;
    const vals: [string, unknown][] = [['date', fd.get('date')], ['time_tbd', tbd], ['location', fd.get('location')], ['city', fd.get('city')], ['state', fd.get('state')], ['page_id', fd.get('page_id') || null]];
    if (!tbd) vals.push(['time', time]);
    for (const [f, v] of vals) if (!(await draft(ref, f, v))) return false;
    reload();
  });
}

function sponsorEdit(s: any, tiers: { id: number; name: string }[]) {
  let logo: string | null = s.logo;
  const d = dialog(`
    <h2>${s.name === 'New sponsor' ? 'New sponsor' : 'Edit sponsor'}</h2>
    <label class="field">Name<input name="name" value="${esc(s.name)}" required></label>
    <label class="field">Website<input name="url" value="${esc(s.url ?? '')}" placeholder="https://…" inputmode="url"><small>Optional. The logo links here.</small></label>
    <label class="field">Tier<select name="tier_id">${tiers.map((t) => `<option value="${t.id}" ${t.id === s.tier_id ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select></label>
    <div class="field">Logo<div class="logo-prev">${logo ? `<img src="${esc(logo)}" alt="">` : '<span>No logo yet</span>'}<button type="button" class="btn btn-cream btn-sm" data-logo>${logo ? 'Replace logo' : 'Upload logo'}</button></div></div>
    <div class="acts">
      <button type="button" class="btn btn-sm e-danger" data-del>Delete sponsor</button>
      ${s.published ? '<button type="button" class="btn btn-cream btn-sm" data-hide>Hide</button>' : '<button type="button" class="btn btn-cream btn-sm" data-show>Show on site</button>'}
      <button class="btn btn-cream btn-sm" value="cancel" formnovalidate>Cancel</button><button class="btn btn-ink btn-sm" type="submit">Save draft</button>
    </div>`,
  async (fd) => {
    const ref = `sponsor:${s.id}`;
    const url = String(fd.get('url') || '').trim();
    const vals: [string, unknown][] = [['name', fd.get('name')], ['url', url ? (/^https?:\/\//i.test(url) ? url : `https://${url}`) : null], ['tier_id', fd.get('tier_id')], ['logo', logo]];
    for (const [f, v] of vals) if (!(await draft(ref, f, v))) return false;
    reload();
  });
  d.querySelector('[data-logo]')!.addEventListener('click', async () => {
    const [f] = await pickFiles(); if (!f) return;
    try { logo = await upload(f); d.querySelector('.logo-prev')!.firstElementChild!.outerHTML = `<img src="${esc(logo)}" alt="">`; } catch (e) { toast((e as Error).message, true); }
  });
  d.querySelector('[data-del]')!.addEventListener('click', async () => {
    if (!confirm(`Delete ${s.name}? This can’t be undone.`)) return;
    await api('delete', { ref: `sponsor:${s.id}` }); reload();
  });
  d.querySelector('[data-hide],[data-show]')!.addEventListener('click', async (e) => {
    await api((e.currentTarget as HTMLElement).hasAttribute('data-hide') ? 'hide' : 'show', { ref: `sponsor:${s.id}` }); reload();
  });
}

/* ?edit=details (from a card's Edit link) opens the event's "Edit date, time & place" box right away. */
if (new URLSearchParams(location.search).get('edit') === 'details') {
  history.replaceState(null, '', location.pathname + location.hash);
  queueMicrotask(() => document.querySelector<HTMLElement>('[data-act="event-details"]')?.click());
}

/* ---------- buttons ---------- */
const MOVE: Record<string, true> = { 'page-move': true, 'sponsor-move': true, 'tier-move': true, 'section-move': true, 'media-move': true };
document.addEventListener('click', async (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>('[data-act]');
  if (!b || b.closest('[data-section]') && b.dataset.act?.startsWith('section-photo')) return;
  const act = b.dataset.act!;
  const ref = b.dataset.ref ?? '';
  e.preventDefault(); e.stopPropagation();
  try {
    if (act === 'add') {
      const r = await api<{ url?: string; id?: number }>('add', { what: b.dataset.what, kind: b.dataset.kind, tier: b.dataset.tier });
      if (b.dataset.what === 'sponsor' && r.id) {
        const tiers = JSON.parse(document.querySelector<HTMLElement>('[data-tiers]')?.dataset.tiers || '[]');
        sponsorEdit({ id: r.id, name: 'New sponsor', url: null, logo: null, tier_id: Number(b.dataset.tier), published: 0 }, tiers.length ? tiers : [{ id: Number(b.dataset.tier), name: 'This tier' }]);
        return;
      }
      if (r.url) location.href = r.url; else reload();
      return;
    }
    if (act === 'hide' || act === 'show') { await api(act, { ref }); reload(); return; }
    if (act === 'dismiss') { await api('dismiss', { ref }); reload(); return; }
    if (act === 'approve-all') { if (!confirm(b.dataset.confirmText || 'Approve all?')) return; await api('approve-all'); reload(); return; }
    if (act === 'calendar-sync') {
      toast('Checking ParentSquare…');
      const r = await api<{ added: number; linked: number; updated: number; removed: number }>('calendar-sync');
      toast(syncSummary(r)); setTimeout(reload, 1200); return;
    }
    if (act === 'delete') {
      const label = b.dataset.confirmText || 'Delete this? This can’t be undone.';
      if (!confirm(label)) return;
      await api('delete', { ref }); if (b.dataset.after) location.href = b.dataset.after; else reload();
      return;
    }
    if (act === 'duplicate') { const r = await api<{ url: string }>('duplicate', { ref }); location.href = r.url; return; }
    if (MOVE[act]) { await api('move', { ref, dir: Number(b.dataset.dir) }); reload(); return; }
    if (act === 'add-section') { await api('add-section', { ref, type: b.dataset.type, heading: b.dataset.heading }); reload(); return; }
    if (act === 'event-details') { eventDetails(JSON.parse(b.dataset.json!)); return; }
    // The featured event on the home page (Bobbie, Dec 17, 2026): one at a time, live at once.
    if (act === 'feature-pick') { featurePick(Number(b.dataset.current) || null); return; }
    if (act === 'feature-remove') {
      if (!confirm(`Take ${b.dataset.title} off the home page? It stays on the Events page, and the next upcoming event shows there instead.`)) return;
      await api('feature', { event: null }); reload(); return;
    }
    if (act === 'feature') {
      if (b.dataset.on === '1') { if (!confirm('Take this event off the home page? It stays on the Events page, and the next upcoming event shows there instead.')) return; await api('feature', { event: null }); }
      else { if (b.dataset.other && !confirm(`${b.dataset.other} is on the home page now. Show this event there instead?`)) return; await api('feature', { event: Number(b.dataset.event) }); }
      reload(); return;
    }
    if (act === 'sponsor-edit') { sponsorEdit(JSON.parse(b.dataset.json!), JSON.parse(b.dataset.tiers || '[]')); return; }
    if (act === 'media-add') {
      const files = await pickFiles(true); if (!files.length) return;
      toast(`Uploading ${files.length} photo${files.length > 1 ? 's' : ''}…`);
      const urls = await Promise.all(files.map(upload));
      await api('media-add', { ref, urls }); reload(); return;
    }
    if (act === 'media-delete') {
      if (!confirm('Remove this photo?')) return;
      await api('media-delete', { ref, event: b.dataset.event }); reload(); return;
    }
  } catch (x) { toast((x as Error).message, true); }
});

/* ---------- bar ---------- */
const previewBtn = document.querySelector<HTMLButtonElement>('[data-preview]')!;
const setPreview = (on: boolean) => {
  document.body.classList.toggle('preview', on);
  previewBtn.setAttribute('aria-pressed', String(on));
  previewBtn.textContent = on ? 'Back to editing' : 'Preview';
  $$('[data-e], [data-sf]').forEach((el) => {
    if (on) { el.dataset.ce ??= el.contentEditable; el.contentEditable = 'false'; }
    else if (el.dataset.ce) el.contentEditable = el.dataset.ce;
  });
  try { sessionStorage.setItem('wb-preview', on ? '1' : ''); } catch { /* storage off */ }
};
previewBtn.addEventListener('click', () => setPreview(!document.body.classList.contains('preview')));
try { if (sessionStorage.getItem('wb-preview')) setPreview(true); } catch { /* storage off */ }

document.querySelector('[data-publish]')!.addEventListener('click', async (e) => {
  const btn = e.currentTarget as HTMLButtonElement;
  if (pending) { toast('Still saving… try again in a moment.'); return; }
  (document.activeElement as HTMLElement | null)?.blur();
  await new Promise((r) => setTimeout(r, 300));
  btn.disabled = true; btn.textContent = 'Publishing…';
  try {
    const r = await api<{ published: number }>('publish');
    toast(r.published ? 'Published! Your changes are live.' : 'Nothing new to publish.');
    setTimeout(reload, 700);
  } catch (x) { toast((x as Error).message, true); btn.disabled = false; btn.textContent = 'Publish'; }
});
document.querySelector('[data-manage]')!.addEventListener('click', () => openManage(document.querySelector<HTMLElement>('.ebar')!.dataset.role === 'admin', setCount));
