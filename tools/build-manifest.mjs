#!/usr/bin/env node
// Builds magazines.json from every PDF in data/.
// Run locally with:  node tools/build-manifest.mjs
// The GitHub Actions workflow runs it automatically on every push.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = path.join(root, 'data');

function titleFromName(name) {
  return name
    .replace(/\.pdf$/i, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\p{Ll}/gu, (c) => c.toUpperCase());
}

function publishedDate(rel, stat) {
  // Prefer the date the file was first committed; fall back to its modified time.
  try {
    const out = execFileSync('git', ['log', '--diff-filter=A', '--follow', '--format=%cI', '--', rel], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      .trim().split('\n').filter(Boolean);
    if (out.length) return out[out.length - 1];
  } catch { /* not a git checkout */ }
  return stat.mtime.toISOString();
}

let files = [];
try {
  files = readdirSync(dataDir).filter((f) => /\.pdf$/i.test(f));
} catch { /* no data dir yet */ }

const magazines = files.map((name) => {
  const rel = `data/${name}`;
  const stat = statSync(path.join(dataDir, name));
  const base = name.replace(/\.pdf$/i, '');
  const counts = [...readFileSync(path.join(dataDir, name), 'latin1').matchAll(/\/Count (\d+)/g)].map((x) => +x[1]);
  const coverFile = path.join(root, 'covers', `${base}.jpg`);
  if (!existsSync(coverFile)) {
    try {   // cover picture for the plain-HTML shelf (needs poppler's pdftoppm; skipped if it isn't installed)
      mkdirSync(path.dirname(coverFile), { recursive: true });
      execFileSync('pdftoppm', ['-jpeg', '-jpegopt', 'quality=82', '-r', '60', '-f', '1', '-l', '1', '-singlefile', path.join(dataDir, name), coverFile.replace(/\.jpg$/, '')], { stdio: 'ignore' });
    } catch { /* no pdftoppm */ }
  }
  const cover = existsSync(coverFile) ? `covers/${base}.jpg` : '';
  return { file: rel, name, title: titleFromName(name), pages: counts.length ? Math.max(...counts) : 0, cover, size: stat.size, date: publishedDate(rel, stat) };
}).sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.name.localeCompare(a.name, undefined, { numeric: true }));

writeFileSync(path.join(root, 'magazines.json'), JSON.stringify({ generated: new Date().toISOString(), magazines }, null, 2) + '\n');
console.log(`magazines.json: ${magazines.length} issue(s)`);
for (const m of magazines) console.log(`  - ${m.title}  (${m.file})`);

// Plain-HTML shelf for browsers that can't run the app (app.js replaces it when it runs)
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const mb = (b) => (b < 1048576 ? `${Math.round(b / 1024)} KB` : `${(b / 1048576).toFixed(1)} MB`);
const href = (f) => f.split('/').map(encodeURIComponent).join('/');
const cards = magazines.map((m) => `        <li class="card"><a class="cover" href="${esc(href(m.file))}">${m.cover ? `<img src="${esc(href(m.cover))}" alt="">` : `<span class="cover-ph">${esc(m.title)}</span>`}</a>
          <div class="meta"><h3>${esc(m.title)}</h3><p class="sub">${[m.pages ? `${m.pages} pages` : '', mb(m.size)].filter(Boolean).map(esc).join(' · ')}</p>
          <div class="actions"><a class="btn primary" href="${esc(href(m.file))}"><span class="lbl">Read</span></a></div></div></li>`).join('\n');
const indexPath = path.join(root, 'index.html');
const html = readFileSync(indexPath, 'utf8');
const next = html.replace(/(<!-- shelf:start -->)[\s\S]*?(<!-- shelf:end -->)/, `$1\n${cards}\n        $2`);
if (next !== html) writeFileSync(indexPath, next);
