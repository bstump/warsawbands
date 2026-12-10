/* Rich text editor (Tiptap), mounted in place on the page for signed-in editors.
   mountInline(el, onChange) turns an element's HTML into an editable area with a sticky toolbar. */
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import Image from '@tiptap/extension-image';
import TextAlign from '@tiptap/extension-text-align';
import Youtube from '@tiptap/extension-youtube';
import { upload } from './api';

const I = {
  ul: '<svg viewBox="0 0 16 16" fill="currentColor"><circle cx="2.5" cy="4" r="1.3"/><circle cx="2.5" cy="8" r="1.3"/><circle cx="2.5" cy="12" r="1.3"/><rect x="5.5" y="3.3" width="9" height="1.4"/><rect x="5.5" y="7.3" width="9" height="1.4"/><rect x="5.5" y="11.3" width="9" height="1.4"/></svg>',
  ol: '<svg viewBox="0 0 16 16" fill="currentColor"><text x="0" y="5.6" font-size="5.5" font-family="sans-serif">1</text><text x="0" y="9.6" font-size="5.5" font-family="sans-serif">2</text><text x="0" y="13.6" font-size="5.5" font-family="sans-serif">3</text><rect x="5.5" y="3.3" width="9" height="1.4"/><rect x="5.5" y="7.3" width="9" height="1.4"/><rect x="5.5" y="11.3" width="9" height="1.4"/></svg>',
  left: '<svg viewBox="0 0 16 16" fill="currentColor"><rect x="1" y="3" width="14" height="1.4"/><rect x="1" y="7" width="9" height="1.4"/><rect x="1" y="11" width="12" height="1.4"/></svg>',
  center: '<svg viewBox="0 0 16 16" fill="currentColor"><rect x="1" y="3" width="14" height="1.4"/><rect x="3.5" y="7" width="9" height="1.4"/><rect x="2" y="11" width="12" height="1.4"/></svg>',
  link: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M6.5 9.5l3-3M7 4.5l1-1a2.8 2.8 0 014 4l-1 1M9 11.5l-1 1a2.8 2.8 0 01-4-4l1-1"/></svg>',
  image: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="1.5" y="2.5" width="13" height="11" rx="1.5"/><circle cx="5.5" cy="6" r="1.4"/><path d="M2 12l4-4 3 3 2-2 3 3"/></svg>',
  video: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="1.5" y="3" width="13" height="10" rx="2.5"/><path d="M6.5 5.8v4.4L10.3 8z" fill="currentColor"/></svg>',
  hr: '<svg viewBox="0 0 16 16" fill="currentColor"><rect x="1" y="7.3" width="14" height="1.4"/></svg>',
  undo: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M5 3L2 6l3 3"/><path d="M2.5 6H10a4 4 0 010 8H7"/></svg>',
  redo: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M11 3l3 3-3 3"/><path d="M13.5 6H6a4 4 0 000 8h3"/></svg>',
};

type Btn = [key: string, label: string, title: string];
const BUTTONS: (Btn | '|')[] = [
  ['bold', '<b>B</b>', 'Bold'], ['italic', '<i>I</i>', 'Italic'], ['underline', '<u>U</u>', 'Underline'], '|',
  ['h2', 'H2', 'Heading'], ['h3', 'H3', 'Subheading'], ['p', '¶', 'Normal text'], '|',
  ['ul', I.ul, 'Bulleted list'], ['ol', I.ol, 'Numbered list'], ['quote', '❝', 'Quote'], '|',
  ['left', I.left, 'Align left'], ['center', I.center, 'Align center'], '|',
  ['link', I.link, 'Link'], ['image', I.image, 'Insert photo'], ['video', I.video, 'Embed YouTube video'], ['hr', I.hr, 'Divider line'], '|',
  ['undo', I.undo, 'Undo'], ['redo', I.redo, 'Redo'],
];

