// Tradeboard on Cloudflare: this Worker runs ONE container with the Node app, keeps it awake around the
// clock (an alarm every minute), proxies every request to it, and stores its data folder in the
// Durable Object's SQLite storage (the container's own disk is wiped at each restart).
//
//   browser ──▶ Worker ──▶ Durable Object "main" ──▶ container :8080 (server/index.js, unchanged)
//                                   ▲   │
//          container saves files ───┘   └── SQLite: tb_files / tb_chunks (src/files.js)
//
// Secrets (wrangler secret put): TB_MASTER_KEY, APP_PASSWORD, ADMIN_TOKEN, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY
import { DurableObject, WorkerEntrypoint } from 'cloudflare:workers';
import { FileStore } from './files.js';

const PORT = 8080;
// the container reaches its store at this address; an outbound intercept routes it to StoreGateway (no DNS needed)
const STORE_ADDR = '10.254.254.254:80';
const STORE_URL = 'http://10.254.254.254/store';
const KEEPALIVE_MS = 60_000;

export class StoreGateway extends WorkerEntrypoint {
  async fetch(request) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/store/')) return new Response('not found', { status: 404 });
    const stub = this.env.TRADEBOARD.get(this.env.TRADEBOARD.idFromName('main'));
    return stub.storeRequest(request.method, request.url.replace(/^https?:\/\/[^/]+\/store/, 'http://store'), request.method === 'GET' || request.method === 'DELETE' ? null : await request.arrayBuffer());
  }
}

