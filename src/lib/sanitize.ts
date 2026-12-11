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
// Includes every element whose content the parser treats as raw text (xmp, plaintext, noembed, …): unwrapping one of
// those would turn its text back into live HTML that was never checked.
const DROP = new Set(['script', 'style', 'noscript', 'template', 'object', 'embed', 'form', 'input', 'button', 'select', 'textarea', 'svg', 'math', 'head', 'title', 'meta', 'link', 'base',
  'xmp', 'plaintext', 'noembed', 'noframes', 'listing', 'frameset', 'frame', 'applet', 'audio', 'video', 'canvas', 'dialog', 'portal']);
const RENAME: Record<string, string> = { h1: 'h2', h5: 'h4', h6: 'h4' };

/** Attribute values come back with entities still encoded (&#106;avascript:), so decode them before checking. */
const NAMED: Record<string, string> = { colon: ':', tab: '\t', newline: '\n', sol: '/', lpar: '(', rpar: ')', period: '.', amp: '&', nbsp: ' ', quot: '"', apos: "'", num: '#', quest: '?' };
const decode = (v: string) => v
  .replace(/&#x0*([0-9a-f]+);?/gi, (_, h) => String.fromCodePoint(Math.min(parseInt(h, 16), 0x10ffff)))
  .replace(/&#0*([0-9]+);?/g, (_, d) => String.fromCodePoint(Math.min(parseInt(d, 10), 0x10ffff)))
  .replace(/&([a-z]+);?/gi, (m, n) => NAMED[n.toLowerCase()] ?? m);
const safeUrl = (v: string, img = false) => {
  const s = decode(decode(v)).trim().replace(/[\u0000-\u0020\u007f-\u009f\s]+/g, '');
  // An entity we don't know before the first : / ? or # could hide a scheme: refuse it.
  if (/&[a-z0-9#]+;?/i.test(s.split(/[/?#]/)[0])) return false;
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
        if (tag === 'iframe' && !isYouTube(decode(el.getAttribute('src') || ''))) { el.remove(); return; }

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
        if (tag === 'iframe') el.setAttribute('allow', 'accelerometer; encrypted-media; gyroscope; picture-in-picture');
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