export function mountInline(host: HTMLElement, onChange: (html: string) => void) {
  const initial = host.innerHTML;
  const proseClass = host.className;
  const wrap = document.createElement('div');
  wrap.className = 'rte';
  wrap.innerHTML = `
    <div class="rte-bar" role="toolbar" aria-label="Formatting">${BUTTONS.map((b) => b === '|' ? '<span class="sep"></span>'
      : `<button type="button" data-k="${b[0]}" title="${b[2]}" aria-label="${b[2]}">${b[1]}</button>`).join('')}</div>
    <div class="rte-pop" data-pop="link" hidden><input type="text" inputmode="url" autocomplete="off" placeholder="Paste a link (https://…) and press Enter. Leave empty to remove." aria-label="Link address"><button type="button" class="btn btn-primary btn-sm" data-apply>Apply</button><button type="button" class="btn btn-ghost btn-sm" data-cancel>Cancel</button></div>
    <div class="rte-pop" data-pop="video" hidden><input type="text" inputmode="url" autocomplete="off" placeholder="Paste a YouTube link and press Enter" aria-label="YouTube link"><button type="button" class="btn btn-primary btn-sm" data-apply>Embed</button><button type="button" class="btn btn-ghost btn-sm" data-cancel>Cancel</button></div>
    <div class="rte-busy" role="status" hidden></div>
    <div class="rte-area"></div>
    <input type="file" accept="image/*" hidden>`;
  host.innerHTML = '';
  host.classList.add('rte-host');
  host.append(wrap);

  const editor = new Editor({
    element: wrap.querySelector<HTMLElement>('.rte-area')!,
    extensions: [
      StarterKit.configure({
        heading: { levels: [2, 3, 4] },
        code: false,
        codeBlock: false,
        link: { openOnClick: false, autolink: true, defaultProtocol: 'https', HTMLAttributes: { target: null, rel: null } },
      }),
      Image.configure({ inline: false }),
      TextAlign.configure({ types: ['heading', 'paragraph'] }),
      Youtube.configure({ nocookie: true, width: 640, height: 360 }),
    ],
    content: initial.replace(/<(\/?)h1\b/gi, '<$1h2'),
    editorProps: { attributes: { class: proseClass.replace('rte-host', ''), 'aria-label': 'Page text', role: 'textbox', 'aria-multiline': 'true' } },
  });
  // The editor rewrites the page's HTML into its own form as it loads, so compare against that,
  // not the original: just clicking in and out must not save a draft.
  const html = () => (editor.isEmpty ? '' : editor.getHTML());
  let last = html();
  const emit = () => { const h = html(); if (h !== last) { last = h; onChange(h); } };
  let timer = 0;
  editor.on('update', () => { clearTimeout(timer); timer = window.setTimeout(emit, 1200); });
  editor.on('blur', () => { clearTimeout(timer); emit(); });

  const busy = wrap.querySelector<HTMLElement>('.rte-busy')!;
  const file = wrap.querySelector<HTMLInputElement>('input[type=file]')!;
  const pops = { link: wrap.querySelector<HTMLElement>('[data-pop=link]')!, video: wrap.querySelector<HTMLElement>('[data-pop=video]')! };
  const closePops = () => Object.values(pops).forEach((p) => (p.hidden = true));
  const openPop = (k: 'link' | 'video', value = '') => {
    closePops(); const p = pops[k]; p.hidden = false;
    const inp = p.querySelector('input')!; inp.value = value; inp.focus();
  };
  Object.values(pops).forEach((p) => {
    p.querySelector('[data-cancel]')!.addEventListener('click', () => { closePops(); editor.commands.focus(); });
    p.querySelector('[data-apply]')!.addEventListener('click', () => apply[p.dataset.pop as 'link' | 'video']());
    p.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); closePops(); editor.commands.focus(); }
      // Enter applies instead of submitting the surrounding page form.
      if (e.key === 'Enter') { e.preventDefault(); apply[p.dataset.pop as 'link' | 'video'](); }
    });
  });
  const applyLink = () => {
    const href = pops.link.querySelector('input')!.value.trim();
    const chain = editor.chain().focus().extendMarkRange('link');
    (href ? chain.setLink({ href: /^(https?:|mailto:|tel:|\/|#)/i.test(href) ? href : `https://${href}` }) : chain.unsetLink()).run();
    closePops();
  };
  const applyVideo = () => {
    const src = pops.video.querySelector('input')!.value.trim();
    if (src && !editor.commands.setYoutubeVideo({ src })) { busy.textContent = 'That doesn’t look like a YouTube link.'; busy.hidden = false; return; }
    busy.hidden = true; closePops(); editor.commands.focus();
  };
  const apply = { link: applyLink, video: applyVideo };

  file.addEventListener('change', async () => {
    const f = file.files?.[0]; file.value = '';
    if (!f) return;
    busy.textContent = 'Uploading photo…'; busy.hidden = false;
    try {
      const src = await upload(f);
      editor.chain().focus().setImage({ src, alt: f.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ') }).run();
      busy.hidden = true;
    } catch (x) { busy.textContent = (x as Error).message; }
  });

  const run: Record<string, () => void> = {
    bold: () => editor.chain().focus().toggleBold().run(),
    italic: () => editor.chain().focus().toggleItalic().run(),
    underline: () => editor.chain().focus().toggleUnderline().run(),
    h2: () => editor.chain().focus().toggleHeading({ level: 2 }).run(),
    h3: () => editor.chain().focus().toggleHeading({ level: 3 }).run(),
    p: () => editor.chain().focus().setParagraph().run(),
    ul: () => editor.chain().focus().toggleBulletList().run(),
    ol: () => editor.chain().focus().toggleOrderedList().run(),
    quote: () => editor.chain().focus().toggleBlockquote().run(),
    left: () => editor.chain().focus().setTextAlign('left').run(),
    center: () => editor.chain().focus().setTextAlign('center').run(),
    link: () => openPop('link', editor.getAttributes('link').href || ''),
    image: () => file.click(),
    video: () => openPop('video'),
    hr: () => editor.chain().focus().setHorizontalRule().run(),
    undo: () => editor.chain().focus().undo().run(),
    redo: () => editor.chain().focus().redo().run(),
  };
  const bar = wrap.querySelector<HTMLElement>('.rte-bar')!;
  bar.addEventListener('mousedown', (e) => { if ((e.target as HTMLElement).closest('button')) e.preventDefault(); });
  bar.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-k]');
    if (b) run[b.dataset.k!]();
  });

  const active: Record<string, () => boolean> = {
    bold: () => editor.isActive('bold'), italic: () => editor.isActive('italic'), underline: () => editor.isActive('underline'),
    h2: () => editor.isActive('heading', { level: 2 }), h3: () => editor.isActive('heading', { level: 3 }),
    ul: () => editor.isActive('bulletList'), ol: () => editor.isActive('orderedList'), quote: () => editor.isActive('blockquote'),
    center: () => editor.isActive({ textAlign: 'center' }), link: () => editor.isActive('link'),
  };
  const btns = [...bar.querySelectorAll<HTMLButtonElement>('button[data-k]')];
  const refresh = () => btns.forEach((b) => {
    const k = b.dataset.k!;
    if (active[k]) { const on = active[k](); b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); }
    if (k === 'undo') b.disabled = !editor.can().undo();
    if (k === 'redo') b.disabled = !editor.can().redo();
  });
  editor.on('transaction', refresh);
  refresh();

  editor.commands.focus('end');
  return editor;
}
