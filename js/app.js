import { marked } from '../vendor/marked.js';
import DOMPurify from '../vendor/purify.js';
import { store, meta, snapshots } from './db.js';
import { blankNote, cleanTags, serialize, parse } from './format.js';
import { merge } from './merge.js';
import { sync, pathOf } from './sync.js';
import { github } from './github.js';
import { select, group, facets, terms, monthName } from './query.js';
import { exportZip, readFiles, importNotes } from './backup.js';

const $ = id => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const when = iso => { const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }); };

const f = { view: 'all', q: '', cats: new Set(), tags: new Set(), month: '', sort: 'modified', group: 'none', dateField: 'modified' };
let notes = [];
let settings = null;
const channel = new BroadcastChannel('knowledge-archive');

/* ---------- editor ---------- */
let open = null;          // the note as last loaded or saved (the merge base for edits here)
let tags = [];
let edits = 0, savedEdits = 0, saveTimer, chain = Promise.resolve();
let mode = 'write';

const fields = () => ({ title: $('title').value, category: $('category').value.trim(), body: $('body').value, tags: [...tags] });
const isDirty = () => open && edits !== savedEdits;

function fill(note) {
  const set = (id, v) => {
    const input = $(id);
    if (input.value === v) return;
    const focused = document.activeElement === input, at = input.selectionStart;
    input.value = v;
    if (focused) input.setSelectionRange(at, at);
  };
  set('title', note.title); set('category', note.category); set('body', note.body);
  tags = [...note.tags];
  drawTags(); drawNoteState(note);
  if (mode !== 'write') drawPreview();
}

function drawTags() {
  $('tags').querySelectorAll('button').forEach(b => b.remove());
  for (const t of tags) $('tagInput').before(el('button', { type: 'button', textContent: `${t} ×`, ariaLabel: `Remove tag ${t}`,
    onclick: () => { tags = tags.filter(x => x !== t); drawTags(); changed(); } }));
}

function drawNoteState(n) {
  $('fav').textContent = n.favorite ? '★' : '☆';
  $('fav').ariaPressed = n.favorite;
  $('pin').textContent = n.pinned ? 'Pinned' : 'Pin';
  $('pin').ariaPressed = n.pinned;
  $('trash').textContent = n.deleted ? 'Restore' : 'Delete';
  $('dates').textContent = `Created ${when(n.created)} · Modified ${when(n.modified)}`;
  $('history').hidden = !(settings && n.base);
  if (settings) $('history').href = `https://github.com/${settings.repo}/commits/${settings.branch}/${pathOf(n.id)}`;
}

function drawPreview() {
  $('preview').innerHTML = DOMPurify.sanitize(marked.parse($('body').value, { gfm: true, breaks: true }), { FORBID_TAGS: ['style', 'form', 'button'] });
  $('preview').querySelectorAll('a[href]').forEach(a => { a.target = '_blank'; a.rel = 'noopener'; });
  $('preview').querySelectorAll('input').forEach(i => { i.disabled = true; });
}

function setMode(m) {
  mode = m;
  $('note').dataset.view = m;
  document.querySelectorAll('[data-mode]').forEach(b => b.ariaPressed = b.dataset.mode === m);
  if (m !== 'write') drawPreview();
}

function changed() {
  edits++;
  $('saved').textContent = 'Saving…';
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, 300);
}

// Saves run one after another so a slow one can never overwrite a later one.
function flush() {
  clearTimeout(saveTimer);
  chain = chain.then(save).catch(e => { $('saved').textContent = 'Not saved'; alert(`Could not save: ${e?.message || e}`); });
  return chain;
}

