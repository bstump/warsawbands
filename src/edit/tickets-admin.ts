/* The event page's Tickets section for editors: settings, tabs, Make ticket blocks, block Sales, ⋯ menu, Resend. */
import { api, esc, reloadInPlace } from './api';

const VIEW = 'wb_tix_view'; // the open tab and search, kept across a reload
// Manage → Students can make blocks too; it sends wb:tix-changed so this section shows them (refreshed in place).
let refreshNow: (() => void) | null = null;
document.addEventListener('wb:tix-changed', () => refreshNow?.());
const root = document.querySelector<HTMLElement>('[data-tix]');
if (root) {
  init(root);
  if (location.hash === '#tickets') root.scrollIntoView(); // e.g. back from the door scanner
  try {
    const v = JSON.parse(sessionStorage.getItem(VIEW) || 'null'); sessionStorage.removeItem(VIEW);
    if (v?.path === location.pathname) showView(root, v.tab, v.q);
  } catch { /* private mode */ }
}

type St = { id: number; name: string; code: string };
type Ty = { id: number; name: string; note?: string; price: number; online: number };
const money = (c: number) => `$${(c / 100).toFixed(c % 100 ? 2 : 0)}`;
const no4 = (n: number) => String(n).padStart(4, '0');
const spaced = (c: string) => `${c.slice(0, 3)} ${c.slice(3)}`;
const toast = (msg: string, bad = false) => {
  const t = document.querySelector<HTMLElement>('.etoast');
  if (!t) { if (bad) alert(msg); return; }
  t.textContent = msg; t.hidden = false; t.classList.toggle('bad', bad);
  clearTimeout((t as any)._h); (t as any)._h = setTimeout(() => (t.hidden = true), 3200);
};

async function refresh(old: HTMLElement) {
  const res = await fetch(location.pathname + location.search, { credentials: 'same-origin', headers: { accept: 'text/html' } });
  if (!res.ok) throw new Error(String(res.status));
  const doc = new DOMParser().parseFromString(await res.text(), 'text/html');
  const fresh = doc.querySelector<HTMLElement>('[data-tix]'), buyNew = doc.getElementById('buy'), buyOld = document.getElementById('buy');
  const tab = old.querySelector('[data-tab][aria-selected=true]')?.getAttribute('data-tab');
  const q = old.querySelector<HTMLInputElement>('[data-search]')?.value ?? '';
  if (!fresh || !buyNew !== !buyOld) {
    try { sessionStorage.setItem(VIEW, JSON.stringify({ path: location.pathname, tab, q })); } catch { /* private mode */ }
    return reloadInPlace();
  }
  const y = window.scrollY;
  const live = document.importNode(fresh, true);
  old.replaceWith(live);
  if (buyOld && buyNew) { buyOld.innerHTML = buyNew.innerHTML; document.dispatchEvent(new Event('wb:buy-refresh')); }
  init(live);
  showView(live, tab, q);
  window.scrollTo({ top: y, behavior: 'instant' });
}
/** The open tab and search, put back after a refresh (or after a reload: kept in sessionStorage as VIEW). */
function showView(root: HTMLElement, tab?: string | null, q?: string) {
  if (tab) root.querySelector<HTMLElement>(`[data-tab="${tab}"]`)?.click();
  const search = root.querySelector<HTMLInputElement>('[data-search]');
  if (search && q) { search.value = q; search.dispatchEvent(new Event('input')); }
}

