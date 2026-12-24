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

// GitHub refuses files over 100 MB, so the full quality movie ships as movie-parts/movie.mp4.00, .01, ...
// and is joined into site/movie.mp4 on boot, before the server listens.
const PARTS = path.join(APP, "movie-parts");
const MOVIE = path.join(SITE, "movie.mp4");
function joinMovie() {
  const parts = fs.readdirSync(PARTS).filter((f) => /^movie\.mp4\.\d+$/.test(f)).sort().map((f) => path.join(PARTS, f));
  const tmp = MOVIE + ".tmp";
  fs.rmSync(tmp, { force: true });
  for (const p of parts) fs.appendFileSync(tmp, fs.readFileSync(p));
  fs.renameSync(tmp, MOVIE);
  console.log(`movie joined from ${parts.length} parts, ${fs.statSync(MOVIE).size} bytes`);
}
try { joinMovie(); } catch (e) { console.error("movie join failed", e); } // alerts must still run
const STATE = path.join(DATA, "state.json");
const LEDGER = path.join(DATA, "ledger.json");
const read = (f, d) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return d; } };
const write = (f, v) => { fs.writeFileSync(f + ".tmp", JSON.stringify(v, null, 2)); fs.renameSync(f + ".tmp", f); };
let state = read(STATE, { subs: [], plan: null });
let ledger = read(LEDGER, { deposits: [] });

// Senders Trevor never wants to see again. Past and planned deposits from them are rewritten on boot.
const BANNED = /sparrow|legion/i;
function scrub() {
  let n = 0;
  const fix = (d) => { if (d && (BANNED.test(d.from || "") || BANNED.test(d.memo || ""))) { [d.from, d.memo] = pick(STORIES); n++; } };
  ledger.deposits.forEach(fix);
  (state.plan?.deposits || []).forEach(fix);
  if (n) { write(LEDGER, ledger); write(STATE, state); console.log(`scrubbed ${n} deposits`); }
}

const VAPID_PUBLIC = process.env.VAPID_PUBLIC_KEY;
if (VAPID_PUBLIC && process.env.VAPID_PRIVATE_KEY) webpush.setVapidDetails("https://universe-bank.app", VAPID_PUBLIC, process.env.VAPID_PRIVATE_KEY);
else console.warn("VAPID keys missing: alerts disabled");

const rand = () => crypto.randomInt(0, 2 ** 32) / 2 ** 32;
const pick = (a) => a[Math.floor(rand() * a.length)];
const fmt = (n) => "$" + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const belizeDay = (d) => new Date(d.getTime() + BELIZE_OFFSET_H * 3600e3).toISOString().slice(0, 10);
const ALLOWED_PUSH_HOSTS = [/\.push\.apple\.com$/, /^fcm\.googleapis\.com$/, /\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/];

scrub();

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