async function save() {
  if (!isDirty()) return;
  const note = open, at = edits, mine = { ...note, ...fields() };
  const touched = ['title', 'category', 'body'].some(k => mine[k] !== note[k]) || String(mine.tags) !== String(note.tags);
  if (!touched) { savedEdits = at; $('saved').textContent = 'Saved'; return; }
  mine.modified = new Date().toISOString();
  let result, merged;
  for (;;) {
    const current = await store.get(note.id);
    let next = mine, copy = null;
    merged = Boolean(current && current.rev !== note.rev);       // changed by sync or another tab
    if (merged) ({ note: next, copy } = await merge(note, mine, current));
    let ok = false;
    result = await store.update(note.id, cur => {
      if (cur?.rev !== current?.rev) return;
      ok = true;
      return { ...next, rev: (cur?.rev || 0) + 1, base: cur?.base ?? null, baseSha: cur?.baseSha ?? null };
    });
    if (!ok) continue;
    if (copy) await store.update(copy.id, cur => cur ? undefined : { ...copy, rev: 1 });
    break;
  }
  if (open !== note) return;
  savedEdits = at;
  if (merged && edits !== at) open = { ...mine, rev: -1 };       // typed during a merge: merge again
  else { open = result; if (merged) fill(result); else drawNoteState(result); }
  $('saved').textContent = 'Saved';
  await reload();
  channel.postMessage('changed');
  syncSoon();
}

async function show(id) {
  await flush();
  const note = id && await store.get(id);
  open = note || null;
  edits = savedEdits = 0;
  $('note').hidden = !open;
  $('empty').hidden = !!open;
  document.body.classList.toggle('editing', !!open);
  if (open) { $('tagInput').value = ''; fill(open); $('saved').textContent = ''; setMode(mode === 'split' || !open.body ? mode : 'preview'); }
  drawList();
}

async function newNote() {
  await flush();
  // Lives only in memory until something is typed, so no empty notes are left behind.
  open = blankNote({ category: f.cats.size === 1 ? [...f.cats][0] : '', tags: [...f.tags] });
  edits = savedEdits = 0;
  $('note').hidden = false; $('empty').hidden = true;
  document.body.classList.add('editing'); document.body.classList.remove('drawer');
  history.pushState(null, '', `#n/${open.id}`);
  $('tagInput').value = ''; fill(open); $('saved').textContent = '';
  if (mode === 'preview') setMode('write'); else setMode(mode);
  drawList();
  $('title').focus();
}

async function patch(change) {
  if (!open) return;
  await flush();
  const next = await store.update(open.id, cur => cur && { ...cur, ...change, rev: cur.rev + 1 });
  if (!next) return;                       // nothing typed yet
  open = next;
  drawNoteState(next);
  await reload();
  channel.postMessage('changed');
  syncSoon();
}

function addTag() {
  const next = cleanTags([...tags, ...$('tagInput').value.split(',')]);
  $('tagInput').value = '';
  if (String(next) !== String(tags)) { tags = next; drawTags(); changed(); }
}

/* ---------- sidebar and list ---------- */
async function reload() {
  notes = await store.getAll();
  drawSide(); drawList();
}

function navRow(label, count, pressed, onclick, rename) {
  const row = el('div', { className: 'nav' }, el('button', { ariaPressed: pressed, onclick }, label, el('span', { textContent: count ?? '' })));
  if (rename) row.append(el('button', { className: 'rename', textContent: '✎', title: `Rename ${label}`, ariaLabel: `Rename ${label}`, onclick: rename }));
  return row;
}

