// Tradeboard offline: visit once, cut the network, and the app must still open and show the last
// data it saw (read-only, with the "Offline" bar); a change must be refused with a clear message;
// back online the bar goes away; signing out deletes the data copy.
// Runs its own server on a temporary data folder (nothing real is touched).
// Usage: node test/browser/offline.pw.mjs [chrome|firefox|webkit|all]
import { chromium, firefox, webkit } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const ROOT = new URL("../../", import.meta.url).pathname;
const which = process.argv[2] || "chrome";
const engines = { chrome: () => chromium.launch({ channel: "chrome" }), firefox: () => firefox.launch(), webkit: () => webkit.launch() };
const PORT = 8813, SITE = `http://127.0.0.1:${PORT}`, PASSWORD = "offline-test-password";
let failed = 0;
const ok = (c, m) => { console.log((c ? "ok   " : "FAIL ") + m); if (!c) failed++; };

const data = fs.mkdtempSync(path.join(os.tmpdir(), "tb-offline-"));
let server = null;
async function startServer() {
  for (let i = 0; i < 40; i++) { try { await fetch(SITE + "/api/session"); } catch { break; } await new Promise((r) => setTimeout(r, 250)); }   // the port must be free
  server = spawn(process.execPath, ["server/index.js"], { cwd: ROOT, env: { ...process.env, TB_DATA: data, PORT: String(PORT), APP_PASSWORD: PASSWORD, TB_MASTER_KEY: "0".repeat(64) }, stdio: "ignore" });
  for (let i = 0; i < 80; i++) { try { if ((await fetch(SITE + "/api/session")).ok) return; } catch {} await new Promise((r) => setTimeout(r, 250)); }
  throw new Error("the test server did not start");
}
async function stopServer() { const s = server; server = null; if (!s || s.exitCode !== null) return; const gone = new Promise((r) => s.once("exit", r)); s.kill("SIGKILL"); await gone; }
let stopped = false;
const stop = () => { if (stopped) return; stopped = true; try { server && server.kill("SIGKILL"); } catch {} try { fs.rmSync(data, { recursive: true, force: true, maxRetries: 5 }); } catch {} };
process.on("exit", stop);
setTimeout(() => { console.log("FAIL took too long"); process.exit(1); }, 240000);
await startServer();

for (const [label, launch] of Object.entries(engines)) {
  if (which !== "all" && which !== label) continue;
  console.log("== " + label);
  const browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 1300, height: 860 } });
  const page = await ctx.newPage();
  const errors = [];
  // WebKit reports the live-updates stream failing while offline as a page error: expected, not ours
  page.on("pageerror", (e) => { if (!/api\/events due to access control checks/.test(e.message)) errors.push(e.message); });
  const step = (m) => process.env.V && console.log("   … " + m);
  // sign in and make a board, online
  await page.goto(SITE + "/");
  const login = await page.evaluate(async (pw) => (await fetch("/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: pw }) })).status, PASSWORD);
  ok(login === 200, `signed in (${login})`);
  const board = await page.evaluate(async () => { const r = await fetch("/api/boards", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Offline test board" }) }); const t = await r.text(); try { return JSON.parse(t); } catch (e) { return { status: r.status, text: t.slice(0, 200) }; } });
  if (!board.id) { console.log("FAIL could not make a board:", JSON.stringify(board)); process.exit(1); }
  step("open the board");
  await page.goto(SITE + "/board/" + board.id);
  await page.waitForFunction(() => document.querySelector("#board-name") && document.querySelector("#board-name").value === "Offline test board", null, { timeout: 20000 });
  step("wait for the service worker");
  const sw = await page.evaluate(async () => { for (let i = 0; i < 100 && !navigator.serviceWorker.controller; i++) await new Promise((r) => setTimeout(r, 100)); return !!navigator.serviceWorker.controller; });
  if (!sw) { await page.reload(); await page.waitForTimeout(800); }
  ok(await page.evaluate(() => !!navigator.serviceWorker.controller), "the service worker controls the app");
  await page.reload();                                           // the data seen is now kept
  await page.waitForFunction(() => document.querySelector("#board-name").value === "Offline test board", null, { timeout: 20000 });
  const keptState = await page.evaluate(async () => { for (let i = 0; i < 50; i++) { const c = await caches.open("tb-data"); if (await c.match("/api/state")) return true; await new Promise((r) => setTimeout(r, 100)); } return false; });
  ok(keptState, "the data seen is kept for offline use");
  if (process.env.V) console.log("   … kept", JSON.stringify(await page.evaluate(async () => { const c = await caches.open("tb-data"); return (await c.keys()).map((r) => new URL(r.url).pathname + new URL(r.url).search); })));
  step("offline: the server stops and the network is cut");
  await stopServer();
  await ctx.setOffline(true);
  await page.reload();
  await page.waitForFunction(() => document.querySelector("#board-name") && document.querySelector("#board-name").value === "Offline test board", null, { timeout: 20000 }).catch(() => {});
  if (process.env.V) console.log("   … probe", JSON.stringify(await page.evaluate(async () => { const r = await fetch("/api/state").catch((e) => null); const { OFFLINE } = await import("/js/ui.js"); return { status: r && r.status, hdr: r && r.headers.get("x-tb-offline"), since: OFFLINE.since, ls: OFFLINE.listeners.size, bar: !!document.getElementById("offline-bar") }; })));
  await page.waitForFunction(() => !!document.getElementById("offline-bar"), null, { timeout: 8000 }).catch(() => {});
  const stateCopy = await page.evaluate(async () => (await fetch("/api/state")).status);
  ok(stateCopy === 200, "offline: the account's state is in the copy too");
  const off = await page.evaluate(() => ({ name: document.querySelector("#board-name").value, bar: (document.getElementById("offline-bar") || {}).textContent || "" }));
  ok(off.name === "Offline test board", "offline: Tradeboard opens and shows the board");
  ok(/Offline — showing the data of/.test(off.bar), `offline: the bar says the data is a copy (“${off.bar.slice(0, 60)}…”)`);
  const change = await page.evaluate(async () => { const { api } = await import("/js/ui.js"); try { await api("/api/boards", { method: "POST", body: { name: "x" } }); return "saved"; } catch (e) { return e.message; } });
  ok(/not saved/.test(change), `offline: a change is refused (“${change}”)`);
  await page.goto(SITE + "/").catch(() => {});
  ok(await page.evaluate(() => !!document.querySelector(".top, #app")), "offline: the home page opens too");
  // back online
  await startServer();
  await ctx.setOffline(false);
  await page.goto(SITE + "/board/" + board.id);
  await page.waitForFunction(() => document.querySelector("#board-name").value === "Offline test board", null, { timeout: 20000 });
  await page.waitForTimeout(500);
  ok(await page.evaluate(() => !document.getElementById("offline-bar")), "back online: the bar is gone");
  // signing out deletes the data copy
  const left = await page.evaluate(async () => { await fetch("/api/logout", { method: "POST" }); await new Promise((r) => setTimeout(r, 500)); return (await caches.keys()).filter((k) => k === "tb-data").length; });
  ok(left === 0, "signing out deletes the copy of the data");
  ok(errors.length === 0, "no script errors" + (errors.length ? ": " + errors.slice(0, 3).join(" | ") : ""));
  await browser.close();
}
await stopServer();
stop();
console.log(failed ? `\n${failed} FAILED` : "\nall good");
process.exit(failed ? 1 : 0);
