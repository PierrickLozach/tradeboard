// Outgoing HTTP that survives a flaky network:
// - connections are not kept idle for long (a router or Wi-Fi can drop them silently,
//   and the next request then hangs until the 10 s connect timeout)
// - a request that fails before any answer (network error, connect timeout) is retried
//   once on a fresh connection, after a short pause; answers (even 4xx/5xx) are never retried
// - errors say what went wrong ("connection timed out (UND_ERR_CONNECT_TIMEOUT)") instead of "fetch failed"
import { Agent, fetch as undiciFetch, setGlobalDispatcher } from 'undici';

const agent = new Agent({ keepAliveTimeout: 4000, keepAliveMaxTimeout: 10000, connect: { timeout: 8000 }, connections: 32 });
// the global dispatcher (used by libraries that call fetch themselves, e.g. ccxt) and our own fetch use the same agent
export function installNetwork() { setGlobalDispatcher(agent); }
export const netFetch = (url, opts = {}) => undiciFetch(url, { ...opts, dispatcher: opts.dispatcher || agent });

const RETRYABLE = new Set(['UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET', 'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE', 'ENETUNREACH', 'EHOSTUNREACH', 'EAI_AGAIN', 'ENOTFOUND', 'UND_ERR_CLOSED']);
const WORDS = { UND_ERR_CONNECT_TIMEOUT: 'connection timed out', UND_ERR_SOCKET: 'connection closed by the network', ECONNRESET: 'connection reset', ECONNREFUSED: 'connection refused', ETIMEDOUT: 'timed out', ENETUNREACH: 'no network', EHOSTUNREACH: 'host unreachable', EAI_AGAIN: 'name lookup failed (DNS)', ENOTFOUND: 'host not found (DNS)', UND_ERR_HEADERS_TIMEOUT: 'no answer in time', UND_ERR_BODY_TIMEOUT: 'answer cut off', UND_ERR_CLOSED: 'connection closed' };

export function netCause(e) {
  let c = e?.cause;
  while (c?.cause && !c.code) c = c.cause;
  const code = c?.code || e?.code || (e?.name === 'TimeoutError' ? 'TIMEOUT' : e?.name === 'AbortError' ? 'ABORTED' : null);
  return { code, words: code === 'TIMEOUT' ? 'no answer in time' : code === 'ABORTED' ? 'cancelled' : WORDS[code] || c?.message || e?.message };
}

export function resilientFetch(base = netFetch, { retries = 1, pauseMs = 1500 } = {}) {
  return async function rfetch(url, opts = {}) {
    let attempt = 0;
    for (;;) {
      try { return await base(url, opts); }
      catch (e) {
        const { code, words } = netCause(e);
        const aborted = opts.signal?.aborted || code === 'ABORTED' || code === 'TIMEOUT';
        if (attempt < retries && !aborted && (RETRYABLE.has(code) || e?.message === 'fetch failed')) {
          attempt++;
          await new Promise((r) => setTimeout(r, pauseMs));
          continue;
        }
        const err = new Error(`${words}${code && !words.includes(code) ? ` (${code})` : ''}${attempt ? `, also after a retry` : ''}`);
        err.cause = e; err.code = code; err.network = true;
        throw err;
      }
    }
  };
}