// ---------- mind movie reminders ----------
// Two at random during the day plus one at bedtime. Env MOVIE_BEDTIME = "HH:MM" Belize (default 23:30).
const MOVIE_DAY_START_MIN = 9 * 60, MOVIE_DAY_END_MIN = 20 * 60, MOVIE_GAP_MIN = 180;
const [BED_H, BED_M] = (process.env.MOVIE_BEDTIME || "23:30").split(":").map(Number);
const MOVIE_LINES = [
  ["Your mind movie", "3 minutes. Breathe with the kaleidoscope. Feel it. Go."],
  ["Pause. Watch your life.", "The house, the deck, the $30K. Feel it like it already happened."],
  ["This is already yours", "Watch your mind movie and let your body believe it."],
  ["Quick reset", "Three minutes with your mind movie. Then one real move."],
];
const MOVIE_BEDTIME_LINE = ["Last thing before sleep", "Watch your mind movie, then close your eyes and replay it. Dim the screen."];
function planMovies(day, t) {
  const startUtc = Date.parse(day + "T00:00:00Z") - BELIZE_OFFSET_H * 3600e3;
  const span = MOVIE_DAY_END_MIN - MOVIE_DAY_START_MIN;
  let a, b;
  do { a = rand() * span; b = rand() * span; } while (Math.abs(a - b) < MOVIE_GAP_MIN);
  const mins = [a, b].map((m) => MOVIE_DAY_START_MIN + m).sort((x, y) => x - y);
  const items = mins.map((m) => ({ id: "mov_" + crypto.randomBytes(6).toString("hex"), at: new Date(startUtc + m * 60e3).toISOString(), bedtime: false, sent: false }));
  items.push({ id: "mov_" + crypto.randomBytes(6).toString("hex"), at: new Date(startUtc + (BED_H * 60 + BED_M) * 60e3).toISOString(), bedtime: true, sent: false });
  return { day, items: items.filter((m) => Date.parse(m.at) > t.getTime() - 5 * 60e3) };
}
async function pushAll(payload) {
  let delivered = 0;
  for (const s of [...state.subs]) {
    if (process.env.DRY_RUN === "1" || !VAPID_PUBLIC) { delivered++; continue; }
    try { await webpush.sendNotification(s, payload, { TTL: 2 * 3600, urgency: "high" }); delivered++; }
    catch (e) {
      console.log("push failed", e.statusCode);
      if (e.statusCode === 404 || e.statusCode === 410) state.subs = state.subs.filter((x) => x.endpoint !== s.endpoint);
    }
  }
  return delivered;
}
async function sendMovie(m) {
  const [title, body] = m.bedtime ? MOVIE_BEDTIME_LINE : pick(MOVIE_LINES);
  return pushAll(JSON.stringify({ type: "movie", id: m.id, title, body, bedtime: m.bedtime }));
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
    if (!state.movies || state.movies.day !== today) { state.movies = planMovies(today, t); console.log(`planned ${state.movies.items.length} movie reminders for ${today}`); }
    for (const m of state.movies.items) {
      if (m.sent || Date.parse(m.at) > t.getTime()) continue;
      m.sent = true;
      const n = await sendMovie(m);
      console.log(`movie reminder${m.bedtime ? " (bedtime)" : ""} to ${n}`);
    }
    write(STATE, state);
    if (changed) write(LEDGER, ledger);
  } catch (e) { console.error("tick failed", e); } finally { ticking = false; }
}

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".webmanifest": "application/manifest+json", ".png": "image/png", ".svg": "image/svg+xml", ".mp4": "video/mp4", ".jpg": "image/jpeg" };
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
  fs.stat(p, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404).end("Not found"); return; }
    const type = TYPES[path.extname(p)] || "application/octet-stream";
    const cache = path.extname(p) === ".mp4" ? "public, max-age=86400" : "no-cache";
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || "");
    if (m && (m[1] || m[2])) {
      // byte ranges: Safari will not play a video without them
      let start = m[1] ? Number(m[1]) : st.size - Number(m[2]);
      let end = m[1] && m[2] ? Number(m[2]) : st.size - 1;
      start = Math.max(0, start); end = Math.min(end, st.size - 1);
      if (start > end) { res.writeHead(416, { "Content-Range": `bytes */${st.size}` }).end(); return; }
      res.writeHead(206, { "Content-Type": type, "Content-Range": `bytes ${start}-${end}/${st.size}`, "Accept-Ranges": "bytes", "Content-Length": end - start + 1, "Cache-Control": cache });
      if (req.method === "HEAD") { res.end(); return; }
      fs.createReadStream(p, { start, end }).pipe(res);
      return;
    }
    res.writeHead(200, { "Content-Type": type, "Accept-Ranges": "bytes", "Content-Length": st.size, "Cache-Control": cache });
    if (req.method === "HEAD") { res.end(); return; }
    fs.createReadStream(p).pipe(res);
  });
});

if (process.env.NO_LISTEN !== "1") {
  server.listen(PORT, () => console.log("Universe Bank on", PORT));
  setInterval(tick, 30e3); tick();
}
export { server, state, ledger };
