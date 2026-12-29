// A note <-> a portable Markdown file with front matter. No DOM, so it is testable in Node.
export const FIELDS = ['title', 'category', 'tags', 'created', 'modified', 'favorite', 'pinned', 'deleted'];

export function newId(date = new Date()) {
  const stamp = date.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const rand = [...crypto.getRandomValues(new Uint8Array(4))].map(b => (b % 36).toString(36)).join('');
  return `${stamp}-${rand}`;
}

export function blankNote(over = {}) {
  const now = new Date().toISOString();
  return { id: newId(), title: '', category: '', tags: [], created: now, modified: now,
    favorite: false, pinned: false, deleted: '', body: '', extra: [], rev: 0, base: null, baseSha: null, ...over };
}

export function cleanTags(tags) {
  const seen = new Map();
  for (const t of tags || []) {
    const v = String(t).trim().replace(/^#/, '');
    if (v && !seen.has(v.toLowerCase())) seen.set(v.toLowerCase(), v);
  }
  return [...seen.values()];
}

// JSON values are valid YAML, so other Markdown apps can read these files.
export function serialize(n) {
  const head = FIELDS.map(k => `${k}: ${JSON.stringify(n[k] ?? (k === 'tags' ? [] : ''))}`);
  return `---\n${[...head, ...(n.extra || [])].join('\n')}\n---\n${n.body || ''}`;
}

const unquote = s => {
  s = s.trim();
  if (s.startsWith('"')) { try { return JSON.parse(s); } catch { /* keep as text */ } }
  if (s.length > 1 && s.startsWith("'") && s.endsWith("'")) return s.slice(1, -1).replace(/''/g, "'");
  return s;
};

export function parse(text, id) {
  text = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const note = { id, title: '', category: '', tags: [], created: '', modified: '', favorite: false,
    pinned: false, deleted: '', body: text, extra: [], rev: 0, base: null, baseSha: null };
  const m = text.match(/^---\n([\s\S]*?)\n---(?:\n|$)/);
  if (m) {
    note.body = text.slice(m[0].length);
    const lines = m[1].split('\n');
    for (let i = 0; i < lines.length; i++) {
      const kv = lines[i].match(/^([A-Za-z_][\w-]*):(.*)$/);
      if (!kv || !FIELDS.includes(kv[1])) { note.extra.push(lines[i]); continue; }
      const [, key, raw] = kv;
      let value = raw.trim();
      if (key === 'tags') {
        if (!value) {                       // YAML block list
          const list = [];
          while (/^\s*-\s+/.test(lines[i + 1] || '')) list.push(unquote(lines[++i].replace(/^\s*-\s+/, '')));
          note.tags = cleanTags(list);
        } else {
          let list;
          try { list = JSON.parse(value); } catch { list = value.replace(/^\[|\]$/g, '').split(',').map(unquote); }
          note.tags = cleanTags(Array.isArray(list) ? list : [list]);
        }
      } else if (key === 'favorite' || key === 'pinned') note[key] = unquote(value) === true || unquote(value) === 'true';
      else note[key] = String(unquote(value) ?? '');
    }
  }
  if (!note.title) note.title = (note.body.match(/^#\s+(.+)$/m) || [])[1] || '';
  note.modified ||= note.created;
  return note;
}

export async function blobSha(text) {          // same id Git gives the file
  const body = new TextEncoder().encode(text);
  const head = new TextEncoder().encode(`blob ${body.length}\0`);
  const all = new Uint8Array(head.length + body.length);
  all.set(head); all.set(body, head.length);
  return [...new Uint8Array(await crypto.subtle.digest('SHA-1', all))].map(b => b.toString(16).padStart(2, '0')).join('');
}
