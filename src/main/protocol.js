'use strict';
// Serves the UI from app://local/... instead of file://. A standard, secure
// scheme gives the renderer a real origin (needed for ES modules, AudioWorklet,
// getUserMedia permission checks) and lets us whitelist exactly which files
// can be loaded.
const path = require('path');
const { pathToFileURL } = require('url');
const { protocol, net } = require('electron');

const ROOT = path.join(__dirname, '..', '..');
const RENDERER = path.join(ROOT, 'src', 'renderer');
const VENDOR = {
  'purify.mjs': path.join(ROOT, 'node_modules', 'dompurify', 'dist', 'purify.es.mjs'),
  'hljs.css': path.join(ROOT, 'node_modules', 'highlight.js', 'styles', 'github-dark-dimmed.css'),
};
const ASSETS = path.join(ROOT, 'assets');
// KaTeX's stylesheet loads its fonts relative to itself (fonts/KaTeX_*.woff2).
const KATEX = path.join(ROOT, 'node_modules', 'katex', 'dist');

function registerScheme() {
  protocol.registerSchemesAsPrivileged([
    { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
  ]);
}

function inside(base, target) {
  const rel = path.relative(base, target);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function handle() {
  protocol.handle('app', (request) => {
    const url = new URL(request.url);
    const pathname = decodeURIComponent(url.pathname).replace(/^\/+/, '');
    let file = null;
    if (pathname.startsWith('vendor/katex/')) {
      const rel = pathname.slice('vendor/katex/'.length);
      const candidate = path.join(KATEX, rel);
      if ((rel === 'katex.min.css' || rel.startsWith('fonts/')) && inside(KATEX, candidate)) file = candidate;
    } else if (pathname.startsWith('vendor/')) file = VENDOR[pathname.slice(7)] || null;
    else if (pathname.startsWith('assets/')) {
      const candidate = path.join(ASSETS, pathname.slice(7));
      if (inside(ASSETS, candidate)) file = candidate;
    } else {
      const candidate = path.join(RENDERER, pathname);
      if (inside(RENDERER, candidate)) file = candidate;
    }
    if (!file) return new Response('Not found', { status: 404 });
    return net.fetch(pathToFileURL(file).toString());
  });
}

module.exports = { registerScheme, handle };
