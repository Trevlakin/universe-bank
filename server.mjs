// Universe Bank server for Railway: serves the app and runs the random deposit engine.
// Env: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, DATA_DIR (a Railway volume, e.g. /data), PORT.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import webpush from "web-push";
import { STORIES, HEADLINES } from "./stories.mjs";

const APP = path.dirname(new URL(import.meta.url).pathname);
const SITE = path.join(APP, "site");
const DATA = process.env.DATA_DIR || path.join(APP, "data");
const PORT = Number(process.env.PORT || 3000);
const BELIZE_OFFSET_H = -6; // Belize has no daylight saving
const DAY_START_MIN = 6.5 * 60, DAY_SPAN_MIN = 16 * 60; // 6:30 AM - 10:30 PM Belize
const now = () => (process.env.FAKE_NOW ? new Date(process.env.FAKE_NOW) : new Date());

fs.mkdirSync(DATA, { recursive: true });
const STATE = path.join(DATA, "state.json");
const LEDGER = path.join(DATA, "ledger.json");
const read = (f, d) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return d; } };
const write = (f, v) => { fs.writeFileSync(f + ".tmp", JSON.stringify(v, null, 2)); fs.renameSync(f + ".tmp", f); };
let state = read(STATE, { subs: [], plan: null });
let ledger = read(LEDGER, { deposits: [] });

const VAPID_PUBLIC = process.env.VAPID_PUBLIC_KEY;
if (VAPID_PUBLIC && process.env.VAPID_PRIVATE_KEY) webpush.setVapidDetails("https://universe-bank.app", VAPID_PUBLIC, process.env.VAPID_PRIVATE_KEY);
else console.warn("VAPID keys missing: alerts disabled");

const rand = () => crypto.randomInt(0, 2 ** 32) / 2 ** 32;
const pick = (a) => a[Math.floor(rand() * a.length)];
const fmt = (n) => "$" + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const belizeDay = (d) => new Date(d.getTime() + BELIZE_OFFSET_H * 3600e3).toISOString().slice(0, 10);
const ALLOWED_PUSH_HOSTS = [/\.push\.apple\.com$/, /^fcm\.googleapis\.com$/, /\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/];

function amount() {
  const r = rand();
  let v;
  if (r < 0.07) v = 750_000 * Math.exp(rand() * Math.log(10));      // rare spike: $750K - $7.5M
  else if (r < 0.25) v = 150_000 * Math.exp(rand() * Math.log(3.3)); // big: $150K - $500K
  else v = 43_000 * Math.exp(rand() * Math.log(3.5));                // usual: $43K - $150K
  return Math.max(43_000, Math.round(v * 100) / 100);
}
function makeDeposit(at, opening = false) {
  const [from, memo] = opening ? ["Universe Bank", "Opening deposit. Welcome. Get used to this."] : pick(STORIES);
  return {
    id: "dep_" + crypto.randomBytes(6).toString("hex"), at: at.toISOString(),
    amount: opening ? Math.round(4_300_000 + rand() * 5_700_000) / 100 : amount(),
    from, memo, earn: !opening && rand() < 0.25, headline: pick(HEADLINES), sent: false,
  };
}
function planDay(day, t) {
  const r = rand();
  const count = r < 0.22 ? 0 : r < 0.72 ? 1 : r < 0.93 ? 2 : 3; // quiet days, occasional triple
  const startUtc = Date.parse(day + "T00:00:00Z") - BELIZE_OFFSET_H * 3600e3;
  const deposits = [];
  for (let i = 0; i < count; i++) deposits.push(makeDeposit(new Date(startUtc + (DAY_START_MIN + rand() * DAY_SPAN_MIN) * 60e3)));
  // planning mid-day (first boot): drop times already past instead of firing them at once
  return { day, deposits: deposits.filter((d) => Date.parse(d.at) > t.getTime() - 5 * 60e3).sort((a, b) => a.at.localeCompare(b.at)) };
}

