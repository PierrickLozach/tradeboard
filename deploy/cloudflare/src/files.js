// The data folder of Tradeboard, kept in the Durable Object's SQLite storage.
// Files are split in chunks (a row holds at most 2 MB); .jsonl audit files grow by appends.
// Works with any `sql` that has exec(query, ...bindings) → { toArray() } (Durable Objects, or node:sqlite in tests).
const CHUNK = 1024 * 1024;
const okPath = (p) => typeof p === 'string' && p.length > 0 && p.length < 400 && !p.startsWith('/') && !p.split('/').some((x) => x === '..' || x === '' || x === '.') && /^[\w.\-/ ]+$/.test(p);

export class FileStore {
  constructor(sql) {
    this.sql = sql;
    sql.exec('CREATE TABLE IF NOT EXISTS tb_files (path TEXT PRIMARY KEY, size INTEGER NOT NULL, mtime INTEGER NOT NULL)');
    sql.exec('CREATE TABLE IF NOT EXISTS tb_chunks (path TEXT NOT NULL, n INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (path, n))');
  }
  list() { return this.sql.exec('SELECT path, size, mtime FROM tb_files ORDER BY path').toArray(); }
  stat(path) { return this.sql.exec('SELECT path, size, mtime FROM tb_files WHERE path = ?', path).toArray()[0] || null; }
  get(path) {
    const f = this.stat(path);
    if (!f) return null;
    const rows = this.sql.exec('SELECT data FROM tb_chunks WHERE path = ? ORDER BY n', path).toArray();
    const out = new Uint8Array(f.size);
    let o = 0;
    for (const r of rows) { const b = new Uint8Array(r.data); out.set(b, o); o += b.length; }
    return out;
  }
  put(path, bytes, mtime = Date.now()) {
    this.sql.exec('DELETE FROM tb_chunks WHERE path = ?', path);
    for (let i = 0, n = 0; i < bytes.length || n === 0; i += CHUNK, n++) this.sql.exec('INSERT INTO tb_chunks (path, n, data) VALUES (?, ?, ?)', path, n, bytes.subarray(i, i + CHUNK));
    this.sql.exec('INSERT INTO tb_files (path, size, mtime) VALUES (?, ?, ?) ON CONFLICT(path) DO UPDATE SET size = excluded.size, mtime = excluded.mtime', path, bytes.length, mtime);
    return { size: bytes.length };
  }
  // add bytes at the end; offset must be the stored size (else the caller sends the whole file)
  append(path, offset, bytes, mtime = Date.now()) {
    const f = this.stat(path);
    if (!f || f.size !== offset) return { conflict: true, size: f?.size ?? null };
    let rest = bytes;
    const last = this.sql.exec('SELECT n, data FROM tb_chunks WHERE path = ? ORDER BY n DESC LIMIT 1', path).toArray()[0];
    let n = last ? last.n : -1;
    if (last) {
      const cur = new Uint8Array(last.data);
      const room = CHUNK - cur.length;
      if (room > 0) {
        const take = rest.subarray(0, room);
        const merged = new Uint8Array(cur.length + take.length);
        merged.set(cur); merged.set(take, cur.length);
        this.sql.exec('UPDATE tb_chunks SET data = ? WHERE path = ? AND n = ?', merged, path, last.n);
        rest = rest.subarray(take.length);
      }
    }
    for (let i = 0; i < rest.length; i += CHUNK) this.sql.exec('INSERT INTO tb_chunks (path, n, data) VALUES (?, ?, ?)', path, ++n, rest.subarray(i, i + CHUNK));
    this.sql.exec('UPDATE tb_files SET size = ?, mtime = ? WHERE path = ?', offset + bytes.length, mtime, path);
    return { size: offset + bytes.length };
  }
  delete(path) {
    this.sql.exec('DELETE FROM tb_chunks WHERE path = ?', path);
    this.sql.exec('DELETE FROM tb_files WHERE path = ?', path);
  }
  totals() { const r = this.sql.exec('SELECT COUNT(*) AS files, COALESCE(SUM(size), 0) AS bytes FROM tb_files').toArray()[0]; return { files: r.files, bytes: r.bytes }; }

  // the HTTP protocol used by server/sync.js (prefix already removed from url.pathname)
  async handle(request, pathname) {
    const url = new URL(request.url);
    const p = url.searchParams.get('path');
    const mtime = Number(url.searchParams.get('mtime')) || Date.now();
    const m = request.method;
    if (pathname === '/files' && m === 'GET') return Response.json(this.list());
    if (pathname === '/totals' && m === 'GET') return Response.json(this.totals());
    if (!okPath(p)) return new Response('bad path', { status: 400 });
    if (pathname === '/file' && m === 'GET') { const b = this.get(p); return b ? new Response(b, { headers: { 'content-type': 'application/octet-stream' } }) : new Response('not found', { status: 404 }); }
    if (pathname === '/file' && m === 'PUT') { const b = new Uint8Array(await request.arrayBuffer()); return Response.json(this.put(p, b, mtime)); }
    if (pathname === '/file' && m === 'DELETE') { this.delete(p); return Response.json({ ok: true }); }
    if (pathname === '/append' && m === 'POST') {
      const b = new Uint8Array(await request.arrayBuffer());
      const r = this.append(p, Number(url.searchParams.get('offset')), b, mtime);
      return r.conflict ? Response.json(r, { status: 409 }) : Response.json(r);
    }
    return new Response('not found', { status: 404 });
  }
}
export { okPath };
