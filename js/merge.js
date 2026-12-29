// Three-way merge. Rule: never drop words the user wrote.
import { cleanTags, serialize, blobSha } from './format.js';

export async function merge(base, mine, theirs) {
  const mineNewer = (mine.modified || '') >= (theirs.modified || '');
  const [win, lose] = mineNewer ? [mine, theirs] : [theirs, mine];
  const out = { ...win };
  let clash = false;

  const pick = key => {
    if (mine[key] === theirs[key]) return mine[key];
    if (base && mine[key] === base[key]) return theirs[key];
    if (base && theirs[key] === base[key]) return mine[key];
    if (key === 'title' || key === 'body') clash = true;
    return win[key] || lose[key];
  };
  for (const key of ['title', 'category', 'body']) out[key] = pick(key);
  for (const key of ['favorite', 'pinned']) out[key] = base ? pick(key) : mine[key] || theirs[key];

  const low = list => new Set((list || []).map(t => t.toLowerCase()));
  const [b, m, t] = [low(base?.tags), low(mine.tags), low(theirs.tags)];
  out.tags = cleanTags([...mine.tags, ...theirs.tags]).filter(tag => {
    const k = tag.toLowerCase();
    return !b.has(k) || (m.has(k) && t.has(k));
  });

  out.deleted = base ? pick('deleted') : (mine.deleted && theirs.deleted ? win.deleted : '');
  // An edit on one device beats a delete on the other.
  if (out.deleted && base) {
    const other = mine.deleted ? theirs : mine;
    if (!other.deleted && (other.body !== base.body || other.title !== base.title)) out.deleted = '';
  }
  out.created = [mine.created, theirs.created].filter(Boolean).sort()[0] || '';
  out.modified = win.modified || lose.modified;
  out.extra = [...new Set([...(win.extra || []), ...(lose.extra || [])])];

  let copy = null;
  if (clash && (lose.body !== out.body || lose.title !== out.title)) copy = await copyOf(lose, 'conflicted copy', mine.id);
  return { note: out, copy };
}

// Deterministic id, so retrying a sync or re-importing does not multiply copies.
export async function copyOf(note, label, id = note.id) {
  const hash = (await blobSha(serialize(note))).slice(0, 8);
  return { ...note, id: `${id}-c${hash}`, title: `${note.title || 'Untitled'} (${label})`,
    deleted: '', pinned: false, rev: 0, base: null, baseSha: null };
}
