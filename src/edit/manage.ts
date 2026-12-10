/* The Manage panel: things with no page of their own — drafts, users, calendar sync, settings. */
import { api, esc } from './api';
import { syncSummary } from './sync-summary';

type Tab = 'drafts' | 'users' | 'calendar' | 'settings';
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
  const tabs: [Tab, string][] = [['drafts', 'Drafts'], ...(isAdmin ? [['users', 'Users'], ['calendar', 'Calendar'], ['settings', 'Settings']] as [Tab, string][] : [])];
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

  const show = async (tab: Tab) => {
    panel!.querySelectorAll<HTMLElement>('[data-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
    body.innerHTML = '<p>Loading…</p>';
    try { await RENDER[tab](body, { setCount, reload: () => show(tab) }); }
    catch (e) { body.innerHTML = `<p class="note err">${esc((e as Error).message)}</p>`; }
  };
  panel.querySelector('.mtabs')!.addEventListener('click', (e) => { const b = (e.target as HTMLElement).closest<HTMLElement>('[data-tab]'); if (b) show(b.dataset.tab as Tab); });
  show(start);
}

type Ctx = { setCount: (n: number) => void; reload: () => void };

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
    el.querySelector('[data-pub-all]')?.addEventListener('click', async () => { await api('publish'); location.reload(); });
    el.querySelectorAll<HTMLElement>('[data-pub]').forEach((b) => b.addEventListener('click', async () => { await api('publish', { ids: b.dataset.pub!.split(',').map(Number) }); location.reload(); }));
    el.querySelectorAll<HTMLElement>('[data-discard]').forEach((b) => b.addEventListener('click', async () => {
      if (!confirm('Throw away these unpublished changes?')) return;
      await api('discard', { ids: b.dataset.discard!.split(',').map(Number) }); location.reload();
    }));
    el.querySelectorAll<HTMLElement>('[data-show]').forEach((b) => b.addEventListener('click', async () => { await api('show', { ref: b.dataset.show }); ctx.reload(); }));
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
        box.innerHTML = `<p class="mnote" style="font-weight:700">${r.sent ? 'Invite emailed.' : 'Invite created.'} You can also copy this link (good for 7 days):</p><input class="mlink" readonly value="${esc(r.link)}" onclick="this.select()">`;
      } catch (x) { alert((x as Error).message); }
    });
    el.querySelectorAll<HTMLSelectElement>('[data-role]').forEach((s) => s.addEventListener('change', async () => {
      try { await api('user-role', { ref: `user:${s.dataset.role}`, role: s.value }); } catch (x) { alert((x as Error).message); ctx.reload(); }
    }));
    el.querySelectorAll<HTMLElement>('[data-remove]').forEach((b) => b.addEventListener('click', async () => { if (confirm('Remove this person’s access?')) { await api('user-remove', { ref: `user:${b.dataset.remove}` }); ctx.reload(); } }));
    el.querySelectorAll<HTMLElement>('[data-cancel]').forEach((b) => b.addEventListener('click', async () => { await api('invite-cancel', { email: b.dataset.cancel }); ctx.reload(); }));
  },

  async calendar(el, ctx) {
    const { settings: s, kinds, pending } = await api<{ settings: any; kinds: { id: string; label: string }[]; pending: number }>('calendar');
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
    form.querySelector<HTMLInputElement>('[name=feed_url]')!.addEventListener('input', (e) => {
      el.querySelector<HTMLButtonElement>('[data-sync]')!.disabled = !(e.target as HTMLInputElement).value.trim();
    });
  },

  async settings(el) {
    const { site, routing, mail } = await api<{ site: any; routing: any[]; mail: boolean }>('settings');
    el.innerHTML = `
      <p class="mnote" style="margin:0 0 14px;font-weight:700">Only admins see this tab. Settings save right away.</p>
      <form data-settings style="display:flex;flex-direction:column;gap:14px">
        <label class="field">Site tagline<input name="tagline" value="${esc(site.tagline)}"></label>
        <label class="field">Address<textarea name="address" rows="2" style="min-height:0">${esc(site.address)}</textarea></label>
        <label class="field">Phone<input name="phone" value="${esc(site.phone)}"></label>
        <label class="field">Facebook page<input name="facebook" value="${esc(site.facebook)}" inputmode="url"></label>
        <div class="mitem" style="display:block">
          <strong>Contact form routing</strong>
          <p class="mnote">Each section’s address is set privately in that page’s <strong>Page settings</strong> and never shown on the site.${mail ? ' Messages are sent with Cloudflare Email Sending.' : ''} Messages are emailed only, not saved on the site.</p>
          <label class="field" style="margin-top:10px">General Inquiry goes to<input type="email" name="general_email" value="${esc(site.general_email ?? '')}" placeholder="name@warsawbands.org"></label>
          <div style="display:grid;grid-template-columns:1fr auto;gap:6px 12px;margin-top:12px;font-size:13px;align-items:center">
            ${routing.map((r) => `<a href="/about/${esc(r.slug)}" style="font-weight:700">${esc(r.title)}</a><span style="font-weight:800;color:${r.contact_email ? '#2f6b3a' : '#9b1c1c'}">${r.contact_email ? '✓ Set' : 'Missing — add on page'}</span>`).join('')}
          </div>
          <p class="mnote" style="font-weight:700;color:${mail ? '#2f6b3a' : '#8a3409'}">${mail ? '● Cloudflare Email Sending connected' : '● Email sending not set up yet — the contact form can’t send messages until it is. See the README to turn it on.'}</p>
        </div>
        <button class="btn btn-ink btn-sm" type="submit" style="align-self:flex-start">Save settings</button>
      </form>`;
    el.querySelector<HTMLFormElement>('[data-settings]')!.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target as HTMLFormElement);
      try { await api('settings-save', { site: Object.fromEntries(fd) }); alert('Settings saved.'); } catch (x) { alert((x as Error).message); }
    });
  },
};
