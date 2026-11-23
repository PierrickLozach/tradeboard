// Reading an answer from another site without trusting its size (OWASP API10, CWE-400):
// stops with an error once the body passes the limit, whatever Content-Length says.
export class TooLarge extends Error { constructor(m) { super(m); this.name = 'TooLarge'; } }
export async function readText(r, max = 5 * 1024 * 1024, what = 'answer') {
  const len = Number(r.headers?.get?.('content-length'));
  if (len > max) throw new TooLarge(`${what} is too large (${Math.round(len / 1024)} KB, limit ${Math.round(max / 1024)} KB)`);
  if (!r.body?.getReader) { const t = await r.text(); if (t.length > max) throw new TooLarge(`${what} is too large`); return t; }
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let out = '', n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) { try { await reader.cancel(); } catch {} throw new TooLarge(`${what} is too large (over ${Math.round(max / 1024)} KB)`); }
    out += dec.decode(value, { stream: true });
  }
  return out + dec.decode();
}
export const readJson = async (r, max, what) => JSON.parse(await readText(r, max, what));
