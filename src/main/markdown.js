'use strict';
// Markdown → HTML with syntax highlighting, done in the main process (Node can
// load marked + highlight.js directly). The renderer sanitises the HTML with
// DOMPurify before inserting it.
const { Marked } = require('marked');
const hljs = require('highlight.js');

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

const marked = new Marked({ gfm: true, breaks: true });
marked.use({
  renderer: {
    code(token) {
      const lang = String(token.lang || '').split(/\s/)[0].toLowerCase();
      let body;
      try {
        if (lang && hljs.getLanguage(lang)) body = hljs.highlight(token.text, { language: lang, ignoreIllegals: true }).value;
        else if (token.text.length < 4000) body = hljs.highlightAuto(token.text).value;
        else body = escapeHtml(token.text);
      } catch {
        body = escapeHtml(token.text);
      }
      const label = lang ? `<span class="code-lang">${escapeHtml(lang)}</span>` : '';
      return `<div class="code-block">${label}<button class="code-copy" type="button">Copy</button><pre><code class="hljs">${body}</code></pre></div>`;
    },
    html(token) {
      // Model output is untrusted: show raw HTML as text.
      return escapeHtml(token.text || token.raw || '');
    },
  },
});

function render(md) {
  try {
    return marked.parse(md || '');
  } catch {
    return `<p>${escapeHtml(md || '')}</p>`;
  }
}

module.exports = { render };
