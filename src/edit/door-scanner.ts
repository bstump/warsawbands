/* Door scanner (src/pages/events/[slug]/scan.astro). Camera → jsQR → check in.
   The ticket list is kept in localStorage; when the internet is down, tickets are checked against that copy and the
   check-ins wait in a queue that syncs when the connection is back. The list's time is shown in the bar, and every
   ticket prints its issued time, so staff can tell a ticket that's simply newer than the saved list. */
import jsQR from 'jsqr';

interface T { code: string; no: number; name: string; seller: string; source: 'online' | 'block'; block: string | null; sold: boolean; issued: string; in: string | null; void: boolean; part: string; type?: string }
type Q = { code: string; at: string; force: boolean };
const GREEN = { card: '#123A24', icon: '#2FBF71', text: '#CFF3DD' };
const AMBER = { card: '#3A2A08', icon: '#FFB23F', text: '#FFE2AE' };
const RED = { card: '#3D1216', icon: '#FF5A66', text: '#FFD3D7' };
const CHECK = '<path d="M5 12l5 5L20 7"/>', WARN = '<path d="M12 8v5M12 16h.01"/><circle cx="12" cy="12" r="9"/>', X = '<path d="M6 6l12 12M18 6L6 18"/>';
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const clean = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');
const no4 = (n: number) => String(n).padStart(4, '0');
const short = (n: string) => { const p = n.trim().split(/\s+/); return p.length > 1 ? `${p[0]} ${p[p.length - 1][0]}.` : n; };
const utc = (s: string) => new Date(s.includes('T') ? s : s.replace(' ', 'T') + 'Z');
const clock = (d: Date) => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const dayClock = (d: Date) => (d.toDateString() === new Date().toDateString() ? clock(d) : d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }));