export class Tradeboard extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.files = new FileStore(ctx.storage.sql);
    this.ready = false;
    if (ctx.container?.running) void ctx.blockConcurrencyWhile(() => ctx.container.setInactivityTimeout(10 * 60_000));
  }

  async storeRequest(method, url, body) {
    const req = new Request(url, { method, body: body ?? undefined });
    return this.files.handle(req, new URL(url).pathname);
  }

  #env() {
    const e = this.env;
    const pick = (k) => (e[k] ? { [k]: String(e[k]) } : {});
    return {
      PORT: String(PORT), HOST: '0.0.0.0', NODE_ENV: 'production', TRUST_PROXY: '1', TB_DATA: '/data', TB_SYNC_URL: STORE_URL,
      ...pick('TB_MASTER_KEY'), ...pick('APP_PASSWORD'), ...pick('ALLOWED_HOSTS'), ...pick('AWS_ACCESS_KEY_ID'), ...pick('AWS_SECRET_ACCESS_KEY'), ...pick('AWS_SESSION_TOKEN'), ...pick('AWS_REGION')
    };
  }

  async ensureRunning() {
    const c = this.ctx.container;
    if (await this.ctx.storage.get('paused')) throw new Error('paused for maintenance (data import); it starts again by itself when the import ends');
    if (!c.running) {
      this.ready = false;
      if (!this.env.TB_MASTER_KEY || !this.env.APP_PASSWORD) throw new Error('Set the TB_MASTER_KEY and APP_PASSWORD secrets first (see DEPLOY.md)');
      await c.interceptOutboundHttp(STORE_ADDR, this.ctx.exports.StoreGateway({ props: {} }));
      c.start({ image: c.images.base, enableInternet: true, instance: { vcpu: 0.25, memoryMib: Number(this.env.MEMORY_MIB) || 1024, diskMb: 4000 }, env: this.#env(), labels: { app: 'tradeboard' } });
      await c.setInactivityTimeout(10 * 60_000);
      await this.ctx.storage.put('startedAt', Date.now());
      this.ctx.waitUntil(c.monitor().then(() => console.log('container exited')).catch((err) => console.error('container stopped:', err?.message || err)));
    }
    if (!this.ready) {
      // the app restores its files before it listens: wait for /healthz
      const port = c.getTcpPort(PORT);
      for (let i = 0; i < 120; i++) {
        try { const r = await port.fetch(`http://container/healthz`); if (r.ok) { this.ready = true; break; } } catch {}
        await new Promise((res) => setTimeout(res, 1000));
      }
      if (!this.ready) throw new Error('Tradeboard did not start within 2 minutes');
    }
    const next = await this.ctx.storage.getAlarm();
    if (!next || next < Date.now()) await this.ctx.storage.setAlarm(Date.now() + KEEPALIVE_MS);
  }

  // every minute: start it again if it stopped (host restart, crash), and keep it awake
  async alarm() {
    if (await this.ctx.storage.get('paused')) { await this.ctx.storage.setAlarm(Date.now() + KEEPALIVE_MS); return; }
    try { await this.ensureRunning(); }
    catch (e) { console.error('keep-alive:', e.message); }
    finally { await this.ctx.storage.setAlarm(Date.now() + KEEPALIVE_MS); }
  }

  async fetch(request) {
    try { await this.ensureRunning(); }
    catch (e) { return new Response(`Tradeboard is starting or could not start: ${e.message}`, { status: 503, headers: { 'retry-after': '5', 'content-type': 'text/plain; charset=utf-8' } }); }
    const headers = new Headers(request.headers);
    headers.set('x-forwarded-proto', 'https');
    const url = new URL(request.url);
    try {
      return await this.ctx.container.getTcpPort(PORT).fetch(new Request(url, { method: request.method, headers, body: request.body, redirect: 'manual' }));
    } catch (e) {
      this.ready = false;
      return new Response(`Tradeboard did not answer: ${e.message}`, { status: 502 });
    }
  }

  async status() {
    return { running: !!this.ctx.container?.running, ready: this.ready, paused: !!(await this.ctx.storage.get('paused')), startedAt: await this.ctx.storage.get('startedAt'), alarm: await this.ctx.storage.getAlarm(), store: this.files.totals() };
  }
  // stop and keep stopped: the app saves its files on the way out (SIGTERM), then nothing writes to the store
  async stop() {
    await this.ctx.storage.put('paused', Date.now());
    if (this.ctx.container.running) {
      await this.ctx.container.signal(15);
      for (let i = 0; i < 120 && this.ctx.container.running; i++) await new Promise((r) => setTimeout(r, 1000));
      if (this.ctx.container.running) await this.ctx.container.destroy();
    }
    this.ready = false;
    return this.status();
  }
  async start() {
    await this.ctx.storage.delete('paused');
    await this.ensureRunning();
    return this.status();
  }
  async restart() { await this.stop(); return this.start(); }
}

// the Worker: /__admin/* for the import script (bearer ADMIN_TOKEN), everything else goes to the app
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const stub = env.TRADEBOARD.get(env.TRADEBOARD.idFromName('main'));
    if (url.pathname.startsWith('/__admin/')) {
      const token = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
      if (!env.ADMIN_TOKEN || token.length !== env.ADMIN_TOKEN.length || !timingSafeEqual(token, env.ADMIN_TOKEN)) return new Response('forbidden', { status: 403 });
      const sub = url.pathname.slice('/__admin'.length);
      if (sub === '/status') return Response.json(await stub.status());
      if (sub === '/restart' && request.method === 'POST') return Response.json(await stub.restart());
      if (sub === '/stop' && request.method === 'POST') return Response.json(await stub.stop());
      if (sub === '/start' && request.method === 'POST') return Response.json(await stub.start());
      if (sub.startsWith('/store/')) return stub.storeRequest(request.method, 'http://store' + sub.slice('/store'.length) + url.search, request.method === 'GET' || request.method === 'DELETE' ? null : await request.arrayBuffer());
      return new Response('not found', { status: 404 });
    }
    const res = await stub.fetch(request);
    const h = new Headers(res.headers);
    h.set('strict-transport-security', 'max-age=63072000; includeSubDomains');
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
  },
  // also wakes the Durable Object every few minutes in case its alarm was lost
  async scheduled(event, env) {
    const stub = env.TRADEBOARD.get(env.TRADEBOARD.idFromName('main'));
    await stub.status();
    await stub.alarm().catch(() => {});
  }
};

function timingSafeEqual(a, b) {
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
