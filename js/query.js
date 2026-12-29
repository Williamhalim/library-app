// Search, filter, sort and group. Pure functions.
const fold = s => String(s || '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

export const terms = q => (fold(q).match(/"[^"]+"|\S+/g) || []).map(t => t.replace(/"/g, '')).filter(Boolean);

export function select(notes, f) {
  const words = terms(f.q);
  let list = notes.filter(n => (f.view === 'trash') === Boolean(n.deleted));
  if (f.view === 'favorites') list = list.filter(n => n.favorite);
  if (f.cats.size) list = list.filter(n => f.cats.has(n.category));
  if (f.tags.size) list = list.filter(n => [...f.tags].every(t => n.tags.some(x => x.toLowerCase() === t.toLowerCase())));
  if (f.month) list = list.filter(n => monthKey(n[f.dateField]) === f.month);
  if (words.length) list = list.filter(n => {
    const hay = fold([n.title, n.body, n.category, ...n.tags].join('\n'));
    return words.every(w => hay.includes(w));
  });
  const by = f.sort === 'title'
    ? (a, b) => (a.title || 'Untitled').localeCompare(b.title || 'Untitled')
    : (a, b) => String(b[f.sort]).localeCompare(String(a[f.sort]));
  list.sort((a, b) => (f.view === 'all' || f.view === 'favorites' ? b.pinned - a.pinned : 0) || by(a, b));
  return f.view === 'recent' ? list.slice(0, 30) : list;
}

export function monthKey(iso) {
  const d = new Date(iso);
  return isNaN(d) ? '' : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}
export const monthName = key => key ? new Date(`${key}-15`).toLocaleDateString(undefined, { month: 'long', year: 'numeric' }) : 'No date';

export function group(list, f) {
  const groups = new Map();
  const put = (name, n) => (groups.get(name) || groups.set(name, []).get(name)).push(n);
  for (const n of list) {
    if (n.pinned && f.group === 'none' && (f.view === 'all' || f.view === 'favorites')) put('Pinned', n);
    else if (f.group === 'category') put(n.category || 'No category', n);
    else if (f.group === 'tag') (n.tags.length ? n.tags : ['No tags']).forEach(t => put(t, n));
    else if (f.group === 'month') put(monthName(monthKey(n[f.dateField])), n);
    else put('', n);
  }
  const entries = [...groups];
  if (f.group === 'category' || f.group === 'tag') entries.sort((a, b) => a[0].localeCompare(b[0]));
  return entries;
}

export function facets(notes, dateField) {
  const cats = new Map(), tags = new Map(), months = new Map();
  const bump = (m, k, label = k) => { const e = m.get(k) || { label, count: 0 }; e.count++; m.set(k, e); };
  for (const n of notes) {
    if (n.deleted) continue;
    if (n.category) bump(cats, n.category);
    n.tags.forEach(t => bump(tags, t.toLowerCase(), t));
    const m = monthKey(n[dateField]);
    if (m) bump(months, m);
  }
  const alpha = m => [...m.values()].sort((a, b) => a.label.localeCompare(b.label));
  return { cats: alpha(cats), tags: alpha(tags), months: alpha(months).reverse() };
}
