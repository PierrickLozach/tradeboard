// Outgoing requests to addresses that come from a block or a post (feed URLs, notification webhooks):
// they must not reach this computer, the local network or a cloud metadata service (SSRF, OWASP A01:2025).
//  - only http and https, no user:password@ in the URL
//  - the host name is resolved and every address is checked; redirects are followed by hand and checked again
//  - on the real network the connection itself uses a lookup that refuses the same addresses, so a name that
//    changes its answer between the check and the connection (DNS rebinding) is refused too
// Link-local and metadata addresses are always refused. Loopback and private ranges only when the user allowed
// them (Settings → Safety → "Let blocks reach this computer and the local network").
import dns from 'node:dns';
import net from 'node:net';
import { Agent } from 'undici';

export class UrlBlocked extends Error { constructor(m) { super(m); this.name = 'UrlBlocked'; this.blocked = true; this.status = 400; } }

const v4 = (ip) => ip.split('.').map(Number);
// an IPv6 address as 8 numbers (any notation: ::, embedded dotted IPv4, leading zeros), or null
export function ipv6Words(a) {
  if (!net.isIPv6(a)) return null;
  let s = a;
  const dotted = s.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) { const [p, q, r, t] = v4(dotted[1]); s = s.slice(0, -dotted[1].length) + ((p << 8) | q).toString(16) + ':' + ((r << 8) | t).toString(16); }
  const [head, tail] = s.includes('::') ? s.split('::') : [s, null];
  const h = head ? head.split(':') : [];
  const t = tail === null ? [] : (tail ? tail.split(':') : []);
  const fill = tail === null ? [] : Array(8 - h.length - t.length).fill('0');
  const words = [...h, ...fill, ...t].map((x) => parseInt(x, 16));
  return words.length === 8 && words.every((w) => w >= 0 && w <= 0xffff) ? words : null;
}
const wordsToV4 = (hi, lo) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
// the IPv4 address an IPv6 address carries, if any: IPv4-mapped ::ffff:0:0/96 (also written ::ffff:7f00:1, which is
// how URL parsers rewrite [::ffff:127.0.0.1]), IPv4-compatible ::/96, SIIT ::ffff:0:0:0/96, NAT64 64:ff9b::/96 and
// 64:ff9b:1::/48, 6to4 2002::/16, Teredo 2001:0::/32 (client address inverted)
export function embeddedV4(a) {
  const w = ipv6Words(a);
  if (!w) return null;
  const zero = (from, to) => w.slice(from, to).every((x) => x === 0);
  if (zero(0, 5) && w[5] === 0xffff) return wordsToV4(w[6], w[7]);
  if (zero(0, 4) && w[4] === 0xffff && w[5] === 0) return wordsToV4(w[6], w[7]);
  if (zero(0, 6) && (w[6] || w[7] > 1)) return wordsToV4(w[6], w[7]);
  if (w[0] === 0x64 && w[1] === 0xff9b && (zero(2, 6) || w[2] === 1)) return wordsToV4(w[6], w[7]);
  if (w[0] === 0x2002) return wordsToV4(w[1], w[2]);
  if (w[0] === 0x2001 && w[1] === 0) return wordsToV4(w[6] ^ 0xffff, w[7] ^ 0xffff);
  return null;
}
// 'always': never reachable from a block; 'private': only when allowed
export function classifyIp(ip) {
  if (!ip) return 'always';
  let a = String(ip).toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  if (net.isIPv6(a)) {
    const inner = embeddedV4(a);
    if (inner) {
      const k = classifyIp(inner);
      // an IPv6 form of a public IPv4 address is still a translation address: only with the local-network switch
      return k === 'public' ? 'private' : k;
    }
  }
  if (net.isIPv4(a)) {
    const [p, q] = v4(a);
    if (p === 169 && q === 254) return 'always';                 // link-local, cloud metadata (169.254.169.254)
    if (p === 0 || p >= 224) return 'always';                     // "this network", multicast, reserved, broadcast
    if (p === 100 && q === 100 && v4(a)[2] === 100) return 'always'; // Alibaba metadata 100.100.100.200
    if (p === 127) return 'private';
    if (p === 10 || (p === 172 && q >= 16 && q <= 31) || (p === 192 && q === 168)) return 'private';
    if (p === 100 && q >= 64 && q <= 127) return 'private';      // carrier-grade NAT
    if (p === 198 && (q === 18 || q === 19)) return 'private';    // benchmarking
    return 'public';
  }
  if (net.isIPv6(a)) {
    const w = ipv6Words(a);
    if (!w) return 'always';
    if (w.every((x) => x === 0)) return 'always';                 // ::
    if (w.slice(0, 7).every((x) => x === 0) && w[7] === 1) return 'private'; // ::1 in any notation
    if ((w[0] & 0xffc0) === 0xfe80) return 'always';              // link-local fe80::/10
    if (w[0] === 0xfd00 && w[1] === 0x0ec2 && w.slice(2, 7).every((x) => x === 0) && w[7] === 0x254) return 'always'; // AWS metadata over IPv6
    if ((w[0] & 0xff00) === 0xff00) return 'always';              // multicast
    if ((w[0] & 0xfe00) === 0xfc00) return 'private';             // unique local fc00::/7
    if ((w[0] & 0xffc0) === 0xfec0) return 'always';              // deprecated site-local
    if (w[0] === 0x2001 && w[1] === 0x0db8) return 'private';     // documentation
    if (w[0] === 0x0100 && w.slice(1, 4).every((x) => x === 0)) return 'always'; // discard-only 100::/64
    if (w[0] === 0 ) return 'always';                             // anything else in ::/16 is reserved
    return 'public';
  }
  return 'always';
}

