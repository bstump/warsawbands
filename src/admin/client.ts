/* Progressive enhancements for the admin: menu toggle, photo uploads, confirmations, unsaved-changes guard. */

export async function upload(file: File): Promise<string> {
  const fd = new FormData();
  fd.append('file', file);
  const res = await fetch('/api/admin/upload', { method: 'POST', body: fd });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Upload failed. Try again.');
  return data.url as string;
}

const $$ = <T extends Element = HTMLElement>(sel: string, root: ParentNode = document) => [...root.querySelectorAll<T>(sel)] as T[];

/* mobile menu */
const toggle = document.getElementById('navToggle');
const setNav = (open: boolean) => { document.body.classList.toggle('nav-open', open); toggle?.setAttribute('aria-expanded', String(open)); };
toggle?.addEventListener('click', (e) => { e.stopPropagation(); setNav(!document.body.classList.contains('nav-open')); });
document.addEventListener('click', (e) => {
  if (document.body.classList.contains('nav-open') && !(e.target as HTMLElement).closest('#side')) setNav(false);
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setNav(false); });

/* unsaved changes guard */
let dirty = false;
$$<HTMLFormElement>('form[data-guard]').forEach((f) => {
  f.addEventListener('input', () => (dirty = true));
  f.addEventListener('change', () => (dirty = true));
  f.addEventListener('submit', () => (dirty = false));
});
window.addEventListener('beforeunload', (e) => { if (dirty) { e.preventDefault(); } });
export const markDirty = () => (dirty = true);

/* confirm before destructive actions */
document.addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>('[data-confirm]');
  if (b && !confirm(b.dataset.confirm!)) { e.preventDefault(); e.stopPropagation(); }
  else if (b) dirty = false;
}, true);

/* single photo fields */
$$('[data-image-field]').forEach((wrap) => {
  const input = wrap.querySelector<HTMLInputElement>('input[type=hidden]')!;
  const file = wrap.querySelector<HTMLInputElement>('input[type=file]')!;
  const preview = wrap.querySelector<HTMLElement>('.preview')!;
  const remove = wrap.querySelector<HTMLButtonElement>('[data-remove]')!;
  const pick = wrap.querySelector<HTMLButtonElement>('[data-pick]')!;
  const err = wrap.querySelector<HTMLElement>('.error-text')!;
  const show = (url: string) => {
    input.value = url;
    preview.style.backgroundImage = url ? `url("${url}")` : '';
    preview.classList.toggle('has', !!url);
    remove.hidden = !url;
    pick.textContent = url ? 'Replace photo' : 'Upload photo';
    dirty = true;
  };
  remove.hidden = !input.value;
  pick.addEventListener('click', () => file.click());
  remove.addEventListener('click', () => show(''));
  file.addEventListener('change', async () => {
    const f = file.files?.[0]; file.value = '';
    if (!f) return;
    wrap.classList.add('busy'); err.hidden = true; pick.disabled = true;
    try { show(await upload(f)); } catch (x) { err.textContent = (x as Error).message; err.hidden = false; }
    finally { wrap.classList.remove('busy'); pick.disabled = false; }
  });
});

/* event photo gallery: new uploads are saved with the form */
$$('[data-gallery]').forEach((wrap) => {
  const list = wrap.querySelector<HTMLElement>('.gallery')!;
  const file = wrap.querySelector<HTMLInputElement>('input[type=file]')!;
  const tpl = wrap.querySelector<HTMLTemplateElement>('template')!;
  const status = wrap.querySelector<HTMLElement>('[data-status]')!;
  wrap.querySelector('[data-pick]')!.addEventListener('click', () => file.click());
  list.addEventListener('change', (e) => {
    const cb = e.target as HTMLInputElement;
    if (cb.name === 'media_remove') cb.closest('.item')?.classList.toggle('removed', cb.checked);
  });
  file.addEventListener('change', async () => {
    const files = [...(file.files || [])]; file.value = '';
    let done = 0;
    for (const f of files) {
      status.textContent = `Uploading ${done + 1} of ${files.length}…`;
      try {
        const url = await upload(f);
        const node = tpl.content.firstElementChild!.cloneNode(true) as HTMLElement;
        node.querySelector('img')!.src = url;
        node.querySelector<HTMLInputElement>('input[name=new_media]')!.value = url;
        node.querySelector('[data-drop]')!.addEventListener('click', () => node.remove());
        list.appendChild(node); dirty = true; done++;
      } catch (x) { status.textContent = `${f.name}: ${(x as Error).message}`; return; }
    }
    status.textContent = done ? `${done} photo${done > 1 ? 's' : ''} added. Click Save to keep them.` : '';
  });
});

/* time TBD disables the time input */
$$<HTMLInputElement>('input[data-tbd]').forEach((cb) => {
  const time = document.getElementById(cb.dataset.tbd!) as HTMLInputElement;
  const sync = () => { time.disabled = cb.checked; time.required = !cb.checked; };
  cb.addEventListener('change', sync); sync();
});

/* new pages: slug follows the title until edited */
$$<HTMLInputElement>('input[data-slug-from]').forEach((slug) => {
  const title = document.getElementById(slug.dataset.slugFrom!) as HTMLInputElement;
  let touched = !!slug.value;
  slug.addEventListener('input', () => (touched = true));
  title.addEventListener('input', () => {
    if (touched) return;
    slug.value = title.value.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
  });
});

/* rich text editors load only where needed */
if (document.querySelector('textarea[data-editor]')) import('./editor').then((m) => m.mountEditors());
