(() => {
  const C = self.UB_CONFIG;
  const $ = (id) => document.getElementById(id);
  const LS = {
    get: (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  };
  const TZ = "America/Belize";
  const money = (n) => "$" + Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const dayKey = (d = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  const fmtTime = (iso) => new Intl.DateTimeFormat("en-US", { timeZone: TZ, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(iso));
  const isStandalone = () => window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);

  // ---------- haptics ----------
  function haptic(pattern = 18) {
    if (navigator.vibrate) { try { navigator.vibrate(pattern); return; } catch {} }
    // iOS 18+: toggling a native switch fires the Taptic Engine
    try { $("hapticLabel").click(); } catch {}
  }

  // ---------- ledger ----------
  function localDeposits() { return LS.get("ub.local", []); }
  function addLocalDeposit(d) {
    if (!d || !d.id) return;
    const list = localDeposits();
    if (!list.find((x) => x.id === d.id)) { list.push(d); LS.set("ub.local", list); }
  }
  async function fetchLedger() {
    for (const url of C.ledgerUrls) {
      try {
        const res = await fetch(url, { cache: "no-store", headers: url.includes("api.github.com") ? { Accept: "application/vnd.github.raw+json" } : {} });
        if (!res.ok) continue;
        const data = await res.json();
        LS.set("ub.remote", data.deposits || []);
        return;
      } catch {}
    }
  }
  async function pullFromWorker() {
    // deposits the service worker received via push but the page hasn't seen yet
    try {
      const cache = await caches.open("ub-inbox");
      const res = await cache.match("inbox");
      if (!res) return;
      const list = await res.json();
      list.forEach(addLocalDeposit);
    } catch {}
  }
  function allDeposits() {
    const map = new Map();
    // server copy wins over the phone's copy, so a sender removed on the server disappears here too
    [...localDeposits(), ...LS.get("ub.remote", [])].forEach((d) => map.set(d.id, d));
    const banned = /sparrow|legion/i;
    [...map].forEach(([id, d]) => { if (banned.test(d.from || "") || banned.test(d.memo || "")) map.delete(id); });
    return [...map.values()].sort((a, b) => new Date(b.ts) - new Date(a.ts));
  }

  // ---------- balance ----------
  let shown = LS.get("ub.shownBalance", 0);
  function animateBalance(target) {
    const el = $("balance");
    const from = shown;
    if (Math.abs(target - from) < 0.005) { el.textContent = money(target); return; }
    const dur = Math.min(2600, 900 + Math.log10(Math.max(10, target - from)) * 250);
    const t0 = performance.now();
    let lastTick = 0;
    const step = (t) => {
      const p = Math.min(1, (t - t0) / dur);
      const e = 1 - Math.pow(1 - p, 3);
      el.textContent = money(from + (target - from) * e);
      if (t - lastTick > 140 && p < 1) { lastTick = t; if (navigator.vibrate) navigator.vibrate(4); }
      if (p < 1) requestAnimationFrame(step);
      else { el.classList.add("pulse"); haptic([20, 40, 30]); setTimeout(() => el.classList.remove("pulse"), 1300); }
    };
    requestAnimationFrame(step);
    shown = target; LS.set("ub.shownBalance", target);
  }

  // ---------- render ----------
  function render() {
    const deps = allDeposits();
    const total = deps.reduce((s, d) => s + Number(d.amount), 0);
    const seen = new Set(LS.get("ub.seen", []));
    const ul = $("activity");
    ul.innerHTML = "";
    deps.slice(0, 40).forEach((d) => {
      const li = document.createElement("li");
      li.className = "tx" + (seen.has(d.id) ? "" : " new");
      li.innerHTML = `<div class="tx-ic">✦</div>
        <div class="tx-main"><div class="tx-from"></div><div class="tx-memo"></div></div>
        <div class="tx-amt"><b></b><div></div></div>`;
      li.querySelector(".tx-from").textContent = d.from;
      li.querySelector(".tx-memo").textContent = d.memo;
      li.querySelector(".tx-amt b").textContent = "+" + money(d.amount);
      li.querySelector(".tx-amt div").textContent = fmtTime(d.ts);
      li.onclick = () => openDeposit(d);
      ul.appendChild(li);
    });
    $("activityEmpty").hidden = deps.length > 0;
    const unseen = deps.filter((d) => !seen.has(d.id));
    $("bellDot").hidden = unseen.length === 0;
    const todays = deps.filter((d) => dayKey(new Date(d.ts)) === dayKey());
    $("todayLine").textContent = todays.length
      ? `${todays.length} deposit${todays.length > 1 ? "s" : ""} today · ${money(todays.reduce((s, d) => s + Number(d.amount), 0))}`
      : "Deposits arrive when you least expect them.";
    animateBalance(total);
    renderMoves();
    return unseen;
  }

  // ---------- real move log ----------
  function moves() { return LS.get("ub.moves", {}); }
  function saveMove(text) {
    text = (text || "").trim();
    if (!text) return false;
    const m = moves(); const k = dayKey();
    m[k] = m[k] ? m[k] + "\n" + text : text;
    LS.set("ub.moves", m);
    return true;
  }
  function streak() {
    const m = moves(); let n = 0; const d = new Date();
    if (!m[dayKey(d)]) d.setTime(d.getTime() - 864e5); // today not logged yet still keeps yesterday's streak alive
    while (m[dayKey(d)]) { n++; d.setTime(d.getTime() - 864e5); }
    return n;
  }
  function renderMoves() {
    const m = moves();
    const keys = Object.keys(m).sort().reverse();
    const s = streak();
    $("streak").textContent = s ? `🔥 ${s}-day streak` : "";
    $("moveSaved").textContent = m[dayKey()] ? "Logged today ✓" : "";
    $("logCard").hidden = keys.length === 0;
    const ul = $("moveLog"); ul.innerHTML = "";
    keys.slice(0, 30).forEach((k) => {
      const li = document.createElement("li");
      const d = document.createElement("span"); d.className = "d"; d.textContent = k;
      li.appendChild(d); li.appendChild(document.createTextNode(m[k]));
      ul.appendChild(li);
    });
  }
  $("moveSave").onclick = () => {
    if (saveMove($("moveInput").value)) { $("moveInput").value = ""; haptic(); renderMoves(); }
  };

  // ---------- feel-it overlay ----------
  const PROMPTS = [
    "Breathe it in.",
    "Where is this money going?",
    "Who are you when you have it?",
    "Let your body know this is normal.",
    "This is what receiving feels like.",
  ];
  let timer = null; let current = null;
  const FEEL_SECONDS = 20; // Abraham Hicks: 17 seconds of pure focus gets it moving
  function openDeposit(d) {
    current = d;
    haptic([30, 60, 30]);
    $("dAmount").textContent = "+" + money(d.amount);
    $("dFrom").textContent = d.from;
    $("dMemo").textContent = d.memo ? `“${d.memo}”` : "";
    $("dTime").textContent = fmtTime(d.ts);
    $("earnBox").hidden = !d.earn;
    $("earnInput").value = "";
    $("overlay").hidden = false;
    const btn = $("receiveBtn"); btn.disabled = true; btn.textContent = "Feel it first…";
    const ring = $("ringFg"); const feel = document.querySelector(".feel");
    feel.classList.add("breathe");
    ring.style.transition = "none"; ring.style.strokeDashoffset = 326.7;
    requestAnimationFrame(() => requestAnimationFrame(() => { ring.style.transition = `stroke-dashoffset ${FEEL_SECONDS}s linear`; ring.style.strokeDashoffset = 0; }));
    let left = FEEL_SECONDS; $("feelCount").textContent = left; $("feelPrompt").textContent = PROMPTS[0];
    clearInterval(timer);
    timer = setInterval(() => {
      left--;
      $("feelCount").textContent = Math.max(0, left);
      if ((FEEL_SECONDS - left) % 4 === 0 && left > 0) { $("feelPrompt").textContent = PROMPTS[((FEEL_SECONDS - left) / 4) % PROMPTS.length]; haptic(10); }
      if (left <= 0) {
        clearInterval(timer);
        feel.classList.remove("breathe");
        $("feelCount").textContent = "✓";
        $("feelPrompt").textContent = PROMPTS[3 + Math.floor(Math.random() * 2)];
        btn.disabled = false; btn.textContent = "Received";
        haptic([20, 50, 20, 50, 40]);
      }
    }, 1000);
  }
  $("receiveBtn").onclick = () => {
    if (current && current.earn) saveMove($("earnInput").value);
    if (current) { const s = new Set(LS.get("ub.seen", [])); s.add(current.id); LS.set("ub.seen", [...s]); }
    $("overlay").hidden = true; current = null;
    haptic();
    render();
  };
  $("bellBtn").onclick = () => {
    const seen = new Set(LS.get("ub.seen", []));
    const next = allDeposits().find((d) => !seen.has(d.id));
    if (next) openDeposit(next);
    else if (typeof Notification !== "undefined" && Notification.permission !== "granted" && isStandalone()) $("enableCard").scrollIntoView({ behavior: "smooth" });
  };

  // ---------- mind movie ----------
  const mv = $("movieVideo");
  function openMovie(night) {
    $("movieOverlay").hidden = false;
    $("movieOverlay").classList.toggle("night", !!night);
    $("movieStartLabel").textContent = night ? "Watch, then close your eyes and replay it" : "Watch your mind movie";
    $("movieStart").hidden = false;
    mv.currentTime = 0;
    // a tap on a notification counts as a gesture on most phones; if the browser still says no, the big play button is there
    mv.play().then(() => { $("movieStart").hidden = true; }).catch(() => {});
  }
  function closeMovie() { mv.pause(); $("movieOverlay").hidden = true; }
  $("movieBtn").onclick = () => { haptic(); openMovie(false); };
  $("movieStart").onclick = () => { mv.play().then(() => { $("movieStart").hidden = true; }).catch(() => {}); };
  $("movieClose").onclick = closeMovie;
  mv.onended = () => { haptic([20, 60, 20]); closeMovie(); $("moveInput").focus(); };
  mv.onpause = () => { if (!mv.ended && !$("movieOverlay").hidden) $("movieStart").hidden = false; };
  mv.onplay = () => { $("movieStart").hidden = true; };

  // ---------- push enrollment ----------
  function b64ToBytes(s) {
    const pad = "=".repeat((4 - (s.length % 4)) % 4);
    const b = atob((s + pad).replace(/-/g, "+").replace(/_/g, "/"));
    return Uint8Array.from(b, (c) => c.charCodeAt(0));
  }
  async function enroll() {
    const msg = $("enableMsg");
    try {
      const perm = await Notification.requestPermission();
      if (perm !== "granted") { msg.textContent = "Alerts are off. Turn them on in Settings › Notifications › Universe Bank."; return; }
      const reg = await navigator.serviceWorker.ready;
      let sub = await reg.pushManager.getSubscription();
      if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(C.vapidPublicKey) });
      const res = await fetch(C.enrollUrl, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(sub.toJSON()) });
      if (!res.ok) throw new Error("enroll " + res.status);
      LS.set("ub.enrolled", sub.endpoint);
      haptic([20, 40, 20]);
      reg.showNotification("Universe Bank", {
        body: "Your account is open. Deposits will arrive at random. Your opening deposit lands in about a minute.",
        icon: "icons/icon-192.png", badge: "icons/badge-96.png", tag: "welcome",
      });
      setupCards();
    } catch (e) {
      msg.textContent = "Couldn't turn on alerts: " + (e.message || e) + ". Try again.";
    }
  }
  $("enableBtn").onclick = enroll;

  async function setupCards() {
    const hasPush = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
    $("installCard").hidden = !(isIOS && !isStandalone());
    let enrolled = false;
    if (hasPush && Notification.permission === "granted") {
      try {
        const reg = await navigator.serviceWorker.ready;
        const sub = await reg.pushManager.getSubscription();
        enrolled = !!sub && LS.get("ub.enrolled") === sub.endpoint;
      } catch {}
    }
    $("enableCard").hidden = !hasPush || enrolled || (isIOS && !isStandalone());
  }

  // ---------- boot ----------
  async function refresh() {
    await pullFromWorker();
    await fetchLedger();
    const unseen = render();
    return unseen;
  }
  async function boot() {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("sw.js").catch(() => {});
      navigator.serviceWorker.addEventListener("message", async (ev) => {
        if (ev.data && ev.data.type === "deposit") { addLocalDeposit(ev.data.deposit); render(); }
        if (ev.data && ev.data.type === "movie") openMovie(ev.data.bedtime);
        if (ev.data && ev.data.type === "open") { addLocalDeposit(ev.data.deposit); render(); openDeposit(ev.data.deposit); }
      });
    }
    // deep link from a tapped notification
    const q = new URLSearchParams(location.search);
    let deep = null;
    if (q.get("d")) {
      try { deep = JSON.parse(q.get("d")); addLocalDeposit(deep); } catch {}
      history.replaceState(null, "", location.pathname);
    }
    const movieQ = q.get("movie");
    if (movieQ) history.replaceState(null, "", location.pathname);
    render();
    setupCards();
    if (movieQ) openMovie(movieQ === "night");
    await refresh();
    if (deep && !movieQ) openDeposit(deep);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
  }
  window.UB = { openDeposit, addLocalDeposit, render };
  boot();
})();