const METADATA_NAMES = new Set(['metadata.google.internal', 'metadata', 'metadata.azure.com', 'instance-data', 'instance-data.ec2.internal']);

function refuse(ip, host, allowPrivate) {
  const k = classifyIp(ip);
  if (k === 'always') return `${host} (${ip}) is a link-local or metadata address`;
  if (k === 'private' && !allowPrivate) return `${host} (${ip}) is on this computer or the local network`;
  return null;
}

export function parseUrl(raw) {
  let u;
  try { u = new URL(String(raw || '').trim()); } catch { throw new UrlBlocked('Not a valid web address'); }
  if (!['http:', 'https:'].includes(u.protocol)) throw new UrlBlocked(`Only http and https addresses are allowed (not ${u.protocol.replace(':', '')})`);
  if (u.username || u.password) throw new UrlBlocked('Addresses with a user name or password in them are refused');
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host) throw new UrlBlocked('The address has no host');
  if (METADATA_NAMES.has(host) || host.endsWith('.internal')) throw new UrlBlocked(`${host} is a cloud metadata address`);
  return { u, host };
}

// resolve and check every address of the host
export async function checkUrl(raw, { allowPrivate = false, lookup = dns.promises.lookup } = {}) {
  const { u, host } = parseUrl(raw);
  if (host === 'localhost' || host.endsWith('.localhost')) { if (!allowPrivate) throw new UrlBlocked(`${host} is this computer`); return u; }
  // a name that does not resolve here is left to the connection, which runs the same check (guardedLookup)
  const addrs = net.isIP(host) ? [{ address: host }] : await lookup(host, { all: true, verbatim: true }).catch(() => []);
  for (const { address } of addrs) { const why = refuse(address, host, allowPrivate); if (why) throw new UrlBlocked(`Refused: ${why}`); }
  return u;
}

// the same rule at connection time (DNS rebinding)
function guardedLookup(allowPrivate) {
  return (hostname, options, cb) => {
    dns.lookup(hostname, { ...options, all: true, verbatim: true }, (e, list) => {
      if (e) return cb(e);
      for (const { address } of list) { const why = refuse(address, hostname, allowPrivate); if (why) return cb(new UrlBlocked(`Refused at connection: ${why}`)); }
      if (options?.all) return cb(null, list);
      cb(null, list[0].address, list[0].family);
    });
  };
}
const agents = new Map();
export function guardedAgent(allowPrivate) {
  const k = allowPrivate ? 'p' : 'n';
  if (!agents.has(k)) agents.set(k, new Agent({ keepAliveTimeout: 4000, keepAliveMaxTimeout: 10000, connect: { timeout: 8000, lookup: guardedLookup(allowPrivate) } }));
  return agents.get(k);
}

// fetch for block and post addresses: checked, redirects checked one by one (at most 5)
export function guardedFetch(fetchImpl, { allowPrivate = () => false, lookup, realNetwork = true } = {}) {
  return async (url, opts = {}) => {
    const priv = typeof allowPrivate === 'function' ? !!allowPrivate() : !!allowPrivate;
    let current = String(url);
    for (let hop = 0; hop <= 5; hop++) {
      await checkUrl(current, { allowPrivate: priv, lookup });
      const r = await fetchImpl(current, { ...opts, redirect: 'manual', ...(realNetwork ? { dispatcher: guardedAgent(priv) } : {}) });
      const loc = r.status >= 300 && r.status < 400 ? r.headers?.get?.('location') : null;
      if (!loc) return r;
      current = new URL(loc, current).toString();
      if (opts.method && opts.method.toUpperCase() !== 'GET' && ![307, 308].includes(r.status)) opts = { ...opts, method: 'GET', body: undefined };
    }
    throw new UrlBlocked('Too many redirects');
  };
}