async function send(dep, t) {
  const payload = JSON.stringify({
    id: dep.id, ts: t.toISOString(), amount: dep.amount, from: dep.from, memo: dep.memo, earn: dep.earn,
    title: dep.headline.replace("{amt}", fmt(dep.amount)), body: `${dep.from}\nMemo: ${dep.memo}`,
  });
  let delivered = 0;
  for (const s of [...state.subs]) {
    if (process.env.DRY_RUN === "1" || !VAPID_PUBLIC) { delivered++; continue; }
    try { await webpush.sendNotification(s, payload, { TTL: 6 * 3600, urgency: "high" }); delivered++; }
    catch (e) {
      console.log("push failed", e.statusCode);
      if (e.statusCode === 404 || e.statusCode === 410) state.subs = state.subs.filter((x) => x.endpoint !== s.endpoint);
    }
  }
  return delivered;
}

let ticking = false;
export async function tick() {
  if (ticking) return; ticking = true;
  try {
    const t = now();
    if (!state.subs.length) return;
    const today = belizeDay(t);
    if (!state.plan || state.plan.day !== today) { state.plan = planDay(today, t); console.log(`planned ${state.plan.deposits.length} for ${today}`); }
    let changed = false;
    for (const dep of state.plan.deposits) {
      if (dep.sent || Date.parse(dep.at) > t.getTime()) continue;
      const n = await send(dep, t);
      dep.sent = true; changed = true;
      if (n > 0) { ledger.deposits.push({ id: dep.id, ts: t.toISOString(), amount: dep.amount, from: dep.from, memo: dep.memo, earn: dep.earn }); console.log(`sent ${fmt(dep.amount)}`); }
    }
    write(STATE, state);
    if (changed) write(LEDGER, ledger);
  } catch (e) { console.error("tick failed", e); } finally { ticking = false; }
}

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".webmanifest": "application/manifest+json", ".png": "image/png", ".svg": "image/svg+xml" };
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  if (req.method === "POST" && url.pathname === "/api/subscribe") {
    let body = "";
    req.on("data", (c) => { body += c; if (body.length > 8192) req.destroy(); });
    req.on("end", async () => {
      try {
        const sub = JSON.parse(body);
        const host = new URL(sub.endpoint).host;
        if (!sub.keys?.p256dh || !sub.keys?.auth || !ALLOWED_PUSH_HOSTS.some((re) => re.test(host))) throw new Error("bad subscription");
        if (!state.subs.find((s) => s.endpoint === sub.endpoint)) {
          state.subs = [...state.subs, { endpoint: sub.endpoint, keys: sub.keys, added: now().toISOString() }].slice(-5);
          if (!ledger.deposits.length) {
            state.plan = state.plan && state.plan.day === belizeDay(now()) ? state.plan : planDay(belizeDay(now()), now());
            state.plan.deposits.unshift(makeDeposit(new Date(now().getTime() + 45e3), true)); // opening deposit ~45s later
          }
          write(STATE, state);
        }
        res.writeHead(200, { "Content-Type": "application/json" }).end('{"ok":true}');
      } catch { res.writeHead(400).end('{"ok":false}'); }
    });
    return;
  }
  if (url.pathname === "/ledger.json") { res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify(ledger)); return; }
  if (url.pathname === "/health") { res.writeHead(200).end("ok"); return; }
  let p = path.normalize(path.join(SITE, decodeURIComponent(url.pathname)));
  if (!p.startsWith(SITE)) { res.writeHead(403).end(); return; }
  if (fs.existsSync(p) && fs.statSync(p).isDirectory()) p = path.join(p, "index.html");
  fs.readFile(p, (err, buf) => {
    if (err) { res.writeHead(404).end("Not found"); return; }
    res.writeHead(200, { "Content-Type": TYPES[path.extname(p)] || "application/octet-stream", "Cache-Control": "no-cache" }).end(buf);
  });
});

if (process.env.NO_LISTEN !== "1") {
  server.listen(PORT, () => console.log("Universe Bank on", PORT));
  setInterval(tick, 30e3); tick();
}
export { server, state, ledger };
