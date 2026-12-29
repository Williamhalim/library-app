import test from 'node:test';
import assert from 'node:assert/strict';
import { blankNote, parse, serialize, blobSha } from '../js/format.js';
import { sync, Stale } from '../js/sync.js';
import { importNotes, exportZip, readFiles } from '../js/backup.js';

const memory = () => {
  const m = new Map();
  return { getAll: async () => [...m.values()].map(n => structuredClone(n)), get: async id => structuredClone(m.get(id)),
    update: async (id, fn) => { const next = fn(structuredClone(m.get(id))); if (next) m.set(id, next); return next; }, m };
};
function server() {
  const blobs = new Map(); let files = new Map(), commit = 0;
  return {
    files: () => files, blobs,
    head: async () => ({ commit, files: new Map(files) }),
    read: async sha => blobs.get(sha),
    async commit(head, list) {
      if (head.commit !== commit) throw new Stale();
      for (const f of list) { const sha = await blobSha(f.content); blobs.set(sha, f.content); files.set(f.path, sha); }
      commit++;
    },
  };
}
const edit = (s, id, change) => s.update(id, c => ({ ...c, ...change, rev: c.rev + 1, modified: change.modified || new Date().toISOString() }));
const add = (s, n) => s.update(n.id, () => n);
async function pair(over) {
  const [a, b, r] = [memory(), memory(), server()];
  const n = blankNote({ title: 'T', body: 'one', tags: ['x'], ...over });
  await add(a, n); await sync(a, r); await sync(b, r);
  return { a, b, r, id: n.id };
}
const all = async s => (await s.getAll()).sort((x, y) => x.id.localeCompare(y.id));
const same = async (a, b) => assert.deepEqual((await all(a)).map(serialize), (await all(b)).map(serialize));

test('format round-trips awkward text', () => {
  const n = blankNote({ title: 'A: "quoted" --- #1', tags: ['a,b', 'é'], body: '---\nnot front matter\n---\n\n' });
  const back = parse(serialize(n), n.id);
  assert.equal(serialize(back), serialize(n));
});
test('reads hand-written YAML and keeps unknown keys', () => {
  const n = parse("---\r\ntitle: 'It''s'\r\ntags:\r\n  - a\r\n  - b\r\naliases: z\r\n---\r\nhi", 'f');
  assert.deepEqual([n.title, n.tags, n.extra, n.body], ["It's", ['a', 'b'], ['aliases: z'], 'hi']);
});
test('new notes and edits travel both ways', async () => {
  const { a, b, r, id } = await pair();
  await edit(b, id, { body: 'two' }); await sync(b, r); await sync(a, r);
  assert.equal((await a.get(id)).body, 'two'); await same(a, b);
});
test('different fields edited on two devices merge without a copy', async () => {
  const { a, b, r, id } = await pair();
  await edit(a, id, { body: 'new body', tags: ['x', 'fromA'] });
  await edit(b, id, { title: 'new title', tags: ['fromB'] });
  await sync(a, r); await sync(b, r); await sync(a, r);
  const n = await a.get(id);
  assert.deepEqual([n.title, n.body, n.tags.sort()], ['new title', 'new body', ['fromA', 'fromB']]);
  assert.equal((await a.getAll()).length, 1); await same(a, b);
});
for (const newerFirst of [true, false]) test(`conflicting text keeps both, newer wins (newer syncs ${newerFirst ? 'first' : 'last'})`, async () => {
  const { a, b, r, id } = await pair();
  await edit(a, id, { body: 'older', modified: '2030-01-01T00:00:00Z' });
  await edit(b, id, { body: 'newer', modified: '2030-01-02T00:00:00Z' });
  const order = newerFirst ? [b, a] : [a, b];
  for (const s of order) await sync(s, r);
  await sync(order[0], r);
  assert.equal((await a.get(id)).body, 'newer');
  assert.deepEqual((await a.getAll()).map(n => n.body).sort(), ['newer', 'older']);
  await same(a, b);
  await sync(a, r); await sync(b, r);
  assert.equal((await a.getAll()).length, 2);
});
test('delete syncs; an edit beats a delete', async () => {
  const p = await pair();
  await edit(p.a, p.id, { deleted: '2030-01-01' }); await sync(p.a, p.r); await sync(p.b, p.r);
  assert.ok((await p.b.get(p.id)).deleted);
  const q = await pair();
  await edit(q.a, q.id, { deleted: '2030-01-01' }); await edit(q.b, q.id, { body: 'still working' });
  await sync(q.a, q.r); await sync(q.b, q.r); await sync(q.a, q.r);
  const n = await q.a.get(q.id);
  assert.deepEqual([n.deleted, n.body], ['', 'still working']);
});
test('a file missing remotely is re-uploaded, never deleted locally', async () => {
  const { a, r, id } = await pair();
  r.files().clear(); await sync(a, r);
  assert.ok(await a.get(id)); assert.equal(r.files().size, 1);
});
test('a rejected push retries', async () => {
  const { a, b, r, id } = await pair();
  const other = blankNote({ title: 'B' }); await add(b, other);
  await edit(a, id, { body: 'mine' });
  const real = r.commit; let raced = false;
  r.commit = async (h, l) => { if (!raced) { raced = true; r.commit = real; await sync(b, r); r.commit = real; } return real(h, l); };
  await sync(a, r);
  assert.equal((await a.getAll()).length, 2);
});
test('typing during a sync is not overwritten', async () => {
  const { a, b, r, id } = await pair();
  await edit(b, id, { title: 'from b' }); await sync(b, r);
  const read = r.read;
  r.read = async sha => { await edit(a, id, { body: 'typed meanwhile' }); r.read = read; return read(sha); };
  await sync(a, r); await sync(a, r); await sync(b, r);
  const n = await b.get(id);
  assert.deepEqual([n.title, n.body], ['from b', 'typed meanwhile']);
  assert.equal((await a.getAll()).length, 1);
});
test('export then import: restores, never overwrites', async () => {
  const s = memory(); const n = blankNote({ title: 'T', body: 'v1' }); await add(s, n);
  const zip = exportZip(await s.getAll());
  const file = { name: 'b.zip', arrayBuffer: async () => zip.buffer.slice(zip.byteOffset, zip.byteOffset + zip.length) };
  const notes = await readFiles([file]);
  const fresh = memory();
  assert.equal((await importNotes(fresh, notes)).added, 1); await same(s, fresh);
  await edit(s, n.id, { body: 'v2' });
  assert.equal((await importNotes(s, notes)).copied, 1);
  assert.equal((await importNotes(s, notes)).copied, 0);
  assert.equal((await s.get(n.id)).body, 'v2');
});