export function initScanner() {
  const body = document.body, eventId = Number(body.dataset.event);
  const KEY = `wb-door:${eventId}`, QKEY = `wb-door-q:${eventId}`;
  const $ = <E extends HTMLElement>(s: string) => document.querySelector<E>(s)!;
  const video = $<HTMLVideoElement>('video'), canvas = $<HTMLCanvasElement>('canvas'), card = $('[data-card]'), hint = $('[data-hint]');
  let list: T[] = [], listAt: Date | null = null, online = navigator.onLine, muted = false;
  let types: { id: number; name: string }[] = [];
  let queue: Q[] = JSON.parse(localStorage.getItem(QKEY) || '[]');
  try { const saved = JSON.parse(localStorage.getItem(KEY) || 'null'); if (saved) { list = saved.tickets; listAt = new Date(saved.at); types = saved.types ?? []; } } catch {}

  /* sounds (browsers allow audio only after a tap; Start scanning counts) */
  let ctx: AudioContext | null = null;
  const play = (kind: 'ok' | 'warn' | 'bad') => {
    if (muted || !ctx) return;
    const tone = (f: number, start: number, len: number) => {
      const o = ctx!.createOscillator(), g = ctx!.createGain(); o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, ctx!.currentTime + start); g.gain.exponentialRampToValueAtTime(0.25, ctx!.currentTime + start + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, ctx!.currentTime + start + len);
      o.connect(g).connect(ctx!.destination); o.start(ctx!.currentTime + start); o.stop(ctx!.currentTime + start + len + 0.02);
    };
    if (kind === 'ok') tone(1320, 0, 0.12); else if (kind === 'warn') { tone(520, 0, 0.12); tone(520, 0.18, 0.12); } else tone(220, 0, 0.5);
    navigator.vibrate?.(kind === 'ok' ? 60 : [80, 60, 80]);
  };
  $('[data-mute]').addEventListener('click', (e) => { muted = !muted; const b = e.currentTarget as HTMLElement; b.textContent = muted ? '🔇' : '🔊'; b.setAttribute('aria-label', muted ? 'Sound off' : 'Sound on'); });

  /* bar */
  const drawBar = () => {
    const sold = list.filter((t) => t.sold && !t.void).length, inn = list.filter((t) => t.in && !t.void).length;
    if (list.length) $('[data-count]').textContent = `${inn} of ${sold} in`;
    $('[data-dot]').classList.toggle('off', !online);
    const when = listAt ? `List updated ${dayClock(listAt)}` : 'No saved list yet';
    $('[data-sync]').textContent = online ? `${when}${queue.length ? ` · syncing ${queue.length}` : ''}` : `Offline · ${when}${queue.length ? ` · ${queue.length} to sync` : ''}`;
  };
  const saveList = () => { localStorage.setItem(KEY, JSON.stringify({ at: listAt?.toISOString(), tickets: list, types })); drawBar(); };
  const saveQueue = () => { localStorage.setItem(QKEY, JSON.stringify(queue)); drawBar(); };

  async function refresh() {
    try {
      const r = await fetch(`/api/scan?event=${eventId}`, { cache: 'no-store' });
      if (r.status === 401) { $('[data-sync]').textContent = 'Signed out. Sign in again to sync.'; return; }
      const d = await r.json() as { at: string; tickets: T[]; types?: { id: number; name: string }[] }; list = d.tickets; listAt = new Date(d.at); types = d.types ?? []; online = true;
      for (const q of queue) { const t = list.find((x) => x.code === q.code); if (t && !t.in) t.in = q.at; }
      saveList();
    } catch { online = false; drawBar(); }
  }
  async function flush() {
    while (queue.length) {
      const q = queue[0];
      try {
        const r = await fetch('/api/scan', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ event: eventId, code: q.code, force: q.force, at: q.at }) });
        if (!r.ok && r.status !== 401) throw new Error(); if (r.status === 401) break;
        queue.shift(); saveQueue();
      } catch { online = false; drawBar(); return; }
    }
  }
  const sync = async () => { await flush(); await refresh(); };
  addEventListener('online', () => { online = true; sync(); });
  addEventListener('offline', () => { online = false; drawBar(); });
  setInterval(() => { if (navigator.onLine) sync(); }, 120000);
  drawBar(); sync();

  /* results */
  let clearTimer = 0, showing = false;
  const show = (tone: typeof GREEN, path: string, word: string, who: string, meta: string, acts = '') => {
    showing = true; clearTimeout(clearTimer);
    card.style.background = tone.card; card.style.color = tone.text;
    card.innerHTML = `<div class="row"><span class="ic" style="background:${tone.icon}"><svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="${tone.card}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg></span>
      <span><span class="word" style="color:${tone.icon}">${esc(word)}</span><span class="who">${esc(who)}</span><span class="meta">${esc(meta)}</span></span></div>${acts}`;
    card.hidden = false; hint.hidden = true;
    card.setAttribute('role', 'status');
  };
  const clear = () => { card.hidden = true; hint.hidden = false; showing = false; };
  const kind = (t: T) => (types.length > 1 && t.type ? t.type : '');
  const metaOf = (t: T) => t.source === 'online'
    ? [kind(t), t.part, `No. ${no4(t.no)}`, 'Online', t.seller ? short(t.seller) : ''].filter(Boolean).join(' · ')
    : [kind(t), `No. ${no4(t.no)} · Block ${t.block ?? '?'} · sold by ${t.seller || 'no student'}`].filter(Boolean).join(' · ');
  const whoOf = (t: T) => t.name || 'Paper ticket, no buyer on file';

  const admitted = (t: T) => {
    // A paper ticket whose sale was never recorded has no type yet: the volunteer taps the box ticked on the paper.
    const ask = t.source === 'block' && !t.type && types.length > 1 && navigator.onLine;
    show(GREEN, CHECK, 'Admitted', whoOf(t), metaOf(t), ask
      ? `<div class="acts kinds"><span>Which kind is ticked on it?</span>${types.map((y) => `<button type="button" class="b-white" data-kind="${y.id}">${esc(y.name)}</button>`).join('')}<button type="button" class="b-orange" data-next>Skip</button></div>`
      : '');
    play('ok');
    if (!ask) { clearTimer = window.setTimeout(clear, 2500); return; }
    card.querySelector('[data-next]')!.addEventListener('click', clear);
    card.querySelectorAll<HTMLButtonElement>('[data-kind]').forEach((b) => b.addEventListener('click', async () => {
      card.querySelectorAll<HTMLButtonElement>('.acts button').forEach((x) => (x.disabled = true));
      try {
        const r = await fetch('/api/scan', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ event: eventId, code: t.code, type: Number(b.dataset.kind) }) });
        if (r.ok) { t.type = types.find((y) => y.id === Number(b.dataset.kind))?.name; t.sold = true; saveList(); }
      } catch { /* offline: the ticket stays without a type */ }
      clear();
    }));
  };
  const already = (t: T, at: string) => {
    show(AMBER, WARN, 'Already used', whoOf(t), `No. ${no4(t.no)} · scanned at ${clock(utc(at))}${t.seller ? ` · ${short(t.seller)}` : ''}`,
      '<div class="acts"><button type="button" class="b-white" data-force>Let in anyway</button><button type="button" class="b-orange" data-next>Next</button></div>');
    play('warn');
    card.querySelector('[data-force]')!.addEventListener('click', () => checkIn(t.code, true));
    card.querySelector('[data-next]')!.addEventListener('click', clear);
  };
  const bad = (word: string, who: string, meta: string, code?: string) => {
    show(RED, X, word, who, meta, `<div class="acts">${code ? '<button type="button" class="b-white" data-force>Let in anyway</button>' : ''}<button type="button" class="b-orange" data-next>Next</button></div>`);
    play('bad');
    card.querySelector('[data-next]')!.addEventListener('click', clear);
    card.querySelector('[data-force]')?.addEventListener('click', () => { queue.push({ code: code!, at: new Date().toISOString(), force: true }); saveQueue(); show(GREEN, CHECK, 'Let in', `Code ${code}`, 'Saved; it syncs when the internet is back'); play('ok'); clearTimer = window.setTimeout(clear, 2500); });
  };

  async function checkIn(raw: string, force = false) {
    const code = clean(raw);
    const local = list.find((t) => t.code === code);
    const now = new Date().toISOString();
    if (navigator.onLine) {
      try {
        const r = await fetch('/api/scan', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ event: eventId, code, force }) });
        if (r.ok) {
          online = true;
          const d = await r.json() as { status: string; ticket?: T; at?: string };
          if (d.ticket) { const i = list.findIndex((t) => t.code === code); if (i >= 0) list[i] = d.ticket; else list.push(d.ticket); saveList(); }
          if (d.status === 'admitted') return admitted(d.ticket!);
          if (d.status === 'already') return already(d.ticket!, d.at!);
          if (d.status === 'void') return bad('Voided', whoOf(d.ticket!), `No. ${no4(d.ticket!.no)} · this ticket was cancelled`);
          return bad('Not a ticket', `Code ${code.slice(0, 4)}-${code.slice(4)}`, 'Not a ticket for this event');
        }
        if (r.status === 401) { $('[data-sync]').textContent = 'Signed out. Using the saved list.'; }
      } catch { /* offline: fall through to the saved list */ }
      online = false; drawBar();
    }
    // Offline: the saved list decides; the check-in waits in the queue.
    if (!local) {
      const when = listAt ? dayClock(listAt) : 'never';
      return bad('Not in this phone’s list', `Code ${code.slice(0, 4)}-${code.slice(4)}`, `List updated ${when}. If the ticket was issued after that, check it by hand.`, code);
    }
    if (local.void) return bad('Voided', whoOf(local), `No. ${no4(local.no)} · this ticket was cancelled`);
    if (local.in && !force) return already(local, local.in);
    local.in = now; saveList();
    queue.push({ code, at: now, force }); saveQueue();
    admitted(local);
  }

  /* camera */
  let lastCode = '', lastAt = 0;
  async function start() {
    ctx ??= new AudioContext(); if (ctx.state === 'suspended') ctx.resume();
    try { await (navigator as any).wakeLock?.request('screen'); } catch {}
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 } }, audio: false });
      video.srcObject = stream; await video.play();
    } catch {
      hint.textContent = 'Camera not available. Use “Find by name” to check tickets in.';
    }
    $('[data-start]').hidden = true;
    const g = canvas.getContext('2d', { willReadFrequently: true })!;
    const tick = () => {
      if (!showing && video.readyState >= 2) {
        const w = 640, h = Math.round(w * video.videoHeight / video.videoWidth) || 480;
        canvas.width = w; canvas.height = h; g.drawImage(video, 0, 0, w, h);
        const r = jsQR(g.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: 'dontInvert' });
        if (r?.data) {
          const c = clean(r.data), t = Date.now();
          if (c && (c !== lastCode || t - lastAt > 4000)) { lastCode = c; lastAt = t; checkIn(c); }
        }
      }
      setTimeout(() => requestAnimationFrame(tick), 150);
    };
    tick();
  }
  $('[data-go]').addEventListener('click', start);
  document.addEventListener('visibilitychange', async () => { if (document.visibilityState === 'visible') { try { await (navigator as any).wakeLock?.request('screen'); } catch {} } });

  /* find by name / code / number */
  const sheet = $('[data-sheet]'), qIn = $<HTMLInputElement>('[data-q]'), results = $('[data-results]');
  const draw = () => {
    const q = qIn.value.trim().toLowerCase(), qc = clean(q), qn = Number(q.replace(/^#/, ''));
    const hits = q ? list.filter((t) => t.name.toLowerCase().includes(q) || (qc.length >= 3 && t.code.includes(qc)) || (qn && t.no === qn)).slice(0, 60) : [];
    results.innerHTML = q && !hits.length ? `<li><span>No match in the saved list (updated ${listAt ? dayClock(listAt) : 'never'}).</span></li>`
      : hits.map((t) => `<li><span><strong>${esc(whoOf(t))}</strong><small>No. ${no4(t.no)} · ${esc(t.code.slice(0, 4))}-${esc(t.code.slice(4))} · ${t.source === 'online' ? 'Online' : `Block ${esc(t.block)} · ${esc(short(t.seller))}`}${t.void ? ' · Void' : ''}</small></span>${t.in ? `<span class="done">In ${clock(utc(t.in))}</span>` : t.void ? '' : `<button type="button" data-in="${esc(t.code)}">Check in</button>`}</li>`).join('');
  };
  qIn.addEventListener('input', draw);
  results.addEventListener('click', (e) => { const c = (e.target as HTMLElement).closest<HTMLElement>('[data-in]')?.dataset.in; if (c) { sheet.hidden = true; checkIn(c); } });
  $('[data-find]').addEventListener('click', () => { sheet.hidden = false; qIn.value = ''; draw(); qIn.focus(); });
  $('[data-close-sheet]').addEventListener('click', () => (sheet.hidden = true));
}
