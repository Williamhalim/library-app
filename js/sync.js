// Sync between a local store and a remote Git tree. Both are passed in, so tests can fake them.
import { parse, serialize, blobSha } from './format.js';
import { merge } from './merge.js';

export class Stale extends Error {}
export const pathOf = id => `notes/${id}.md`;

export async function sync(store, remote, attempts = 5) {
  for (let i = 1; ; i++) {
    try { return await once(store, remote); }
    catch (e) { if (!(e instanceof Stale) || i >= attempts) throw e; }   // another device pushed first
  }
}

async function once(store, remote) {
  const head = await remote.head();
  const locals = new Map((await store.getAll()).map(n => [n.id, n]));
  const remoteShas = new Map();
  for (const [path, sha] of head.files) {
    const m = path.match(/^notes\/([^/]+)\.md$/);
    if (m) remoteShas.set(m[1], sha);
  }
  const pushes = new Map();   // id -> text to commit
  const writes = [];          // local changes to apply after the commit succeeds
  const marks = [];           // notes whose synced base only needs recording
  const stats = { pulled: 0, pushed: 0, conflicts: 0 };
  const todo = [];

  for (const id of new Set([...locals.keys(), ...remoteShas.keys()])) {
    const local = locals.get(id), rsha = remoteShas.get(id);
    if (!rsha) { pushes.set(id, serialize(local)); continue; }          // absence never deletes
    if (!local) { todo.push({ id, rsha }); continue; }
    const text = serialize(local), sha = await blobSha(text);
    if (sha === rsha) { if (local.baseSha !== rsha) marks.push({ id, text, sha }); }
    else if (local.baseSha === rsha) pushes.set(id, text);
    else todo.push({ id, rsha, local, text });
  }

  await inBatches(todo, 6, async ({ id, rsha, local, text }) => {
    const raw = await remote.read(rsha);
    const theirs = parse(raw, id);
    const pulled = { ...theirs, base: raw, baseSha: rsha };
    if (!local) { writes.push({ id, note: pulled }); stats.pulled++; return; }
    const base = local.base == null ? null : parse(local.base, id);
    if (base && serialize(base) === text) { writes.push({ id, note: pulled, seen: local, text }); stats.pulled++; return; }
    const { note, copy } = await merge(base, local, theirs);
    const merged = serialize(note);
    const mergedSha = await blobSha(merged);
    if (mergedSha !== rsha) pushes.set(id, merged);
    writes.push({ id, note: { ...note, base: merged, baseSha: mergedSha }, seen: local, text });
    stats.pulled++;
    if (copy && !locals.has(copy.id) && !remoteShas.has(copy.id)) {
      const t = serialize(copy);
      pushes.set(copy.id, t);
      writes.push({ id: copy.id, note: { ...copy, base: t, baseSha: await blobSha(t) } });
      stats.conflicts++;
    }
  });

  if (pushes.size) {
    await remote.commit(head, [...pushes].map(([id, content]) => ({ path: pathOf(id), content })));
    stats.pushed = pushes.size;
  }

  const written = new Set(writes.map(w => w.id));
  for (const [id, text] of pushes) if (!written.has(id)) marks.push({ id, text, sha: await blobSha(text) });
  for (const { id, text, sha } of marks) await store.update(id, cur => cur && { ...cur, base: text, baseSha: sha });

  for (const { id, note, seen, text } of writes) {
    const seenSha = text == null ? null : await blobSha(text);
    await store.update(id, cur => {
      if (!cur) return { ...note, rev: 1 };
      if (seen && cur.rev === seen.rev) return { ...note, rev: cur.rev + 1 };
      // Edited while we were syncing: keep the edit and merge it next round.
      return seen ? { ...cur, base: text, baseSha: seenSha } : undefined;
    });
  }
  return stats;
}

async function inBatches(items, size, fn) {
  for (let i = 0; i < items.length; i += size) await Promise.all(items.slice(i, i + size).map(fn));
}
