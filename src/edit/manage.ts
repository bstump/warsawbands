/* The Manage panel: things with no page of their own — drafts, ticket sellers (students), users, contacts, calendar sync, settings. */
import { api, esc, reloadInPlace } from './api';
import { syncSummary } from './sync-summary';

type Tab = 'drafts' | 'students' | 'users' | 'contacts' | 'calendar' | 'settings';
let panel: HTMLElement | null = null;

const when = (s: string) => {
  const d = new Date(s.replace(' ', 'T') + 'Z');
  const days = Math.floor((Date.now() - d.getTime()) / 864e5);
  if (days < 1) return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  if (days < 7) return d.toLocaleDateString('en-US', { weekday: 'short' });
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
};

export function openManage(isAdmin: boolean, setCount: (n: number) => void, start: Tab = 'drafts') {
  if (panel) return;
  const scrim = document.createElement('div');
  scrim.className = 'mscrim';
  panel = document.createElement('aside');
  panel.className = 'mpanel';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'true');
  panel.setAttribute('aria-label', 'Manage');
  // Students only on an event page (Bobbie, Dec 17, 2026): adding students there can also make their blocks for that event.
  const onEvent = /^\/events\/[^/]+\/?$/.test(location.pathname);
  if (start === 'students' && !onEvent) start = 'drafts';
  const tabs: [Tab, string][] = [['drafts', 'Drafts'], ...(onEvent ? [['students', 'Students']] as [Tab, string][] : []), ...(isAdmin ? [['users', 'Users'], ['contacts', 'Contacts'], ['calendar', 'Calendar'], ['settings', 'Settings']] as [Tab, string][] : [])];
  panel.innerHTML = `
    <div class="mhead">
      <div class="mhead-top"><h2>Manage</h2><button type="button" class="mclose" aria-label="Close panel"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#111" stroke-width="3" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>
      <div class="mtabs" role="tablist">${tabs.map(([k, l]) => `<button type="button" role="tab" data-tab="${k}" aria-selected="false">${l}</button>`).join('')}</div>
    </div>
    <div class="mbody" role="tabpanel"></div>`;
  document.body.append(scrim, panel);
  document.body.style.overflow = 'hidden';
  const body = panel.querySelector<HTMLElement>('.mbody')!;
  const close = () => { panel?.remove(); scrim.remove(); panel = null; document.body.style.overflow = ''; document.removeEventListener('keydown', onKey); };
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  scrim.addEventListener('click', close);
  panel.querySelector('.mclose')!.addEventListener('click', close);
  (panel.querySelector('.mclose') as HTMLElement).focus();

  // Tabs stay locked while a tab loads, so a slow answer can't paint over the tab picked next.
  const tabBtns = [...panel.querySelectorAll<HTMLButtonElement>('[data-tab]')];
  const show = async (tab: Tab) => {
    tabBtns.forEach((b) => { b.setAttribute('aria-selected', String(b.dataset.tab === tab)); b.disabled = true; });
    panel!.setAttribute('aria-busy', 'true');
    body.innerHTML = '<p>Loading…</p>';
    try { await RENDER[tab](body, { setCount, reload: () => show(tab) }); }
    catch (e) { body.innerHTML = `<p class="note err">${esc((e as Error).message)}</p>`; }
    finally { tabBtns.forEach((b) => { b.disabled = false; }); panel?.removeAttribute('aria-busy'); }
  };
  panel.querySelector('.mtabs')!.addEventListener('click', (e) => { const b = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-tab]'); if (b && !b.disabled) show(b.dataset.tab as Tab); });
  show(start);
}

type Ctx = { setCount: (n: number) => void; reload: () => void };
/** What Students just did, shown at the top of the tab after it redraws ("Added 4 students and made 4 blocks…"). */
let studentsDone: { text: string; print: string } | null = null;
const money = (c: number) => `$${(c / 100).toFixed(c % 100 ? 2 : 0)}`;

