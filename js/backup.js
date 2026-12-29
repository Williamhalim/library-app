import { zipSync, unzipSync, strToU8, strFromU8 } from '../vendor/fflate.js';
import { parse, serialize, newId } from './format.js';
import { copyOf } from './merge.js';
import { pathOf } from './sync.js';

export const exportZip = notes => zipSync(Object.fromEntries(notes.map(n => [pathOf(n.id), strToU8(serialize(n))])));

const idFrom = name => name.split('/').pop().replace(/\.(md|markdown|txt)$/i, '').replace(/[^\p{L}\p{N} ._-]/gu, '').trim().slice(0, 120) || newId();
const isNote = name => /\.(md|markdown|txt)$/i.test(name) && !/(^|\/)(\.|__MACOSX|README\.md$)/.test(name);

export async function readFiles(files) {
  const notes = [];
  const add = (name, text, when) => {
    const n = parse(text, idFrom(name));
    n.title ||= idFrom(name);
    n.created ||= when;
    n.modified ||= n.created;
    notes.push(n);
  };
  for (const file of files) {
    const when = new Date(file.lastModified || Date.now()).toISOString();
    if (/\.zip$/i.test(file.name)) {
      const entries = unzipSync(new Uint8Array(await file.arrayBuffer()), { filter: f => isNote(f.name) });
      for (const [name, data] of Object.entries(entries)) add(name, strFromU8(data), when);
    } else if (isNote(file.name)) add(file.name, await file.text(), when);
  }
  return notes;
}

// Import and restore only ever add: nothing already on the device is overwritten.
export async function importNotes(store, notes) {
  const stats = { added: 0, copied: 0, restored: 0, unchanged: 0 };
  for (const incoming of notes) {
    const current = await store.get(incoming.id);
    let target = incoming;
    if (current) {
      const same = ['title', 'body', 'category'].every(k => current[k] === incoming[k]) && String(current.tags) === String(incoming.tags);
      if (same) {
        if (current.deleted && !incoming.deleted) {
          await store.update(current.id, c => ({ ...c, deleted: '', rev: c.rev + 1 }));
          stats.restored++;
        } else stats.unchanged++;
        continue;
      }
      target = await copyOf(incoming, 'imported copy');
      if (await store.get(target.id)) { stats.unchanged++; continue; }
    }
    await store.update(target.id, () => ({ ...target, rev: 1, base: null, baseSha: null }));
    stats[current ? 'copied' : 'added']++;
  }
  return stats;
}