function init(root: HTMLElement) {
  const eventId = Number(root.dataset.tix);
  const students: St[] = JSON.parse(root.dataset.students || '[]');
  let types: Ty[] = JSON.parse(root.dataset.types || '[]');
  // After a change the Tickets section is fetched again and swapped in place (no page reload, no jump), keeping the
  // open tab and the search. The visitors' Buy box is refreshed with it. Only when the page's layout changes (the Buy box
  // appears or goes) is the whole page reloaded, back at the same spot.
  const reload = () => refresh(root).catch(() => reloadInPlace());
  refreshNow = reload;
  const save = async (patch: Record<string, unknown>, again = false) => {
    try { await api('tix-settings', { event: eventId, ...patch }); toast('Saved'); if (again) reload(); return true; }
    catch (e) { toast((e as Error).message, true); return false; }
  };

  /* settings */
  root.querySelectorAll<HTMLButtonElement>('.tx-toggle[data-set]').forEach((b) => b.addEventListener('click', async () => {
    const on = b.getAttribute('aria-checked') !== 'true';
    b.setAttribute('aria-checked', String(on));
    if (!(await save({ [b.dataset.set!]: on }, ['tix_on', 'tix_online', 'tix_banner'].includes(b.dataset.set!)))) b.setAttribute('aria-checked', String(!on));
  }));
  root.querySelectorAll<HTMLInputElement>('input[data-set]').forEach((el) => el.addEventListener('change', async () => {
    const k = el.dataset.set!;
    let v: unknown = el.value.trim();
    if (k === 'tix_limit') v = String(v).replace(/\D/g, '') || null;
    const err = el.parentElement?.querySelector<HTMLElement>('[data-err]');
    const done = await save({ [k]: v }, ['tix_limit', 'gb_url', 'tix_close'].includes(k));
    el.toggleAttribute('aria-invalid', !done);
    if (err) { err.hidden = done; err.textContent = done ? '' : 'Not saved. Check the link and try again.'; }
  }));

  /* ticket types: every change saves the whole list (in order) */
  const list = root.querySelector<HTMLElement>('[data-types-list]');
  const addBtn = root.querySelector<HTMLButtonElement>('[data-add-type]');
  if (list) {
    const rowsOf = () => [...list.querySelectorAll<HTMLElement>('.tx-type-row:not(.head)')];
    const cents = (s: string) => { const n = Number(s.replace(/[$,\s]/g, '')); return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : NaN; };
    const sync = () => {
      const rows = rowsOf();
      // The last type can't go, nor one with sales (its sold tickets and orders need it).
      rows.forEach((r) => { const x = r.querySelector<HTMLButtonElement>('[data-remove]')!; x.disabled = rows.length < 2 || x.hasAttribute('data-has-sales'); });
      if (addBtn) addBtn.hidden = rows.length >= Number(addBtn.dataset.max || 6);
    };
    let saving: Promise<unknown> = Promise.resolve();
    const saveTypes = (reloadAfter = false) => (saving = saving.then(async () => {
      const rows = rowsOf();
      let bad = false;
      const out = rows.map((r) => {
        const f = (k: string) => r.querySelector<HTMLInputElement>(`[data-f=${k}]`)!;
        const price = cents(f('price').value);
        f('price').toggleAttribute('aria-invalid', Number.isNaN(price));
        f('name').toggleAttribute('aria-invalid', !f('name').value.trim());
        if (Number.isNaN(price) || !f('name').value.trim()) bad = true;
        else f('price').value = `$${(price / 100).toFixed(2)}`;
        return { id: Number(r.dataset.type) || null, name: f('name').value, note: f('note').value, price, online: r.querySelector('[data-online="1"]')?.getAttribute('aria-checked') === 'true' };
      });
      if (bad) { toast('Give each ticket type a name and a price like 12.00.', true); return; }
      try {
        const r = await api<{ types: (Ty & { note: string })[] }>('tix-types', { event: eventId, types: out });
        r.types.forEach((t, i) => { if (rows[i]) rows[i].dataset.type = String(t.id); });
        const wasOnline = types.some(onlineType);
        types = r.types; toast('Saved'); drawSum();
        // Whether anything is sold online changes the status line and the visitors' box: reload to show it.
        if (reloadAfter || wasOnline !== types.some(onlineType)) reload();
      } catch (e) { toast((e as Error).message, true); }
    }));
    // "Where it's sold": Online + paper or Paper only. A free type is always paper only (GiveButter needs an amount).
    const onlineType = (t: Ty) => t.price > 0 && !!t.online;
    const sumEl = root.querySelector<HTMLElement>('[data-online-sum]');
    const drawSum = () => {
      if (!sumEl) return;
      const on = types.filter(onlineType), paper = types.filter((t) => !onlineType(t));
      const globe = sumEl.dataset.globe ?? '';
      sumEl.innerHTML = `<strong>Sold online</strong>${on.length ? on.map((t) => `<span class="on">${globe}${esc(t.name)} ${money(t.price)}</span>`).join('') : '<span class="none">None: every type is paper only</span>'}${paper.length ? `<span class="paper">Paper only: ${paper.map((t) => esc(t.name)).join(', ')}</span>` : ''}`;
    };
    const where = (r: HTMLElement) => {
      const w = r.querySelector<HTMLElement>('[data-where]')!, hint = r.querySelector<HTMLElement>('[data-where-hint]')!;
      const free = cents(r.querySelector<HTMLInputElement>('[data-f=price]')!.value) === 0;
      const on = w.dataset.want !== '0' && !free;
      w.toggleAttribute('data-locked', free);
      w.querySelectorAll<HTMLButtonElement>('button').forEach((b) => { b.setAttribute('aria-checked', String((b.dataset.online === '1') === on)); b.disabled = free; });
      hint.textContent = free ? 'Free tickets are always paper only (GiveButter needs an amount).' : on ? '' : 'Students sell these on paper tickets. The online tickets box says so.';
    };
    const wire = (r: HTMLElement) => {
      const w = r.querySelector<HTMLElement>('[data-where]')!;
      // What the editor chose, kept while the price is $0 so it comes back when a price is added.
      w.dataset.want = String(types.find((t) => String(t.id) === r.dataset.type)?.online ?? 1);
      where(r);
      w.querySelectorAll<HTMLButtonElement>('button').forEach((b) => b.addEventListener('click', () => {
        if (b.disabled || b.getAttribute('aria-checked') === 'true') return;
        w.dataset.want = b.dataset.online!; where(r); saveTypes();
      }));
      r.querySelectorAll<HTMLInputElement>('input').forEach((i) => i.addEventListener('change', () => { where(r); saveTypes(); }));
      r.querySelector('[data-remove]')!.addEventListener('click', () => {
        const name = r.querySelector<HTMLInputElement>('[data-f=name]')!.value.trim() || 'this type';
        if (!confirm(`Remove ${name}?`)) return;
        r.remove(); sync(); saveTypes(true);
      });
      const grip = r.querySelector<HTMLButtonElement>('[data-grip]')!;
      // Drag with a mouse or finger; arrow keys move it too.
      grip.addEventListener('pointerdown', (e) => {
        e.preventDefault(); r.classList.add('dragging');
        const order = rowsOf().map((x) => x.dataset.type).join();
        // Listen on the window: moving the row in the page would drop a pointer capture on the grip.
        const move = (ev: PointerEvent) => {
          const rows = rowsOf(), i = rows.indexOf(r);
          const prev = rows[i - 1], next = rows[i + 1];
          if (prev && ev.clientY < prev.getBoundingClientRect().top + prev.offsetHeight / 2) prev.before(r);
          else if (next && ev.clientY > next.getBoundingClientRect().top + next.offsetHeight / 2) next.after(r);
        };
        const up = () => {
          removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', up);
          r.classList.remove('dragging');
          if (rowsOf().map((x) => x.dataset.type).join() !== order) saveTypes();
        };
        addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', up);
      });
      grip.addEventListener('keydown', (e) => {
        const rows = rowsOf(), i = rows.indexOf(r);
        if (e.key === 'ArrowUp' && i > 0) rows[i - 1].before(r);
        else if (e.key === 'ArrowDown' && i < rows.length - 1) rows[i + 1].after(r);
        else return;
        e.preventDefault(); grip.focus(); saveTypes();
      });
    };
    rowsOf().forEach(wire); sync();
    addBtn?.addEventListener('click', () => {
      const r = rowsOf()[0].cloneNode(true) as HTMLElement;
      delete r.dataset.type;
      r.querySelectorAll<HTMLInputElement>('input').forEach((i) => { i.value = ''; i.removeAttribute('aria-invalid'); });
      const nw = r.querySelector<HTMLElement>('[data-where]')!; nw.removeAttribute('data-locked'); nw.querySelectorAll('button').forEach((b) => { b.setAttribute('aria-checked', String(b.dataset.online === '1')); b.disabled = false; });
      r.querySelector('[data-where-hint]')!.textContent = '';
      r.querySelector<HTMLInputElement>('[data-f=price]')!.placeholder = '$0.00';
      r.querySelector('.sold')!.textContent = '0';
      const x = r.querySelector('[data-remove]')!; x.setAttribute('aria-label', 'Remove this type'); x.removeAttribute('data-has-sales'); x.removeAttribute('title');
      list.append(r); wire(r); sync();
      r.querySelector<HTMLInputElement>('[data-f=name]')!.focus();
    });
  }

  /* tabs + search */
  const tabs = [...root.querySelectorAll<HTMLButtonElement>('[data-tab]')];
  tabs.forEach((t) => t.addEventListener('click', () => {
    tabs.forEach((x) => x.setAttribute('aria-selected', String(x === t)));
    root.querySelectorAll<HTMLElement>('[data-panel]').forEach((p) => (p.hidden = p.dataset.panel !== t.dataset.tab));
  }));
  root.querySelector<HTMLInputElement>('[data-search]')?.addEventListener('input', (e) => {
    const q = (e.target as HTMLInputElement).value.trim().toLowerCase().replace(/^#/, '');
    root.querySelectorAll<HTMLElement>('tr[data-q], tbody[data-q]').forEach((tr) => (tr.hidden = !!q && !tr.dataset.q!.includes(q)));
    if (q) { const all = tabs.find((t) => t.dataset.tab === 'all'); const cur = tabs.find((t) => t.getAttribute('aria-selected') === 'true'); if (cur?.dataset.tab === 'blocks' && !root.querySelector('[data-panel=blocks] tbody[data-q]:not([hidden])')) all?.click(); }
  });

  /* resend */
  root.querySelectorAll<HTMLButtonElement>('[data-resend]').forEach((b) => b.addEventListener('click', async () => {
    b.disabled = true;
    try { await api('tix-resend', { order: Number(b.dataset.resend) }); toast('Tickets emailed again'); } catch (e) { toast((e as Error).message, true); }
    b.disabled = false;
  }));

  /* delete a waiting order (Bobbie, Dec 17, 2026) */
  root.querySelectorAll<HTMLButtonElement>('[data-order-delete]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm(`Delete ${b.dataset.name}’s order? It hasn’t been paid. If they pay it later anyway, no tickets are issued automatically: check GiveButter and add them by hand.`)) return;
    b.disabled = true;
    try { await api('tix-order-delete', { order: Number(b.dataset.orderDelete) }); toast('Order deleted'); reload(); } catch (e) { toast((e as Error).message, true); b.disabled = false; }
  }));

  /* mark a waiting order paid: GiveButter took the payment but the site never heard (Bobbie, Dec 17, 2026) */
  root.querySelectorAll<HTMLButtonElement>('[data-order-paid]').forEach((b) => b.addEventListener('click', () => {
    const amount = Number(b.dataset.amount);
    const d = dialog(`
      <div class="tx-dlg-head"><span class="tx-display">Mark paid</span><button type="button" class="tx-x" data-close aria-label="Close">×</button></div>
      <p class="tx-sub">${esc(b.dataset.name)} · ${esc(b.dataset.ordered)} · ${money(amount)}</p>
      <p class="tx-help" style="margin-top:14px">For a payment GiveButter took that didn’t show up here. The tickets are issued and emailed to the buyer, the same as when GiveButter tells the site.</p>
      <div style="display:flex;gap:14px;margin-top:16px;flex-wrap:wrap">
        <label class="tx-field" style="flex:1 1 220px">GiveButter transaction ID<input name="gb" autocomplete="off" spellcheck="false"></label>
        <label class="tx-field" style="width:150px">Amount paid ($)<input name="amt" inputmode="decimal" value="${(amount / 100).toFixed(2)}"></label>
      </div>
      <div style="font-size:12px;color:#5a4b3c;margin-top:6px">Find the payment in GiveButter’s transactions and copy its ID. If they paid less, they get the tickets it covers and can pay the rest.</div>
      <div class="tx-dlg-acts"><button type="button" class="tx-btn ghost" data-close>Cancel</button><button type="button" class="tx-btn orange" data-go>Mark paid and issue tickets</button></div>`);
    const go = d.querySelector<HTMLButtonElement>('[data-go]')!;
    d.querySelector<HTMLInputElement>('[name=gb]')!.focus();
    go.addEventListener('click', async () => {
      const gb_id = d.querySelector<HTMLInputElement>('[name=gb]')!.value.trim();
      const amt = Number(d.querySelector<HTMLInputElement>('[name=amt]')!.value.replace(/[$,\s]/g, ''));
      if (!gb_id) { toast('Type the GiveButter transaction ID.', true); return; }
      if (!(amt > 0)) { toast('Type the amount they paid.', true); return; }
      go.disabled = true;
      try {
        const r = await api<{ issued: number; short: number; emailed: boolean }>('tix-order-paid', { event: Number(root.dataset.tix), order: Number(b.dataset.orderPaid), gb_id, amount: amt });
        toast(`Paid: ${r.issued} ${r.issued === 1 ? 'ticket' : 'tickets'} issued${r.short ? `, ${r.short} still owed` : ''}${r.emailed ? ' and emailed' : ' (the email couldn’t be sent: use Resend)'}`);
        d.close(); reload();
      } catch (e) { toast((e as Error).message, true); go.disabled = false; }
    });
  }));

  /* credit an online order to a student after the sale (Bobbie, Dec 17, 2026) */
  root.querySelectorAll<HTMLButtonElement>('[data-credit]').forEach((b) => b.addEventListener('click', () => {
    const now = Number(b.dataset.seller) || null;
    const cur = students.find((s) => s.id === now);
    const d = dialog(`
      <div class="tx-dlg-head"><span class="tx-display">${now ? 'Change credit' : 'Credit a student'}</span><button type="button" class="tx-x" data-close aria-label="Close">×</button></div>
      <p class="tx-sub">${esc(b.dataset.name)}’s online order${cur ? ` · now credited to ${esc(cur.name)}` : ''}. The order and its tickets count for the student you pick.</p>
      <div style="margin-top:22px;font-size:13px;font-weight:800" id="tx-cr-l">Student</div>
      <div class="tx-chips" data-students><input aria-labelledby="tx-cr-l" autocomplete="off"></div>
      <div class="tx-dlg-acts">${now ? '<button type="button" class="tx-btn ghost" data-clear style="margin-right:auto">Remove credit</button>' : ''}<button type="button" class="tx-btn ghost" data-close>Cancel</button><button type="button" class="tx-btn orange" data-go disabled>Credit</button></div>`);
    const go = d.querySelector<HTMLButtonElement>('[data-go]')!;
    let chosen: St[] = [];
    chosen = picker(d.querySelector<HTMLElement>('[data-students]')!, false, () => (go.disabled = !chosen.length || chosen[0].id === now));
    const send = async (student: number | null) => {
      // Moving or removing a credit takes the sale away from a student: confirm first (Bobbie, Dec 17, 2026).
      if (cur && student === null && !confirm(`Remove the credit? ${b.dataset.name}’s order won’t count for ${cur.name} any more.`)) return;
      if (cur && student !== null && !confirm(`Move ${b.dataset.name}’s order from ${cur.name} to ${chosen[0].name}?`)) return;
      try { await api('tix-order-credit', { event: Number(root.dataset.tix), order: Number(b.dataset.credit), student }); d.close(); toast(student ? 'Credited' : 'Credit removed'); reload(); } catch (e) { toast((e as Error).message, true); }
    };
    go.addEventListener('click', () => send(chosen[0].id));
    d.querySelector('[data-clear]')?.addEventListener('click', () => send(null));
  }));

  /* ⋯ menu */
  let menu: HTMLElement | null = null;
  const closeMenu = () => { menu?.remove(); menu = null; };
  document.addEventListener('click', (e) => { if (menu && !menu.contains(e.target as Node)) closeMenu(); });
  root.querySelectorAll<HTMLButtonElement>('[data-menu]').forEach((b) => b.addEventListener('click', (ev) => {
    ev.stopPropagation(); closeMenu();
    const id = Number(b.dataset.menu), letter = b.dataset.letter;
    menu = document.createElement('div'); menu.className = 'tx-menu'; menu.setAttribute('role', 'menu');
    // One Actions menu per block (Bobbie, Dec 17, 2026): Print tickets and Sales, then the rest.
    // Every ticket sold or void: nothing to print, reassign or take back (Bobbie, Dec 17, 2026).
    const done = Number(b.dataset.open) === 0 ? ' disabled title="Every ticket in this block is sold or void"' : '';
    const printOff = b.dataset.printOff ? ` disabled title="${esc(b.dataset.printOff)}"` : '';
    const sold = Number(b.dataset.open) === 0 && !b.dataset.printOff?.includes('void') ? '<p class="tx-menu-note">Every ticket is sold</p>' : '';
    menu.innerHTML = `${sold}<button type="button" role="menuitem" data-m="print"${printOff}>Print tickets</button><button type="button" role="menuitem" data-m="sales">Sales</button><hr>`
      + `<button type="button" role="menuitem" data-m="reassign"${done}>Reassign to another student</button><button type="button" role="menuitem" data-m="takeback"${done}>Take back unsold tickets</button><hr>`
      + `<button type="button" role="menuitem" class="danger" data-m="void">Void block ${esc(letter)}</button>`;
    const r = b.getBoundingClientRect();
    menu.style.top = `${r.bottom + window.scrollY + 6}px`; menu.style.left = `${Math.max(8, r.right + window.scrollX - 240)}px`;
    document.body.append(menu);
    menu.addEventListener('click', async (e) => {
      const it = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-m]'); if (!it || it.disabled) return;
      const m = it.dataset.m; closeMenu();
      try {
        if (m === 'print') { window.open(b.dataset.print, '_blank'); return; }
        if (m === 'sales') return openSales(id);
        if (m === 'reassign') return reassign(id, letter!);
        if (m === 'takeback') {
          if (!confirm(`Take back block ${letter}’s unsold tickets? They won’t work at the door any more.`)) return;
          const r = await api<{ n: number }>('tix-block-takeback', { block: id }); toast(`${r.n} unsold tickets taken back`); reload();
        }
        if (m === 'void') {
          if (!confirm(`Void every ticket in block ${letter}? None of them will work at the door. This can’t be undone.`)) return;
          await api('tix-block-void', { block: id }); reload();
        }
      } catch (x) { toast((x as Error).message, true); }
    });
    menu.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
  }));

  /* dialogs */
  function dialog(html: string, wide = false) {
    const d = document.createElement('dialog');
    d.className = `tx tx-dlg${wide ? ' wide' : ''}`;
    d.innerHTML = html;
    document.body.append(d);
    d.addEventListener('close', () => d.remove());
    d.querySelectorAll('[data-close]').forEach((x) => x.addEventListener('click', () => d.close()));
    d.showModal();
    return d;
  }
  function picker(container: HTMLElement, multi: boolean, onChange: () => void) {
    const chosen: St[] = [];
    const input = container.querySelector<HTMLInputElement>('input')!;
    const sug = document.createElement('div'); sug.className = 'tx-suggest'; sug.hidden = true; container.append(sug);
    const draw = () => {
      container.querySelectorAll('.tx-chip').forEach((c) => c.remove());
      chosen.forEach((s, i) => {
        const c = document.createElement('span'); c.className = 'tx-chip';
        c.innerHTML = `${esc(s.name)} <small>${spaced(s.code)}</small><button type="button" aria-label="Remove ${esc(s.name)}">×</button>`;
        c.querySelector('button')!.addEventListener('click', () => { chosen.splice(i, 1); draw(); onChange(); });
        input.before(c);
      });
      input.placeholder = chosen.length && !multi ? '' : 'Type a name or seller code…';
      input.style.display = !multi && chosen.length ? 'none' : '';
      onChange();
    };
    const show = () => {
      const q = input.value.trim().toLowerCase().replace(/\s/g, '');
      const list = students.filter((s) => !chosen.includes(s) && (!q || s.name.toLowerCase().replace(/\s/g, '').includes(q) || s.code.includes(q))).slice(0, 8);
      sug.innerHTML = list.length ? list.map((s) => `<button type="button" data-id="${s.id}"><span>${esc(s.name)}</span><small>${spaced(s.code)}</small></button>`).join('')
        : `<p style="margin:8px 12px;font-size:14px">${students.length ? 'No match.' : 'No students yet. Add them under Manage → Students.'}</p>`;
      sug.hidden = false;
    };
    input.addEventListener('focus', show); input.addEventListener('input', show);
    input.addEventListener('blur', () => setTimeout(() => (sug.hidden = true), 150));
    sug.addEventListener('mousedown', (e) => e.preventDefault());
    sug.addEventListener('click', (e) => {
      const id = Number((e.target as HTMLElement).closest<HTMLElement>('[data-id]')?.dataset.id); if (!id) return;
      chosen.push(students.find((s) => s.id === id)!); input.value = ''; draw(); sug.hidden = true; if (multi) input.focus();
    });
    draw();
    return chosen;
  }

  root.querySelector('[data-make]')?.addEventListener('click', () => {
    const next = Number(root.dataset.next || 1);
    const d = dialog(`
      <div class="tx-dlg-head"><span class="tx-display">Make ticket blocks</span><button type="button" class="tx-x" data-close aria-label="Close">×</button></div>
      <p class="tx-sub">${esc(root.dataset.title)} · ${esc(new Date(root.dataset.date + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }))}${types.length === 1 ? ` · ${money(types[0].price)} a ticket` : ''}</p>
      <div style="margin-top:22px;font-size:13px;font-weight:800" id="tx-st-l">Students</div>
      <div class="tx-chips" data-students><input aria-labelledby="tx-st-l" autocomplete="off"></div>
      <div style="font-size:12px;color:#5a4b3c;margin-top:6px">Each student gets their own block. A student can have more than one block per event.</div>
      ${types.length > 1 ? `<div class="tx-mix" data-mix>
        <div class="tx-mix-head"><strong>Tickets per student, by type</strong><span>Each ticket is printed as its type</span></div>
        ${types.map((t, i) => `<div class="tx-mix-row" data-mix-type="${t.id}"><span><strong>${esc(t.name)}</strong> <span class="p">${t.price ? money(t.price) : 'Free'}${t.note ? ` · ${esc(t.note)}` : ''}</span>${t.price > 0 && t.online ? '' : ' <span class="po">Paper only</span>'}</span>
          <span class="tx-step" role="group" aria-label="${esc(t.name)} tickets per student"><button type="button" data-d="-1" aria-label="One fewer ${esc(t.name)}">−</button><input inputmode="numeric" value="${i === 0 ? 5 : 0}" aria-label="${esc(t.name)} tickets per student"><button type="button" data-d="1" aria-label="One more ${esc(t.name)}">+</button></span></div>`).join('')}
        <div class="tx-mix-total"><strong>Each block</strong><span class="tx-display" style="font-size:26px" data-mix-total>5 tickets</span></div>
      </div>` : ''}
      <div style="display:flex;gap:14px;margin-top:20px;flex-wrap:wrap">
        ${types.length > 1 ? '' : '<label class="tx-field" style="width:200px">Tickets per student<input name="per" inputmode="numeric" value="5"></label>'}
      </div>
      <div class="tx-preview" data-preview></div>
      <label class="tx-check"><input type="checkbox" name="print" checked>Open the print sheet when done</label>
      <div class="tx-dlg-acts"><button type="button" class="tx-btn ghost" data-close>Cancel</button><button type="button" class="tx-btn orange" data-go>Make blocks</button></div>`);
    let chosen: St[] = [];
    const per = d.querySelector<HTMLInputElement>('[name=per]');
    // Several types: a count per type (the same mix for every student picked; make another round for a different mix).
    const mixRows = [...d.querySelectorAll<HTMLElement>('[data-mix-type]')];
    const num = (v: string) => Math.min(500, Number(v.replace(/\D/g, '')) || 0);
    const mixNow = () => mixRows.length
      ? mixRows.map((r) => ({ t: types.find((t) => t.id === Number(r.dataset.mixType))!, n: num(r.querySelector('input')!.value) })).filter((m) => m.t)
      : types[0] ? [{ t: types[0], n: num(per?.value ?? '') }] : [];
    mixRows.forEach((r) => {
      const inp = r.querySelector('input')!;
      r.querySelectorAll<HTMLButtonElement>('[data-d]').forEach((b) => b.addEventListener('click', () => { inp.value = String(Math.max(0, num(inp.value) + Number(b.dataset.d))); update(); }));
      inp.addEventListener('input', () => update());
    });
    const prev = d.querySelector<HTMLElement>('[data-preview]')!, go = d.querySelector<HTMLButtonElement>('[data-go]')!;
    const blocksN = root.querySelectorAll('[data-panel=blocks] tbody tr').length;
    const letter = (i: number) => { let s = ''; i++; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };
    const update = () => {
      const mix = mixNow(), n = mix.reduce((k, m) => k + m.n, 0), s0 = next;
      const tot = d.querySelector('[data-mix-total]'); if (tot) tot.textContent = `${n} ${n === 1 ? 'ticket' : 'tickets'}`;
      const used = mix.filter((m) => m.n > 0);
      // "(Adult #0161–0175 · Child #0176–0185)" for each block, when it has more than one type.
      const ranges = (first: number) => { let at = first; return used.length > 1 ? ` <span style="color:#5a4b3c">(${used.map((m) => { const a = at; at += m.n; return `${esc(m.t.name)} #${no4(a)}–${no4(at - 1)}`; }).join(' · ')})</span>` : ''; };
      const count = chosen.length;
      go.textContent = count ? `Make ${count} ${count === 1 ? 'block' : 'blocks'}` : 'Make blocks';
      go.disabled = !count || !n;
      if (!count || !n) { prev.innerHTML = '<strong style="font-size:16px">Pick students to see the blocks</strong>'; return; }
      const prior = (id: number) => root.querySelectorAll(`[data-panel=blocks] tr[data-block-row][data-student="${id}"]`).length;
      const ord = (k: number) => `${k}${k % 10 === 1 && k !== 11 ? 'st' : k % 10 === 2 && k !== 12 ? 'nd' : k % 10 === 3 && k !== 13 ? 'rd' : 'th'}`;
      const items = chosen.map((s, i) => { const p = prior(s.id); return `<li>Block ${letter(blocksN + i)} · ${esc(s.name)} · #${no4(s0 + i * n)}–${no4(s0 + (i + 1) * n - 1)}${p ? ` (${ord(p + 1)} block)` : ''}${ranges(s0 + i * n)}</li>`; }).join('');
      const limit = (root.querySelector<HTMLInputElement>('[data-set=tix_limit]')?.value || '').replace(/\D/g, '');
      const issued = Number(tabs.find((t) => t.dataset.tab === 'all')?.textContent?.replace(/\D/g, '') || 0);
      const left = limit ? Number(limit) - issued - count * n : null;
      const split = used.length > 1 ? ` <span style="font-weight:600;color:#5a4b3c">(${used.map((m) => `${count * m.n} ${esc(m.t.name)}`).join(' · ')})</span>` : '';
      prev.innerHTML = `<strong style="font-size:16px">Makes ${count} ${count === 1 ? 'block' : 'blocks'} · ${count * n} tickets${split}</strong><ul>${items}</ul>`
        + (left === null ? '' : `<div style="font-size:13px;color:${left < 0 ? '#9b1c1c' : '#5a4b3c'};margin-top:8px;${left < 0 ? 'font-weight:700' : ''}">${left < 0 ? `That’s ${-left} more than the ${limit} tickets set for this event.` : `Leaves ${left} of the ${limit} tickets${types.length > 1 ? ' (all types)' : ''} for online sales and more blocks.`}</div>`);
    };
    chosen = picker(d.querySelector<HTMLElement>('[data-students]')!, true, () => update());
    per?.addEventListener('input', update);
    update();
    go.addEventListener('click', async () => {
      go.disabled = true;
      try {
        const r = await api<{ blocks: number[] }>('tix-blocks', { event: eventId, students: chosen.map((s) => s.id), types: mixNow().map((m) => ({ id: m.t.id, n: m.n })) });
        if (d.querySelector<HTMLInputElement>('[name=print]')!.checked) window.open(`/events/${root.dataset.slug}/tickets/print?block=${r.blocks.join(',')}`, '_blank');
        d.close(); reload();
      } catch (e) { toast((e as Error).message, true); go.disabled = false; }
    });
  });

  function reassign(blockId: number, letter: string) {
    const d = dialog(`
      <div class="tx-dlg-head"><span class="tx-display">Reassign block ${esc(letter)}</span><button type="button" class="tx-x" data-close aria-label="Close">×</button></div>
      <p class="tx-sub">The tickets and any sales recorded so far move to the new student.</p>
      <div style="margin-top:22px;font-size:13px;font-weight:800" id="tx-ra-l">Student</div>
      <div class="tx-chips" data-students><input aria-labelledby="tx-ra-l" autocomplete="off"></div>
      <div class="tx-dlg-acts"><button type="button" class="tx-btn ghost" data-close>Cancel</button><button type="button" class="tx-btn orange" data-go disabled>Reassign</button></div>`);
    const go = d.querySelector<HTMLButtonElement>('[data-go]')!;
    let chosen: St[] = [];
    chosen = picker(d.querySelector<HTMLElement>('[data-students]')!, false, () => (go.disabled = !chosen.length));
    go.addEventListener('click', async () => {
      // Confirm first: nothing destructive without asking (Bobbie, Dec 17, 2026).
      if (!confirm(`Move block ${letter} to ${chosen[0].name}? Its tickets and any sales recorded so far go with it.`)) return;
      try { await api('tix-block-reassign', { block: blockId, student: chosen[0].id }); d.close(); reload(); } catch (e) { toast((e as Error).message, true); }
    });
  }

  /* A student's Sales (Bobbie, Dec 17, 2026; mockup "J Stump’s sales"): opened from any of their blocks' Actions ›
     Sales, it lists every block they have for this event (editable) and their online orders (read only). */
  type SaleTicket = { id: number; no: number; buyer_name: string; buyer_contact: string; paid_by: string | null; sold_at: string | null; void: number; checked_in_at: string | null; type_id: number | null; type_name: string | null; price: number | null };
  async function openSales(blockId: number) {
    let data: { student: { id: number; name: string; code: string | null } | null; blocks: { id: number; letter: string; first_no: number; last_no: number; tickets: SaleTicket[] }[]; online: { order: number; name: string; contact: string; nos: string; mix: string; qty: number; amount: number }[] };
    try { data = await api('tix-student-sales', { block: blockId }); } catch (e) { toast((e as Error).message, true); return; }
    const several = types.length > 1;
    // " · 15 Adult · 10 Child": what the block was printed with.
    const blockMix = (ts: { type_name: string | null; void: number }[]) => {
      const m = new Map<string, number>(); for (const t of ts) if (!t.void && t.type_name) m.set(t.type_name, (m.get(t.type_name) ?? 0) + 1);
      return several && m.size ? ' · ' + [...m].map(([k, n]) => `${n} ${esc(k)}`).join(' · ') : '';
    };
    // Types removed since a ticket was sold still show for that ticket.
    const typeOpts = (t: { type_id: number | null; type_name: string | null }) => [...types, ...(t.type_id && !types.some((y) => y.id === t.type_id) ? [{ id: t.type_id, name: t.type_name ?? 'Removed type', price: 0, online: 0 }] : [])]
      .map((y) => `<option value="${y.id}" ${y.id === t.type_id ? 'selected' : ''}>${esc(y.name)}</option>`).join('');
    const rowOf = (t: SaleTicket) => `<tr data-id="${t.id}" ${t.void ? 'style="opacity:.5"' : ''}>
      <td class="num">${no4(t.no)}</td>
      <td style="text-align:center"><input type="checkbox" data-sold aria-label="Ticket ${no4(t.no)} sold" ${t.sold_at ? 'checked' : ''} ${t.void || (t.checked_in_at && t.sold_at) ? 'disabled' : ''} style="width:20px;height:20px;accent-color:#111"></td>
      <td><input data-name value="${esc(t.buyer_name)}" placeholder="Buyer’s name" aria-label="Ticket ${no4(t.no)} buyer" ${t.void ? 'disabled' : ''}></td>
      <td><input data-contact value="${esc(t.buyer_contact)}" placeholder="Phone or email" aria-label="Ticket ${no4(t.no)} phone or email" ${t.void ? 'disabled' : ''}></td>
      ${several ? (t.type_id ? `<td style="white-space:nowrap"><span class="tx-type-tag${types[0]?.id === t.type_id ? ' first' : ''}" data-type-fixed="${t.type_id}">${esc(t.type_name ?? '')}</span> <small>${money(t.price ?? types.find((y) => y.id === t.type_id)?.price ?? 0)}</small></td>`
        : `<td><select data-type aria-label="Ticket ${no4(t.no)} type" ${t.void ? 'disabled' : ''}><option value="">—</option>${typeOpts(t)}</select></td>`) : ''}
      <td><select data-paid aria-label="Ticket ${no4(t.no)} paid by" ${t.void ? 'disabled' : ''}><option value="cash">Cash</option><option value="check" ${t.paid_by === 'check' ? 'selected' : ''}>Check</option></select></td>
      <td style="font-size:13px">${t.void ? 'Void' : t.checked_in_at ? 'Checked in' : ''}</td></tr>`;
    const head = `<thead><tr><th>No.</th><th>Sold</th><th>Buyer</th><th>Phone / email</th>${several ? '<th>Type</th>' : ''}<th>Paid</th><th></th></tr></thead>`;
    const live = data.blocks.flatMap((x) => x.tickets).filter((t) => !t.void);
    const onlineQty = data.online.reduce((n, o) => n + o.qty, 0);
    const sold = live.filter((t) => t.sold_at).length + onlineQty, total = live.length + onlineQty;
    const blocksPart = data.blocks.map((x) => `<section class="tx-sales-sec" data-sales-block="${x.id}">
        <h4 class="tx-sales-h">Block ${esc(x.letter)} · #${no4(x.first_no)}–${no4(x.last_no)}${blockMix(x.tickets)}</h4>
        <table class="tx-table">${head}<tbody>${x.tickets.map(rowOf).join('')}</tbody></table></section>`).join('');
    const onlinePart = data.online.length ? `<section class="tx-sales-sec" data-sales-online>
        <h4 class="tx-sales-h">Online · ${data.online.length} ${data.online.length === 1 ? 'order' : 'orders'}</h4>
        <table class="tx-table"><thead><tr><th>Buyer</th><th>Phone / email</th><th>Tickets</th>${several ? '<th>Type</th>' : ''}<th>Paid</th><th>Amount</th></tr></thead><tbody>${data.online.map((o) => `<tr data-online-order="${o.order}">
          <td><strong>${esc(o.name)}</strong></td><td style="font-size:14px">${esc(o.contact)}</td><td class="num">#${esc(o.nos)}</td>${several ? `<td style="font-size:14px">${esc(o.mix)}</td>` : ''}<td><span class="tx-pill green">Card</span></td><td style="font-weight:800">${money(o.amount)}</td></tr>`).join('')}</tbody></table>
        <p class="tx-help" style="margin:8px 2px 0">Online orders are paid on GiveButter; change them in Online orders.</p></section>` : '';
    const who = data.student ? `${esc(data.student.name)}’s sales` : `Block ${esc(data.blocks[0]?.letter ?? '')} sales`;
    const sub = data.student
      ? `${data.student.code ? `Seller code ${spaced(data.student.code)} · ` : ''}${data.blocks.length} ${data.blocks.length === 1 ? 'block' : 'blocks'}${data.online.length ? ' + online' : ''} · ${sold} of ${total} sold`
      : `No student · ${sold} of ${total} sold`;
    const d = dialog(`
      <div class="tx-dlg-head"><span class="tx-display">${who}</span><button type="button" class="tx-x" data-close aria-label="Close">×</button></div>
      <p class="tx-sub">${sub}. Tick each ticket that’s sold and add who bought it. Tickets bought together can share a name.</p>
      <div class="tx-sales-scroll" style="margin-top:18px;max-height:min(60vh,620px);overflow:auto;border-radius:14px">${blocksPart}${onlinePart}</div>
      <div class="tx-dlg-acts"><button type="button" class="tx-btn ghost" data-close>Cancel</button><button type="button" class="tx-btn orange" data-go>Save sales</button></div>`, true);
    // Start at the block whose Sales was clicked.
    const start = d.querySelector<HTMLElement>(`[data-sales-block="${blockId}"]`);
    const box = d.querySelector<HTMLElement>('.tx-sales-scroll')!;
    if (start && start !== box.firstElementChild) box.scrollTop += start.getBoundingClientRect().top - box.getBoundingClientRect().top - 4;
    d.querySelectorAll<HTMLInputElement>('[data-name]').forEach((inp) => inp.addEventListener('input', () => {
      const cb = inp.closest('tr')!.querySelector<HTMLInputElement>('[data-sold]')!; if (inp.value.trim() && !cb.disabled) cb.checked = true;
    }));
    d.querySelector('[data-go]')!.addEventListener('click', async () => {
      const groups = [...d.querySelectorAll<HTMLElement>('[data-sales-block]')].map((sec) => ({
        block: Number(sec.dataset.salesBlock),
        rows: [...sec.querySelectorAll<HTMLElement>('tbody tr')].filter((tr) => !tr.querySelector<HTMLInputElement>('[data-name]')!.disabled).map((tr) => ({
          id: Number(tr.dataset.id), sold: tr.querySelector<HTMLInputElement>('[data-sold]')!.checked,
          name: tr.querySelector<HTMLInputElement>('[data-name]')!.value, contact: tr.querySelector<HTMLInputElement>('[data-contact]')!.value, paid_by: tr.querySelector<HTMLSelectElement>('[data-paid]')!.value,
          type_id: Number(tr.querySelector<HTMLSelectElement>('[data-type]')?.value || tr.querySelector<HTMLElement>('[data-type-fixed]')?.dataset.typeFixed) || null,
        })),
      }));
      const untyped = several ? groups.flatMap((g) => g.rows).filter((r) => r.sold && !r.type_id).length : 0;
      if (untyped) { toast(`Pick the type for ${untyped === 1 ? 'the ticket' : `the ${untyped} tickets`} marked sold.`, true); return; }
      // Unticking a sold ticket clears its buyer: confirm first (Bobbie, Dec 17, 2026).
      const wasSold = new Set(data.blocks.flatMap((x) => x.tickets).filter((t) => t.sold_at).map((t) => t.id));
      const unsold = groups.flatMap((g) => g.rows).filter((r) => wasSold.has(r.id) && !r.sold && !r.name.trim()).length;
      if (unsold && !confirm(`Mark ${unsold === 1 ? '1 ticket' : `${unsold} tickets`} unsold? ${unsold === 1 ? 'Its buyer is' : 'Their buyers are'} cleared.`)) return;
      try { await api('tix-sales-save', { blocks: groups }); d.close(); reload(); } catch (e) { toast((e as Error).message, true); }
    });
  }
}