function drawSide() {
  const live = notes.filter(n => !n.deleted);
  const counts = { all: live.length, recent: null, favorites: live.filter(n => n.favorite).length, trash: notes.length - live.length };
  const names = { all: 'All notes', recent: 'Recent', favorites: 'Favorites', trash: 'Trash' };
  $('views').replaceChildren(...Object.keys(names).map(v => navRow(names[v], counts[v], f.view === v, () => {
    f.view = v;
    if (v === 'all') { f.cats.clear(); f.tags.clear(); f.month = ''; }
    closeDrawer(); drawSide(); drawList();
  })));

  const { cats, tags: allTags, months } = facets(notes, f.dateField);
  const toggle = (set, key) => () => { set.has(key) ? set.delete(key) : set.add(key); drawSide(); drawList(); };
  const section = (title, rows) => rows.length ? [el('h2', { textContent: title }), ...rows] : [];
  $('facets').replaceChildren(
    ...section('Categories', cats.map(c => navRow(c.label, c.count, f.cats.has(c.label), toggle(f.cats, c.label), () => rename('category', c.label)))),
    ...section('Tags', allTags.map(t => navRow(t.label, t.count, f.tags.has(t.label), toggle(f.tags, t.label), () => rename('tag', t.label)))),
    ...section(f.dateField === 'created' ? 'Created' : 'Modified', months.map(m => navRow(monthName(m.label), m.count, f.month === m.label,
      () => { f.month = f.month === m.label ? '' : m.label; closeDrawer(); drawSide(); drawList(); }))),
  );
  $('catList').replaceChildren(...cats.map(c => el('option', { value: c.label })));
  $('tagList').replaceChildren(...allTags.map(t => el('option', { value: t.label })));
}

async function rename(kind, old) {
  const value = prompt(`Rename ${kind} “${old}” to:`, old)?.trim();
  if (!value || value === old) return;
  await flush();
  const lower = old.toLowerCase();
  for (const n of await store.getAll()) {
    if (kind === 'category' ? n.category !== old : !n.tags.some(t => t.toLowerCase() === lower)) continue;
    await store.update(n.id, cur => ({ ...cur, rev: cur.rev + 1, ...(kind === 'category' ? { category: value }
      : { tags: cleanTags(cur.tags.map(t => t.toLowerCase() === lower ? value : t)) }) }));
  }
  const set = kind === 'category' ? f.cats : f.tags;
  if (set.delete(old)) set.add(value);
  await refresh(); channel.postMessage('changed'); syncSoon();
}

function highlight(text) {
  const words = terms(f.q);
  if (!words.length) return [text];
  const re = new RegExp(`(${words.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
  return text.split(re).map((part, i) => i % 2 ? el('mark', { textContent: part }) : part);
}

function excerpt(body) {
  const flat = body.replace(/[#>*_`~[\]]/g, '').replace(/\s+/g, ' ').trim();
  const hits = terms(f.q).map(w => flat.toLowerCase().indexOf(w)).filter(i => i >= 0);
  const start = hits.length ? Math.max(0, Math.min(...hits) - 40) : 0;
  return (start ? '…' : '') + flat.slice(start, start + 110);
}

function drawList() {
  const list = select(notes, f);
  const items = [];
  for (const [name, members] of group(list, f)) {
    if (name) items.push(el('h3', { textContent: name }));
    for (const n of members) {
      const details = [when(n[f.sort === 'created' ? 'created' : 'modified']), n.category, n.tags.map(t => `#${t}`).join(' ')].filter(Boolean).join(' · ');
      items.push(el('button', { className: 'item', ariaCurrent: open?.id === n.id, onclick: () => { location.hash = `n/${n.id}`; } },
        el('b', {}, n.pinned ? '📌 ' : '', n.favorite ? '★ ' : '', ...highlight(n.title || 'Untitled')),
        el('small', {}, ...highlight(excerpt(n.body))),
        el('small', {}, ...highlight(details))));
    }
  }
  if (!items.length) items.push(el('p', { className: 'none', textContent: f.q || f.cats.size || f.tags.size || f.month ? 'No notes match. Try fewer words or filters.'
    : f.view === 'trash' ? 'Trash is empty.' : f.view === 'favorites' ? 'No favorites yet.' : 'Your library is empty. Press New to write your first note.' }));
  $('results').replaceChildren(...items);

  const chip = (label, clear) => el('button', { textContent: `${label} ×`, onclick: () => { clear(); drawSide(); drawList(); } });
  $('chips').replaceChildren(
    ...(f.view === 'all' ? [] : [chip({ recent: 'Recent', favorites: 'Favorites', trash: 'Trash' }[f.view], () => { f.view = 'all'; })]),
    ...[...f.cats].map(c => chip(c, () => f.cats.delete(c))),
    ...[...f.tags].map(t => chip(`#${t}`, () => f.tags.delete(t))),
    ...(f.month ? [chip(monthName(f.month), () => { f.month = ''; })] : []));
}

