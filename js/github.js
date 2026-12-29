import { Stale } from './sync.js';

const fromB64 = s => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/\s/g, '')), c => c.charCodeAt(0)));

export function github({ repo, token, branch }) {
  async function api(path, method = 'GET', body) {
    const res = await fetch(`https://api.github.com/repos/${repo}${path}`, {
      method, cache: 'no-store',                  // a cached branch head would cause false conflicts
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' },
      body: body && JSON.stringify(body),
    });
    if (res.ok) return res.json();
    const detail = (await res.json().catch(() => ({}))).message || res.statusText;
    const hint = res.status === 401 ? 'The access token is invalid or expired.'
      : res.status === 404 ? 'Repository not found, or the token has no access to it.'
      : res.status === 403 ? `GitHub refused the request: ${detail}. Check the token has "Contents: Read and write".`
      : `GitHub error ${res.status}: ${detail}`;
    throw Object.assign(new Error(hint), { status: res.status });
  }

  const client = {
    async info() {
      const r = await api('');
      return { private: r.private, branch: r.default_branch };
    },
    async head() {
      let ref;
      try { ref = await api(`/git/ref/heads/${branch}`); }
      catch (e) {
        if (e.status !== 404 && e.status !== 409) throw e;
        // Empty repository: the Git data API needs a first commit.
        await api('/contents/README.md', 'PUT', { message: 'Start knowledge archive',
          content: btoa('# My knowledge archive\n\nNotes live in `notes/`.\n') });
        ref = await api(`/git/ref/heads/${branch}`);
      }
      const commit = ref.object.sha;
      const tree = (await api(`/git/commits/${commit}`)).tree.sha;
      const listing = await api(`/git/trees/${tree}?recursive=1`);
      if (listing.truncated) throw new Error('The repository is too large to list safely.');
      return { commit, tree, files: new Map(listing.tree.filter(f => f.type === 'blob').map(f => [f.path, f.sha])) };
    },
    async read(sha) { return fromB64((await api(`/git/blobs/${sha}`)).content); },
    async commit(head, files) {
      let tree = head.tree;
      for (let i = 0; i < files.length; i += 100) {
        const entries = files.slice(i, i + 100).map(f => ({ path: f.path, mode: '100644', type: 'blob', content: f.content }));
        tree = (await api('/git/trees', 'POST', { base_tree: tree, tree: entries })).sha;
      }
      const c = await api('/git/commits', 'POST',
        { message: `Sync ${files.length} note(s)`, tree, parents: [head.commit] });
      try { await api(`/git/refs/heads/${branch}`, 'PATCH', { sha: c.sha, force: false }); }
      catch (e) { if (e.status === 422 || e.status === 409) throw new Stale(e.message); throw e; }
    },
  };
  return client;
}