const RENDER: Record<Tab, (el: HTMLElement, ctx: Ctx) => Promise<void>> = {
  async drafts(el, ctx) {
    const { items, hidden } = await api<{ items: any[]; hidden: any[] }>('drafts');
    ctx.setCount(items.length);
    el.innerHTML = `
      <div class="mrow" style="justify-content:space-between;align-items:center"><p style="margin:0;font-weight:700">${items.length ? `${items.length} ${items.length === 1 ? 'thing' : 'things'} waiting to be published` : 'Everything is published.'}</p>
      ${items.length ? '<button type="button" class="btn btn-orange btn-sm" data-pub-all>Publish all</button>' : ''}</div>
      <ul class="mlist">${items.map((d) => `
        <li class="mitem"><span class="grow"><strong>${esc(d.label)} · ${esc(d.name)}</strong><small>${d.isNew ? 'New — not live yet' : ''}${d.isNew && d.fields.length ? ' · ' : ''}${d.fields.length ? `Changed: ${esc(d.fields.join(', '))}` : ''}</small><small>${esc(d.who)} · ${esc(when(d.when))}</small></span>
          ${d.url ? `<a class="e-pill" href="${esc(d.url)}">View</a>` : ''}
          <button type="button" class="e-pill" data-pub="${d.ids.join(',')}">Publish</button>
          <button type="button" class="e-pill e-danger" data-discard="${d.ids.join(',')}">Discard</button></li>`).join('')}</ul>
      ${hidden.length ? `<h3>Hidden from the site</h3><ul class="mlist">${hidden.map((h) => `
        <li class="mitem"><span class="grow"><strong>${esc(h.label)}: ${esc(h.name)}</strong></span>${h.url ? `<a class="e-pill" href="${esc(h.url)}">View</a>` : ''}<button type="button" class="e-pill" data-show="${esc(h.ref)}">Show</button></li>`).join('')}</ul>` : ''}
      <p class="mnote">Discarding a change throws away that edit. Discarding a new item leaves it hidden; delete it from its page if you don’t need it.</p>`;
    el.querySelector('[data-pub-all]')?.addEventListener('click', async () => { await api('publish'); reloadInPlace(); });
    el.querySelectorAll<HTMLElement>('[data-pub]').forEach((b) => b.addEventListener('click', async () => { await api('publish', { ids: b.dataset.pub!.split(',').map(Number) }); reloadInPlace(); }));
    el.querySelectorAll<HTMLElement>('[data-discard]').forEach((b) => b.addEventListener('click', async () => {
      if (!confirm('Throw away these unpublished changes?')) return;
      await api('discard', { ids: b.dataset.discard!.split(',').map(Number) }); reloadInPlace();
    }));
    el.querySelectorAll<HTMLElement>('[data-show]').forEach((b) => b.addEventListener('click', async () => { await api('show', { ref: b.dataset.show }); ctx.reload(); }));
  },

  async students(el, ctx) {
    type St = { id: number; name: string; code: string; sold: number };
    type Ev = { id: number; title: string; slug: string; types: { id: number; name: string; price: number }[] };
    // The blocks are for this event page's event (only when it sells tickets: its Tickets section is on the page).
    const here = Number(document.querySelector<HTMLElement>('[data-tix]')?.dataset.tix || 0);
    const { students, event: ev } = await api<{ students: St[]; event: Ev | null }>('tix-students', here ? { event: here } : {});
    const spaced = (c: string) => `${c.slice(0, 3)} ${c.slice(3)}`;
    const done = studentsDone; studentsDone = null;
    // One way to add students: the list (one name per line), at the top. Enter starts a new line; the button adds them.
    el.innerHTML = `
      ${done ? `<div class="mitem mdone" role="status" style="display:block"><strong>${esc(done.text)}</strong>${done.print ? ` <a href="${esc(done.print)}" target="_blank">Print the tickets</a>` : ''}</div>` : ''}
      <form class="mitem" data-import-form style="display:block">
        <strong>Add students</strong>
        <label class="field" style="margin-top:10px">One student name per line<textarea name="text" rows="6" placeholder="Lucas Brown&#10;Emma Davis" required aria-describedby="mnames-hint"></textarea></label>
        <p class="mnote" id="mnames-hint" style="margin-top:4px">Paste names only, one per line (other columns become part of the name).</p>
        ${ev?.types.length ? `<div class="mblocks">
          <label class="mcheck"><input type="checkbox" name="blocks">Assign tickets to each student</label>
          ${ev.types.map((t) => `<div class="mtype" data-type="${t.id}">
            <span class="mstep" role="group" aria-label="${esc(t.name)} tickets per student"><button type="button" data-d="-1" aria-label="One fewer ${esc(t.name)}">−</button><input inputmode="numeric" value="0" aria-label="${esc(t.name)} tickets per student"><button type="button" data-d="1" aria-label="One more ${esc(t.name)}">+</button></span>
            <span><strong>${esc(t.name)}</strong> ${t.price ? money(t.price) : 'Free'}</span></div>`).join('')}
        </div>
        <p class="mnote">Each student gets their own block of numbered tickets for ${esc(ev.title)}, ready to print.</p>` : ''}
        <div class="mrow" style="margin-top:10px;justify-content:flex-end"><button class="btn btn-ink btn-sm mbtn" type="submit" data-go>Add students</button></div>
        <p class="mnote">Each student gets a 6-digit seller code. Buyers enter it when they buy online (or use the student’s link), so the sale counts for the student. No email or password needed.</p>
      </form>
      <div class="mrow" style="justify-content:space-between;align-items:center;margin-top:18px">
        <strong>${students.length} ${students.length === 1 ? 'student' : 'students'}</strong>
      </div>
      <ul class="mlist mstudents">${students.map((s) => `
        <li class="mitem" data-id="${s.id}" data-name="${esc(s.name)}">
          <span class="grow"><strong>${esc(s.name)}</strong><small>${s.sold} ${s.sold === 1 ? 'ticket' : 'tickets'} sold this year</small></span>
          <span class="mcode">${spaced(s.code)}</span>
          <button type="button" class="mmore" aria-label="More for ${esc(s.name)}" aria-haspopup="menu" data-more>⋯</button>
        </li>`).join('')}</ul>
      <p class="mnote" style="margin-top:12px">⋯ has New code (if a code gets shared around), Rename and Remove. Students with sales are kept for the records.</p>`;
    const run = async (f: () => Promise<unknown>) => { try { await f(); ctx.reload(); } catch (x) { alert((x as Error).message); } };
    const imp = el.querySelector<HTMLFormElement>('[data-import-form]')!;
    const ta = imp.querySelector('textarea')!, go = imp.querySelector<HTMLButtonElement>('[data-go]')!;
    // Enter in the list is a new line, never a submit (also if a browser or extension tries to send the form).
    ta.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.stopPropagation(); });
    const names = () => ta.value.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).length;
    const box = imp.querySelector<HTMLInputElement>('[name=blocks]');
    const rows = [...imp.querySelectorAll<HTMLElement>('.mtype')];
    const num = (i: HTMLInputElement) => Math.max(0, Math.min(500, Number(i.value.replace(/\D/g, '')) || 0));
    const mix = () => rows.map((r) => ({ id: Number(r.dataset.type), n: num(r.querySelector('input')!) })).filter((m) => m.n > 0);
    const per = () => mix().reduce((k, m) => k + m.n, 0);
    const label = () => {
      const k = names(), on = !!box?.checked, p = per();
      go.textContent = `Add ${k > 1 ? `${k} students` : k ? '1 student' : 'students'}${on && k ? ` and ${k === 1 ? 'a block' : `${k} blocks`}${p ? ` of ${p}` : ''}` : ''}`;
      go.disabled = on && !p; // Assign ticked but every type still at 0
    };
    rows.forEach((r) => {
      const inp = r.querySelector('input')!;
      r.querySelectorAll<HTMLButtonElement>('[data-d]').forEach((b) => b.addEventListener('click', () => {
        inp.value = String(Math.max(0, Math.min(500, num(inp) + Number(b.dataset.d)))); if (box) box.checked = true; label();
      }));
      inp.addEventListener('input', () => { if (box) box.checked = true; label(); });
      inp.addEventListener('blur', () => { inp.value = String(num(inp)); label(); });
    });
    ta.addEventListener('input', label); box?.addEventListener('change', label);
    label();
    imp.addEventListener('submit', (e) => {
      e.preventDefault();
      if (box?.checked && !per()) return; // the button is disabled then
      const blocks = box?.checked && ev ? { event: ev.id, types: mix() } : undefined;
      // "of 5" or "of 5 (3 Adult · 2 Child)"
      const what = blocks ? `${per()}${blocks.types.length > 1 ? ` (${blocks.types.map((m) => `${m.n} ${ev!.types.find((t) => t.id === m.id)!.name}`).join(' · ')})` : ` ${ev!.types.find((t) => t.id === blocks.types[0].id)!.name}`}` : '';
      go.disabled = true;
      run(async () => {
        try {
          const r = await api<{ n: number; blocks: number[] }>('tix-student-import', { text: ta.value, blocks });
          studentsDone = {
            text: `Added ${r.n} ${r.n === 1 ? 'student' : 'students'}${r.blocks.length ? ` and made ${r.blocks.length === 1 ? 'a block' : `${r.blocks.length} blocks`} of ${what} for ${ev!.title}.` : '.'}`,
            print: r.blocks.length ? `/events/${ev!.slug}/tickets/print?block=${r.blocks.join(',')}` : '',
          };
          if (r.blocks.length) document.dispatchEvent(new Event('wb:tix-changed')); // the event page's Tickets section, if open
        } finally { label(); }
      });
    });

    let menu: HTMLElement | null = null;
    const closeMenu = () => { menu?.remove(); menu = null; };
    el.addEventListener('click', (e) => {
      const t = e.target as HTMLElement;
      const more = t.closest<HTMLElement>('[data-more]');
      if (more) {
        e.stopPropagation(); const had = menu?.dataset.for; closeMenu();
        const li = more.closest<HTMLElement>('li')!; if (had === li.dataset.id) return;
        menu = document.createElement('div'); menu.className = 'mmenu'; menu.setAttribute('role', 'menu'); menu.dataset.for = li.dataset.id;
        menu.innerHTML = '<button type="button" role="menuitem" data-m="code">New code</button><button type="button" role="menuitem" data-m="rename">Rename</button><button type="button" role="menuitem" class="danger" data-m="remove">Remove</button>';
        li.append(menu); (menu.firstElementChild as HTMLElement).focus();
        return;
      }
      const m = t.closest<HTMLElement>('[data-m]');
      if (m) {
        const li = m.closest<HTMLElement>('li')!, id = Number(li.dataset.id), name = li.dataset.name!;
        closeMenu();
        if (m.dataset.m === 'code' && confirm(`Give ${name} a new seller code? The old code stops working, and links shared with it no longer credit ${name}.`)) run(() => api('tix-student-code', { id }));
        if (m.dataset.m === 'remove' && confirm(`Remove ${name}? If they have sales, they’re kept for the records but hidden.`)) run(() => api('tix-student-remove', { id }));
        if (m.dataset.m === 'rename') {
          li.innerHTML = `<form class="mrow" style="flex:1" data-rename>
            <label class="field" style="flex:1 1 170px">Name<input name="name" required maxlength="80" value="${esc(name)}"></label>
            <button class="btn btn-ink btn-sm mbtn" type="submit">Save</button><button type="button" class="e-pill" data-cancel-rename>Cancel</button></form>`;
          const f = li.querySelector<HTMLFormElement>('form')!; f.querySelector('input')!.focus();
          f.addEventListener('submit', (ev) => { ev.preventDefault(); const fd = new FormData(f); run(() => api('tix-student-update', { id, name: fd.get('name') })); });
          f.querySelector('[data-cancel-rename]')!.addEventListener('click', () => ctx.reload());
        }
        return;
      }
      if (menu && !t.closest('.mmenu')) closeMenu();
    });
  },

  async users(el, ctx) {
    const { users, invites, me, mail } = await api<{ users: any[]; invites: any[]; me: number; mail: boolean }>('users');
    el.innerHTML = `
      <form class="mitem" data-invite style="display:block">
        <strong>Invite someone</strong>
        <div class="mrow" style="margin-top:10px">
          <label class="field" style="flex:1 1 200px">Email<input type="email" name="email" required placeholder="name@example.com"></label>
          <label class="field" style="flex:0 1 130px">Role<select name="role"><option value="editor">Editor</option><option value="admin">Admin</option></select></label>
          <button class="btn btn-ink btn-sm" type="submit">Send invite</button>
        </div>
        <p class="mnote"><strong>Editors</strong> change content. <strong>Admins</strong> also manage users and settings. Inviting someone who already has an account sends them a password reset link.</p>
        <div data-link></div>
      </form>
      <ul class="mlist">${users.map((u) => `
        <li class="mitem"><span class="grow"><strong>${esc(u.name || u.email)}${u.id === me ? ' (you)' : ''}</strong><small>${esc(u.email)}</small></span>
          <select aria-label="Role for ${esc(u.name || u.email)}" data-role="${u.id}" class="e-pill" style="padding-right:8px"><option value="editor" ${u.role === 'editor' ? 'selected' : ''}>Editor</option><option value="admin" ${u.role === 'admin' ? 'selected' : ''}>Admin</option></select>
          ${u.id === me ? '' : `<button type="button" class="e-pill e-danger" data-remove="${u.id}">Remove</button>`}</li>`).join('')}</ul>
      ${invites.length ? `<h3>Pending invites</h3><ul class="mlist">${invites.map((i) => `<li class="mitem"><span class="grow"><strong>${esc(i.email)}</strong><small>${i.role === 'admin' ? 'Admin' : 'Editor'} · expires ${new Date(i.expires_at * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</small></span><button type="button" class="e-pill e-danger" data-cancel="${esc(i.email)}">Cancel</button></li>`).join('')}</ul>` : ''}
      ${mail ? '' : '<p class="mnote">Email sending isn’t turned on yet, so invites aren’t emailed. Copy the link that appears and send it yourself.</p>'}`;
    el.querySelector<HTMLFormElement>('[data-invite]')!.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target as HTMLFormElement);
      try {
        const r = await api<{ link: string; sent: boolean }>('invite', { email: fd.get('email'), role: fd.get('role') });
        const box = el.querySelector<HTMLElement>('[data-link]')!;
        box.innerHTML = `<p class="mnote" style="font-weight:700">${r.sent ? 'Invite emailed.' : 'Invite created.'} You can also copy this link (good for 7 days):</p><input class="mlink" readonly value="${esc(r.link)}" data-select>`;
        box.querySelector<HTMLInputElement>('[data-select]')!.addEventListener('click', (ev) => (ev.target as HTMLInputElement).select());
      } catch (x) { alert((x as Error).message); }
    });
    el.querySelectorAll<HTMLSelectElement>('[data-role]').forEach((s) => s.addEventListener('change', async () => {
      try { await api('user-role', { ref: `user:${s.dataset.role}`, role: s.value }); } catch (x) { alert((x as Error).message); ctx.reload(); }
    }));
    el.querySelectorAll<HTMLElement>('[data-remove]').forEach((b) => b.addEventListener('click', async () => { if (confirm('Remove this person’s access?')) { await api('user-remove', { ref: `user:${b.dataset.remove}` }); ctx.reload(); } }));
    el.querySelectorAll<HTMLElement>('[data-cancel]').forEach((b) => b.addEventListener('click', async () => { if (!confirm(`Cancel the invite to ${b.dataset.cancel}? The link in their email stops working.`)) return; await api('invite-cancel', { email: b.dataset.cancel }); ctx.reload(); }));
  },

  async contacts(el, ctx) {
    const { contacts, mail } = await api<{ contacts: { id: string; name: string; emails: string }[]; mail: boolean }>('contacts');
    const row = (c: { id: string; name: string; emails: string }) => `
      <li class="mitem mcontact" data-id="${esc(c.id)}">
        <label class="field">Contact<input name="name" value="${esc(c.name)}" placeholder="e.g. Fundraising" maxlength="80"></label>
        <label class="field">Email<input name="emails" value="${esc(c.emails)}" placeholder="name@warsawbands.org, another@…" inputmode="email" autocomplete="off"></label>
        <span class="mcontact-tools">
          <button type="button" class="e-pill" data-up aria-label="Move ${esc(c.name)} up">↑</button>
          <button type="button" class="e-pill" data-down aria-label="Move ${esc(c.name)} down">↓</button>
          <button type="button" class="e-pill e-danger" data-del>Remove</button>
        </span>
      </li>`;
    el.innerHTML = `
      <p class="mnote" style="margin:0 0 14px;font-weight:700">Only admins see this tab. These are the choices in the contact form’s Department list, in this order. Email addresses are never shown on the site.</p>
      <form data-contacts style="display:flex;flex-direction:column;gap:14px">
        <ul class="mlist" data-list>${contacts.map(row).join('')}</ul>
        <p class="mnote" style="margin:0">Separate several addresses with commas; each one gets the message. A contact with no address yet sends to the first contact that has one.</p>
        <div class="mrow" style="gap:10px;flex-wrap:wrap">
          <button type="button" class="btn btn-cream btn-sm" data-add>+ Add contact</button>
          <button class="btn btn-ink btn-sm" type="submit">Save contacts</button>
        </div>
        <p class="mnote" style="font-weight:700;color:${mail ? '#2f6b3a' : '#8a3409'}">${mail ? '● Cloudflare Email Sending connected. Messages are emailed only, not saved on the site.' : '● Email sending not set up yet — the contact form can’t send messages until it is. See the README to turn it on.'}</p>
      </form>`;
    const list = el.querySelector<HTMLElement>('[data-list]')!;
    el.querySelector('[data-add]')!.addEventListener('click', () => {
      list.insertAdjacentHTML('beforeend', row({ id: '', name: '', emails: '' }));
      list.querySelector<HTMLInputElement>('li:last-child [name=name]')!.focus();
    });
    list.addEventListener('click', (e) => {
      const t = e.target as HTMLElement, li = t.closest<HTMLElement>('li');
      if (!li) return;
      if (t.closest('[data-del]')) {
        const name = li.querySelector<HTMLInputElement>('[name=name]')!.value.trim();
        if (!name || confirm(`Remove “${name}” from the Department list? (It’s gone once you save.)`)) li.remove();
      }
      if (t.closest('[data-up]') && li.previousElementSibling) li.previousElementSibling.before(li);
      if (t.closest('[data-down]') && li.nextElementSibling) li.nextElementSibling.after(li);
    });
    el.querySelector<HTMLFormElement>('[data-contacts]')!.addEventListener('submit', async (e) => {
      e.preventDefault();
      const contacts = [...list.querySelectorAll<HTMLElement>('li')].map((li) => ({
        id: li.dataset.id, name: li.querySelector<HTMLInputElement>('[name=name]')!.value, emails: li.querySelector<HTMLInputElement>('[name=emails]')!.value,
      }));
      try { await api('contacts-save', { contacts }); alert('Contacts saved.'); ctx.reload(); } catch (x) { alert((x as Error).message); }
    });
  },

  async calendar(el, ctx) {
    const { settings: s, kinds, pending, dismissed } = await api<{ settings: any; kinds: { id: string; label: string }[]; pending: number; dismissed: { id: number; title: string; date: string; time: string | null; slug: string }[] }>('calendar');
    const day = (d: string, t: string | null) => new Date(`${d}T${t || '12:00'}`).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', ...(t ? { hour: 'numeric', minute: '2-digit' } : {}) });
    const counts = s.last_result?.counts ?? {};
    const checked = s.last_sync ? new Date(s.last_sync).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : null;
    el.innerHTML = `
      <p class="mnote" style="margin:0 0 14px;font-weight:700">Only admins see this tab. Events from the band’s ParentSquare calendar come in hidden, and an editor approves the ones that should show on the site.</p>
      <form data-cal style="display:flex;flex-direction:column;gap:14px">
        <label class="field">ParentSquare calendar link<input name="feed_url" value="${esc(s.feed_url)}" placeholder="webcal://www.parentsquare.com/…/calendar.ics" inputmode="url"><small>In ParentSquare: Calendar → Subscribe, then copy the link. Keep it private.</small></label>
        <fieldset class="mitem" style="display:block;border:0;margin:0;min-width:0" aria-labelledby="cal-kinds">
          <p id="cal-kinds" style="margin:0;font-weight:800">Which kinds of events to bring in</p>
          <p class="mnote">Sorted by words in each event’s title. Numbers are upcoming events in the calendar at the last check.</p>
          <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:8px 16px;margin-top:10px">
            ${kinds.map((k) => `<label style="display:flex;align-items:center;gap:10px;min-height:40px;font-size:15px;cursor:pointer"><input type="checkbox" name="kinds" value="${k.id}" ${s.kinds.includes(k.id) ? 'checked' : ''} style="width:20px;height:20px;accent-color:#e2571a"><span>${esc(k.label)}${counts[k.id] ? ` <b style="color:#8a3409">${counts[k.id]}</b>` : ''}</span></label>`).join('')}
          </div>
          <p class="mnote">Unticking a kind removes its events that are still waiting. Events already approved stay.</p>
        </fieldset>
        ${dismissed.length ? `<div class="mitem" style="display:block">
          <p style="margin:0;font-weight:800">Dismissed events</p>
          <p class="mnote">Upcoming ParentSquare events someone dismissed. They won’t come back on their own. Bring one back to put it in the waiting list on the Events page again.</p>
          <ul class="mlist" style="margin-top:10px">${dismissed.map((d) => `<li class="mitem"><span class="grow"><strong>${esc(d.title)}</strong><small>${esc(day(d.date, d.time))}</small></span><button type="button" class="e-pill" data-undismiss="${d.id}">Bring back</button></li>`).join('')}</ul>
        </div>` : ''}
        <div class="mrow" style="gap:10px;flex-wrap:wrap">
          <button class="btn btn-ink btn-sm" type="submit">Save</button>
          <button class="btn btn-orange btn-sm" type="button" data-sync ${s.feed_url ? '' : 'disabled'}>Save &amp; check now</button>
        </div>
        <div class="mitem" style="display:block">
          <p class="mnote" style="margin:0">${checked ? `Last checked ${esc(checked)}. It checks again every hour.` : 'Not checked yet. Once a link is saved, it checks every hour.'}</p>
          ${s.last_error ? `<p class="mnote" style="font-weight:700;color:#9b1c1c">Last check failed: ${esc(s.last_error)}</p>` : ''}
          <p class="mnote" style="font-weight:700">${pending ? `${pending} ${pending === 1 ? 'event is' : 'events are'} waiting for approval. <a href="/events">Review on the Events page →</a>` : 'Nothing is waiting for approval.'}</p>
        </div>
      </form>`;
    const form = el.querySelector<HTMLFormElement>('[data-cal]')!;
    const save = async () => {
      const fd = new FormData(form);
      await api('calendar-save', { feed_url: fd.get('feed_url'), kinds: fd.getAll('kinds') });
    };
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      try { await save(); ctx.reload(); } catch (x) { alert((x as Error).message); }
    });
    el.querySelector<HTMLButtonElement>('[data-sync]')!.addEventListener('click', async (e) => {
      const btn = e.currentTarget as HTMLButtonElement;
      btn.disabled = true; btn.textContent = 'Checking…';
      try { await save(); const r = await api('calendar-sync'); alert(syncSummary(r)); } catch (x) { alert((x as Error).message); }
      ctx.reload();
    });
    el.querySelectorAll<HTMLElement>('[data-undismiss]').forEach((b) => b.addEventListener('click', async () => {
      try { await api('undismiss', { ref: `event:${b.dataset.undismiss}` }); ctx.reload(); } catch (x) { alert((x as Error).message); }
    }));
    form.querySelector<HTMLInputElement>('[name=feed_url]')!.addEventListener('input', (e) => {
      el.querySelector<HTMLButtonElement>('[data-sync]')!.disabled = !(e.target as HTMLInputElement).value.trim();
    });
  },

  async settings(el) {
    const { site } = await api<{ site: any }>('settings');
    el.innerHTML = `
      <p class="mnote" style="margin:0 0 14px;font-weight:700">Only admins see this tab. Settings save right away. Where contact form messages go is under <strong>Contacts</strong>.</p>
      <form data-settings style="display:flex;flex-direction:column;gap:14px">
        <label class="field">Site tagline<input name="tagline" value="${esc(site.tagline)}"></label>
        <label class="field">Address<textarea name="address" rows="2" style="min-height:0">${esc(site.address)}</textarea></label>
        <label class="field">Phone<input name="phone" value="${esc(site.phone)}"></label>
        <label class="field">Facebook page<input name="facebook" value="${esc(site.facebook)}" inputmode="url"></label>
        <button class="btn btn-ink btn-sm" type="submit" style="align-self:flex-start">Save settings</button>
      </form>`;
    el.querySelector<HTMLFormElement>('[data-settings]')!.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target as HTMLFormElement);
      try { await api('settings-save', { site: Object.fromEntries(fd) }); alert('Settings saved.'); } catch (x) { alert((x as Error).message); }
    });
  },
};