const closeDrawer = () => document.body.classList.remove('drawer');

// Reload after outside changes, keeping anything being typed.
async function refresh() {
  if (isDirty()) await flush();
  else if (open) {
    const cur = await store.get(open.id);
    if (cur && cur.id === open?.id && cur.rev !== open.rev && !isDirty()) { open = cur; fill(cur); }
    else if (cur && cur.id === open.id && !isDirty()) { open = cur; drawNoteState(cur); }
  }
  await reload();
}

/* ---------- sync ---------- */
let syncTimer, running = null, lastSync = '';

function status(text) { $('status').textContent = text; $('syncMsg').textContent = text; }
const syncSoon = () => { clearTimeout(syncTimer); syncTimer = setTimeout(syncNow, 4000); if (!settings) status('Saved on this device only'); };

function syncNow() {
  if (!settings) { status('Saved on this device only'); return Promise.resolve(); }
  if (!navigator.onLine) { status('Offline. Changes are saved here and will sync later.'); return Promise.resolve(); }
  running ||= navigator.locks.request('pka-sync', async () => {
    await flush();
    status('Syncing…');
    const stats = await sync(store, github(settings));
    await refresh();
    if (stats.pulled || stats.conflicts) channel.postMessage('changed');
    lastSync = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    status(stats.conflicts ? `Synced ${lastSync}. ${stats.conflicts} conflicting edit(s) kept as “conflicted copy”.` : `Synced ${lastSync}`);
  }).catch(e => {
    status(`Not synced: ${e instanceof TypeError ? 'could not reach GitHub.' : e.message} Your notes are safe on this device.`);
  }).finally(() => { running = null; });
  return running;
}

