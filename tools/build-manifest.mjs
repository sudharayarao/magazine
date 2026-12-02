#!/usr/bin/env node
// Builds magazines.json from every PDF in data/ and its subfolders (one shelf per subfolder).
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

// Every PDF directly in data/ goes on the main shelf. Every subfolder of data/
// is a shelf of its own (a series): its issues are listed in file-name order,
// and an optional data/<folder>/shelf.json gives it a title and a subtitle:
//   { "title": "…", "subtitle": "…" }
function pdfsIn(dir) {
  try { return readdirSync(dir).filter((f) => /\.pdf$/i.test(f)); } catch { return []; }
}
function issue(shelf, name) {
  const rel = shelf ? `data/${shelf}/${name}` : `data/${name}`;
  const abs = path.join(root, rel);
  const stat = statSync(abs);
  const base = name.replace(/\.pdf$/i, '');
  const counts = [...readFileSync(abs, 'latin1').matchAll(/\/Count (\d+)/g)].map((x) => +x[1]);
  const coverRel = shelf ? `covers/${shelf}/${base}.jpg` : `covers/${base}.jpg`;
  const coverFile = path.join(root, coverRel);
  if (!existsSync(coverFile)) {
    try {   // cover picture for the plain-HTML shelf (needs poppler's pdftoppm; skipped if it isn't installed)
      mkdirSync(path.dirname(coverFile), { recursive: true });
      execFileSync('pdftoppm', ['-jpeg', '-jpegopt', 'quality=82', '-r', '60', '-f', '1', '-l', '1', '-singlefile', abs, coverFile.replace(/\.jpg$/, '')], { stdio: 'ignore' });
    } catch { /* no pdftoppm */ }
  }
  const cover = existsSync(coverFile) ? coverRel : '';
  return { file: rel, name, title: titleFromName(name), shelf, pages: counts.length ? Math.max(...counts) : 0, cover, size: stat.size, date: publishedDate(rel, stat) };
}
const newestFirst = (a, b) => (b.date || '').localeCompare(a.date || '') || b.name.localeCompare(a.name, undefined, { numeric: true });

const shelves = [];
let folders = [];
try { folders = readdirSync(dataDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { /* no data dir yet */ }
for (const folder of folders) {
  const items = pdfsIn(path.join(dataDir, folder)).map((n) => issue(folder, n))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  if (!items.length) continue;
  let meta = {};
  try { meta = JSON.parse(readFileSync(path.join(dataDir, folder, 'shelf.json'), 'utf8')); } catch { /* no shelf.json */ }
  shelves.push({ id: folder, title: meta.title || titleFromName(folder), subtitle: meta.subtitle || '', items });
}
const loose = pdfsIn(dataDir).map((n) => issue('', n)).sort(newestFirst);
if (loose.length) shelves.push({ id: '', title: shelves.length ? 'Single issues' : 'All issues', subtitle: '', items: loose });
// Shelves with the newest issue come first
const newest = (sh) => sh.items.reduce((m, x) => ((x.date || '') > m ? x.date : m), '');
shelves.sort((a, b) => newest(b).localeCompare(newest(a)));
const magazines = shelves.flatMap((sh) => sh.items);

writeFileSync(path.join(root, 'magazines.json'), JSON.stringify({ generated: new Date().toISOString(), shelves: shelves.map(({ items, ...sh }) => ({ ...sh, count: items.length })), magazines }, null, 2) + '\n');
console.log(`magazines.json: ${magazines.length} issue(s) on ${shelves.length} shelf/shelves`);
for (const sh of shelves) { console.log(`  [${sh.title}]`); for (const m of sh.items) console.log(`    - ${m.title}  (${m.file})`); }

// Plain-HTML shelf for browsers that can't run the app (app.js replaces it when it runs)
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const mb = (b) => (b < 1048576 ? `${Math.round(b / 1024)} KB` : `${(b / 1048576).toFixed(1)} MB`);
const href = (f) => f.split('/').map(encodeURIComponent).join('/');
const card = (m) => `        <li class="card"><a class="cover" href="${esc(href(m.file))}">${m.cover ? `<img src="${esc(href(m.cover))}" alt="">` : `<span class="cover-ph">${esc(m.title)}</span>`}</a>
          <div class="meta"><h3>${esc(m.title)}</h3><p class="sub">${[m.pages ? `${m.pages} pages` : '', mb(m.size)].filter(Boolean).map(esc).join(' · ')}</p>
          <div class="actions"><a class="btn primary" href="${esc(href(m.file))}"><span class="lbl">Read</span></a></div></div></li>`;
const cards = shelves.map((sh) => `      <section class="shelf">
      <div class="shelf-head"><div><h2>${esc(sh.title)}</h2>${sh.subtitle ? `<p class="shelf-sub">${esc(sh.subtitle)}</p>` : ''}</div><span class="count">${sh.items.length} issue${sh.items.length > 1 ? 's' : ''}</span></div>
      <ul class="grid">
${sh.items.map(card).join('\n')}
      </ul>
      </section>`).join('\n');
const indexPath = path.join(root, 'index.html');
const html = readFileSync(indexPath, 'utf8');
const next = html.replace(/(<!-- shelf:start -->)[\s\S]*?(<!-- shelf:end -->)/, `$1\n${cards}\n        $2`);
if (next !== html) writeFileSync(indexPath, next);
