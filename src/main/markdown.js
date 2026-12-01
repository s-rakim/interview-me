'use strict';
// Markdown → HTML with syntax highlighting and LaTeX math, done in the main
// process (Node can load marked, highlight.js and KaTeX directly). The
// renderer sanitises the HTML with DOMPurify before inserting it, and loads
// KaTeX's stylesheet and fonts from app://local/vendor/katex/.
//
// Math delimiters: $…$ and \(…\) inline; $$…$$ and \[…\] for display.
// Math is tokenised before Markdown sees it, so the _ and * inside an
// equation are not turned into italics. Prices such as "$5 and $10" stay text:
// inline $ math must not start or end with a space or be followed by a digit.
const { Marked } = require('marked');
const hljs = require('highlight.js');
const katex = require('katex');

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function tex(source, displayMode) {
  try {
    return katex.renderToString(source, {
      displayMode,
      output: 'html',
      throwOnError: false, // a typo shows the raw TeX in red instead of breaking the answer
      strict: 'ignore',
      trust: false, // no \href, \includegraphics or raw HTML from model output
      maxExpand: 1000,
    });
  } catch {
    return `<code class="math-fallback">${escapeHtml(source)}</code>`;
  }
}

const mathBlock = {
  name: 'mathBlock',
  level: 'block',
  // Only interrupt a paragraph where a line starts with $$ or \[.
  start(src) {
    const m = src.match(/(^|\n)[ \t]*(\$\$|\\\[)/);
    return m ? m.index + m[1].length : undefined;
  },
  tokenizer(src) {
    const m = /^[ \t]*(?:\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\])[ \t]*(?:\n+|$)/.exec(src);
    if (m) return { type: 'mathBlock', raw: m[0], text: (m[1] ?? m[2]).trim() };
    return undefined;
  },
  renderer(token) {
    return `<div class="math-display">${tex(token.text, true)}</div>\n`;
  },
};

const mathInline = {
  name: 'mathInline',
  level: 'inline',
  start(src) {
    const m = src.match(/(?<!\\)\$|\\\(|\\\[/);
    return m ? m.index : undefined;
  },
  tokenizer(src) {
    let m;
    if ((m = /^\$\$([\s\S]+?)\$\$/.exec(src))) return { type: 'mathInline', raw: m[0], text: m[1].trim(), display: true };
    if ((m = /^\\\[([\s\S]+?)\\\]/.exec(src))) return { type: 'mathInline', raw: m[0], text: m[1].trim(), display: true };
    if ((m = /^\\\(([\s\S]+?)\\\)/.exec(src))) return { type: 'mathInline', raw: m[0], text: m[1].trim(), display: false };
    if ((m = /^\$(?![\s$])((?:\\.|[^\\$\n])+?)(?<!\s)\$(?!\d)/.exec(src))) return { type: 'mathInline', raw: m[0], text: m[1], display: false };
    return undefined;
  },
  renderer(token) {
    return token.display ? `<span class="math-display">${tex(token.text, true)}</span>` : tex(token.text, false);
  },
};

const marked = new Marked({ gfm: true, breaks: true });
marked.use({ extensions: [mathBlock, mathInline] });
marked.use({
  renderer: {
    code(token) {
      const lang = String(token.lang || '').split(/\s/)[0].toLowerCase();
      if (lang === 'math') {
        // A ```math fence is an equation; ```latex stays as source code to copy.
        return `<div class="math-display">${tex(token.text, true)}</div>\n`;
      }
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
