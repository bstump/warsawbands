/**
 * Allowlist HTML sanitizer for rich text saved from the editor, built on Cloudflare's HTMLRewriter.
 * Keeps what Tiptap produces (and what the old site's content uses); strips everything else.
 */

const ALLOWED: Record<string, string[]> = {
  p: [], br: [], h2: [], h3: [], h4: [], strong: [], b: [], em: [], i: [], u: [], s: [],
  a: ['href', 'target', 'rel'],
  ul: [], ol: ['start'], li: [], blockquote: [], hr: [],
  img: ['src', 'alt', 'title', 'width', 'height'],
  figure: [], figcaption: [], span: [], div: ['data-youtube-video'],
  table: [], thead: [], tbody: [], tr: [], th: ['colspan', 'rowspan'], td: ['colspan', 'rowspan'],
  iframe: ['src', 'width', 'height', 'allowfullscreen', 'allow', 'title', 'frameborder'],
};
/** Removed together with everything inside them. */
const DROP = new Set(['script', 'style', 'noscript', 'template', 'object', 'embed', 'form', 'input', 'button', 'select', 'textarea', 'svg', 'math', 'head', 'title', 'meta', 'link', 'base']);
const RENAME: Record<string, string> = { h1: 'h2', h5: 'h4', h6: 'h4' };

const safeUrl = (v: string, img = false) => {
  const s = v.trim().replace(/[\u0000-\u001f\s]+/g, '');
  if (/^(https?:)?\/\//i.test(s) || s.startsWith('/') || s.startsWith('#')) return true;
  if (!img && /^(mailto:|tel:)/i.test(s)) return true;
  return !/^[a-z][a-z0-9+.-]*:/i.test(s); // relative URLs without a scheme
};
const isYouTube = (v: string) => /^https:\/\/(www\.)?(youtube\.com|youtube-nocookie\.com)\/embed\//i.test(v.trim());

export async function sanitizeHtml(html: string): Promise<string> {
  if (!html || !html.trim()) return '';
  const rewriter = new HTMLRewriter()
    .on('*', {
      element(el) {
        let tag = el.tagName.toLowerCase();
        if (DROP.has(tag)) { el.remove(); return; }
        if (RENAME[tag]) { el.tagName = RENAME[tag]; tag = RENAME[tag]; }
        const allowed = ALLOWED[tag];
        if (!allowed) { el.removeAndKeepContent(); return; }
        if (tag === 'iframe' && !isYouTube(el.getAttribute('src') || '')) { el.remove(); return; }

        const attrs = [...el.attributes].map(([n]) => n.toLowerCase());
        for (const name of attrs) {
          const value = el.getAttribute(name) ?? '';
          if (name === 'style') {
            const m = /text-align\s*:\s*(left|center|right|justify)/i.exec(value);
            if (m) el.setAttribute('style', `text-align: ${m[1].toLowerCase()};`); else el.removeAttribute(name);
            continue;
          }
          if (!allowed.includes(name)) { el.removeAttribute(name); continue; }
          if ((name === 'href' && !safeUrl(value)) || (name === 'src' && tag === 'img' && !safeUrl(value, true))) el.removeAttribute(name);
        }
        if (tag === 'a') {
          const target = el.getAttribute('target');
          if (target && target !== '_blank') el.removeAttribute('target');
          if (target === '_blank') el.setAttribute('rel', 'noopener noreferrer nofollow');
        }
        if (tag === 'img' && !el.getAttribute('src')) el.remove();
      },
    })
    .onDocument({ comments(c) { c.remove(); } });
  const out = await rewriter.transform(new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } })).text();
  return out.trim();
}