async function connect(event) {
  event.preventDefault();
  const repo = $('repo').value.trim().replace(/^https:\/\/github\.com\//, '').replace(/(\.git)?\/?$/, '');
  const token = $('token').value.trim();
  status('Checking the repository…');
  try {
    const info = await github({ repo, token }).info();
    if (!info.private) throw new Error('That repository is public, so anyone could read your notes. Make it private first.');
    await running;
    if ((await meta.get('lastRepo')) !== repo) {          // sync history belongs to one repository
      for (const n of await store.getAll()) await store.update(n.id, c => ({ ...c, base: null, baseSha: null, rev: c.rev + 1 }));
      await meta.set('lastRepo', repo);
    }
    settings = { repo, token, branch: info.branch };
    await meta.set('settings', settings);
    await refresh();
    await syncNow();
  } catch (e) { status(e instanceof TypeError ? 'Could not reach GitHub.' : e.message); }
}

/* ---------- backup ---------- */
async function snapshot() {
  const day = new Date().toLocaleDateString('sv');
  const all = await store.getAll();
  const existing = await snapshots.all();
  if (!all.length || existing.some(s => s.day === day)) return;
  await snapshots.put({ day, files: all.map(n => [n.id, serialize(n)]) });
  for (const old of existing.map(s => s.day).sort().reverse().slice(13)) await snapshots.remove(old);
}

const report = s => `Added ${s.added}, restored ${s.restored}, kept as copies ${s.copied}, already present ${s.unchanged}.`;

async function doImport(list) {
  await flush();
  $('backupMsg').textContent = report(await importNotes(store, list));
  await refresh(); channel.postMessage('changed'); syncSoon();
}

async function openSettings() {
  closeDrawer();
  $('repo').value = settings?.repo || '';
  $('token').value = settings?.token || '';
  $('disconnect').hidden = $('syncNow').hidden = !settings;
  const snaps = (await snapshots.all()).sort((a, b) => b.day.localeCompare(a.day));
  $('snaps').replaceChildren(...snaps.map(s => el('li', {}, `${when(s.day)} · ${s.files.length} notes`,
    el('button', { textContent: 'Restore', onclick: () => doImport(s.files.map(([id, text]) => parse(text, id))) }))));
  $('settings').showModal();
}

async function exportAll() {
  await flush();
  const url = URL.createObjectURL(new Blob([exportZip(await store.getAll())], { type: 'application/zip' }));
  el('a', { href: url, download: `library-${new Date().toLocaleDateString('sv')}.zip` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/* ---------- wiring ---------- */
$('new').onclick = newNote;
$('menu').onclick = () => document.body.classList.add('drawer');
$('scrim').onclick = closeDrawer;
$('back').onclick = () => { location.hash = ''; };
$('search').oninput = e => { f.q = e.target.value; drawList(); };
$('sort').onchange = e => { f.sort = e.target.value; if (f.sort !== 'title') f.dateField = f.sort; f.month = ''; drawSide(); drawList(); };
$('group').onchange = e => { f.group = e.target.value; drawList(); };
for (const id of ['title', 'category']) $(id).oninput = changed;
$('body').oninput = () => { changed(); if (mode === 'split') drawPreview(); };
$('tagInput').onkeydown = e => {
  if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); addTag(); }
  else if (e.key === 'Backspace' && !e.target.value && tags.length) { tags.pop(); drawTags(); changed(); }
};
$('tagInput').onchange = addTag;
document.querySelectorAll('[data-mode]').forEach(b => b.onclick = () => setMode(b.dataset.mode));
$('fav').onclick = () => patch({ favorite: !open.favorite });
$('pin').onclick = () => patch({ pinned: !open.pinned });
$('trash').onclick = async () => {
  const restoring = Boolean(open.deleted);
  await patch({ deleted: restoring ? '' : new Date().toISOString() });
  if (!restoring) location.hash = '';
};
$('openSettings').onclick = openSettings;
$('closeSettings').onclick = () => $('settings').close();
$('syncForm').onsubmit = connect;
$('syncNow').onclick = syncNow;
$('disconnect').onclick = async () => { settings = null; await meta.set('settings', null); $('settings').close(); status('Saved on this device only'); };
$('export').onclick = exportAll;
$('import').onchange = async e => {
  try { await doImport(await readFiles([...e.target.files])); }
  catch (err) { $('backupMsg').textContent = `Import failed: ${err.message}`; }
  e.target.value = '';
};

window.onhashchange = () => {
  const id = location.hash.match(/^#n\/(.+)$/)?.[1];
  const target = id ? decodeURIComponent(id) : null;
  if (target !== (open?.id || null)) show(target);
};
document.addEventListener('keydown', e => {
  if (e.ctrlKey || e.metaKey || e.altKey || e.target.closest('input,textarea,select,dialog')) return;
  if (e.key === 'n') { e.preventDefault(); newNote(); }
  if (e.key === '/') { e.preventDefault(); location.hash = ''; $('search').focus(); }
});
document.addEventListener('visibilitychange', () => { flush(); syncNow(); });
window.addEventListener('pagehide', () => flush());
window.addEventListener('online', syncNow);
window.addEventListener('offline', syncNow);
channel.onmessage = refresh;
setInterval(() => { if (document.visibilityState === 'visible') { syncNow(); snapshot(); } }, 60000);

settings = await meta.get('settings') || null;
setMode('write');
await reload();
await snapshot();
navigator.storage?.persist?.();
const params = new URLSearchParams(location.search);
if (params.has('new')) { history.replaceState(null, '', location.pathname); newNote(); }
else window.onhashchange();
syncNow();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
