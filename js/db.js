// IndexedDB storage. update() is atomic: read, decide and write in one transaction.
const open = new Promise((resolve, reject) => {
  const req = indexedDB.open('knowledge-archive', 1);
  req.onupgradeneeded = () => {
    req.result.createObjectStore('notes', { keyPath: 'id' });
    req.result.createObjectStore('meta');
    req.result.createObjectStore('snapshots', { keyPath: 'day' });
  };
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

async function run(name, mode, fn) {
  const db = await open;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(name, mode);
    let out;
    fn(tx.objectStore(name), v => { out = v; });
    tx.oncomplete = () => resolve(out);
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}
const request = (name, mode, make) => run(name, mode, (s, done) => { const r = make(s); r.onsuccess = () => done(r.result); });

export const store = {
  getAll: () => request('notes', 'readonly', s => s.getAll()),
  get: id => request('notes', 'readonly', s => s.get(id)),
  remove: id => request('notes', 'readwrite', s => s.delete(id)),
  update: (id, fn) => run('notes', 'readwrite', (s, done) => {
    const r = s.get(id);
    r.onsuccess = () => {
      const next = fn(r.result);
      if (next) s.put(next);
      done(next || r.result);
    };
  }),
};
export const meta = {
  get: key => request('meta', 'readonly', s => s.get(key)),
  set: (key, value) => request('meta', 'readwrite', s => s.put(value, key)),
};
export const snapshots = {
  all: () => request('snapshots', 'readonly', s => s.getAll()),
  put: snap => request('snapshots', 'readwrite', s => s.put(snap)),
  remove: day => request('snapshots', 'readwrite', s => s.delete(day)),
};
