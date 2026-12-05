// Card Scanner — the phone camera for Bulk scan. Every picture goes to the computer's scan inbox at full resolution,
// through a queue that survives a dropped signal, and what the computer found comes back here per picture: how many
// cards, which need a retake (glare, blur, cut off), each card's name and value, whether it's already in stock, and its
// inventory number once it's added — while the cards are still on the table.
// Names tell the computer how pictures go together: phone-<session>-<n>-a (front), -b (back), -s (one picture).
// Two ways to the computer (3.20): through the MJC store — this page at /scan/ on the store's address, from any Wi-Fi or
// cell signal (no signal: pictures wait here and go when it's back) — or straight to it on the home Wi-Fi (/phone).
// Inventory changes only by "＋ Add": here (the computer that read the pictures adds the cards it trusts; ⚠ ones wait
// for a check on a computer) or on the computer. The website changes only from the computer.
// 3.21: an app with four tabs — Scan (the shutter and what was just read), Cards (every card, filters, ＋ Add), History
// (this session and earlier ones on this phone, shareable) and Settings. The sending, reading and adding underneath are
// the same as 3.20.
// A phone still on the old address (/phone.html, before 3.19.1) moves to /phone?s=…, the one that can go on the Home
// Screen (the computer itself, testing on localhost, stays put).
if (location.pathname === "/phone.html" && !/^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/.test(location.hostname)) location.replace("/phone");
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
// cents whenever there are any (3.27: a lot's shares — $225.51 + … — have to add up to its $850 on the screen too)
const usd = (v) => { if (v == null) return "—"; const d = Math.abs(v) < 100 || Math.round(Math.abs(v) * 100) % 100 ? 2 : 0; return `$${Number(v).toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d })}`; };
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
const ls = {
  get: (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode: this session only */ } },
  /** like set, but says whether it fit (the phone keeps about 5 MB for a page) */
  fits: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
};
/** A picture whose thumbnail had to go to make room (see save) shows this plain tile instead */
const NO_THUMB = "data:image/svg+xml;utf8," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 3 4"><rect width="3" height="4" fill="#2a2d36"/></svg>');
const thumbOf = (p) => p.thumb || NO_THUMB;
const PROBLEM = { glare: "glare", blurry: "blurry", cut_off: "cut off by the edge", too_small: "too small", covered: "covered" };

const CLOUD = location.pathname.startsWith("/scan");
// straight to the computer through its Tailscale address (100.64.0.0/10) — from anywhere while Tailscale is on (3.22)
const TAILSCALE = !CLOUD && /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(location.hostname);
// the scanner key is in the address the QR code or Home Screen icon opened (kept, should the page open without it)
const KEY = CLOUD ? (() => { const k = new URLSearchParams(location.search).get("s"); if (k) ls.set("scanKey", k); return k || ls.get("scanKey", ""); })() : "";
const json = (body) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
/** A call to the computer: through the store (with the scanner key) or straight to it */
const api = (url, opts = {}) => fetch(url, CLOUD ? { ...opts, headers: { ...(opts.headers || {}), "x-scan-key": KEY } } : opts);
const API = CLOUD
  ? { status: (s) => `/scan/status?session=${encodeURIComponent(s)}`, pic: (n) => `/scan/pic/${encodeURIComponent(n)}`, add: "/scan/add" }
  : { status: (s) => `/api/scan/phone-status?session=${encodeURIComponent(s)}`, pic: (n) => `/api/scan/inbox/${encodeURIComponent(n)}`, add: "/api/scan/phone-add" };
let linkGone = false; // the store said this link was replaced (a new one was made on the computer)
// which store this phone talks to: Paid, the card search and "It's right" ride the store's 1.6.0. An older one would
// take "It's right" as a plain ＋ Add and leave the card unchecked, so the phone says what's missing instead of trying.
let storeVersion = null;
if (CLOUD) fetch("/health").then((r) => r.json()).then((j) => (storeVersion = j.version || null)).catch(() => {});
const storeBefore = (v) => CLOUD && storeVersion != null && String(storeVersion).split(".").map(Number).reduce((d, n, k) => d || n - (v.split(".").map(Number)[k] || 0), 0) < 0;
const STORE_LATER = "it comes with the MJC store's update (1.6.0), which is waiting on the store deploy on the computer.";
// with no signal at all, the page still opens from the phone (the store's address is https, so it can keep a copy)
// 3.30: this line changes with every release (a test holds it to package.json) — which scanner this page is
const PAGE_V = "3.31.0";
let swReg = null;
if (CLOUD && "serviceWorker" in navigator) navigator.serviceWorker.register("phone-sw.js", { updateViaCache: "none" }).then((r) => { swReg = r; }).catch(() => {});
/** "2:45 PM" today, "Nov 5, 2:45 PM" before */
const when = (t) => new Date(t).toLocaleString(undefined, new Date(t).toDateString() === new Date().toDateString() ? { hour: "numeric", minute: "2-digit" } : { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

// ---------------------------------------------------------------- this phone's settings (kept on the phone)

const PREF_KEY = { who: "phoneWho", sound: "phoneSound", awake: "phoneAwake", theme: "phoneTheme", tab: "phoneTab", view: "phoneView", filter: "phoneFilter", sort: "phoneSort", buyPct: "phoneBuyPct", soldOn: "phoneSoldOn", payment: "phonePayment", mode: "phoneMode", box: "phoneBox", fee: "phoneFee", hide: "phoneHide", jeff: "phoneJeff" };
const prefs = {
  // whose phone ("Joseph", "Dad"): asked once, sent with every picture and ＋ Add so the computers can tell (3.22)
  who: ls.get("phoneWho", ""),
  sound: ls.get("phoneSound", false),
  awake: ls.get("phoneAwake", true),
  theme: ls.get("phoneTheme", "auto"),
  tab: ls.get("phoneTab", "scan"),
  view: ls.get("phoneView", "cards"),
  filter: ls.get("phoneFilter", "all"),
  sort: ls.get("phoneSort", "value"),
  // 3.24, at a card show: the most to pay, as a share of what a card is worth (0 = off). Set on the Cards tab.
  buyPct: ls.get("phoneBuyPct", 0),
  // 3.25: where this phone's last sale was and how it was paid (the next Sell starts there)
  soldOn: ls.get("phoneSoldOn", "Card show"),
  payment: ls.get("phonePayment", "Cash"),
  // 3.29 (Joseph at a show: "two separate tabs, one for buy and one for sell, that way we can take photos in its
  // respected tab and differentiate"): which side of the table the next pictures are
  // 3.30: a third side — Stock: cards already owned, going into inventory by themselves
  mode: ["buy", "stock"].includes(ls.get("phoneMode", "sell")) ? ls.get("phoneMode", "sell") : "sell",
  // 3.30: Stock mode's box or case (each stocked card's location) · today's table fee ({ amt, day }: Net counts it)
  // · 👁 the day's totals and what was paid are blurred
  box: ls.get("phoneBox", ""),
  fee: ls.get("phoneFee", null),
  hide: ls.get("phoneHide", false),
  // 3.31: Jeffery, the helper, stands in the corner
  jeff: ls.get("phoneJeff", true),
};
const setPref = (k, v) => { prefs[k] = v; ls.set(PREF_KEY[k], v); };
const dayKey = () => new Date().toLocaleDateString("en-CA");
/** Today's table fee (it clears itself the next day) */
const feeToday = () => (prefs.fee && prefs.fee.day === dayKey() && prefs.fee.amt > 0 ? prefs.fee.amt : 0);
const TABS = ["scan", "cards", "history", "settings"];

// ---------------------------------------------------------------- the session

// The session (and what was sent in it) survives a reload, so a page refresh mid-binder doesn't lose the thread. A
// session ends by itself after 4 hours without a picture (11/12: last week's pictures were still showing).
const SESSION_GAP = 4 * 3600000;
let session = ls.get("phoneSession", null) || newSession();
let pics = ls.get("phonePics", []); // [{ name, n, side, thumb, stage, found, problems, cards, error, warn, skus, at, … }]
let card = ls.get("phoneCard", 0);
let history = ls.get("phoneHistory", []); // sessions that ended on this phone, newest first (30 kept)
let retakeOf = null; // the next picture replaces this one (its name)
function newSession() {
  const s = Date.now().toString(36);
  ls.set("phoneSession", s);
  return s;
}
// 3.21.1: the list is kept within the phone's ~5 MB for a page. A save that doesn't fit used to fail silently, and the
// list could vanish on the next open. Now the oldest pictures give up their thumbnails first (their cards and status
// stay), then the oldest pictures beyond the last 40.
const save = () => {
  const keep = pics.slice(-150).map(({ progress, ...p }) => p);
  if (!ls.fits("phonePics", keep)) {
    const lean = keep.map((p, i) => (i < keep.length - 40 ? { ...p, thumb: "" } : p));
    if (!ls.fits("phonePics", lean)) ls.fits("phonePics", lean.slice(-40));
  }
  ls.set("phoneCard", card);
};
/** History within the same room: the oldest sessions go first if it doesn't fit */
function saveHistory() {
  while (!ls.fits("phoneHistory", history) && history.length > 1) history = history.slice(0, -1);
}
const sessionOf = (name) => String(name).match(/^phone-(\w+)-/)?.[1] || null;
const byName = (n) => pics.find((p) => p.name === n);
/** Not done yet: still to send (always kept: it's the only copy), or on the computer within the last day */
const unfinished = (p) => p.stage === "queued" || (["sent", "reading", "found", "held"].includes(p.stage) && Date.now() - p.at < 86400000);

/** What a session came to: its cards (name, grade, value, where each went), for History and Share. */
function summarize(id) {
  const mine = pics.filter((p) => sessionOf(p.name) === id && !p.backOf && !p.replacedBy);
  const rows = mine.flatMap((p) => (p.cards || []).map((c) => ({ p, c })));
  const start = parseInt(id, 36) || Date.now();
  return {
    id, start, end: Math.max(start, ...mine.map((p) => p.at || 0)), pictures: mine.length,
    value: Math.round(rows.reduce((n, r) => n + (r.c.value || 0), 0) * 100) / 100,
    added: rows.filter((r) => cardStatus(r.p, r.c) === "added").length,
    usd: mine.reduce((n, p) => n + (p.usd || 0), 0),
    cards: rows.slice(0, 300).map((r) => ({ n: String(r.c.name || "").slice(0, 140), g: r.c.grade || "", v: r.c.value ?? null, s: cardStatus(r.p, r.c), k: skuFor(r.p, r.c) })),
  };
}
function closeSession(id) {
  const s = summarize(id);
  if (!s.pictures) return;
  history = [s, ...history.filter((h) => h.id !== id)].slice(0, 30);
  saveHistory();
}

/**
 * A new session: this phone's list starts empty (the one before goes to History). Pictures not done yet come along, so
 * nothing is ever dropped. Nothing on the computer changes — inventory, the website and Bulk scan's list stay as they are.
 */
function startSession(message) {
  closeSession(session);
  pics = pics.filter(unfinished);
  session = newSession();
  card = 0;
  retakeOf = null;
  save();
  draw();
  if (message) say(message);
}

// ---------------------------------------------------------------- the message at the bottom

let toastTimer = null;
function say(text, kind = "") {
  const t = $("#toast");
  clearTimeout(toastTimer);
  if (!text) { t.className = "toast"; return; }
  t.textContent = text;
  t.className = `toast on ${kind}`;
  // a problem stays until it's dealt with (or tapped away); everything else goes by itself
  if (kind !== "bad") toastTimer = setTimeout(() => (t.className = `toast ${kind}`), kind === "warn" ? 7000 : 4200);
}

// ---------------------------------------------------------------- the picture

let busy = false, lastShotAt = 0;
function setBusy(on) {
  busy = on;
  $("#shoot").classList.toggle("busy", on);
  $("#shoot").setAttribute("aria-busy", String(on));
}

async function takeAll(input) {
  const files = [...input.files];
  input.value = "";
  for (const f of files) await take(f);
}

/** Decode with the phone's rotation applied. */
async function decode(file) {
  try {
    return await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    return new Promise((ok, bad) => {
      const i = new Image();
      i.onload = () => ok(i);
      i.onerror = bad;
      i.src = URL.createObjectURL(file);
    });
  }
}

function scaled(img, maxSide) {
  const w = img.width, h = img.height, k = Math.min(1, maxSide / Math.max(w, h));
  const c = document.createElement("canvas");
  c.width = Math.round(w * k);
  c.height = Math.round(h * k);
  c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
  return c;
}
const jpegBlob = (canvas, quality) => new Promise((ok) => canvas.toBlob(ok, "image/jpeg", quality));

/**
 * What goes to the computer: the camera's own JPEG, untouched, when it's at most 4096 px (an iPhone's is 4032).
 * Before 3.19 every picture was re-encoded on the phone (about a second of a frozen page) and sent as base64 text
 * (a third bigger). Anything else (HEIC, PNG, a bigger picture) is re-encoded at 4096 px, the most an iPhone's canvas
 * can hold; the card numbers and serials live in that detail.
 */
async function fullPicture(file, img) {
  if (file.type === "image/jpeg" && Math.max(img.width, img.height) <= 4096) return file;
  return jpegBlob(scaled(img, 4096), 0.9);
}

/**
 * Instant checks before anything is sent (no AI, no waiting): too dark, or so blurry nothing will read. Measured on a
 * small copy: average brightness, and how much the picture changes from pixel to pixel (sharp edges = lots).
 */
function photoCheck(data, w, h) {
  let sum = 0, edges = 0, n = 0;
  const lum = (i) => 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  for (let y = 1; y < h - 1; y += 2) {
    for (let x = 1; x < w - 1; x += 2) {
      const i = (y * w + x) * 4, c = lum(i);
      sum += c;
      // Laplacian: the centre against its four neighbours
      const lap = 4 * c - lum(i - 4) - lum(i + 4) - lum(i - w * 4) - lum(i + w * 4);
      edges += lap * lap;
      n++;
    }
  }
  const bright = sum / n, sharp = edges / n;
  return bright < 45 ? "too dark — more light, or turn the flash on" : sharp < 18 ? "looks blurry — hold the phone still and let it focus" : "";
}
function quickCheck(img) {
  try {
    const c = scaled(img, 480);
    return photoCheck(c.getContext("2d").getImageData(0, 0, c.width, c.height).data, c.width, c.height);
  } catch {
    return "";
  }
}

async function take(file) {
  // a picture after hours away starts a new session first (the page may have stayed open since then)
  const last = Math.max(0, ...pics.map((p) => p.at || 0));
  if (pics.length && Date.now() - last > SESSION_GAP) startSession("");
  const side = "s", n = ++card;
  save();
  setBusy(true);
  let img, blob;
  try {
    img = await decode(file);
    blob = await fullPicture(file, img);
    if (!blob) throw new Error("no picture");
  } catch {
    card--;
    save();
    setBusy(false);
    draw();
    return say("That picture couldn't be opened — try again.", "bad");
  }
  const warn = quickCheck(img);
  const thumb = scaled(img, 240).toDataURL("image/jpeg", 0.68); // ~15 KB: a list of 150 fits the phone's room for a page
  img.close?.();
  const name = `phone-${session}-${String(n).padStart(4, "0")}-${side}`;
  const pic = { name: name + ".jpg", n, side, thumb, stage: "queued", warn, at: Date.now(), mode: prefs.mode, ...(prefs.mode === "stock" && prefs.box ? { box: prefs.box } : {}) };
  // a retake: the new picture stands in for the old one here (the old one's cards leave the totals and ＋ Add)
  const old = retakeOf && byName(retakeOf);
  if (old) { old.replacedBy = n; pic.retakeOf = old.n; }
  retakeOf = null;
  pics.push(pic);
  lastShotAt = Date.now();
  save();
  await enqueue({ name, blob });
  setBusy(false);
  draw();
  keepAwake();
  if (warn) say(`#${n}: ${warn}. Sent anyway — retake it if it can't be read.`, "warn");
  else say(`#${n}${side === "b" ? " back" : ""} sent${old ? ` — it replaces #${old.n}` : ""}.`, "good");
  pump();
}

// ---------------------------------------------------------------- the send queue (survives a dropped signal)

let mem = []; // used when the phone won't keep a database (private browsing)
let dbp = null;
const db = () => (dbp ||= new Promise((ok, bad) => {
  const r = indexedDB.open("cardbot-phone", 1);
  r.onupgradeneeded = () => r.result.createObjectStore("queue", { keyPath: "name" });
  r.onsuccess = () => ok(r.result);
  r.onerror = () => bad(r.error);
}));
async function store(mode, fn) {
  const d = await db();
  return new Promise((ok, bad) => {
    const t = d.transaction("queue", mode);
    const out = fn(t.objectStore("queue"));
    t.oncomplete = () => ok(out?.result);
    t.onerror = () => bad(t.error);
  });
}
async function enqueue(item) {
  try { await store("readwrite", (s) => s.put(item)); } catch { mem.push(item); }
}
async function dequeue(name) {
  mem = mem.filter((x) => x.name !== name);
  try { await store("readwrite", (s) => s.delete(name)); } catch { /* memory only */ }
}
async function queued() {
  let list = [];
  try { list = await store("readonly", (s) => s.getAll()); } catch { /* memory only */ }
  return [...(list || []), ...mem.filter((m) => !(list || []).some((x) => x.name === m.name))];
}
const queueCount = () => pics.filter((p) => p.stage === "queued").length;

/** A request whose upload can be watched (fetch can't report upload progress): answers like fetch's Response. */
function xhr(method, url, { headers = {}, body, onProgress } = {}) {
  return new Promise((ok, bad) => {
    const x = new XMLHttpRequest();
    x.open(method, url);
    for (const [k, v] of Object.entries(headers)) x.setRequestHeader(k, v);
    if (onProgress && x.upload) x.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    x.timeout = 180000;
    x.onload = () => ok({ ok: x.status >= 200 && x.status < 300, status: x.status, json: async () => { try { return JSON.parse(x.responseText); } catch { return {}; } } });
    x.onerror = x.ontimeout = () => bad(new Error("Failed to fetch"));
    x.send(body);
  });
}

/**
 * One picture to the computer: the JPEG itself (3.19), or a picture queued by an older page (a data URL in JSON).
 * Through the store: a signed link, the picture straight into the store's private folder, then "sent".
 */
async function upload(item, name, onProgress) {
  if (!CLOUD) {
    if (item.blob) return xhr("POST", "/api/scan/inbox?name=" + encodeURIComponent(name) + "&by=" + encodeURIComponent(prefs.who), { headers: { "content-type": "image/jpeg" }, body: item.blob, onProgress });
    return fetch("/api/scan/inbox", json({ name, image: item.image }));
  }
  if (!item.blob) return new Response(JSON.stringify({ error: "An old picture from before 3.20 — take it again." }), { status: 400 });
  // 3.21.2 (11/15: Joseph's iPhone left a picture "waiting for a signal" while the store answered it fine): the saved
  // picture is read into memory first. A camera file kept in the phone's storage can fail to stream on iOS, and a copy
  // in memory doesn't; a picture that can't be read at all says so instead of waiting forever.
  let body;
  try {
    body = new Blob([await item.blob.arrayBuffer()], { type: "image/jpeg" });
  } catch (err) {
    throw Object.assign(new Error("the saved picture can't be read on this phone — take it again"), { step: "read", cause: err, unreadable: true });
  }
  const up = await api("/scan/upload", json({ name: name + ".jpg", bytes: body.size }));
  if (!up.ok) return up;
  const { url, headers } = await up.json();
  await putPicture(url, headers, body, onProgress);
  return api("/scan/sent", json({ name: name + ".jpg", by: prefs.who }));
}
/** Into the store's private folder: the watched way first (progress), then once more the plain way if that fails */
async function putPicture(url, headers, body, onProgress) {
  let first;
  try {
    const r = await xhr("PUT", url, { headers, body, onProgress });
    if (r.ok) return;
    first = new Error(`storage answered ${r.status}`);
  } catch (err) {
    first = err;
  }
  try {
    const r = await fetch(url, { method: "PUT", headers, body });
    if (r.ok) return;
    const text = await r.text().catch(() => "");
    throw new Error(`storage answered ${r.status}${/<Code>(\w+)<\/Code>/.exec(text)?.[1] ? ` (${/<Code>(\w+)<\/Code>/.exec(text)[1]})` : ""}`);
  } catch (err) {
    throw Object.assign(new Error(err.message === first.message ? err.message : `${first.message}, then ${err.message}`), { step: "storage" });
  }
}
/** When something fails, the store hears what and where (once per picture and step), so it can be fixed from afar */
const reported = new Set();
function report(step, err, name, blob) {
  const k = `${name}:${step}`;
  if (!CLOUD || reported.has(k)) return;
  reported.add(k);
  api("/scan/report", json({ step, error: String(err?.message || err).slice(0, 300), cause: String(err?.cause?.name || err?.cause?.message || "").slice(0, 120), name, bytes: blob?.size || 0, type: blob?.type || "", onLine: navigator.onLine, standalone: navigator.standalone === true || matchMedia("(display-mode: standalone)").matches, ua: navigator.userAgent.slice(0, 160) })).catch(() => {});
}
let lastPollOk = 0; // the store answered the phone's last check: the signal is fine, whatever an upload says
const netError = (err) => /^(load failed|failed to fetch|network ?error|the network connection was lost)/i.test(String(err?.message || "")) || err?.name === "TypeError";

let pumping = false, backoff = 0, pumpTimer = null, sendTrouble = false;
async function pump() {
  if (pumping || linkGone) return;
  pumping = true;
  clearTimeout(pumpTimer);
  try {
    for (;;) {
      const next = (await queued()).sort((a, b) => (a.name < b.name ? -1 : 1))[0];
      if (!next) break;
      const pic = byName(next.name + ".jpg");
      const sendName = pic?.single ? next.name.replace(/-a$/, "-s") : next.name; // "no back": goes as a single
      try {
        const r = await upload(next, sendName, (f) => { if (pic) { pic.progress = f; progressed(pic); } });
        const j = await r.json().catch(() => ({}));
        if (r.status === 400) { // the computer will never take this one (not a photo): drop it, say why
          await dequeue(next.name);
          if (pic) Object.assign(pic, { stage: "error", error: j.error || "The computer refused this picture." });
          continue;
        }
        if (r.status === 401) { // a new link was made on the computer: this one is retired (the pictures stay here)
          linkGone = true;
          say(j.error || "This scanner link no longer works — scan the new code on the computer (Inventory → Bulk scan → 📱 Phone).", "bad");
          break;
        }
        if (!r.ok) throw new Error(j.error || `The computer said ${r.status}`);
        await dequeue(next.name);
        if (pic?.single) Object.assign(pic, { name: sendName + ".jpg", side: "s", single: false });
        if (pic && pic.stage === "queued") pic.stage = "sent";
        backoff = 0;
        if (pic) delete pic.sendError;
        if (sendTrouble) say(sendTrouble === "no signal" || sendTrouble === "can't reach the computer" ? (CLOUD ? "Back online — sending what was waiting." : "Reached the computer again.") : `#${pic?.n ?? ""} went through.`, "good");
        sendTrouble = false;
      } catch (err) {
        // no signal, or something else in the way: keep it, try again soon (and the moment the page is back in view).
        // "No signal" only when there really is none — the store still answering means the trouble is the upload itself.
        backoff = Math.min(document.hidden ? 30000 : 8000, backoff ? backoff * 2 : 2000);
        const offline = navigator.onLine === false || (netError(err) && Date.now() - lastPollOk > 20000);
        const why = offline ? (CLOUD ? "no signal" : "can't reach the computer") : err.message;
        if (pic) pic.sendError = why;
        if (!offline) report(err.step || "upload", err, next.name + ".jpg", next.blob);
        if (err.unreadable && pic) { // nothing to retry: the phone can't read its own copy
          await dequeue(next.name);
          Object.assign(pic, { stage: "error", error: err.message });
          continue;
        }
        if (!sendTrouble || sendTrouble !== why) {
          say(CLOUD
            ? offline ? "No signal — pictures wait on this phone and go by themselves when it's back. Keep shooting." : `Couldn't upload #${pic?.n ?? ""}: ${why}. Trying again by itself.`
            : `Not sent yet (${why}). Same Wi-Fi as the computer? It keeps trying.`, "warn");
        }
        sendTrouble = why;
        pumpTimer = setTimeout(pump, backoff);
        break;
      } finally {
        if (pic) delete pic.progress;
        save();
        drawSoon();
      }
    }
  } finally {
    pumping = false;
  }
}
window.addEventListener("online", () => { backoff = 0; pump(); });
window.addEventListener("offline", () => drawSoon());
// iOS stops the page while the camera is open (11/12: a picture sat "waiting to send" for minutes after it): the
// moment the page is back, send what's waiting and ask what the computer found.
document.addEventListener("visibilitychange", () => {
  keepAwake();
  if (document.hidden) return;
  backoff = 0;
  pump();
  poll();
});
/** Upload progress: only the pill and the picture's bar move (no full redraw for every few kilobytes). */
function progressed(p) {
  drawPill();
  const bar = $(`.tile[data-name="${CSS.escape(p.name)}"] .bar`);
  if (bar) bar.style.setProperty("--p", p.progress.toFixed(3));
}

/**
 * 3.23: no more front + back. A front this phone took before the update and never sent with its back goes as a single
 * picture (it's read at once instead of the computer holding it 2 minutes for a back that isn't coming).
 */
for (const p of pics) if (p.stage === "queued" && p.side === "a" && !pics.some((q) => q.side === "b" && q.n === p.n && sessionOf(q.name) === sessionOf(p.name))) p.single = true;

const lastUndoable = () => [...pics].reverse().find((x) => !x.typed && ["queued", "sent"].includes(x.stage));
async function undoLast() {
  const p = lastUndoable();
  if (!p) return;
  const base = p.name.replace(/\.jpg$/, "");
  if (p.stage === "queued") await dequeue(base);
  else {
    const r = await api(API.pic(p.name), { method: "DELETE" });
    if (!r.ok) return say((await r.json().catch(() => ({}))).error || "Too late — the computer is already reading it.", "warn");
  }
  pics = pics.filter((x) => x !== p);
  for (const q of pics) if (q.replacedBy === p.n && sessionOf(q.name) === sessionOf(p.name)) delete q.replacedBy; // its retake is undone
  // numbering steps back so the next picture takes its place (a front waiting for its back is forgotten too)
  if (sessionOf(p.name) === session && p.n === card) card--;
  save();
  draw();
  say(`#${p.n}${p.side === "b" ? " back" : ""} taken back — the computer won't read it.`);
}

// ---------------------------------------------------------------- what the computer found

let computerAge = null, computerName = null, polled = false, pollTimer = null, polling = false;
// 3.30 Find in my inventory → Sell, on its way to the computer: its picture-shaped name → { sku, price, at }
const foundAsks = {};
const foundBusy = (sku) => Object.values(foundAsks).some((f) => f.sku === sku);
/**
 * Stock mode (3.30, Joseph: "we have a lot of inventory to scan in"): a Stock picture's cleanly read cards go into
 * inventory by themselves, into its box — one ask a picture, once. ⚠ ones, a slab already in stock and a second scan
 * of a sold one stay for a look, as with ＋ Add.
 */
let stocking = false;
async function stockAuto() {
  if (stocking || linkGone || storeBefore("1.7.0")) return;
  stocking = true;
  try {
    for (const p of pics.filter((x) => x.mode === "stock" && !x.stockAsked && !x.book && canAdd(x))) {
      const r = await api(API.add, json({ kind: "stock", pic: p.name, i: 0, cards: [], names: [], data: { location: p.box || "" }, by: prefs.who })).catch(() => null);
      if (!r) break; // no signal: the next check tries again
      if (r.status === 401) linkGone = true;
      p.stockAsked = Date.now();
      if (r.ok) p.addAsked = Date.now();
    }
  } finally {
    stocking = false;
    save();
    drawSoon();
  }
}
async function poll() {
  clearTimeout(pollTimer);
  if (polling) return;
  polling = true;
  try {
    // this session and any a not-yet-done picture came from
    const sessions = [...new Set([session, ...pics.map((p) => sessionOf(p.name)).filter(Boolean)])].slice(0, 5);
    const r = await api(API.status(sessions.join(",")));
    if (r.status === 401) linkGone = true;
    if (r.ok) {
      const j = await r.json();
      polled = true;
      lastPollOk = Date.now();
      computerAge = j.computer;
      computerName = j.computerName || null;
      let readNow = 0, failedNow = 0;
      const addedSkus = [], soldNow = [], paidNow = [];
      let editedNow = 0;
      for (const p of pics) {
        const s = j.pictures?.[p.name];
        if (!s || p.stage === "queued") continue;
        if (s.stage === "read" && p.stage !== "read") readNow++;
        if (s.stage === "added" && p.stage !== "added") addedSkus.push(...(s.skus || []));
        if (["error", "held"].includes(s.stage) && s.stage !== p.stage) failedNow++;
        // the store only knows a picture once a computer has taken it: until then it's "sent" here
        if (s.stage === "sent" && p.stage !== "queued" && p.stage !== "sent") continue;
        // a Sell or a typed card the computer has done (3.25): sold, in inventory, or what went wrong
        for (const [k, v] of Object.entries(s.sold || {})) if (!p.sold?.[k]) soldNow.push(v);
        if (s.askError && s.askError !== p.askError && (s.addDoneAt || 0) > (p.askAt || 0) - 120000) say(`Didn't go through on the computer: ${s.askError}`, "bad");
        Object.assign(p, { stage: s.stage, usd: (s.findUsd || 0) + (s.readUsd || 0), found: s.found ?? p.found, problems: s.problems || p.problems || [], cards: s.cards || p.cards, error: s.error || null, backOf: s.backOf || null, skus: s.skus || p.skus, addLeft: s.addLeft ?? p.addLeft, sold: s.sold || p.sold, askError: s.askError || null, paidSet: s.paidSet || p.paidSet, cardSkus: s.cardSkus || p.cardSkus, inv: s.inv || p.inv || null, removed: s.removed || p.removed || null });
        // a change made on this phone (3.27) is on the computer now: the card shows what its row says
        if (p.editAsk && (s.addDoneAt || 0) > (p.askAt || 0) - 120000) { p.editAsk = null; if (!s.askError) editedNow++; }
        for (const k of Object.keys(s.paidSet || {})) if (p.costAsk?.[k]) (delete p.costAsk[k], paidNow.push(s.paidSet[k]));
        if (s.askError && p.costAsk && (s.addDoneAt || 0) > (p.askAt || 0) - 120000) p.costAsk = null;
        if (p.selling && (s.addDoneAt || 0) > (p.askAt || 0) - 120000) p.selling = null;
        // an add the computer has dealt with (added, or left every card for a check) isn't "adding…" any more
        // (the computer's clock may be a little off the phone's: two minutes' grace; nothing after 10 minutes → ask again)
        if (p.addAsked && ((s.addDoneAt || 0) > p.addAsked - 120000 || Date.now() - p.addAsked > 10 * 60000)) p.addAsked = null;
        // a card from the computer's book (3.29) follows the computer: sold since, or its sale undone there
        if (p.book) Object.assign(p, { sold: s.sold || null, mode: s.mode || p.mode });
      }
      // 3.29: today's cards the computer has that no picture here went into (rung up there, typed on another phone)
      // join the list shaped like a typed card — so Cards and its totals are the whole day's
      for (const [name, s] of Object.entries(j.pictures || {})) {
        if (!s?.book || byName(name)) continue;
        pics.push({ name, n: +name.match(/-(\d+)-s\.jpg$/)?.[1] || 0, side: "s", typed: true, book: true, mode: s.mode === "buy" ? "buy" : "sell", stage: s.stage || "added", cards: s.cards || [], skus: s.skus || [], sold: s.sold || null, inv: s.inv || null, at: s.at || Date.now() });
      }
      // 3.30 Find in my inventory → Sell: the computer's answer (the sale on the day's book, or what went wrong)
      for (const [pic, f] of Object.entries(foundAsks)) {
        const done = Object.values(j.pictures || {}).find((x) => x?.book && x.skus?.[0] === f.sku && x.sold?.[0]);
        if (done) { soldNow.push(done.sold[0]); delete foundAsks[pic]; }
        else if (j.pictures?.[pic]?.askError) { say(`Didn't go through on the computer: ${j.pictures[pic].askError}`, "bad"); delete foundAsks[pic]; }
        else if (Date.now() - f.at > 15 * 60000) delete foundAsks[pic];
      }
      if (prefs.sound) { if (addedSkus.length) chime(); else if (readNow) beep(880); else if (failedNow) beep(330); }
      if (addedSkus.length) say(`In inventory: ${addedSkus.slice(0, 6).join(", ")}${addedSkus.length > 6 ? ` and ${addedSkus.length - 6} more` : ""} ✓`, "good");
      if (soldNow.length) say(`Sale recorded ✓ ${soldNow.slice(0, 3).map((v) => `${usd(v.price)}${v.sku ? ` (${v.sku})` : ""}`).join(", ")}${soldNow.length > 3 ? ` and ${soldNow.length - 3} more` : ""}`, "good");
      if (soldNow.length && prefs.sound) chime();
      if (soldNow.length) jeffCheer(soldNow);
      if (paidNow.length) say(`What you paid is saved ✓ ${paidNow.map((v) => `${usd(v.paid)}${v.sku ? ` on ${v.sku}` : ""}`).join(", ")}`, "good");
      if (editedNow && !soldNow.length && !paidNow.length) say(`Saved on the computer ✓`, "good");
      save();
      draw();
      stockAuto();
    }
  } catch {
    /* the next poll tries again */
  } finally {
    polling = false;
    pollTimer = setTimeout(poll, pics.some((p) => !["read", "error", "added"].includes(p.stage) || p.addAsked) || Object.keys(foundAsks).length ? 2000 : 6000);
  }
}

let audio = null;
function tone(freq, at = 0, len = 0.18) {
  try {
    audio ||= new (window.AudioContext || window.webkitAudioContext)();
    const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime + at;
    o.frequency.value = freq;
    g.gain.setValueAtTime(0.15, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + len);
    o.connect(g).connect(audio.destination);
    o.start(t);
    o.stop(t + len + 0.02);
  } catch { /* no sound on this phone */ }
}
const beep = (freq) => tone(freq);
const chime = () => { tone(660, 0, 0.12); tone(990, 0.12, 0.2); };

/** Same cards as an earlier picture of this session (the page was shot twice)? → that picture's number */
function sameAs(p) {
  const mine = (p.cards || []).map((c) => c.name);
  if (mine.length < 3) return null;
  for (const q of pics) {
    if (q === p || q.replacedBy || q.side !== p.side || q.n >= p.n || sessionOf(q.name) !== sessionOf(p.name) || !(q.cards || []).length) continue;
    const theirs = new Set(q.cards.map((c) => c.name));
    if (mine.filter((n) => theirs.has(n)).length / mine.length >= 0.7) return q.n;
  }
  return null;
}
const firstSentence = (s) => String(s || "").split(/(?<=\.)\s/)[0];

// ---------------------------------------------------------------- each card: where it stands (3.20 ＋ Add, 3.21 look)

/** A card the computer would add without a check: no ⚠ note, no retake, not a slab already in stock */
const trusted = (c) => Boolean(c.name) && !c.check && !c.problem && !c.have?.cert;
/** A card cut off at the edge of a picture that has a whole card in it (12/05: the next slab, off to the side, was
 *  read as a second card "PSA $15.52"): not this picture's card — left out of the list, the totals and ＋ Add */
const edge = (p, c) => c.problem === "cut_off" && (p.cards || []).some((x) => x !== c && !x.problem);
/** The picture's photo problems that matter: a cut-off card beside a whole one is the next card, not a retake */
const realProblems = (p) => {
  const all = p.problems || [];
  // 3.27 (Joseph: "it keeps prompting me to retake the pictures when they come out clear"): glare on a slab or a corner
  // in shadow is no reason to take it again once every card in it was read — only a card that couldn't be is
  if (readFine(p)) return [];
  return Math.max(p.found || 0, (p.cards || []).length) - all.length >= 1 ? all.filter((x) => x.problem !== "cut_off") : all;
};
/** Every card in the picture (not the slivers at its edge) was read: a name, and no photo problem of its own */
const readFine = (p) => {
  const cards = (p.cards || []).filter((c) => !edge(p, c));
  return cards.length > 0 && cards.every((c) => c.name && !/^unknown\b/i.test(c.name) && !c.problem);
};
/** The computer already looked at this picture's add and kept every card for a check */
/** cards the computer left for a check — never counting a card cut off at the edge (it was never this picture's) */
const leftOf = (p) => Math.max(0, (p.addLeft || 0) - (p.cards || []).filter((c) => edge(p, c)).length);
const allLeft = (p) => p.stage === "read" && leftOf(p) > 0;
const canAdd = (p) => p.stage === "read" && !p.typed && !p.backOf && !p.addAsked && !p.replacedBy && !allLeft(p) && (p.cards || []).some((c, i) => addable(p, c, i));
/** Sold from this phone (3.25): the computer recorded it (p.sold), or the sale is on its way there (p.selling) */
const sold = (p, i) => p.sold?.[i] || p.selling?.[i] || null;
/** A card ＋ Add would take: trusted, not sold, not taken off the list — and (3.30) not a second scan of a sold slab,
 *  nor a card that already has its own row in stock */
const addable = (p, c, i) => trusted(c) && !sold(p, i) && !removedAt(p, c, i) && !twinOf(p, c, i) && !liveSku(p, c, i);
/** The inventory number that is certainly this card's (a sale by number must never take the next card's row): the
 *  computer said so for this card, or the picture is one card with one number */
const sureSku = (p, c, i) => p.paidSet?.[i]?.sku || p.cardSkus?.[c.name] || ((p.skus || []).length === 1 && (p.cards || []).filter((x) => !edge(p, x)).length === 1 ? p.skus[0] : "");
/** …and that row is in stock right now */
const liveSku = (p, c, i) => { const s = sureSku(p, c, i), r = s && p.inv?.[s]; return r && !r.gone && r.st !== "sold" ? s : ""; };
/**
 * 3.30 sold-twice guard (12/05: one slab scanned three times, each picture offering to sell it): a card whose PSA cert
 * is on a card already sold — as the computer said when it read it (c.was), or sold here since — is a second scan of
 * that slab. It says so, can't be sold or added again, and ✕ Remove takes it off the list.
 */
let soldCerts = new Map(); // cert → { sku, price } of the sold card, from the last model()
const certAt = (p, c, i) => String(c.cert || p.inv?.[skuAt(p, c, i)]?.ct || "").replace(/\D/g, "");
const twinOf = (p, c, i) => (c.have || skuAt(p, c, i) || sold(p, i) ? null : c.was || (c.cert && soldCerts.get(String(c.cert))) || null);
/** The number a card went into inventory as: from its sale, its Paid, or the computer's answer for the picture */
const skuAt = (p, c, i) => p.sold?.[i]?.sku || p.paidSet?.[i]?.sku || skuOf(p, c) || "";
/** Taken out of inventory: from this phone (✎ Edit → Remove), or its row is gone on the computer */
const removedAt = (p, c, i) => Boolean(p.removed?.[i]) || Boolean(p.inv?.[skuAt(p, c, i)]?.gone) || droppingAt(p, c, i);
/** Being taken off the list (3.29.1): a card that never went into inventory, its Remove on the way to the computer */
const droppingAt = (p, c, i) => Boolean(p.editAsk?.[i]?.set?.remove) && !skuAt(p, c, i);
/**
 * A card that can be taken off the list (3.29.1, Joseph: "I accidentally scanned it 3 times, it's only 1"): read,
 * never added and never sold — the same slab scanned again, or the next card in the picture. Nothing in inventory
 * changes; the computer drops it from its own list too.
 */
const canDrop = (p, c, i, st) => Boolean(c.name) && !p.typed && !p.book && !p.backOf && !p.replacedBy && ["read", "added"].includes(p.stage) && ["ready", "check", "retake", "have", "twin"].includes(st) && !skuAt(p, c, i) && !sold(p, i) && !p.sure?.[i];
/**
 * A card as it stands (3.27): what the computer's inventory row says now (name, grade, the price guide's value, the
 * sticker, what it sold for, what was paid — null = not known yet), else what was read; a change sent from this phone
 * shows at once, before the computer has it.
 */
function cardNow(p, c, i) {
  const sku = skuAt(p, c, i), r = sku && p.inv?.[sku] && !p.inv[sku].gone ? p.inv[sku] : null;
  const out = r
    ? { sku, inInv: true, name: r.n || c.name, grade: r.g || c.grade, value: r.v ?? null, list: r.l ?? null, sold: r.s ?? sold(p, i)?.price ?? null, paid: r.c ?? null, status: r.st || "", pay: r.pay || "", loc: r.loc || "" }
    // 3.30: before it's in inventory, its sticker is the one the camera read off the holder
    : { sku, inInv: false, name: c.name, grade: c.grade, value: c.value ?? null, list: c.sticker ?? null, sold: sold(p, i)?.price ?? null, paid: p.paidSet?.[i]?.paid ?? null, status: sold(p, i) ? "sold" : "", pay: "", loc: p.box || "" };
  const e = p.editAsk?.[i]?.set;
  if (e) {
    if (e.name) out.name = e.name;
    if (e.grade) out.grade = e.grade;
    if ("value" in e) out.value = e.value;
    if ("listPrice" in e) out.list = e.listPrice;
    if ("cost" in e) out.paid = e.cost;
    if (e.soldPrice) out.sold = e.soldPrice;
    if (e.payment) out.pay = e.payment;
  }
  return out;
}
/** A picture worth taking again: the reader said so, couldn't read it, or found no card */
const needsRetake = (p) => !p.replacedBy && !p.backOf && !p.typed && (realProblems(p).length > 0 || p.stage === "error" || (p.stage === "found" && p.found === 0) || (p.stage === "read" && !(p.cards || []).length));
function cardStatus(p, c) {
  if (p.replacedBy) return "replaced";
  const i = (p.cards || []).indexOf(c);
  if (edge(p, c)) return "edge";
  if (removedAt(p, c, i)) return "removed";
  if (p.sold?.[i] || p.inv?.[skuAt(p, c, i)]?.st === "sold") return "sold"; // sold on a computer is sold here too (3.29)
  if (p.selling?.[i]) return "selling";
  // 3.30: a card with its own row in stock is in inventory, whatever its picture's stage (its sale undone here)
  {
    const s = sureSku(p, c, i), r = s && p.inv?.[s];
    if (r && !r.gone && r.st !== "sold" && (p.stage !== "read" || p.cardSkus?.[c.name])) return "added";
  }
  if (c.have?.cert) return "have";
  if (twinOf(p, c, i)) return "twin";
  if (p.stage === "added") return trusted(c) || p.sure?.[i] || p.cardSkus?.[c.name] ? "added" : "check";
  // a photo problem on a card that was read anyway (glare on a slab) is a ⚠ to look at, not a retake (3.27)
  if (c.problem) return c.name && !/^unknown\b/i.test(c.name) ? "check" : "retake";
  if (p.sure?.[i] && p.addAsked) return "adding";
  if (!trusted(c) || allLeft(p)) return "check";
  if (p.addAsked) return "adding";
  return p.stage === "read" ? "ready" : "reading";
}
const STATUS_LABEL = { ready: "Ready to add", adding: "Adding…", added: "In inventory", check: "Check on a computer", retake: "Retake", have: "Already in stock", reading: "Reading", replaced: "Replaced", sold: "Sold", selling: "Sale sent", edge: "At the edge — left out", removed: "Taken out", twin: "Sold already" };

// ---- at a card show (3.24): the most to pay, want-list hits, copies already in stock, where a price came from

const BUY_STEPS = [0, 50, 60, 70, 80];
/** The most to pay for a card worth v, at this phone's "Pay up to" share; null when it's off or there's no value */
const payUp = (v) => (prefs.buyPct && v != null ? Math.floor(v * prefs.buyPct) / 100 : null);
/** The little marks on a card row: on the want list (with its most to pay), copies in stock */
function showMarks(c) {
  const out = [];
  if (c.want) out.push(`<span class="st want">★ Want list${c.want.max != null ? ` · up to ${usd(c.want.max)}` : ""}</span>`);
  if (c.owned) out.push(`<span class="own">You have ${c.owned}</span>`);
  return out.join("");
}
/** eBay's sold listings for this card (its name, and the grade when it's graded): to check a price by hand */
const soldLink = (c) => `https://www.ebay.com/sch/i.html?_nkw=${encodeURIComponent(`${c.name}${c.grade && !/^raw$/i.test(c.grade) ? ` ${c.grade}` : ""}`.slice(0, 200))}&LH_Sold=1&LH_Complete=1`;
/** Only the price sites' own pages are linked from the sheet */
const priceLink = (u) => (/^https:\/\/www\.(sportscardspro|pricecharting)\.com\//.test(String(u || "")) ? String(u) : "");
/** "3 days" — how long ago, in words, from seconds */
function agoWords(s) {
  if (s == null) return "";
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min`;
  if (s < 2 * 86400) return plural(Math.round(s / 3600), "hour");
  return plural(Math.round(s / 86400), "day");
}
const skuFor = (p, c) => (p.stage === "added" && trusted(c) ? (p.skus || []).join(", ") : "");
const gradeChip = (g) => (g && !/^raw$/i.test(g) ? `<span class="grade">${esc(g)}</span>` : `<span>Raw</span>`);

/** Ask the computer that read these pictures to add their trusted cards to the shared inventory. */
// 3.26: from a card's sheet, with that sheet's own Paid (given) — and ⚠ cards its person said are right (sure: indexes)
async function addPictures(list, { paid: given = null, sure = [] } = {}) {
  const n = list.flatMap((p) => (p.cards || []).filter((c, i) => (addable(p, c, i)) || sure.includes(i))).length;
  if (!n) return;
  const paid = given ?? Math.max(0, parseFloat($("#paid").value) || 0);
  $("#addBtn").disabled = true;
  try {
    const ok = sure.map((i) => ({ pic: list[0].name, name: list[0].cards[i].name }));
    const r = await api(API.add, json({ names: list.map((p) => p.name), paid, by: prefs.who, ...(ok.length ? { ok } : {}) }));
    const j = await r.json().catch(() => ({}));
    if (r.status === 401) linkGone = true;
    if (!r.ok) throw new Error(j.error || `The computer said ${r.status}`);
    const at = Date.now();
    for (const p of list) p.addAsked = at;
    if (sure.length) list[0].sure = { ...(list[0].sure || {}), ...Object.fromEntries(sure.map((i) => [i, true])) };
    if (given == null) $("#paid").value = "";
    else sheetVals.paid = "";
    const nobody = computerAge == null || computerAge > 60;
    say(nobody
      ? `${plural(n, "card")} will go in as soon as Card Research Bot is open on one of your computers.`
      : `Adding ${plural(n, "card")}${paid ? `, ${usd(paid)} split by value` : " — what you paid can go on each card's sheet later (Paid)"}. Each shows its inventory number in a few seconds.`, "good");
  } catch (err) {
    const offline = /load failed|failed to fetch/i.test(err.message) || navigator.onLine === false;
    say(`Not added yet: ${offline ? "no signal — press ＋ Add again when you have one" : err.message}`, "bad");
  } finally {
    $("#addBtn").disabled = false;
    save();
    draw();
    poll();
  }
}

// ---------------------------------------------------------------- drawing (only what changed reaches the page)

const memo = new Map();
function setHTML(el, html) {
  if (memo.get(el) === html) return false;
  memo.set(el, html);
  el.innerHTML = html;
  return true;
}
let drawQueued = false;
function drawSoon() {
  if (drawQueued) return;
  drawQueued = true;
  requestAnimationFrame(() => { drawQueued = false; draw(); });
}

/** Everything the tabs show, worked out once per draw */
function model() {
  const live = pics.filter((p) => !p.replacedBy);
  // 3.30 sold-twice guard: the PSA certs of the cards sold here, so a second scan of one of those slabs says so
  soldCerts = new Map();
  for (const p of live) (p.cards || []).forEach((c, i) => {
    const sku = skuAt(p, c, i), r = sku ? p.inv?.[sku] : null, ct = certAt(p, c, i);
    if (ct && (p.sold?.[i] || r?.st === "sold")) soldCerts.set(ct, { sku, price: r?.s ?? p.sold?.[i]?.price ?? null });
  });
  const rows = [];
  for (const p of live) if (!p.backOf) (p.cards || []).forEach((c, i) => { if (!edge(p, c) && !removedAt(p, c, i)) rows.push({ p, c, i, st: cardStatus(p, c), now: cardNow(p, c, i) }); });
  const counts = { all: rows.length, ready: 0, check: 0, added: 0 };
  for (const r of rows) {
    if (r.st === "ready") counts.ready++;
    else if (r.st === "added") counts.added++;
    else if (["check", "retake", "have", "twin"].includes(r.st)) counts.check++;
  }
  const ready = rows.filter((r) => r.st === "ready");
  // sold ones leave what's on the table (its value and Pay up to) and get their own total
  const sales = rows.filter((r) => r.st === "sold" || r.st === "selling"), left = rows.filter((r) => !sales.includes(r));
  counts.sold = sales.length;
  // 3.29 (Joseph: "differentiate between what we bought and what we sold — we only bought 1 card for $45, the rest
  // have been sold by us"): bought today = taken on Buying; for pictures from before there was a side, a card still
  // in stock with what was paid. What was paid for a card that was SOLD is its cost (it counts in profit), not
  // something bought today.
  const bought = rows.filter((r) => r.p.mode === "buy" || (!r.p.mode && !sales.includes(r) && r.now.paid > 0));
  for (const r of rows) r.kind = sales.includes(r) ? "sold" : bought.includes(r) ? "bought" : "open";
  counts.bought = bought.length;
  // 3.27 (Joseph: "it says we sold $526 … we should know how much we sold total" and "typing in what we paid for it
  // shows us our true profits"): from the inventory rows themselves — sold, paid, and profit only where both are known
  const cents = (n) => Math.round(n * 100) / 100;
  const known = sales.filter((r) => r.now.paid != null && r.now.sold != null);
  // 3.30 (12/05: "Not sold" showed 10 cards / $536 — stray reads of the case behind one slab): in stock is only what
  // has an inventory row; a card that was read and never went in is counted apart
  const stock = left.filter((r) => r.now.inInv && r.st !== "removed"), loose = left.filter((r) => !r.now.inInv);
  return {
    stockN: stock.length, stockValue: cents(stock.reduce((n, r) => n + (r.now.value || 0), 0)),
    looseN: loose.length, looseValue: cents(loose.reduce((n, r) => n + (r.now.value || 0), 0)),
    stockedN: rows.filter((r) => r.p.mode === "stock" && r.st === "added").length,
    fee: feeToday(),
    live, rows, counts,
    value: cents(left.reduce((n, r) => n + (r.now.value || 0), 0)),
    priced: left.some((r) => r.now.value != null),
    left: left.length,
    soldTotal: cents(sales.reduce((n, r) => n + (r.now.sold || 0), 0)),
    boughtTotal: cents(bought.reduce((n, r) => n + (r.now.paid || 0), 0)),
    boughtN: bought.length,
    paidTotal: cents(rows.reduce((n, r) => n + (r.now.paid || 0), 0)),
    paidN: rows.filter((r) => r.now.paid != null).length,
    profit: known.length ? cents(known.reduce((n, r) => n + r.now.sold - r.now.paid, 0)) : null,
    profitN: known.length,
    needPaid: sales.length - known.length,
    addValue: ready.reduce((n, r) => n + (r.c.value || 0), 0),
    retakes: live.filter(needsRetake).length,
    waiting: queueCount(),
  };
}

let lastModel = null;
function draw() {
  const m = (lastModel = model());
  drawPill();
  drawTabs(m);
  const t = prefs.tab;
  if (twoUp()) { drawScan(m); drawCards(m); }
  else if (t === "scan") drawScan(m);
  else if (t === "cards") drawCards(m);
  else if (t === "history") drawHistory();
  else drawSettings(m);
  if (t !== "cards" && !twoUp()) showDock(false);
}

/** The pill at the top: how pictures travel right now, in a few words */
function pillState() {
  if (linkGone) return ["bad", "Link replaced — scan the new code"];
  const up = pics.find((p) => p.progress != null);
  const waiting = queueCount();
  if (up) return ["busy", `Sending #${up.n} · ${Math.round(up.progress * 100)}%${waiting > 1 ? ` · ${waiting - 1} more` : ""}`];
  if ((navigator.onLine === false || sendTrouble === "no signal" || sendTrouble === "can't reach the computer")) return ["warn", waiting ? `${CLOUD ? "No signal" : "Can't reach the computer"} · ${waiting} waiting on this phone` : CLOUD ? "No signal" : "Can't reach the computer"];
  if (sendTrouble && waiting) return ["bad", `Upload trouble · ${waiting} waiting — tap for details`];
  if (waiting) return ["busy", `Sending ${plural(waiting, "picture")}`];
  if (!polled) return ["", "Connecting…"];
  const reading = computerAge != null && computerAge < (CLOUD ? 60 : 20);
  // 3.24: how long since a computer last read (12/02–12/05 one picture waited 3 days while this said only "no computer")
  if (CLOUD) return reading ? ["good", `${computerName || "Your computer"} is reading`] : ["warn", computerAge > 600 ? `No computer open · ${computerName || "last one"} was on ${agoWords(computerAge)} ago` : "No computer open · pictures wait safely"];
  return reading ? ["good", "The computer is reading"] : ["warn", "The computer isn't picking up"];
}
function drawPill() {
  const [state, text] = pillState();
  const p = $("#pill");
  p.dataset.state = state;
  $("#pillText").textContent = text;
  p.setAttribute("aria-label", `${text}. Open connection settings`);
}

function drawTabs(m) {
  for (const x of TABS) {
    const b = $(`#t-${x}`);
    b.setAttribute("aria-selected", String(x === prefs.tab));
    b.tabIndex = x === prefs.tab ? 0 : -1;
  }
  const b = $("#cardsBadge");
  if (m.counts.ready) {
    b.hidden = false;
    b.className = "badge";
    b.textContent = m.counts.ready > 99 ? "99+" : String(m.counts.ready);
    b.setAttribute("aria-label", `${m.counts.ready} ready to add`);
  } else if (m.retakes) {
    b.hidden = false;
    b.className = "badge alert";
    b.textContent = "";
    b.setAttribute("aria-label", "a picture needs a retake");
  } else b.hidden = true;
}

/** Notices: the reader is down, nobody is picking up, a back with a different count, a page shot twice */
function notesHTML() {
  const notes = [];
  const live = pics.filter((p) => !p.replacedBy);
  const heldPic = [...live].reverse().find((p) => p.stage === "held");
  if (heldPic) {
    const why = firstSentence(heldPic.error) || "the reader is down";
    notes.push(["warn", `The reader is paused: ${why}${/[.!?]$/.test(why) ? "" : "."} Keep going — every picture waits and is read as soon as that's fixed.`]);
  }
  if (linkGone) notes.push(["bad", "This scanner link was replaced on the computer. Scan the new code there (Inventory → Bulk scan → 📱 Phone) and add it to your Home Screen again. Pictures taken here wait on this phone."]);
  else if (polled && live.some((p) => p.stage === "sent" && Date.now() - p.at > 20000) && (computerAge == null || computerAge > 20)) {
    notes.push(["warn", CLOUD
      ? `No computer is picking pictures up right now${computerAge > 600 ? ` — ${computerName || "the last one"} was on ${agoWords(computerAge)} ago` : ""}. They wait safely in your private cloud folder (never on the website) and go into Card Research Bot as soon as it's open on one of your computers.`
      : "The computer isn't picking pictures up — is Card Research Bot open on it? They wait there until it is."]);
  }
  for (const p of live) {
    if (p.side !== "a" || p.found == null) continue;
    const b = live.find((q) => q.n === p.n && q.side === "b" && q.found != null && sessionOf(q.name) === sessionOf(p.name));
    if (b && b.found !== p.found) notes.push(["warn", `#${p.n}: the front has ${p.found} cards and the back ${b.found} — a back may be missing or two cards overlap. Retake the back with every card flipped in place.`]);
  }
  for (const p of live) { const s = sameAs(p); if (s) notes.push(["warn", `#${p.n} looks like #${s} again — the same page twice?`]); }
  return notes.slice(0, 3).map(([k, t]) => `<div class="note${k === "bad" ? " bad" : ""}">${esc(t)}</div>`).join("");
}

// ---- Scan

let justKey = null;
function drawScan(m) {
  setHTML($("#notesScan"), notesHTML());
  // the newest picture (a back is shown through its front), as it goes: sending → reading → what it is and what it's worth
  const shots = m.live.filter((x) => !x.book); // cards from the computer's book aren't pictures taken here
  const p = [...shots].reverse().find((x) => x.side !== "b") || shots[shots.length - 1];
  let html = "", fresh = false, value = null, act = "";
  if (!p) {
    html = `<div class="guide"><b>Ready when you are.</b><ul><li>Lay the card (or a binder page) on something dark.</li><li>Hold the phone straight above it, close enough to fill the picture.</li><li>Tap <b>Upload</b>, then <b>Camera</b> or <b>Photos</b>. The card's name and value come back here in seconds.</li></ul></div>`;
  } else {
    const who = `#${p.n}${p.side === "a" ? " front" : ""}${p.retakeOf ? `, retake of #${p.retakeOf}` : ""}`;
    const cards = p.cards || [];
    const best = [...cards].sort((a, b) => (b.value || 0) - (a.value || 0))[0];
    let title, line = "", cls = "waiting";
    if (p.stage === "queued") title = p.progress != null ? "Sending…" : (navigator.onLine === false || sendTrouble === "no signal" || sendTrouble === "can't reach the computer") ? "Waiting for a signal" : sendTrouble ? `Couldn't upload: ${p.sendError || sendTrouble} — trying again` : "Sending…";
    else if (p.stage === "sent") title = "Waiting for the computer";
    else if (p.stage === "reading") title = "Reading…";
    else if (p.stage === "held") title = "Waiting for the reader";
    else if (p.stage === "found" && p.found) title = `${plural(p.found, "card")} found — reading them up close`;
    else if (needsRetake(p)) {
      const why = PROBLEM[p.problems?.[0]?.problem] || "a problem";
      title = p.stage === "error" ? `Not read: ${firstSentence(p.error) || "try again"}` : p.problems?.length ? `${why[0].toUpperCase()}${why.slice(1)} — tap to retake` : "No card found — tap to retake";
      line = `<span class="st retake">Retake</span>`;
      cls = "";
    } else if (best) {
      const st = cardStatus(p, best);
      // 3.29: as the computer has it now (a name or version fixed there shows here), and what it sold for once sold
      const nowB = cardNow(p, best, cards.indexOf(best)), soldB = st === "sold" && nowB.sold != null;
      title = nowB.name;
      value = soldB ? nowB.sold : nowB.value;
      const pay = soldB ? null : payUp(nowB.value);
      line = `<span class="val num">${value == null ? "No price" : usd(value)}</span>${gradeChip(nowB.grade)}<span class="st ${st}">${STATUS_LABEL[st]}</span>${nowB.list != null && !soldB ? `<span>🏷 ${usd(nowB.list)}</span>` : ""}${pay != null ? `<span class="pay">pay up to ${usd(pay)}</span>` : ""}${showMarks(best)}${cards.length > 1 ? `<span class="muted">+${cards.length - 1} more</span>` : ""}`;
      cls = "";
      // 3.29: the next step for the side this picture was taken on, one tap away
      const side = p.mode || prefs.mode;
      // 3.30: a card with a sticker sells at it in one tap (where and how it was paid as last time; ↩ Undo sale takes it back)
      if (side === "sell" && canSell(p, best, st)) act = nowB.list > 0
        ? `<button type="button" class="btn gold justAct" data-juststick="${cards.indexOf(best)}" data-px="${nowB.list}" data-pic="${esc(p.name)}">Sold at the sticker — ${usd(nowB.list)}</button><button type="button" class="btn justAct" data-justsell="${cards.indexOf(best)}" data-pic="${esc(p.name)}">Sold — another price</button>`
        : `<button type="button" class="btn gold justAct" data-justsell="${cards.indexOf(best)}" data-pic="${esc(p.name)}">Sold — type the price</button>`;
      else if (side === "buy" && canAdd(p)) act = `<button type="button" class="btn gold justAct" data-justbuy data-pic="${esc(p.name)}">Bought — type what you paid</button>`;
      const key = `${p.name}:${p.stage}`;
      if (key !== justKey && ["read", "added"].includes(p.stage)) { fresh = justKey !== null; justKey = key; }
    } else title = "Reading…";
    if (cls === "waiting") justKey ||= "";
    html = `<button type="button" class="just ${cls}${fresh ? " fresh" : ""}" data-name="${esc(p.name)}"><img alt="" src="${thumbOf(p)}"><span><span class="who">${esc(who)}</span><span class="nm">${esc(title)}</span><span class="line">${line}</span></span></button>${act}`;
  }
  if (setHTML($("#just"), html) && fresh && value != null) countUp($("#just .val"), value);
  // the last dozen pictures at a glance (mid-binder: which are back, which need a retake), newest first
  const recent = [...pics].reverse().filter((x) => x.side !== "b" && !x.book).slice(0, 12);
  setHTML($("#strip"), recent.length > 1 ? recent.map((x) => {
    const [text, kind] = caption(x);
    const s = x.replacedBy ? "" : ["queued", "sent", "reading", "found", "held"].includes(x.stage) && !(x.stage === "found" && x.found === 0) ? "busy" : kind;
    return `<button type="button" data-name="${esc(x.name)}" aria-label="Picture ${x.n}: ${esc(text)}"${x.replacedBy ? ' class="replaced"' : ""}><img alt="" src="${thumbOf(x)}"><span class="no">#${x.n}</span><span class="s ${s}"></span></button>`;
  }).join("") : "");
  $("#modeHint").textContent = retakeOf ? `Retake: the next picture replaces #${byName(retakeOf)?.n ?? ""}.` : prefs.mode === "stock" ? "Stock: cards you already own. Each clean read goes into inventory by itself — a price sticker in the picture becomes its sticker." : prefs.mode === "buy" ? "Buying: a picture of each card you buy, then tap it and type what you paid." : "Selling: a picture of each card you sell, then tap it and type what it sold for. Sold together? Cards → Select.";
  for (const b of $$("#modeSeg [data-mode]")) b.setAttribute("aria-checked", String(b.dataset.mode === prefs.mode));
  $("#boxRow").hidden = prefs.mode !== "stock";
  if (document.activeElement !== $("#boxName")) $("#boxName").value = prefs.box;
  setHTML($("#shootLbl"), `<span class="up">Upload</span><small>#${card + 1}</small>`);
  $("#shoot").setAttribute("aria-label", `Upload picture ${card + 1}: camera or photos`);
  const u = lastUndoable();
  $("#undoBtn").hidden = !u;
  if (u) $("#undoBtn").textContent = `Undo #${u.n}${u.side === "b" ? " back" : ""}`;
  const mini = [];
  if (m.rows.length) mini.push(`<span><b>${m.rows.length}</b> card${m.rows.length === 1 ? "" : "s"}</span>`);
  // 3.29: the day's money, not what the pictures add up to in the price guide ("worth $2,413" was one misread card)
  if (m.counts.sold) mini.push(`<span>sold <b>${usd(m.soldTotal)}</b></span>`);
  if (m.boughtN) mini.push(`<span>bought <b>${usd(m.boughtTotal)}</b></span>`);
  if (m.stockedN) mini.push(`<span>stocked <b>${m.stockedN}</b></span>`);
  if (m.counts.ready) mini.push(`<button type="button" class="go" data-go="cards"><b>${m.counts.ready}</b> ready to add</button>`);
  if (m.waiting) mini.push(`<span><b>${m.waiting}</b> waiting to send</span>`);
  setHTML($("#mini"), mini.join(""));
}
/** The one motion moment: a fresh read's value counts up (not for anyone who asked their phone for less motion) */
function countUp(el, to) {
  if (!el || !to || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const dur = 650;
  let t0 = null;
  // timed from the first frame (a frame's own time can be a touch before "now": never below $0), and it always lands
  // on the real value even if the phone stops drawing frames halfway (the page went to the background)
  const step = (t) => {
    t0 ??= t;
    const k = Math.max(0, Math.min(1, (t - t0) / dur));
    el.textContent = usd(Math.round(to * (1 - Math.pow(1 - k, 3)) * 100) / 100);
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
  setTimeout(() => (el.textContent = usd(to)), dur + 150);
}

// ---- Cards

const FILTERS = [["all", "All"], ["ready", "Ready to add"], ["check", "To check"], ["added", "In inventory"], ["sold", "Sold"], ["bought", "Bought"], ["want", "Want list"], ["noprice", "No price"]];
const priceless = (r) => r.c.value == null && !["retake", "replaced"].includes(r.st);
const inFilter = (r, f) => f === "all" || (f === "ready" && r.st === "ready") || (f === "added" && r.st === "added") || (f === "check" && ["check", "retake", "have", "twin"].includes(r.st)) || (f === "want" && Boolean(r.c.want)) || (f === "noprice" && priceless(r)) || (f === "sold" && r.kind === "sold") || (f === "bought" && r.kind === "bought");
/** 3.30: search finds a card by any words of its name, its inventory number, grade, PSA cert, box, how it was paid,
 *  its picture's number or a price on it */
const hayOf = (r) => [r.now.name, r.c.name, r.now.sku, r.now.grade, certAt(r.p, r.c, r.i), r.now.loc, r.now.pay, r.now.list, r.now.sold, r.now.value, STATUS_LABEL[r.st], r.p.book ? "" : `#${r.p.n}`].filter((x) => x != null && x !== "").join(" ").toLowerCase();
const matches = (r, q) => { if (!q) return true; const h = hayOf(r); return q.split(/\s+/).every((w) => h.includes(w)); };
function drawCards(m) {
  const pay = payUp(m.value);
  const tally = (b, label, cls = "") => `<div class="t ${cls}"><b>${b}</b><span>${label}</span></div>`;
  const signed = (v) => `${v < 0 ? "−" : ""}${usd(Math.abs(v))}`;
  const fee = m.fee, net = Math.round((m.soldTotal - m.boughtTotal - fee) * 100) / 100; // money in − money out today, less the table
  setHTML($("#sum"), m.rows.length
    ? `<div class="tally">${[
      tally(usd(m.soldTotal), `Sold · ${m.counts.sold}`, "up"),
      tally(usd(m.boughtTotal), `Bought · ${m.boughtN}`),
      tally(signed(net), fee ? `Net · after the ${usd(fee)} table` : "Net today", net >= 0 ? "up" : "down"),
      tally(m.stockN ? usd(m.stockValue) : "—", `In stock · ${m.stockN}`),
    ].join("")}</div><span class="sub">${plural(m.rows.length, "card")}${m.counts.added ? `, ${m.counts.added} in inventory` : ""}${m.counts.check ? `, ${m.counts.check} to check` : ""}. Net = sold − bought${fee ? " − the table fee" : ""} today. In stock = what your unsold inventory cards here are worth in the price guide.</span>${m.looseN ? `<span class="sub">${plural(m.looseN, "card")} scanned but not in inventory${m.looseValue ? ` (${usd(m.looseValue)} in the price guide)` : ""} — sell them, ＋ Add them, or ✕ Remove a mis-scan.</span>` : ""}${m.profit != null ? `<span class="sub">Profit on the ${plural(m.profitN, "sold card")} with what you paid: <b class="priv">${signed(m.profit)}</b>.</span>` : ""}${m.needPaid ? `<span class="sub need">✍ ${plural(m.needPaid, "sold card")} without what you paid — fill it in for the true profit. Tap one → ✎ Edit → Paid.</span>` : ""}${pay != null && m.priced ? `<span class="paySum">Pay up to <b>${usd(pay)}</b> for all of them (${prefs.buyPct}% of what they're worth)</span>` : ""}<span class="sumActs"><button type="button" class="copy" data-report>📊 Day report</button><button type="button" class="copy" data-hide aria-pressed="${Boolean(prefs.hide)}">${prefs.hide ? "👁 Show money" : "👁 Hide money"}</button></span>`
    : `<span class="sub">Nothing read yet this session.</span>`);
  $("#pickBtn").setAttribute("aria-pressed", String(Boolean(picking)));
  $("#pickBtn").textContent = picking ? "Done" : "Select";
  setHTML($("#buySeg"), BUY_STEPS.map((p) => `<button type="button" role="radio" data-buy="${p}" aria-checked="${prefs.buyPct === p}">${p ? `${p}%` : "Off"}</button>`).join(""));
  setHTML($("#notesCards"), notesHTML());
  for (const b of $$("#viewSeg [data-view]")) b.setAttribute("aria-selected", String(b.dataset.view === prefs.view));
  $("#cardsView").hidden = prefs.view !== "cards";
  $("#picGrid").hidden = prefs.view !== "pictures";
  if (prefs.view === "cards") {
    const counts = { all: m.counts.all, ready: m.counts.ready, check: m.counts.check, added: m.counts.added, want: m.rows.filter((r) => r.c.want).length, noprice: m.rows.filter(priceless).length, sold: m.counts.sold, bought: m.counts.bought };
    // Want list, No price and Sold show up only when there's something in them (and while chosen)
    setHTML($("#chips"), FILTERS.filter(([f]) => !["want", "noprice", "sold", "bought"].includes(f) || counts[f] || prefs.filter === f).map(([f, label]) => `<button type="button" data-f="${f}" aria-pressed="${prefs.filter === f}">${label}<span class="n">${counts[f]}</span></button>`).join(""));
    $("#sortBtn").textContent = prefs.sort === "value" ? "By value" : "Newest";
    const q = $("#q").value.trim().toLowerCase();
    const rows = m.rows.filter((r) => inFilter(r, prefs.filter) && matches(r, q));
    rows.sort(prefs.sort === "value" ? (a, b) => (b.c.value || 0) - (a.c.value || 0) : (a, b) => b.p.at - a.p.at || a.i - b.i);
    // 3.29: All shows three groups, each with its count and its money — what still needs a price, what was sold,
    // what was bought (the sort is stable: each group keeps its order)
    const grouped = prefs.filter === "all", ORDER = ["open", "sold", "bought"];
    if (grouped) rows.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
    const headOf = (kind) => {
      const g = rows.filter((r) => r.kind === kind), sum = (f) => Math.round(g.reduce((n, r) => n + (f(r) || 0), 0) * 100) / 100;
      return kind === "sold" ? ["Sold today", `${plural(g.length, "card")} · ${usd(sum((r) => r.now.sold))}`]
        : kind === "bought" ? ["Bought today", `${plural(g.length, "card")} · ${usd(sum((r) => r.now.paid))}`]
        : ["Not sold yet", `${plural(g.length, "card")} · ${usd(sum((r) => r.now.value))} in the price guide`];
    };
    const label = FILTERS.find(([f]) => f === prefs.filter)?.[1].toLowerCase();
    setHTML($("#cardList"), rows.length
      ? rows.map((r, k) => {
        const now = r.now, pay = payUp(now.value);
        const sale = sold(r.p, r.i);
        const head = grouped && (k === 0 || rows[k - 1].kind !== r.kind) ? `<div class="secRow ${r.kind}"><b>${headOf(r.kind)[0]}</b><span>${headOf(r.kind)[1]}</span></div>` : "";
        const val = sale || r.kind === "sold" ? `${usd(now.sold ?? sale?.price)}<small>sold${offSticker(now)}</small>` : now.value != null ? `${usd(now.value)}${pay != null ? `<small>pay ≤ ${usd(pay)}</small>` : ""}` : priceless(r) ? `<small class="none">No price</small>` : "—";
        const money = `${now.list != null ? `<span>🏷 ${usd(now.list)}</span>` : ""}${now.paid != null ? `<span class="priv">paid ${usd(now.paid)}</span>` : r.kind !== "open" ? `<span>✍ paid?</span>` : ""}`;
        const inner = `<img alt="" src="${thumbOf(r.p)}" loading="lazy"><span><span class="nm">${esc(now.name)}</span><span class="meta">${gradeChip(now.grade)}<span class="st ${r.st}">${STATUS_LABEL[r.st]}</span>${showMarks(r.c)}${money}<span>${r.p.book ? "💻 computer" : `#${r.p.n}`}${now.sku || skuFor(r.p, r.c) ? ` · ${esc(now.sku || skuFor(r.p, r.c))}` : ""}</span></span></span><span class="val">${val}</span>`;
        if (picking) {
          const ok = pickable(r), on = ok && picking.has(pickKey(r));
          return `${head}<button type="button" class="row pick" data-pick="${esc(pickKey(r))}" aria-pressed="${on}"${ok ? "" : " disabled"}><span class="tick" aria-hidden="true">✓</span>${inner}</button>`;
        }
        return `${head}<button type="button" class="row" data-name="${esc(r.p.name)}">${inner}</button>`;
      }).join("")
      : !m.rows.length
        ? `<div class="empty"><b>No cards yet</b>Take a picture on the Scan tab. Each card shows up here with its value.</div>`
        : `<div class="empty"><b>Nothing here</b>${q ? `No card matches “${esc(q)}”.` : `No cards ${label} right now.`}</div>`);
  } else {
    setHTML($("#picGrid"), pics.length ? [...pics].reverse().map(tileHTML).join("") : `<div class="empty" style="grid-column:1/-1"><b>No pictures yet</b>Pictures you take show up here with where each one is.</div>`);
  }
  showDock(m.counts.ready > 0 && !linkGone && !picking, m);
  drawLotBar(m);
}
function caption(p) {
  if (p.replacedBy) return [`Replaced by #${p.replacedBy}`, ""];
  if (p.typed) return p.sold?.[0] ? [`✍ Sold ${usd(p.sold[0].price)}`, "good"] : p.selling ? ["✍ Sale sent", ""] : p.stage === "added" ? ["✍ In inventory", "good"] : ["✍ Sent", ""];
  if (p.stage === "queued") return [p.progress != null ? `Sending ${Math.round(p.progress * 100)}%` : "Waiting to send", "warn"];
  if (p.stage === "sent") return [CLOUD ? "Sent" : "On the computer", ""];
  if (p.stage === "reading") return ["Reading…", ""];
  if (p.stage === "held") return ["Waiting for the reader", "warn"];
  if (p.stage === "error") return ["Not read — tap", "bad"];
  if (p.stage === "found") return p.found ? [`${p.found - (p.problems || []).length + realProblems(p).length} found${realProblems(p).length ? `, ${realProblems(p).length} retake` : ""}`, realProblems(p).length ? "warn" : ""] : ["No card — retake", "bad"];
  if (p.stage === "added") return [`In inventory${leftOf(p) ? `, ${leftOf(p)} to check` : ""}`, leftOf(p) ? "warn" : "good"];
  if (p.stage === "read" && p.backOf) return ["Back, read with the front", "good"];
  if (p.stage === "read" && p.addAsked) return ["Adding…", ""];
  if (p.stage === "read" && allLeft(p)) return [`${leftOf(p)} to check`, "warn"];
  if (p.stage === "read") {
    const cards = (p.cards || []).filter((c) => !edge(p, c)), check = cards.filter((c) => !trusted(c)).length;
    if (!cards.length) return ["No card — retake", "bad"];
    const value = cards.reduce((n, c) => n + (c.value || 0), 0);
    return [`${cards.length === 1 ? "✓" : `✓ ${cards.length}`}${value ? ` ${usd(value)}` : ""}${check ? `, ${check} to check` : ""}`, check ? "warn" : "good"];
  }
  return ["", ""];
}
function tileHTML(p) {
  const [text, kind] = caption(p);
  return `<button type="button" class="tile${p.replacedBy ? " replaced" : ""}" data-name="${esc(p.name)}" aria-label="Picture ${p.n}${p.side === "a" ? " front" : p.side === "b" ? " back" : ""}: ${esc(text)}"><img alt="" src="${thumbOf(p)}" loading="lazy"><span class="no">#${p.n}${p.side === "a" ? " front" : p.side === "b" ? " back" : ""}</span>${text ? `<span class="tag ${kind}">${esc(text)}</span>` : ""}${p.stage === "queued" ? `<span class="bar" style="--p:${(p.progress || 0).toFixed(3)}"></span>` : ""}</button>`;
}
function showDock(on, m) {
  const dock = $("#addBar");
  dock.hidden = !on;
  document.documentElement.style.setProperty("--dock", on ? `${dock.offsetHeight}px` : "0px");
  if (!on) return;
  $("#addBtn").textContent = `＋ Add ${plural(m.counts.ready, "card")}${m.addValue ? ` · ${usd(m.addValue)}` : ""}`;
  $("#addNote").textContent = `${m.counts.check ? `${m.counts.check} to check stay for a computer. ` : ""}They go into the shared inventory. The website changes only from a computer.`;
  drawEst();
  document.documentElement.style.setProperty("--dock", `${dock.offsetHeight}px`);
}
/** What the paid amount comes to: a card, and against what they're worth */
function drawEst() {
  const paid = parseFloat($("#paid").value) || 0, m = lastModel, n = m?.counts.ready || 0;
  const diff = (m?.addValue || 0) - paid;
  $("#est").textContent = paid > 0 && n
    ? `${usd(paid / n)} a card${m.addValue ? `, worth ${usd(m.addValue)} (${diff >= 0 ? "+" : "−"}${usd(Math.abs(diff))})` : ""}`
    : "What you paid, split over them by value.";
}

// ---- History

function drawHistory() {
  const s = summarize(session);
  const mins = Math.max(1, Math.round((s.end - s.start) / 60000));
  const pace = s.cards.length >= 3 ? (s.cards.length / mins).toFixed(1) : "—";
  const top = s.cards.filter((c) => c.v != null).sort((a, b) => b.v - a.v).slice(0, 3);
  const cost = s.usd > 0 ? `$${s.usd < 0.1 ? s.usd.toFixed(3) : s.usd.toFixed(2)}` : "$0";
  setHTML($("#nowBox"), `<div class="box"><div class="muted">This session, started ${esc(when(s.start))}</div>
    <div class="stats">
      <div class="stat"><b>${s.cards.length}</b>${s.cards.length === 1 ? "card" : "cards"}</div><div class="stat"><b>${usd(s.value)}</b>worth</div><div class="stat"><b>${s.added}</b>in inventory</div>
      <div class="stat"><b>${s.pictures}</b>${s.pictures === 1 ? "picture" : "pictures"}</div><div class="stat"><b>${pace}</b>cards a minute</div><div class="stat"><b>${cost}</b>reader cost</div>
    </div>
    ${top.length ? `<div class="muted" style="font-size:13px">Best cards</div><div class="top3">${top.map((c) => `<div><span>${esc(c.n)}</span><b>${usd(c.v)}</b></div>`).join("")}</div>` : ""}
    <div class="actions" style="margin-top:14px"><button type="button" class="btn gold" data-share="${esc(session)}"${s.cards.length ? "" : " disabled"}>Share this session</button><button type="button" class="btn" data-new>New session</button></div></div>`);
  $("#pastHead").hidden = !history.length;
  setHTML($("#past"), history.map((h) => `<details class="past"><summary><span>${esc(when(h.start))}</span><span class="v">${usd(h.value)}</span><small>${plural(h.cards.length, "card")}, ${h.added} in inventory, ${plural(h.pictures, "picture")}</small></summary>
    <ul>${h.cards.map((c) => `<li>${esc(c.n)} ${c.g && !/^raw$/i.test(c.g) ? `<span class="grade">${esc(c.g)}</span> ` : ""}<b class="num">${usd(c.v)}</b>${c.k ? ` <span class="muted">${esc(c.k)}</span>` : ""}</li>`).join("") || "<li class=\"muted\">No cards read.</li>"}</ul>
    <div class="actions" style="padding:0 14px 12px"><button type="button" class="btn" data-share="${esc(h.id)}"${h.cards.length ? "" : " disabled"}>Share</button></div></details>`).join(""));
}
/** A session as plain text, through the phone's share sheet (text it to your dad), or to copy */
async function shareSession(id) {
  const s = id === session ? summarize(session) : history.find((h) => h.id === id);
  if (!s?.cards.length) return;
  const text = [
    `Cards scanned ${when(s.start)}`,
    `${plural(s.cards.length, "card")}, worth ${usd(s.value)}${s.added ? `, ${s.added} in inventory` : ""}`,
    "",
    ...s.cards.map((c) => `• ${c.n}${c.g && !/^raw$/i.test(c.g) ? ` (${c.g})` : ""}: ${usd(c.v)}${c.k ? ` [${c.k}]` : ""}`),
  ].join("\n");
  if (navigator.share) {
    try { await navigator.share({ title: "Cards scanned", text }); return; } catch (e) { if (e?.name === "AbortError") return; }
  }
  $("#shareText").value = text;
  $("#shareSheet").showModal();
  $("#shareText").select();
}
let armed = { what: null, at: 0 };
/** Two taps for anything that clears a list: the first says what will happen */
function twoTaps(what, message, act) {
  if (armed.what === what && Date.now() - armed.at < 5000) { armed = { what: null, at: 0 }; return act(); }
  armed = { what, at: Date.now() };
  say(message, "warn");
}
function confirmNew() {
  twoTaps("new", "Tap again to start a new session. Only this phone's list is cleared — it moves to History.", () => {
    const carried = pics.filter(unfinished).length;
    startSession(`New session.${carried ? ` ${plural(carried, "picture")} not done yet came along.` : ""}`);
    setTab("scan");
  });
}
function forgetPast() {
  if (!history.length) return say("No past sessions on this phone.");
  twoTaps("forget", `Tap again to forget ${plural(history.length, "past session")} (this phone's History only).`, () => {
    history = [];
    saveHistory();
    draw();
    say("Past sessions forgotten.", "good");
  });
}

// ---- Settings

function drawSettings(m) {
  for (const b of $$("#themeSeg [data-theme]")) b.setAttribute("aria-checked", String(b.dataset.theme === prefs.theme));
  if (document.activeElement !== $("#whoSet")) $("#whoSet").value = prefs.who;
  $("#sound").checked = prefs.sound;
  $("#awake").checked = prefs.awake;
  $("#awake").disabled = !("wakeLock" in navigator);
  $("#hideSet").checked = Boolean(prefs.hide);
  $("#jeffSet").checked = Boolean(prefs.jeff);
  if (document.activeElement !== $("#feeSet")) $("#feeSet").value = feeToday() || "";
  const reading = computerAge != null && computerAge < (CLOUD ? 60 : 20);
  setHTML($("#connText"), CLOUD
    ? `Straight to Card Research Bot, from anywhere<small>Each picture goes through a private folder in your MJC cloud that only your computers can open — never the website — and is deleted the moment Card Research Bot has it. Works on any Wi-Fi or cell data; with no signal, pictures wait on this phone. ${reading ? `${esc(computerName || "Your computer")} is reading right now.` : "No computer is reading right now — pictures wait safely in your private cloud folder until one is open."}</small>`
    : TAILSCALE
      ? `Straight to the computer, through Tailscale<small>Works anywhere while Tailscale is on, on this phone and the computer.${reading ? " It's reading right now." : " It isn't picking up right now — is Tailscale on, and Card Research Bot open?"}</small>`
      : `Home Wi-Fi, straight to the computer<small>Works on the same Wi-Fi as the computer.${reading ? " It's reading right now." : " It isn't picking up right now — is Card Research Bot open?"}</small>`);
  setHTML($("#queueText"), m.waiting ? `${plural(m.waiting, "picture")} waiting on this phone<small>${(navigator.onLine === false || sendTrouble === "no signal" || sendTrouble === "can't reach the computer") ? "They go by themselves when there's a signal." : sendTrouble ? `Upload trouble: ${esc(sendTrouble)}. It keeps trying by itself.` : "Sending now."}</small>` : "Nothing waiting on this phone");
  setHTML($("#aboutText"), `What ＋ Add does<small>Cards that read cleanly go into the shared inventory from here. ⚠ ones wait for a check in Bulk scan on a computer. The website changes only from a computer. Lost this phone? On the computer: Bulk scan → 📱 Phone → New link. Scanner ${PAGE_V}${updateTo ? ` — ${updateTo} is ready: close this page and open it again if it hasn't switched by itself` : " — it updates itself"}.</small>`);
}
function applyTheme() {
  const r = document.documentElement;
  if (prefs.theme === "auto") r.removeAttribute("data-theme");
  else r.dataset.theme = prefs.theme;
  $('meta[name="theme-color"]').setAttribute("content", getComputedStyle(r).getPropertyValue("--bg").trim() || "#16171c");
}

// ---- the picture sheet

// what's typed on a card's sheet (Paid for ＋ Add, Paid on an added card) survives the sheet redrawing as it's read
let sheetVals = { name: null, paid: "", cost: {} };
const sheetPaid = () => Math.max(0, parseFloat(sheetVals.paid) || 0);
/** A card's own number: the one the computer gave this card, else the picture's only one */
const skuOf = (p, c) => p.cardSkus?.[c.name] || ((p.skus || []).length === 1 ? p.skus[0] : "");
function openDetail(p) {
  if (!p) return;
  if (sheetVals.name !== p.name) sheetVals = { name: p.name, paid: "", cost: {} };
  $("#detailTitle").textContent = p.book ? "💻 From the computer" : p.typed ? "✍ Typed card" : `#${p.n}${p.side === "a" ? " front" : p.side === "b" ? " back" : ""}`;
  const stage = {
    queued: p.sendError ? `Not sent yet: ${p.sendError}. It keeps trying by itself; Try again sends it now.` : (navigator.onLine === false || sendTrouble === "no signal" || sendTrouble === "can't reach the computer") ? "Waiting on this phone for a signal." : "Sending…",
    sent: CLOUD ? "Sent. Waiting for Card Research Bot on one of your computers to pick it up." : "On the computer, waiting to be read.",
    reading: "Being read…",
    held: `Waiting — the reader can't read right now: ${p.error || "it's down"}`,
    found: p.found ? `${plural(p.found, "card")} found — reading them up close…` : "No card found in this picture.",
    error: `Not read: ${p.error || "unknown problem"}`,
    added: `In inventory${p.skus?.length ? ` as ${p.skus.join(", ")}` : ""}.`,
    read: p.backOf ? "Read together with its front." : allLeft(p) ? "The computer kept these for a check — fix them in Bulk scan." : "Read.",
  }[p.stage] || "";
  const copyable = Boolean(navigator.clipboard?.writeText) && window.isSecureContext;
  let sureAny = false; // a ⚠ card here can go in with "It's right": the sheet's Paid box is for it too
  const cards = (p.cards || []).map((c, i) => {
    const st = cardStatus(p, c);
    const tw = st === "twin" ? twinOf(p, c, i) : null;
    const why = tw ? `Already sold${tw.sku ? ` as ${tw.sku}` : ""}${tw.price != null ? ` for ${usd(tw.price)}` : ""} — this is a second scan of the same slab (same PSA cert). ✕ Remove it; nothing in inventory changes.` : edge(p, c) ? "At the edge of the picture — another card beside this one. It's left out: not counted, never added. Take its own picture if you want it." : c.have ? (c.have.cert ? `Already in inventory as ${c.have.sku} — the same slab (same PSA cert). It won't be added again.` : `You already have this card in this grade: ${c.have.sku}.`) : c.check ? `⚠ ${c.check}` : c.problem ? `${PROBLEM[c.problem] || c.problem} — retake it` : "";
    // where the value came from, and the way to check it by hand (3.24): the price page it was read off, eBay sold
    const page = priceLink(c.url), pay = payUp(c.value);
    const now = cardNow(p, c, i);
    const facts = [
      now.status === "sold" ? offWords(now) : "",
      c.value == null && now.value == null && p.stage !== "reading" && !c.problem ? "No price found for this exact card — check eBay's sold listings." : "",
      c.value != null && c.matched ? `Value from the ${esc(c.grade || "raw")} sales of ${esc(c.matched)}.` : "",
      pay != null ? `Pay up to ${usd(pay)} (${prefs.buyPct}% of ${usd(c.value)}).` : "",
      c.want ? `★ On your want list${c.want.max != null ? ` — up to ${usd(c.want.max)}` : ""}${c.want.n > 1 ? ` (${c.want.n} entries)` : ""}.` : "",
      c.owned ? `You have ${plural(c.owned, "copy")} of this card in stock (any grade).`.replace("copys", "copies") : "",
      p.sold?.[i] && !now.inInv ? `Sold for ${usd(p.sold[i].price)}${p.sold[i].sku ? ` — ${esc(p.sold[i].sku)}` : ""}. What you paid can go in below, or on the computer (✍ Cost to fill in).` : "",
      !p.sold?.[i] && p.selling?.[i] ? `Sold for ${usd(p.selling[i].price)} — it's recorded as soon as Card Research Bot has it on a computer.` : "",
      now.inInv ? "" : p.paidSet?.[i] ? `Paid ${usd(p.paidSet[i].paid)} ✓${p.paidSet[i].sku ? ` (${esc(p.paidSet[i].sku)})` : ""}` : p.costAsk?.[i] ? `Paid ${usd(p.costAsk[i].paid)} — saving it…` : "",
      p.editAsk?.[i] ? "Saving your changes on the computer…" : "",
    ].filter(Boolean);
    // 3.27: in inventory → its four prices as the computer has them, and ✎ Edit (name, grade, value, sticker, sold, paid)
    const editing = sheetVals.edit?.i === i && now.inInv;
    const four = now.inInv ? `<div class="four">${[["Guide", now.value], ["Sticker", now.list], ["Sold", now.status === "sold" ? now.sold : null], ["Paid", now.paid]].map(([k, v]) => `<span${k === "Paid" ? ' class="priv"' : ""}><small>${k}</small><b>${v == null ? "—" : usd(v)}</b></span>`).join("")}</div>` : "";
    const ev = editing ? sheetVals.edit.vals : null;
    const numIn = (k, label, ph = "") => `<label>${label}<input data-e="${k}" type="number" inputmode="decimal" min="0" step="0.01" placeholder="${ph}" value="${esc(ev[k] ?? "")}"></label>`;
    const editBox = editing ? `<div class="editBox">
      <label>Card<input data-e="name" maxlength="160" autocapitalize="words" value="${esc(ev.name ?? "")}"></label>
      <div class="pair"><label>Grade<input data-e="grade" list="gradeList" maxlength="30" value="${esc(ev.grade ?? "")}"></label>${numIn("value", "Price guide $", "none")}</div>
      <div class="pair">${numIn("listPrice", "Sticker $", "none")}${numIn("cost", "Paid $", "not known")}</div>
      ${now.status === "sold" ? numIn("soldPrice", "Sold for $") : ""}
      <div class="actions"><button type="button" class="btn gold" data-esave="${i}">Save</button><button type="button" class="btn" data-ecancel="${i}">Cancel</button>${now.status !== "sold" ? `<button type="button" class="btn danger" data-eremove="${i}">Take out of inventory</button>` : ""}</div>
    </div>` : "";
    // 3.26: an added card takes what was paid right here; a ⚠ card its person knows is right goes in with one tap
    const paidLine = !now.inInv && (st === "added" || st === "sold") && !p.paidSet?.[i] && !p.costAsk?.[i]
      ? `<span class="paidLine"><input type="number" inputmode="decimal" min="0" step="0.01" data-costin="${i}" placeholder="What you paid $" value="${esc(sheetVals.cost[i] ?? "")}" aria-label="What you paid for ${esc(c.name)}"><button type="button" class="copy" data-cost="${i}">Save</button></span>` : "";
    const canSure = st === "check" && !c.problem && !c.have && p.stage === "read" && !p.backOf && !p.replacedBy && !p.typed && !p.addAsked;
    sureAny ||= canSure;
    const links = `<span class="links">${page ? `<a href="${esc(page)}" target="_blank" rel="noopener noreferrer">Price page</a>` : ""}<a href="${esc(soldLink(c))}" target="_blank" rel="noopener noreferrer">eBay sold</a></span>`;
    const canEdit = now.inInv && !editing && !p.editAsk?.[i] && st !== "removed";
    return `<div class="cardLine"><span class="nm">${esc(now.name)}</span><span class="val">${now.value == null ? "No price" : usd(now.value)}</span><span class="meta">${gradeChip(now.grade)}<span class="st ${st}">${STATUS_LABEL[st]}</span>${!now.inInv && now.list != null ? `<span>🏷 ${usd(now.list)}</span>` : ""}${now.sku ? `<span>${esc(now.sku)}</span>` : ""}${c.position ? `<span>${esc(c.position)}</span>` : ""}${canSure ? `<button type="button" class="copy sure" data-sure="${i}">It's right — ＋ Add</button>` : ""}${canSell(p, c, st) ? `<button type="button" class="copy sell" data-sell="${i}">Sell</button>${now.list > 0 ? `<button type="button" class="copy sell" data-stick="${i}">Sold at ${usd(now.list)}</button>` : ""}${(now.list ?? now.value) != null ? `<button type="button" class="copy" data-cust="${i}">👁 Customer</button><button type="button" class="copy" data-jeff="${i}">🧢 Ask Jeffery</button>` : ""}` : ""}${st === "sold" && now.inInv && !p.editAsk?.[i] ? `<button type="button" class="copy drop" data-unsell="${i}">↩ Undo sale</button>` : ""}${canDrop(p, c, i, st) ? `<button type="button" class="copy drop" data-drop="${i}">✕ Remove</button>` : ""}${canEdit ? `<button type="button" class="copy edit" data-edit="${i}">✎ Edit</button>` : ""}${copyable ? `<button type="button" class="copy" data-copy="${i}">Copy name</button>` : ""}</span>${why ? `<span class="why">${esc(why)}</span>` : ""}${four}${editBox}${facts.length ? `<span class="facts">${facts.join("<br>")}</span>` : ""}${paidLine}${c.name && st !== "replaced" && st !== "edge" && st !== "removed" ? links : ""}</div>`;
  });
  const retakes = realProblems(p).map((x) => `<li>${esc(x.position || "The card")}: ${esc(PROBLEM[x.problem] || x.problem)}</li>`);
  const n = (p.cards || []).filter((c, i) => addable(p, c, i)).length;
  const drops = (p.cards || []).map((c, i) => i).filter((i) => canDrop(p, p.cards[i], i, cardStatus(p, p.cards[i])));
  const acts = [
    canAdd(p) || sureAny ? `<label class="sheetPaid">Paid $<input type="number" inputmode="decimal" min="0" step="0.01" id="sheetPaid" placeholder="optional — or later" value="${esc(sheetVals.paid)}"></label>` : "",
    canAdd(p) ? `<button type="button" class="btn gold" data-act="add">＋ Add ${plural(n, "card")}</button>` : "",
    needsRetake(p) ? `<button type="button" class="btn" data-act="retake">Retake this picture</button>` : "",
    p.stage === "queued" ? `<button type="button" class="btn gold" data-act="send">Try again now</button>` : "",
    lastUndoable() === p ? `<button type="button" class="btn danger" data-act="undo">Take it back</button>` : "",
    drops.length > 1 ? `<button type="button" class="btn danger" data-dropall>Scanned by mistake — remove all ${drops.length}</button>` : "",
    `<button type="button" class="btn" data-act="close">Close</button>`,
  ].join("");
  setHTML($("#detailBody"), `<img class="pic" alt="" src="${thumbOf(p)}">
    <p class="muted" style="margin:10px 0 2px">${esc(when(p.at))}${p.retakeOf ? `, retake of #${p.retakeOf}` : ""}${p.replacedBy ? `, replaced by #${p.replacedBy}` : ""}</p>
    ${stage ? `<p style="margin:4px 0 8px">${esc(stage)}</p>` : ""}${p.warn ? `<p class="why" style="color:var(--amber-text)">📷 ${esc(p.warn)}</p>` : ""}
    ${retakes.length ? `<p style="margin:8px 0 2px;color:var(--amber-text)">Retake it:</p><ul style="margin:0 0 8px">${retakes.join("")}</ul>` : ""}
    ${cards.join("")}
    ${leftOf(p) ? `<p style="color:var(--amber-text)">${plural(leftOf(p), "card")} left for a check on a computer (⚠, already in stock, or the back of a card).</p>` : ""}
    ${cards.length && !p.replacedBy ? `<p class="muted" style="font-size:13px">${(p.cards || []).some((c, i) => cardNow(p, c, i).inInv) ? "In inventory: ✎ Edit changes it right here. " : "Sell or ＋ Add it, then ✎ Edit changes its sticker, what you paid and the rest from here. "}Fixing a wrong read in Bulk scan on the computer also teaches the reader.</p>` : ""}
    <div class="actions acts">${acts}</div>`);
  $("#detail").dataset.name = p.name;
  if (!$("#detail").open) $("#detail").showModal();
}
/** Take a picture again: the new one stands in for this one on the phone */
function retake(p) {
  retakeOf = p.name;
  if (prefs.tab !== "scan") setTab("scan");
  draw();
  $("#cam").click();
  say(`Retake of #${p.n}: take the new picture.`);
}

// ---- first open: how it works (once)

function openWelcome(force) {
  if (!force && ls.get("phoneWelcome", false) && prefs.who) return;
  const homeApp = navigator.standalone === true || matchMedia("(display-mode: standalone)").matches;
  const apple = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const steps = [];
  if (!homeApp) steps.push(`<li><b>Put it on your Home Screen.</b> ${apple ? "Tap Share (on newer iPhones it's under ⋯), then Add to Home Screen → Add." : "Open the browser menu ⋮, then Add to Home screen."} Next time it's one tap, no QR code.</li>`);
  steps.push(`<li><b>Upload.</b> Tap the gold <b>Upload</b> button, then <b>Camera</b> to take a picture or <b>Photos</b> to pick ones already on the phone — as many as you like. One picture per card (or a whole binder page), card on something dark.</li>`);
  steps.push(`<li><b>Watch them come back.</b> ${CLOUD ? "Your computer reads each picture, from any Wi-Fi or cell data. With no signal they wait here." : "The computer reads each picture over the home Wi-Fi."} Name and value show up in seconds.</li>`);
  steps.push(`<li><b>Add.</b> On the Cards tab, ＋ Add puts the cleanly read cards into the shared inventory. ⚠ ones wait for a check on a computer.</li>`);
  $("#welcomeBody").innerHTML = `<h2 id="welcomeTitle">Card Scanner</h2>
    <label for="whoFirst"><b>Whose phone is this?</b></label><input class="whoIn" id="whoFirst" maxlength="40" placeholder="Your name" autocomplete="given-name" enterkeyhint="done" value="${esc(prefs.who)}" />
    <p class="small muted" style="margin:0">The computer shows it on every card scanned and added from this phone.</p>
    <ol class="steps">${steps.join("")}</ol><div class="actions"><button type="button" class="btn gold" id="welcomeGo">Start scanning</button></div>`;
  $("#welcomeGo").onclick = () => { setWho($("#whoFirst").value); $("#welcome").close(); };
  $("#whoFirst").onkeydown = (e) => { if (e.key === "Enter") $("#welcomeGo").click(); };
  $("#welcome").showModal();
}

// ---- keep the screen on while scanning (a binder takes a while; the phone shouldn't lock between pages)

let wake = null;
async function keepAwake() {
  const want = prefs.awake && !document.hidden && (prefs.tab === "scan" || Date.now() - lastShotAt < 10 * 60000);
  try {
    if (want && !wake && navigator.wakeLock) {
      wake = await navigator.wakeLock.request("screen");
      wake.addEventListener("release", () => { wake = null; });
    } else if (!want && wake) {
      const w = wake;
      wake = null;
      await w.release();
    }
  } catch {
    wake = null;
  }
}

// ---------------------------------------------------------------- tabs and wiring

// 3.24, an iPad at a card show: a wide screen shows Scan and Cards side by side (the Cards tab goes; its list is there)
const WIDE = matchMedia("(min-width: 960px)");
const twoUp = () => document.body.classList.contains("two");
function setTab(t) {
  if (!TABS.includes(t)) t = "scan";
  const two = WIDE.matches && (t === "scan" || t === "cards");
  if (two) t = "scan";
  const changed = t !== prefs.tab;
  setPref("tab", t);
  document.body.classList.toggle("two", two);
  for (const x of TABS) $(`#tab-${x}`).hidden = !(x === t || (two && x === "cards"));
  if (changed) window.scrollTo(0, 0);
  draw();
  keepAwake();
}

$$(".tabbar [data-tab]").forEach((b) => (b.onclick = () => setTab(b.dataset.tab)));
$(".tabbar [role=tablist]").addEventListener("keydown", (e) => {
  if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
  const t = TABS[(TABS.indexOf(prefs.tab) + (e.key === "ArrowRight" ? 1 : TABS.length - 1)) % TABS.length];
  setTab(t);
  $(`#t-${t}`).focus();
  e.preventDefault();
});
// Upload (3.23, Dad 11/15: "it should just be 'upload' and then it should have us select either camera or photos")
$("#shoot").onclick = () => { if (!busy) $("#uploadSheet").showModal(); };
$("#upCam").onclick = () => { $("#uploadSheet").close(); $("#cam").click(); };
$("#upLive").onclick = () => openLive();

// ---- Live scan (3.28, Joseph at a show: "instead of me just taking a blurry picture I should hold it over the card and
// have it scan all the data, we should be able to take a manual photo as well or upload a photo"). The camera runs full
// screen; about seven times a second it looks: how much the view moved (a small copy), whether a card is in the middle
// (the middle stands out from the mat around it), and how sharp the middle is at close to full detail — the focus that
// decides whether a card number can be read. Held still, a card in view, and as sharp as it has been since it stopped
// moving (the focus has settled), the full camera frame is taken and goes out exactly like a picture from Camera; then
// it waits for the card to be swapped. The round button takes one at once. Calibrated on 12/05's real pictures: a card
// in the middle is ≥25 brightness levels off the mat or ≥2× as detailed (every picture), the bare mat neither; a mild
// blur halves the sharpness, which is why the peak — not a fixed number — decides.
const LIVE = { w: 192, every: 150, move: 5, swap: 12, steadyMs: 650, settle: 0.9 };
const live = { stream: null, timer: null, prev: null, still: 0, hist: [], armed: true, n: 0, busy: false, small: null, mid: null };
const liveSay = (t) => { $("#liveSay").textContent = t; };
async function openLive() {
  $("#uploadSheet").close();
  if (!navigator.mediaDevices?.getUserMedia) {
    say("This browser can't show the camera live — Camera takes the picture instead.", "warn");
    return $("#cam").click();
  }
  try {
    live.stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: 3840 }, height: { ideal: 2160 } } });
  } catch (err) {
    return say(`The camera didn't open${err?.name === "NotAllowedError" ? " — allow the camera for this page (Settings → Safari → Camera, or aA → Website Settings)" : `: ${err?.message || err}`}. Camera still works.`, "bad");
  }
  Object.assign(live, { prev: null, still: 0, hist: [], armed: true, n: 0, busy: false });
  const v = $("#liveVideo");
  v.srcObject = live.stream;
  $("#liveCount").textContent = "0 cards";
  $("#liveBar").style.width = "0";
  $("#liveSheet").showModal();
  await v.play().catch(() => {});
  liveSay("Hold the card flat under the camera, filling the frame.");
  clearInterval(live.timer);
  live.timer = setInterval(liveTick, LIVE.every);
  keepAwake();
}
function closeLive() {
  clearInterval(live.timer);
  live.timer = null;
  for (const t of live.stream?.getTracks() || []) t.stop();
  live.stream = null;
  $("#liveVideo").srcObject = null;
  if ($("#liveSheet").open) $("#liveSheet").close();
  if (live.n) say(`Live scan: ${plural(live.n, "card")} sent.`, "good");
  draw();
}
/** Laplacian energy (sharpness) and mean brightness of a gray image's region */
function liveRegion(g, w, h, x0, x1, y0, y1) {
  let m = 0, e = 0, n = 0;
  for (let y = Math.max(1, y0); y < Math.min(h - 1, y1); y++) for (let x = Math.max(1, x0); x < Math.min(w - 1, x1); x++) {
    const j = y * w + x, lap = 4 * g[j] - g[j - 1] - g[j + 1] - g[j - w] - g[j + w];
    m += g[j];
    e += lap * lap;
    n++;
  }
  return [n ? m / n : 0, n ? e / n : 0];
}
const liveGray = (canvas, v, crop, w, h) => {
  if (canvas.width !== w || canvas.height !== h) Object.assign(canvas, { width: w, height: h });
  const x = canvas.getContext("2d", { willReadFrequently: true });
  if (crop) x.drawImage(v, ...crop, 0, 0, w, h);
  else x.drawImage(v, 0, 0, w, h);
  const d = x.getImageData(0, 0, w, h).data, g = new Float32Array(w * h);
  for (let i = 0, j = 0; i < d.length; i += 4, j++) g[j] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
  return g;
};
/** One look at the camera: how much it moved, whether a card is in the middle, how sharp the middle is */
function liveMeasure(v) {
  const W = v.videoWidth, H = v.videoHeight, w = LIVE.w, h = Math.max(8, Math.round((w * H) / W));
  const g = liveGray((live.small ||= document.createElement("canvas")), v, null, w, h);
  let moved = 99;
  if (live.prev?.length === g.length) {
    moved = 0;
    for (let j = 0; j < g.length; j += 3) moved += Math.abs(g[j] - live.prev[j]);
    moved /= g.length / 3;
  }
  live.prev = g;
  const [cm, ce] = liveRegion(g, w, h, Math.round(w * 0.35), Math.round(w * 0.65), Math.round(h * 0.35), Math.round(h * 0.65));
  const [lm, le] = liveRegion(g, w, h, 0, Math.round(w * 0.12), Math.round(h * 0.2), Math.round(h * 0.8));
  const [rm, re] = liveRegion(g, w, h, Math.round(w * 0.88), w, Math.round(h * 0.2), Math.round(h * 0.8));
  const card = Math.abs(cm - (lm + rm) / 2) >= 25 || ce >= 2 * Math.max(1, (le + re) / 2);
  // the middle 30% at a third of full size: fine focus shows here
  const cw = Math.round(W * 0.3), ch = Math.round(H * 0.3), mw = Math.max(16, Math.round(cw / 3)), mh = Math.max(16, Math.round(ch / 3));
  const mg = liveGray((live.mid ||= document.createElement("canvas")), v, [Math.round((W - cw) / 2), Math.round((H - ch) / 2), cw, ch], mw, mh);
  const B = 16, bw = Math.ceil(mw / B), bh = Math.ceil(mh / B), sum = new Float64Array(bw * bh), cnt = new Uint16Array(bw * bh);
  for (let y = 1; y < mh - 1; y++) for (let x = 1; x < mw - 1; x++) {
    const j = y * mw + x, lap = 4 * mg[j] - mg[j - 1] - mg[j + 1] - mg[j - mw] - mg[j + mw], k = Math.floor(y / B) * bw + Math.floor(x / B);
    sum[k] += lap * lap;
    cnt[k]++;
  }
  const per = [...sum].map((s, k) => (cnt[k] ? s / cnt[k] : 0)).sort((a, b) => b - a);
  const top = per.slice(0, Math.max(1, Math.round(per.length / 10)));
  return { moved, card, sharp: top.reduce((a, b) => a + b, 0) / top.length };
}
function liveTick() {
  const v = $("#liveVideo");
  if (!$("#liveSheet").open) return closeLive();
  if (!v.videoWidth || live.busy) return;
  const { moved, card, sharp } = liveMeasure(v), now = Date.now();
  // a card swapped (a big change) arms it again after a picture
  if (!live.armed && moved > LIVE.swap) { live.armed = true; liveSay("Next card — hold it still."); }
  if (moved > LIVE.move) {
    live.still = 0;
    live.hist = [];
    $("#liveSheet").classList.remove("ok");
    $("#liveBar").style.width = "0";
    if (live.armed) liveSay("Hold it still…");
    return;
  }
  live.still ||= now;
  live.hist = [...live.hist.slice(-9), sharp];
  const held = now - live.still;
  $("#liveBar").style.width = `${Math.min(100, (held / LIVE.steadyMs) * 100) * (card ? 1 : 0.3)}%`;
  $("#liveSheet").classList.toggle("ok", card && live.armed);
  if (!live.armed) return;
  if (!card) {
    if (held > 1500) liveSay("No card in the middle — put one under the camera (the button takes it anyway).");
    return;
  }
  // focus has settled: still long enough, and this look is about as sharp as the sharpest since it stopped moving
  if (held >= LIVE.steadyMs && live.hist.length >= 4 && sharp >= Math.max(...live.hist) * LIVE.settle) return liveShot();
  liveSay("Hold it still — focusing…");
}
/** The full camera frame, out like any picture (its own number, its thumbnail, the send queue) */
async function liveShot() {
  const v = $("#liveVideo");
  if (!v.videoWidth || live.busy) return;
  live.busy = true;
  try {
    const c = document.createElement("canvas");
    c.width = v.videoWidth;
    c.height = v.videoHeight;
    c.getContext("2d").drawImage(v, 0, 0);
    const blob = await jpegBlob(c, 0.92);
    if (!blob) throw new Error("no picture");
    live.armed = false;
    live.n++;
    live.hist = [];
    $("#liveSheet").classList.add("flash");
    setTimeout(() => $("#liveSheet").classList.remove("flash"), 160);
    if (prefs.sound) beep(1046);
    $("#liveCount").textContent = plural(live.n, "card");
    liveSay(`✓ Card ${live.n} taken — swap in the next one.`);
    await take(new File([blob], `live-${Date.now()}.jpg`, { type: "image/jpeg" }));
  } catch {
    liveSay("That one didn't take — try the button.");
  } finally {
    live.busy = false;
  }
}
$("#liveShoot").onclick = () => { live.armed = true; liveShot(); };
$("#liveDone").onclick = closeLive;
$("#liveSheet").addEventListener("close", () => { if (live.stream) closeLive(); });
document.addEventListener("visibilitychange", () => { if (document.hidden && live.stream) closeLive(); });
$("#upPhotos").onclick = () => { $("#uploadSheet").close(); $("#pick").click(); };
$("#upCancel").onclick = () => $("#uploadSheet").close();
$("#upType").onclick = () => { $("#uploadSheet").close(); openType(); };
// an iPad turned (or a window resized) between one column and two
WIDE.addEventListener?.("change", () => setTab(prefs.tab));
// an iPad keyboard: U = Upload, then C = Camera or P = Photos (never while typing in a box)
document.addEventListener("keydown", (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName || "")) return;
  const k = e.key.toLowerCase(), sheet = $("#uploadSheet").open;
  if (k === "u" && !sheet && !$$("dialog[open]").length) { e.preventDefault(); $("#shoot").click(); }
  else if (sheet && k === "c") { e.preventDefault(); $("#upCam").click(); }
  else if (sheet && k === "p") { e.preventDefault(); $("#upPhotos").click(); }
  else if (sheet && k === "t") { e.preventDefault(); $("#upType").click(); }
});
$("#cam").onchange = (e) => takeAll(e.target);
$("#pick").onchange = (e) => { setTab("scan"); takeAll(e.target); };
$("#undoBtn").onclick = undoLast;
$("#sound").onchange = (e) => { setPref("sound", e.target.checked); if (e.target.checked) beep(880); };
$("#awake").onchange = (e) => { setPref("awake", e.target.checked); keepAwake(); };
$("#themeSeg").onclick = (e) => { const b = e.target.closest("[data-theme]"); if (b) { setPref("theme", b.dataset.theme); applyTheme(); draw(); } };
matchMedia("(prefers-color-scheme: light)").addEventListener?.("change", applyTheme);
$("#viewSeg").onclick = (e) => { const b = e.target.closest("[data-view]"); if (b) { setPref("view", b.dataset.view); draw(); } };
$("#chips").onclick = (e) => { const b = e.target.closest("[data-f]"); if (b) { setPref("filter", b.dataset.f); draw(); } };
$("#buySeg").onclick = (e) => {
  const b = e.target.closest("[data-buy]");
  if (!b) return;
  setPref("buyPct", +b.dataset.buy);
  draw();
  refreshSheet();
  say(prefs.buyPct ? `Each card shows the most to pay: ${prefs.buyPct}% of what it's worth.` : "Pay up to is off.", "good");
};
$("#sortBtn").onclick = () => { setPref("sort", prefs.sort === "value" ? "new" : "value"); draw(); };
$("#q").oninput = () => draw();
$("#pill").onclick = () => setTab("settings");
$("#sendNow").onclick = () => sendNow();
/** Send now / Try again: whatever is waiting goes at once (not at the next retry); with nothing waiting, it says so */
function sendNow() {
  if (!queueCount()) return say("Nothing is waiting on this phone — every picture has gone.", "good");
  clearTimeout(pumpTimer);
  backoff = 0;
  pump();
  poll();
  say(`Sending ${plural(queueCount(), "picture")} now…`);
}
$("#newBtn").onclick = confirmNew;
$("#forgetBtn").onclick = forgetPast;
$("#welcomeBtn").onclick = () => openWelcome(true);
/** The phone's person: trimmed, at most 40 characters, kept on this phone */
function setWho(v) {
  const who = String(v || "").replace(/\s+/g, " ").trim().slice(0, 40);
  if (who === prefs.who) return;
  setPref("who", who);
  if (who) say(`Cards from this phone show as ${who}'s.`, "good");
}
$("#whoSet").onchange = (e) => setWho(e.target.value);
$("#addBtn").onclick = () => addPictures(pics.filter(canAdd));
$("#paid").oninput = drawEst;
$("#toast").onclick = () => say("");
$("#shareClose").onclick = () => $("#shareSheet").close();
$("#welcome").addEventListener("close", () => { ls.set("phoneWelcome", true); if ($("#whoFirst")) setWho($("#whoFirst").value); }); // swiped away: the name typed still counts
// a picture, wherever it's shown (the card just read, a card row, a picture tile) opens its sheet
for (const el of [$("#just"), $("#strip"), $("#cardList"), $("#picGrid")]) el.onclick = (e) => {
  // picking cards for a lot (3.27): a tap ticks the card instead of opening it
  const pick = e.target.closest("[data-pick]");
  if (pick && picking) {
    if (pick.disabled) return;
    picking.has(pick.dataset.pick) ? picking.delete(pick.dataset.pick) : picking.add(pick.dataset.pick);
    lotPlan = null;
    return draw();
  }
  // 3.29: the newest picture's next step — Sold (its price) or Bought (what was paid)
  const jk = e.target.closest("[data-juststick]");
  if (jk) return sellAt(byName(jk.dataset.pic), +jk.dataset.juststick, +jk.dataset.px);
  const js = e.target.closest("[data-justsell]");
  if (js) return openSell(byName(js.dataset.pic), +js.dataset.justsell);
  const jb = e.target.closest("[data-justbuy]");
  if (jb) {
    openDetail(byName(jb.dataset.pic));
    return void setTimeout(() => $("#sheetPaid")?.focus(), 80);
  }
  const b = e.target.closest("[data-name]");
  if (b) openDetail(byName(b.dataset.name));
};
$("#mini").onclick = (e) => { if (e.target.closest("[data-go]")) setTab("cards"); };
$("#modeSeg").onclick = (e) => {
  const b = e.target.closest("[data-mode]");
  if (!b) return;
  setPref("mode", b.dataset.mode);
  say(b.dataset.mode === "stock" ? "Stock — the next pictures are cards you already own. Clean reads go into inventory by themselves." : b.dataset.mode === "buy" ? "Buying — the next pictures are cards you're buying." : "Selling — the next pictures are cards you're selling.", "good");
  draw();
};
$("#tab-history").onclick = (e) => {
  const s = e.target.closest("[data-share]");
  if (s) return shareSession(s.dataset.share);
  if (e.target.closest("[data-new]")) confirmNew();
};
$("#detailBody").onclick = async (e) => {
  const p = byName($("#detail").dataset.name);
  const copy = e.target.closest("[data-copy]");
  if (copy && p) {
    try { await navigator.clipboard.writeText(p.cards[+copy.dataset.copy].name); say("Name copied.", "good"); } catch { say("Couldn't copy on this phone.", "warn"); }
    return;
  }
  const sureBtn = e.target.closest("[data-sure]");
  if (sureBtn && p) {
    if (storeBefore("1.6.0")) return say(`One-tap ＋ Add for a ⚠ card: ${STORE_LATER} For now, tick it in Bulk scan on the computer.`, "bad");
    $("#detail").close();
    return addPictures([p], { paid: sheetPaid(), sure: [+sureBtn.dataset.sure] });
  }
  const costBtn = e.target.closest("[data-cost]");
  if (costBtn && p) return saveCost(p, +costBtn.dataset.cost);
  // ✎ Edit (3.27): the card's row as the computer has it, changed here
  const editBtn = e.target.closest("[data-edit]");
  if (editBtn && p) {
    const i = +editBtn.dataset.edit, now = cardNow(p, p.cards[i], i);
    sheetVals.edit = { i, vals: { name: now.name, grade: now.grade || "Raw", value: now.value ?? "", listPrice: now.list ?? "", cost: now.paid ?? "", soldPrice: now.status === "sold" ? now.sold ?? "" : "" } };
    openDetail(p);
    return setTimeout(() => $(`#detailBody [data-e="${now.list == null ? "listPrice" : "name"}"]`)?.focus(), 60);
  }
  if (e.target.closest("[data-ecancel]") && p) { sheetVals.edit = null; return openDetail(p); }
  const esave = e.target.closest("[data-esave]");
  if (esave && p) return saveEdit(p, +esave.dataset.esave);
  const erem = e.target.closest("[data-eremove]");
  if (erem && p) {
    const i = +erem.dataset.eremove, now = cardNow(p, p.cards[i], i);
    return twoTaps(`remove|${p.name}|${i}`, `Tap again to take ${now.sku || "it"} out of inventory (it goes to the trash on the computer — it can be put back there).`, () => sendEdit(p, i, { remove: true }));
  }
  // ✕ Remove (3.29.1): a card that isn't in inventory comes off the list — scanned twice, or not one of ours
  const dropBtn = e.target.closest("[data-drop]");
  if (dropBtn && p) {
    const i = +dropBtn.dataset.drop;
    return twoTaps(`drop|${p.name}|${i}`, "Tap again to take it off the list (scanned twice, or not your card). Nothing in inventory changes.", () => sendEdit(p, i, { remove: true }));
  }
  if (e.target.closest("[data-dropall]") && p) {
    const all = (p.cards || []).map((c, i) => i).filter((i) => canDrop(p, p.cards[i], i, cardStatus(p, p.cards[i])));
    return twoTaps(`dropall|${p.name}`, `Tap again to take all ${all.length} off the list. Nothing in inventory changes.`, async () => { for (const i of all) await sendEdit(p, i, { remove: true }); });
  }
  // 3.30: sold at its sticker · the customer's screen · undo a sale
  const stickBtn = e.target.closest("[data-stick]");
  if (stickBtn && p) {
    const i = +stickBtn.dataset.stick, now = cardNow(p, p.cards[i], i);
    return twoTaps(`stick|${p.name}|${i}`, `Tap again: sold at its sticker, ${usd(now.list)} (${prefs.soldOn}, ${prefs.payment}).`, () => { $("#detail").close(); sellAt(p, i, now.list); });
  }
  // 3.31: ask Jeffery about this card (he gets what the iPad shows for it)
  const jeffBtn = e.target.closest("[data-jeff]");
  if (jeffBtn && p) {
    const now = cardNow(p, p.cards[+jeffBtn.dataset.jeff], +jeffBtn.dataset.jeff);
    $("#detail").close();
    return openJeff({ name: now.name, grade: now.grade || "Raw", sku: now.inInv ? now.sku || "" : "", value: now.value ?? null, list: now.list ?? null });
  }
  const custBtn = e.target.closest("[data-cust]");
  if (custBtn && p) return openCustomer([custItem(cardNow(p, p.cards[+custBtn.dataset.cust], +custBtn.dataset.cust))]);
  const unsellBtn = e.target.closest("[data-unsell]");
  if (unsellBtn && p) {
    const i = +unsellBtn.dataset.unsell, now = cardNow(p, p.cards[i], i);
    return twoTaps(`unsell|${p.name}|${i}`, `Tap again to undo the sale of ${now.sku} (${usd(now.sold)}): it goes back in stock and comes off today's sold.`, () => sendEdit(p, i, { unsell: true }));
  }
  const sellBtn = e.target.closest("[data-sell]");
  if (sellBtn && p) {
    $("#detail").close();
    return openSell(p, +sellBtn.dataset.sell);
  }
  const act = e.target.closest("[data-act]")?.dataset.act;
  if (!act) return;
  $("#detail").close();
  if (!p) return;
  if (act === "add") addPictures([p], { paid: sheetPaid() });
  else if (act === "retake") retake(p);
  else if (act === "undo") undoLast();
  else if (act === "send") sendNow();
};
// tapping outside a sheet closes it
for (const d of $$("dialog.sheet")) d.addEventListener("click", (e) => { if (e.target === d) d.close(); });
// the sheet stays in step while it's open (the picture gets read meanwhile)
// (not while a box on it is being typed in: a redraw would take the keyboard away)
const refreshSheet = () => { if ($("#detail").open && !$("#detailBody").contains(document.activeElement)) openDetail(byName($("#detail").dataset.name)); };
$("#detailBody").oninput = (e) => {
  if (e.target.dataset.e && sheetVals.edit) sheetVals.edit.vals[e.target.dataset.e] = e.target.value;
  else if (e.target.id === "sheetPaid") sheetVals.paid = e.target.value;
  else if (e.target.dataset.costin != null) sheetVals.cost[e.target.dataset.costin] = e.target.value;
};
/**
 * ✎ Edit → Save (3.27, Joseph at a show: "I should be able to pick a card and change the information manually … we
 * should also be able to remove edit or add from here"): only what changed goes to the computer, which saves it on the
 * card's own inventory row (the card editor's save) and the phone shows the row again. An amount left empty is "not
 * known": Paid → ✍ Cost to fill in; a sticker or a guide value taken off.
 */
function saveEdit(p, i) {
  const c = p.cards[i], now = cardNow(p, c, i), ev = sheetVals.edit?.vals || {};
  if (!now.inInv) return say("This card isn't in inventory yet — Sell or ＋ Add it first.", "bad");
  const num = (v) => (String(v ?? "").trim() === "" ? null : Math.round(parseFloat(v) * 100) / 100);
  const set = {};
  const name = String(ev.name ?? "").replace(/\s+/g, " ").trim(), grade = String(ev.grade ?? "").replace(/\s+/g, " ").trim() || "Raw";
  if (!name) return say("The card needs a name.", "bad");
  if (name !== now.name) set.name = name;
  if (grade !== (now.grade || "Raw")) set.grade = grade;
  for (const [k, cur, label] of [["value", now.value, "Price guide"], ["listPrice", now.list, "Sticker"], ["cost", now.paid, "Paid"]]) {
    const v = num(ev[k]);
    if (v != null && !(v >= 0)) return say(`${label}: type an amount, or leave it empty.`, "bad");
    if (v !== (cur ?? null)) set[k] = v;
  }
  if (now.status === "sold") {
    const v = num(ev.soldPrice);
    if (!(v > 0)) return say("Sold for: type what it sold for.", "bad");
    if (v !== now.sold) set.soldPrice = v;
  }
  if (!Object.keys(set).length) {
    sheetVals.edit = null;
    openDetail(p);
    return say("Nothing changed.");
  }
  return sendEdit(p, i, set);
}
async function sendEdit(p, i, set, quiet = false) {
  let sent = false;
  if (storeBefore("1.7.0")) return say("Changing a card from here comes with the MJC store's update (1.7.0), waiting on the store deploy on the computer. Until then, change it on the computer.", "bad");
  const c = p.cards[i], sku = cardNow(p, c, i).sku;
  try {
    const r = await api(API.add, json({ kind: "edit", pic: p.name, i, sku, cards: [{ name: c.name, grade: c.grade }], names: [], data: { set, sku }, by: prefs.who }));
    const j = await r.json().catch(() => ({}));
    if (r.status === 401) linkGone = true;
    if (CLOUD && r.status === 400 && /which pictures/i.test(j.error || "")) throw new Error("the MJC store needs its update for this (run the store deploy on the computer)");
    if (!r.ok) throw new Error(j.error || `The computer said ${r.status}`);
    p.askAt = Date.now();
    p.editAsk = { ...(p.editAsk || {}), [i]: { set, at: Date.now() } };
    sheetVals.edit = null;
    sent = true;
    if (!quiet) say(set.unsell ? `Undoing the sale of ${sku}…` : set.remove ? (sku ? `Taking ${sku} out of inventory…` : "Off the list ✓") : `Saving the changes on ${sku}…`, "good");
  } catch (err) {
    const offline = /load failed|failed to fetch/i.test(err.message) || navigator.onLine === false;
    say(`Not saved: ${offline ? "no signal — press Save again when you have one (what you typed is still here)" : err.message}`, "bad");
  } finally {
    save();
    draw();
    if ($("#detail").open) openDetail(p);
    poll();
  }
  return sent;
}

// ---- Sell as a lot (3.27, Joseph: "I should be able to select all the cards we sold and then type in how much we sold
// the batch for, the AI should do all the math on it"). Select on the Cards tab, tick the cards, Sell as a lot: the
// total is split over them by their sticker prices (else what they're worth, else evenly) to the cent, and each goes
// to the computer as its own sale with its share — the same Sell as one card — with the lot in the sale's note.

let picking = null; // the cards ticked for a lot ("picture|place"), while picking
let lotPlan = null; // the lot being sold: { total, by, items: [{ key, price, sent }] } — kept while a send is unfinished
let lotBy = null; // the split chosen on the sheet; null = the best one there is
const pickKey = (r) => `${r.p.name}|${r.i}`;
const sellable = (r) => canSell(r.p, r.c, r.st);
// 3.30: Select also takes cards already in inventory (sold ones too) — for Paid by…, What we paid… and the customer's
// screen. A lot is the ticked cards that can be sold.
const pickable = (r) => sellable(r) || (r.now.inInv && r.st !== "removed");
const pickedRows = () => (lastModel || model()).rows.filter((r) => picking?.has(pickKey(r)) && pickable(r));
const lotRows = () => pickedRows().filter(sellable);
/** Which splits the ticked cards allow: by sticker when every one has a sticker, by value when every one has a value */
function splitsFor(rows) {
  const out = [];
  if (rows.length && rows.every((r) => r.now.list > 0)) out.push("sticker");
  if (rows.length && rows.every((r) => r.now.value > 0)) out.push("value");
  out.push("even");
  return out;
}
/** The lot's total over its cards, to the cent: each card's share by weight, the odd cents to the biggest remainders */
function lotShares(rows, total, by) {
  const w = rows.map((r) => (by === "sold" ? r.now.sold : by === "sticker" ? r.now.list : by === "value" ? r.now.value : 1) || 0);
  const sum = w.reduce((a, b) => a + b, 0), cents = Math.round(total * 100);
  if (!(cents > 0) || !(sum > 0)) return rows.map(() => 0);
  const exact = w.map((x) => (cents * x) / sum), out = exact.map(Math.floor);
  let left = cents - out.reduce((a, b) => a + b, 0);
  for (const k of exact.map((x, k) => k).sort((a, b) => (exact[b] - out[b]) - (exact[a] - out[a]))) { if (left <= 0) break; out[k]++; left--; }
  return out.map((c) => c / 100);
}
function drawLotBar(m) {
  const bar = $("#lotBar");
  // (3.30: side by side on a wide screen — an iPad held sideways — the tab is "scan" with Cards next to it; the bar
  // never showed there, so Select did nothing on a sideways iPad)
  const on = Boolean(picking) && (prefs.tab === "cards" || twoUp());
  bar.hidden = !on;
  if (!on) return;
  const all = pickedRows(), rows = all.filter(sellable), worth = rows.reduce((n, r) => n + (r.now.value || 0), 0), stick = rows.reduce((n, r) => n + (r.now.list || 0), 0);
  const soldN = all.filter((r) => r.st === "sold" && r.now.inInv).length, invN = all.filter((r) => r.now.inInv && r.st !== "removed").length;
  $("#lotBtn").textContent = rows.length >= 2 ? `Sell ${rows.length} cards as a lot — or check an offer` : "Tick the cards sold together";
  $("#lotBtn").disabled = rows.length < 2;
  $("#lotMore").hidden = !all.length;
  $("#lotShowBtn").hidden = !rows.length;
  $("#lotPayBtn").hidden = !soldN;
  $("#lotPayBtn").textContent = `Paid by… (${soldN})`;
  $("#lotCostBtn").hidden = !invN;
  $("#lotCostBtn").textContent = `What we paid… (${invN})`;
  $("#lotNote").textContent = all.length ? `${plural(all.length, "card")} ticked${rows.length && stick ? ` · stickers ${usd(stick)}` : ""}${rows.length && worth ? ` · worth ${usd(worth)}` : ""}. Done (top) stops picking.` : `Tick cards. Sold together → Sell as a lot (${m.rows.filter(sellable).length} can be sold). Sold or in inventory → Paid by… / What we paid…. Done (top) stops picking.`;
  document.documentElement.style.setProperty("--dock", `${bar.offsetHeight}px`);
}
function drawLot() {
  const rows = lotPlan ? lotPlan.items.map((x) => ({ ...x, r: (lastModel || model()).rows.find((r) => pickKey(r) === x.key) })).filter((x) => x.r) : lotRows().map((r) => ({ key: pickKey(r), r }));
  const total = lotPlan ? lotPlan.total : Math.round((parseFloat($("#lotTotal").value) || 0) * 100) / 100;
  const ways = splitsFor(rows.map((x) => x.r));
  const by = lotPlan ? lotPlan.by : ways.includes(lotBy) ? lotBy : ways[0];
  const shares = lotPlan ? lotPlan.items.map((x) => x.price) : lotShares(rows.map((x) => x.r), total, by);
  const LABEL = { sticker: "By sticker", value: "By value", even: "Evenly" };
  setHTML($("#lotSplit"), ["sticker", "value", "even"].map((w) => `<button type="button" role="radio" data-split="${w}" aria-checked="${w === by}"${ways.includes(w) && !lotPlan ? "" : " disabled"}>${LABEL[w]}</button>`).join(""));
  const weight = (r) => (by === "sticker" ? `sticker ${usd(r.now.list)}` : by === "value" ? `worth ${usd(r.now.value)}` : "an even share");
  setHTML($("#lotList"), rows.map((x, k) => `<div><span class="nm">${esc(x.r.now.name)}</span><span class="px">${total > 0 ? usd(shares[k]) : "—"}</span><small>${gradeChip(x.r.now.grade)} ${weight(x.r)}${x.r.now.sku ? ` · ${esc(x.r.now.sku)}` : ""}${x.sent ? " · ✓ sent" : ""}</small></div>`).join("")
    + (total > 0 ? `<div class="sum2"><span class="nm">${plural(rows.length, "card")}</span><span class="px">${usd(shares.reduce((a, b) => a + b, 0))}</span><small>${by === "sticker" ? `Each card's share of ${usd(total)} is its sticker's share of ${usd(rows.reduce((n, x) => n + (x.r.now.list || 0), 0))}.` : by === "value" ? `Each card's share of ${usd(total)} is its value's share of ${usd(rows.reduce((n, x) => n + (x.r.now.value || 0), 0))}.` : `${usd(total)} split evenly.`} The cents add up to the total.</small></div>` : ""));
  setHTML($("#lotWhere"), optsHTML(SELL_WHERE, prefs.soldOn));
  setHTML($("#lotPay"), optsHTML(SELL_PAY, prefs.payment));
  $("#lotTitle").textContent = `Sell ${plural(rows.length, "card")} as a lot`;
  $("#lotGo").textContent = lotPlan ? `Send the rest (${lotPlan.items.filter((x) => !x.sent).length})` : total > 0 ? `Sell the lot for ${usd(total)}` : "Sell";
  $("#lotFine").textContent = "Each card comes out of inventory as its own sale with its share (a card not in inventory goes in and out in one go). What you paid can go in later: tap a card → ✎ Edit → Paid.";
  $("#lotTotal").disabled = Boolean(lotPlan);
  // 3.30 Offer check: the total typed, against the stickers, the price guide and what was paid — before saying yes
  setHTML($("#lotVerdict"), verdictHTML(rows.map((x) => x.r), total));
}
function openLot() {
  const rows = lotRows();
  if (rows.length < 2) return say("Tick at least two cards for a lot.", "bad");
  if (storeBefore("1.5.0")) return say("Selling from here comes with the MJC store's update, waiting on the store deploy on the computer.", "bad");
  if (!lotPlan) $("#lotTotal").value = "";
  drawLot();
  $("#lotSheet").showModal();
  if (!lotPlan) setTimeout(() => $("#lotTotal").focus(), 60);
}
async function sendLot(e) {
  e.preventDefault();
  if (!lotPlan) {
    const rows = lotRows(), total = Math.round((parseFloat($("#lotTotal").value) || 0) * 100) / 100;
    const ways = splitsFor(rows), by = ways.includes(lotBy) ? lotBy : ways[0];
    if (rows.length < 2) return say("Tick at least two cards for a lot.", "bad");
    if (!(total > 0)) { say("Type what the lot sold for.", "bad"); return $("#lotTotal").focus(); }
    const shares = lotShares(rows, total, by);
    if (shares.some((x) => !(x >= 0.01))) return say("A card's share would be $0 — split it evenly, or check the total.", "bad");
    lotPlan = { total, by, items: rows.map((r, k) => ({ key: pickKey(r), price: shares[k], sent: false })) };
  }
  $("#lotGo").disabled = true;
  const all = lotPlan.items.length;
  let failed = null;
  for (const x of lotPlan.items.filter((y) => !y.sent)) {
    const [name, idx] = [x.key.slice(0, x.key.lastIndexOf("|")), +x.key.slice(x.key.lastIndexOf("|") + 1)];
    const p = byName(name), c = p?.cards?.[idx];
    if (!c || sold(p, idx)) { x.sent = true; continue; }
    try {
      const r = await api(API.add, json({ kind: "sell", typed: false, pic: p.name, i: idx, names: [], by: prefs.who, price: x.price, soldOn: prefs.soldOn, payment: prefs.payment, buyer: "", ...(liveSku(p, c, idx) ? { sku: liveSku(p, c, idx) } : {}), cards: [{ name: c.name, grade: c.grade, value: c.value ?? null, url: c.url || "", ...(c.cert ? { cert: c.cert } : {}) }], data: { lot: { total: lotPlan.total, n: all, by: lotPlan.by } } }));
      const j = await r.json().catch(() => ({}));
      if (r.status === 401) linkGone = true;
      if (CLOUD && r.status === 400 && /which pictures/i.test(j.error || "")) throw new Error("the MJC store needs its update for Sell (run the store deploy on the computer)");
      if (!r.ok) throw new Error(j.error || `The computer said ${r.status}`);
      p.askAt = Date.now();
      p.selling = { ...(p.selling || {}), [idx]: { price: x.price, at: Date.now() } };
      x.sent = true;
    } catch (err) {
      failed = /load failed|failed to fetch/i.test(err.message) || navigator.onLine === false ? "no signal — press Send the rest when you have one (the ones sent are kept)" : err.message;
      break;
    }
  }
  $("#lotGo").disabled = false;
  const sentN = lotPlan.items.filter((x) => x.sent).length;
  if (failed) {
    say(`${sentN} of ${all} sent, then: ${failed}`, "bad");
    drawLot();
  } else {
    say(`Lot sold for ${usd(lotPlan.total)}: ${plural(all, "card")}, ${lotPlan.by === "sticker" ? "split by sticker" : lotPlan.by === "value" ? "split by value" : "split evenly"} — recording them.`, "good");
    lotPlan = null;
    picking = null;
    $("#lotSheet").close();
  }
  save();
  draw();
  poll();
}
$("#pickBtn").onclick = () => {
  picking = picking ? null : new Set();
  lotPlan = null;
  if (picking && !["all", "added", "sold", "bought"].includes(prefs.filter)) setPref("filter", "all");
  draw();
  if (picking) say("Tick cards: sell them as a lot (or check an offer), show a customer the price, or set how they were paid and what you paid.");
};
$("#lotBtn").onclick = openLot;
$("#lotForm").onsubmit = sendLot;
$("#lotCancel").onclick = () => $("#lotSheet").close();
$("#lotTotal").oninput = drawLot;
$("#lotSplit").onclick = (e) => { const b = e.target.closest("[data-split]"); if (b && !b.disabled) { lotBy = b.dataset.split; drawLot(); } };
$("#lotWhere").onclick = (e) => { const b = e.target.closest("[data-v]"); if (b) { setPref("soldOn", b.dataset.v); drawLot(); } };
$("#lotPay").onclick = (e) => { const b = e.target.closest("[data-v]"); if (b) { setPref("payment", b.dataset.v); drawLot(); } };

/** What was paid for a card already in inventory (3.26, Joseph: "I just added a Jordan card … but I wasn't able to add
 *  how much I paid for it"): the computer puts it on that card's row (by its number) and the phone shows it saved. */
async function saveCost(p, i) {
  const paid = Math.round((parseFloat(sheetVals.cost[i]) || 0) * 100) / 100;
  if (sheetVals.cost[i] == null || String(sheetVals.cost[i]).trim() === "" || !(paid >= 0)) return say("Type what you paid for it.", "bad");
  if (storeBefore("1.6.0")) return say(`Paid from the phone: ${STORE_LATER} Until then it's in ✍ Cost to fill in on the computer.`, "bad");
  const c = p.cards[i], sku = p.sold?.[i]?.sku || skuOf(p, c);
  try {
    const r = await api(API.add, json({ kind: "cost", pic: p.name, i, sku, paid, cards: [{ name: c.name, grade: c.grade }], names: [], by: prefs.who }));
    const j = await r.json().catch(() => ({}));
    if (r.status === 401) linkGone = true;
    if (CLOUD && r.status === 400 && /which pictures/i.test(j.error || "")) throw new Error("the MJC store needs its update for this (run the store deploy on the computer) — or fill it in on the computer: ✍ Cost to fill in");
    if (!r.ok) throw new Error(j.error || `The computer said ${r.status}`);
    p.askAt = Date.now();
    p.costAsk = { ...(p.costAsk || {}), [i]: { paid, at: Date.now() } };
    delete sheetVals.cost[i];
    say(`Paid ${usd(paid)} — saving it${sku ? ` on ${sku}` : ""}.`, "good");
  } catch (err) {
    const offline = /load failed|failed to fetch/i.test(err.message) || navigator.onLine === false;
    say(`Not saved: ${offline ? "no signal — press Save again when you have one" : err.message}`, "bad");
  } finally {
    save();
    draw();
    openDetail(p);
    poll();
  }
}

// ---------------------------------------------------------------- Sell and Type a card (3.25)
// Joseph at a show: "if a client is trying to buy a card we should be able to scan the card, type the sales price and
// then later go back to the TCRB platform and finalize by saying how much we spent on the card initially". Sell on a
// read card's sheet, or Upload → Type a card (no picture). The computer takes the card out of inventory (or puts it in
// and out in one go, marked ✍ "cost to fill in") and records the sale where it was made and how it was paid.

const SELL_WHERE = ["Card show", "Local / cash", "Facebook", "Whatnot", "eBay", "Other"];
const SELL_PAY = ["Cash", "Card", "Venmo", "PayPal", "Cash App", "Zelle", "Trade", "Other"];
let selling = null; // { p, i } a read card · { typed: true, kind: "sell" | "add" } a typed one
// 3.30: a typed card or one from the computer's book sells too once it's in stock (by its inventory number); a second
// scan of a sold slab never does
const canSell = (p, c, st) => Boolean(c.name) && (!p.typed || (st === "added" && Boolean(skuOf(p, c)))) && !p.backOf && ["read", "added"].includes(p.stage) && !["replaced", "sold", "selling", "retake", "edge", "removed", "twin"].includes(st);
const optsHTML = (list, cur) => list.map((x) => `<button type="button" role="radio" data-v="${esc(x)}" aria-checked="${x === cur}">${esc(x)}</button>`).join("");
function drawSell() {
  const typed = Boolean(selling.typed), kind = typed ? selling.kind : "sell";
  const c = typed || selling.found ? null : selling.p.cards[selling.i];
  // 3.30: the card as it stands — its inventory row when it has one (its sticker), else what was read; or the row
  // Find in my inventory brought
  const now = selling.found ? { ...selling.found, paid: null } : c ? cardNow(selling.p, c, selling.i) : null;
  $("#sellTitle").textContent = typed ? "Type a card" : "Sell";
  $("#typedFields").hidden = !typed;
  $("#sellCard").hidden = typed;
  if (now) setHTML($("#sellCard"), `<span class="nm">${esc(now.name)}</span><span class="meta">${gradeChip(now.grade)}<span>${now.value != null ? `worth ${usd(now.value)}` : "No price"}</span>${now.list != null ? `<span>🏷 sticker ${usd(now.list)}</span>` : ""}${now.sku ? `<span>${esc(now.sku)}</span>` : c?.have?.sku ? `<span>in stock: ${esc(c.have.sku)}</span>` : ""}</span>`);
  for (const b of $$("#tKind [data-kind]")) b.setAttribute("aria-checked", String(b.dataset.kind === kind));
  $("#priceLabel").textContent = kind === "sell" ? "Sold for $" : "Paid $";
  $("#sellPrice").placeholder = kind === "sell" ? "0.00" : "optional";
  $("#sellMore").hidden = kind !== "sell";
  setHTML($("#sellQuick"), kind === "sell" && now ? quickChips(now) : "");
  setHTML($("#sellWhere"), optsHTML(SELL_WHERE, prefs.soldOn));
  setHTML($("#sellPay"), optsHTML(SELL_PAY, prefs.payment));
  const price = parseFloat($("#sellPrice").value) || 0;
  $("#sellGo").textContent = kind === "sell" ? (price > 0 ? `Sell for ${usd(price)}` : "Sell") : "＋ Add it";
  $("#sellFine").textContent = kind === "sell"
    ? "In inventory, it comes out of stock; if not, it goes in and out in one go. What you paid for it can be filled in later on the computer (✍ Cost to fill in)."
    : "Leave Paid empty to fill it in later on the computer (✍ Cost to fill in).";
  drawSellVerdict();
}
function openSell(p, i) {
  selling = { p, i };
  $("#sellForm").reset();
  drawSell();
  $("#sellSheet").showModal();
  setTimeout(() => $("#sellPrice").focus(), 60);
}
function openType() {
  selling = { typed: true, kind: prefs.mode === "sell" ? "sell" : "add" };
  $("#sellForm").reset();
  findState = { q: "", results: [], picked: null, busy: false, error: null, fixed: null, seq: findState.seq + 1 };
  drawFind();
  drawSell();
  $("#sellSheet").showModal();
  setTimeout(() => $("#tName").focus(), 60);
}
async function sendSell(e) {
  e.preventDefault();
  if (!selling) return;
  const f = $("#sellForm"), typed = Boolean(selling.typed), kind = typed ? selling.kind : "sell";
  const price = Math.round((parseFloat($("#sellPrice").value) || 0) * 100) / 100;
  if (kind === "sell" && !(price > 0)) { say("Type what it sold for.", "bad"); return $("#sellPrice").focus(); }
  if (selling.found) return sellFound(selling.found, price, f.elements.buyer.value.replace(/\s+/g, " ").trim());
  let p = selling.p, i = selling.i, desc;
  if (typed) {
    const name = f.elements.name.value.replace(/\s+/g, " ").trim();
    if (!name) { say("Type the card — year, set, player, number.", "bad"); return $("#tName").focus(); }
    const picked = findState.picked != null ? findState.results[findState.picked] : null;
    desc = { name, grade: f.elements.grade.value.replace(/\s+/g, " ").trim() || "Raw", cert: f.elements.cert.value.replace(/\D/g, ""), value: null, ...(picked ? { url: picked.url } : {}) };
    const n = ++card;
    p = { name: `phone-${session}-${String(n).padStart(4, "0")}-s.jpg`, n, side: "s", typed: true, stage: "sent", cards: [{ name: desc.name, grade: desc.grade, value: null }], at: Date.now(), mode: kind === "sell" ? "sell" : prefs.mode === "stock" ? "stock" : "buy" };
    i = 0;
  } else {
    const c = p.cards[i];
    desc = { name: c.name, grade: c.grade, value: c.value ?? null, url: c.url || "" };
  }
  const body = { kind, typed, pic: p.name, i, cards: [desc], names: [], by: prefs.who };
  // 3.30: a card that has its own row goes by its inventory number (that row and no other); its cert rides along
  if (!typed) { const c0 = p.cards[i], sku = liveSku(p, c0, i); if (sku) body.sku = sku; if (c0.cert) desc.cert = c0.cert; }
  if (kind === "sell") Object.assign(body, { price, soldOn: prefs.soldOn, payment: prefs.payment, buyer: f.elements.buyer.value.replace(/\s+/g, " ").trim() });
  else body.paid = price;
  $("#sellGo").disabled = true;
  try {
    const r = await api(API.add, json(body));
    const j = await r.json().catch(() => ({}));
    if (r.status === 401) linkGone = true;
    // a store from before Sell answers an ask with no pictures "Which pictures?"
    if (CLOUD && r.status === 400 && /which pictures/i.test(j.error || "")) throw new Error("the MJC store needs its update for Sell and Type a card (run the store deploy on the computer)");
    if (!r.ok) throw new Error(j.error || `The computer said ${r.status}`);
    const at = Date.now();
    if (typed) pics.push(p);
    p.askAt = at;
    if (kind === "sell") p.selling = { ...(p.selling || {}), [i]: { price, at } };
    else p.addAsked = at;
    $("#sellSheet").close();
    const nobody = computerAge == null || computerAge > 60;
    say(kind === "sell"
      ? `Sold for ${usd(price)}${nobody ? " — it's recorded as soon as Card Research Bot opens on a computer" : " — recording it"}.`
      : `${desc.name}: ${nobody ? "it goes in as soon as Card Research Bot opens on a computer" : "adding it"}.`, "good");
  } catch (err) {
    if (typed) card--;
    const offline = /load failed|failed to fetch/i.test(err.message) || navigator.onLine === false;
    say(`Not sent: ${offline ? "no signal — press it again when you have one (what you typed is still here)" : err.message}`, "bad");
  } finally {
    $("#sellGo").disabled = false;
    save();
    draw();
    poll();
  }
}
// ---- Type a card: pick it from the price guide (3.26, Joseph: "if I type in Topps 2025 cooper flag it should display a
// bunch of options and I should be able to select it"). The options are the guide's own cards with their raw price —
// straight from the computer on the home Wi-Fi / Tailscale, through the store from anywhere (a computer answers on the
// search's own picture-shaped name). Picking one links its price page, so the computer values it in its grade.
let findState = { q: "", results: [], picked: null, busy: false, error: null, fixed: null, seq: 0 };
let findTimer = null;
const cardTitle = (r) => `${String(r.set || "").replace(/\s*\([^)]*\)\s*$/, "")} ${r.name}`.replace(/\s+/g, " ").trim();
function drawFind() {
  const f = findState;
  setHTML($("#tResults"), f.busy ? `<p class="note">Searching the price guide…</p>`
    : f.error ? `<p class="note">${esc(f.error)}</p>`
    : f.results.length ? `${f.fixed ? `<p class="note">Showing cards for “${esc(f.fixed)}”</p>` : ""}${f.results.map((r, k) => `<button type="button" data-pick="${k}" aria-pressed="${f.picked === k}"><span class="nm">${esc(cardTitle(r))}</span><span class="px">${r.raw != null ? `raw ${usd(r.raw)}` : ""}</span><span class="set">${esc(r.set)}${f.picked === k ? " · ✓ picked — its price page is linked" : ""}</span></button>`).join("")}`
    : f.q ? `<p class="note">Nothing in the price guide for “${esc(f.q)}”. Check the spelling, or keep what you typed — it still goes in.</p>` : "");
}
async function runFind(q) {
  q = String(q || "").replace(/\s+/g, " ").trim();
  if (q.length < 3) return say("Type a few words of the card first.", "bad");
  clearTimeout(findTimer);
  if (storeBefore("1.6.0")) {
    Object.assign(findState, { q, busy: false, results: [], picked: null, fixed: null, error: storeBefore("1.5.0") ? "Search, Sell and Type a card from here come with the MJC store's update, which is waiting on the store deploy on the computer." : `Search from here: ${STORE_LATER} You can still type the card and add or sell it.` });
    return drawFind();
  }
  const seq = ++findState.seq;
  Object.assign(findState, { q, busy: true, error: null, results: [], picked: null, fixed: null });
  drawFind();
  try {
    let r;
    if (CLOUD) r = await findThroughStore(q, seq);
    else {
      const res = await api(`/api/scan/find?q=${encodeURIComponent(q)}`);
      r = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(r.error || `The computer said ${res.status}`);
    }
    if (seq !== findState.seq) return;
    Object.assign(findState, { busy: false, results: r.results || [], fixed: r.fixed || null, error: r.error ? `The price guide didn't answer (${r.error}). Keep what you typed — it still goes in.` : null });
  } catch (err) {
    if (seq !== findState.seq) return;
    Object.assign(findState, { busy: false, error: /load failed|failed to fetch/i.test(err.message) || navigator.onLine === false ? "No signal — press Find again." : err.message });
  }
  drawFind();
}
/** Through the store: the search goes as an ask; the computer's answer comes back in this session's status */
async function findThroughStore(q, seq, mine = false) {
  const st = () => (mine ? mineState : findState); // 3.30: the same search carries Find in my inventory
  const pic = `phone-${session}-${90000 + Math.floor(Math.random() * 9999)}-s.jpg`;
  const res = await api(API.add, json({ kind: "find", pic, q, names: [], by: prefs.who, ...(mine ? { data: { mine: true } } : {}) }));
  const j = await res.json().catch(() => ({}));
  if (res.status === 401) linkGone = true;
  if (res.status === 400 && /which pictures/i.test(j.error || "")) throw new Error("Search needs the MJC store's update (run the store deploy on the computer).");
  if (!res.ok) throw new Error(j.error || `The store said ${res.status}`);
  const end = Date.now() + 30000;
  while (Date.now() < end && seq === st().seq) {
    await new Promise((ok) => setTimeout(ok, 1500));
    const r = await api(API.status(session)).catch(() => null);
    const s = r?.ok ? (await r.json().catch(() => ({}))).pictures?.[pic] : null;
    if (s?.find) return s.find;
  }
  if (seq !== st().seq) return { results: [], mine: [] };
  throw new Error(computerAge == null || computerAge > 60 ? (mine ? "No computer is open to look in inventory — open Card Research Bot on one." : "No computer is open to search. Keep what you typed — it still goes in, and the computer prices it later.") : "The computer didn't answer in time — press Find again.");
}
$("#tName").oninput = () => {
  if (findState.picked != null) { findState.picked = null; drawFind(); }
  clearTimeout(findTimer);
  const q = $("#tName").value.trim();
  if (q.length >= 5) findTimer = setTimeout(() => runFind(q), storeBefore("1.6.0") ? 0 : CLOUD ? 1300 : 700);
};
$("#tName").onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); runFind($("#tName").value); } };
$("#tFind").onclick = () => runFind($("#tName").value);
$("#tResults").onclick = (e) => {
  const b = e.target.closest("[data-pick]");
  if (!b) return;
  const r = findState.results[+b.dataset.pick];
  clearTimeout(findTimer);
  findState.picked = +b.dataset.pick;
  $("#tName").value = cardTitle(r);
  drawFind();
};
$("#sellForm").onsubmit = sendSell;

$("#sellCancel").onclick = () => $("#sellSheet").close();
$("#sellPrice").oninput = () => { const price = parseFloat($("#sellPrice").value) || 0; if (!$("#sellMore").hidden) $("#sellGo").textContent = price > 0 ? `Sell for ${usd(price)}` : "Sell"; drawSellVerdict(); };
$("#sellQuick").onclick = (e) => { const b = e.target.closest("[data-q]"); if (b) { $("#sellPrice").value = b.dataset.q; $("#sellPrice").oninput(); } };
$("#tKind").onclick = (e) => { const b = e.target.closest("[data-kind]"); if (b && selling?.typed) { selling.kind = b.dataset.kind; drawSell(); } };
$("#sellWhere").onclick = (e) => { const b = e.target.closest("[data-v]"); if (b) { setPref("soldOn", b.dataset.v); drawSell(); } };
$("#sellPay").onclick = (e) => { const b = e.target.closest("[data-v]"); if (b) { setPref("payment", b.dataset.v); drawSell(); } };
$("#sellSheet").addEventListener("close", () => { selling = null; });

// ---------------------------------------------------------------- 3.30: the show desk (12/05, Joseph at a card show:
// "make this the most elite high value management system"). Everything here rides what was already there — the same
// asks to the computer, the same inventory rows, the same sale — so the computer stays the one record of the day.

// ---- prices against the sticker and the guide
const offPct = (now) => (now.list > 0 && now.sold != null ? Math.round((now.sold / now.list - 1) * 100) : null);
/** On a sold card's row: how far from its sticker it went */
const offSticker = (now) => { const p = offPct(now); return p == null ? "" : p === 0 ? " · at 🏷" : ` · ${p > 0 ? "+" : "−"}${Math.abs(p)}% vs 🏷`; };
const offWords = (now) => { const p = offPct(now); return p == null ? "" : p === 0 ? `Sold at its sticker (${usd(now.list)}).` : `Sold ${Math.abs(p)}% ${p > 0 ? "over" : "under"} its sticker (${usd(now.list)}).`; };
/** The Sell sheet's one-tap prices: the sticker and 10% / 20% off it (whole dollars from $20 up), the price guide */
function quickChips(now) {
  const r2 = (x) => Math.round(x * 100) / 100, whole = (x) => (x >= 20 ? Math.round(x) : r2(x));
  const chips = [];
  if (now.list > 0) chips.push([now.list, `🏷 Sticker ${usd(now.list)}`], [whole(now.list * 0.9), `−10% ${usd(whole(now.list * 0.9))}`], [whole(now.list * 0.8), `−20% ${usd(whole(now.list * 0.8))}`]);
  if (now.value > 0) {
    chips.push([r2(now.value), `Guide ${usd(r2(now.value))}`]);
    if (!(now.list > 0)) chips.push([r2(now.value * 0.9), `90% ${usd(r2(now.value * 0.9))}`], [r2(now.value * 0.8), `80% ${usd(r2(now.value * 0.8))}`]);
  }
  return chips.map(([x, label]) => `<button type="button" data-q="${x}">${label}</button>`).join("");
}
/**
 * Offer check: a buyer names a price for one card or a stack — what that is against the stickers and the price
 * guide, and what's left after what was paid, before saying yes. Only what is known for every card is compared.
 */
function verdictHTML(rows, total) {
  if (!(total > 0) || !rows.length) return "";
  const cents = (n) => Math.round(n * 100) / 100, sum = (f) => cents(rows.reduce((n, r) => n + (f(r) || 0), 0));
  const stick = rows.every((r) => r.now.list > 0) ? sum((r) => r.now.list) : 0, guide = rows.every((r) => r.now.value > 0) ? sum((r) => r.now.value) : 0;
  const paidAll = rows.every((r) => r.now.paid != null), paid = sum((r) => r.now.paid);
  const pct = (a, b) => Math.round((a / b) * 100);
  const out = [];
  if (stick) out.push(`<span class="${total >= stick ? "ok" : total >= stick * 0.8 ? "" : "low"}"><b>${pct(total, stick)}%</b> of ${rows.length > 1 ? "the stickers" : "the sticker"} (${usd(stick)})${total < stick ? ` · ${usd(cents(stick - total))} off` : ""}</span>`);
  if (guide) out.push(`<span class="${total >= guide * 0.9 ? "ok" : total >= guide * 0.7 ? "" : "low"}"><b>${pct(total, guide)}%</b> of the price guide (${usd(guide)})</span>`);
  if (paidAll && paid > 0) out.push(`<span class="priv ${total >= paid ? "ok" : "low"}">${total >= paid ? "profit" : "loss"} <b>${usd(Math.abs(cents(total - paid)))}</b> on ${usd(paid)} paid</span>`);
  else if (rows.some((r) => r.now.inInv && r.now.paid == null)) out.push(`<span>what you paid isn't in for ${rows.length > 1 ? "all of them" : "it"} yet (✍)</span>`);
  return out.join("");
}
function drawSellVerdict() {
  const el = $("#sellVerdict");
  if (!selling || selling.typed || $("#sellMore").hidden) return void setHTML(el, "");
  const now = selling.found ? { ...selling.found, paid: null, inInv: true } : cardNow(selling.p, selling.p.cards[selling.i], selling.i);
  setHTML(el, verdictHTML([{ now }], Math.round((parseFloat($("#sellPrice").value) || 0) * 100) / 100));
}

// ---- one tap: sold at its sticker (or a price given) — the same Sell, where and how it was paid as last time
async function sellAt(p, i, price) {
  const c = p?.cards?.[i];
  if (!c || sold(p, i) || !(price > 0)) return;
  if (storeBefore("1.5.0")) return say("Selling from here comes with the MJC store's update, waiting on the store deploy on the computer.", "bad");
  const sku = liveSku(p, c, i);
  try {
    const r = await api(API.add, json({ kind: "sell", typed: false, pic: p.name, i, names: [], by: prefs.who, price, soldOn: prefs.soldOn, payment: prefs.payment, buyer: "", ...(sku ? { sku } : {}), cards: [{ name: c.name, grade: c.grade, value: c.value ?? null, url: c.url || "", ...(c.cert ? { cert: c.cert } : {}) }] }));
    const j = await r.json().catch(() => ({}));
    if (r.status === 401) linkGone = true;
    if (!r.ok) throw new Error(j.error || `The computer said ${r.status}`);
    p.askAt = Date.now();
    p.selling = { ...(p.selling || {}), [i]: { price, at: Date.now() } };
    say(`Sold for ${usd(price)} (${prefs.soldOn}, ${prefs.payment}) — recording it. A slip? Tap the card → ↩ Undo sale.`, "good");
  } catch (err) {
    const offline = /load failed|failed to fetch/i.test(err.message) || navigator.onLine === false;
    say(`Not sent: ${offline ? "no signal — tap it again when you have one" : err.message}`, "bad");
  } finally {
    save();
    draw();
    poll();
  }
}

// ---- Find in my inventory (Joseph: "scan them out when people purchase them"): a card by its name, its inventory
// number or its PSA cert — typed, or from a Bluetooth barcode scanner (it types the number and presses Enter). The
// cards this iPad already lists show at once; the computer answers with the whole inventory. Sell takes that exact
// row out of stock, by its number.
let mineState = { q: "", rows: [], busy: false, error: null, seq: 0 };
const mineLocal = (q) => (lastModel || model()).rows.filter((r) => r.now.inInv && r.st !== "removed" && matches(r, q.toLowerCase())).slice(0, 8)
  .map((r) => ({ sku: r.now.sku, name: r.now.name, grade: r.now.grade || "Raw", value: r.now.value, list: r.now.list, status: r.now.status === "sold" ? "sold" : "in_stock", sold: r.now.sold, cert: certAt(r.p, r.c, r.i), loc: r.now.loc || "" }));
const localRow = (sku) => (lastModel || model()).rows.find((r) => r.now.inInv && r.now.sku === sku);
/** The name the day's book gives a card's entry (CRB-0018 → …-80018-s.jpg), so the computer's answer lands on it */
const bookPic = (sku) => `phone-${session}-${/^\D*\d+$/.test(sku) ? 80000 + (parseInt(String(sku).replace(/\D/g, ""), 10) % 10000) : 50000 + Math.floor(Math.random() * 9999)}-s.jpg`;
function drawMine() {
  const s = mineState;
  setHTML($("#fResults"), `${s.rows.map((x, k) => {
    const gone = x.status === "sold", r = localRow(x.sku), busyX = foundBusy(x.sku) || Boolean(r && r.st === "selling");
    const px = x.list != null ? `🏷 ${usd(x.list)}` : x.value != null ? usd(x.value) : "";
    const acts = gone ? "" : busyX ? `<span class="set">Sale sent — recording it…</span>`
      : `<span class="acts"><button type="button" class="copy sell" data-msell="${k}">Sell</button>${x.list > 0 ? `<button type="button" class="copy sell" data-mstick="${k}">Sold at ${usd(x.list)}</button>` : ""}<button type="button" class="copy" data-mcust="${k}">👁 Customer</button></span>`;
    return `<div class="mine${gone ? " gone" : ""}"><span class="nm">${esc(x.name)}</span><span class="px">${px}</span><span class="set">${esc([x.grade, x.sku, x.loc, gone ? `sold ${usd(x.sold)}${x.on ? ` · ${x.on}` : ""}` : "in stock"].filter(Boolean).join(" · "))}</span>${acts}</div>`;
  }).join("")}${s.busy ? `<p class="note">Looking in inventory on the computer…</p>` : s.error ? `<p class="note">${esc(s.error)}</p>` : !s.rows.length && s.q ? `<p class="note">Nothing in inventory for “${esc(s.q)}”.</p>` : ""}`);
}
async function runMine(given, auto = false) {
  const q = String(given || "").replace(/\s+/g, " ").trim();
  if (!q) return;
  const seq = ++mineState.seq;
  Object.assign(mineState, { q, busy: !storeBefore("1.7.0"), error: null, rows: mineLocal(q) });
  drawMine();
  if (!mineState.busy) return;
  try {
    let found;
    if (CLOUD) found = (await findThroughStore(q.length < 3 ? `sku ${q}` : q, seq, true)).mine;
    else {
      const res = await api(`/api/scan/find?mine=1&q=${encodeURIComponent(q)}`);
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || `The computer said ${res.status}`);
      found = j.mine;
    }
    if (seq !== mineState.seq) return;
    // the computer's rows are the truth; a card only this iPad knows stays under them
    const have = new Set((found || []).map((x) => x.sku));
    Object.assign(mineState, { busy: false, rows: [...(found || []), ...mineState.rows.filter((x) => !have.has(x.sku))].slice(0, 10) });
  } catch (err) {
    if (seq !== mineState.seq) return;
    const offline = /load failed|failed to fetch/i.test(err.message) || navigator.onLine === false;
    Object.assign(mineState, { busy: false, error: mineState.rows.length ? `${offline ? "No signal" : err.message} — these are the cards this iPad already lists.` : offline ? "No signal — try again when you have one." : err.message });
  }
  drawMine();
  // a barcode scan (a number or a cert that is one card in stock): straight to its Sell
  const live = mineState.rows.filter((x) => x.status !== "sold");
  if (auto && /^[a-z]{0,5}[- ]?\d+$/i.test(q) && mineState.rows.length === 1 && live.length === 1 && !foundBusy(live[0].sku)) openSellFound(live[0]);
}
function openMine() {
  mineState = { q: "", rows: [], busy: false, error: null, seq: mineState.seq + 1 };
  $("#fQ").value = "";
  drawMine();
  if (!$("#findSheet").open) $("#findSheet").showModal();
  setTimeout(() => $("#fQ").focus(), 60);
}
function openSellFound(x) {
  if (x.status === "sold") return say(`${x.sku} is already sold.`, "bad");
  const r = localRow(x.sku);
  $("#findSheet").close();
  if (r && canSell(r.p, r.c, r.st)) return openSell(r.p, r.i);
  if (storeBefore("1.5.0")) return say("Selling from here comes with the MJC store's update, waiting on the store deploy on the computer.", "bad");
  selling = { found: x };
  $("#sellForm").reset();
  drawSell();
  $("#sellSheet").showModal();
  setTimeout(() => $("#sellPrice").focus(), 60);
}
/** A sale of a card this iPad has no picture of: by its number; it shows up here through the day's book */
async function sellFound(x, price, buyer = "") {
  if (!(price > 0)) return;
  const r = localRow(x.sku);
  if (r && canSell(r.p, r.c, r.st)) return sellAt(r.p, r.i, price);
  const pic = bookPic(x.sku);
  $("#sellGo").disabled = true;
  try {
    const res = await api(API.add, json({ kind: "sell", typed: false, pic, i: 0, names: [], by: prefs.who, price, soldOn: prefs.soldOn, payment: prefs.payment, buyer, sku: x.sku, cards: [{ name: x.name, grade: x.grade || "Raw", value: x.value ?? null, ...(x.cert ? { cert: x.cert } : {}) }] }));
    const j = await res.json().catch(() => ({}));
    if (res.status === 401) linkGone = true;
    if (!res.ok) throw new Error(j.error || `The computer said ${res.status}`);
    foundAsks[pic] = { sku: x.sku, price, at: Date.now() };
    if ($("#sellSheet").open) $("#sellSheet").close();
    say(`${x.sku} sold for ${usd(price)} (${prefs.soldOn}, ${prefs.payment}) — recording it.`, "good");
  } catch (err) {
    const offline = /load failed|failed to fetch/i.test(err.message) || navigator.onLine === false;
    say(`Not sent: ${offline ? "no signal — press it again when you have one" : err.message}`, "bad");
  } finally {
    $("#sellGo").disabled = false;
    drawMine();
    poll();
  }
}
$("#findForm").onsubmit = (e) => { e.preventDefault(); runMine($("#fQ").value, true); };
$("#fClose").onclick = () => $("#findSheet").close();
$("#fResults").onclick = (e) => {
  const pickOf = (attr) => { const b = e.target.closest(`[data-${attr}]`); return b ? mineState.rows[+b.dataset[attr]] : null; };
  const s = pickOf("msell"), k = pickOf("mstick"), cu = pickOf("mcust");
  if (s) return openSellFound(s);
  if (k) return twoTaps(`mstick|${k.sku}`, `Tap again: ${k.sku} sold at its sticker, ${usd(k.list)}.`, () => sellFound(k, k.list));
  if (cu) return openCustomer([{ name: cu.name, grade: cu.grade, price: cu.list ?? cu.value ?? null }]);
};
$("#upFind").onclick = () => { $("#uploadSheet").close(); openMine(); };
$("#findBtn").onclick = openMine;

// ---- Customer screen: the card and its price, big, with none of the shop's numbers — turn the iPad around
const custItem = (now) => ({ name: now.name, grade: now.grade, price: now.list ?? now.value ?? null });
function openCustomer(items) {
  if (!items.length) return;
  const g = (x) => (x.grade && !/^raw$/i.test(x.grade) ? x.grade : "");
  const priced = items.filter((x) => x.price != null), total = Math.round(priced.reduce((n, x) => n + x.price, 0) * 100) / 100;
  setHTML($("#custBody"), items.length === 1
    ? `<p class="cName">${esc(items[0].name)}</p>${g(items[0]) ? `<p class="cGrade">${esc(g(items[0]))}</p>` : ""}<p class="cPrice">${items[0].price != null ? usd(items[0].price) : "Ask"}</p>`
    : `<div class="cList">${items.map((x) => `<div><span>${esc(x.name)}${g(x) ? ` <small>${esc(g(x))}</small>` : ""}</span><b>${x.price != null ? usd(x.price) : "ask"}</b></div>`).join("")}</div><p class="cGrade">${plural(items.length, "card")}${priced.length < items.length ? ` · ${priced.length} priced` : ""}</p><p class="cPrice">${usd(total)}</p>`);
  $("#custSheet").showModal();
}
$("#custSheet").onclick = () => $("#custSheet").close();

// ---- 👁 Hide money: the day's totals and what was paid blur, for when a customer can see the screen
function setHide(on) {
  setPref("hide", Boolean(on));
  document.body.classList.toggle("hideMoney", Boolean(on));
  draw();
  say(on ? "Money is hidden: the day's totals and what you paid are blurred. Stickers stay." : "Money is showing again.");
}
$("#hideSet").onchange = (e) => setHide(e.target.checked);
$("#feeSet").onchange = (e) => {
  const amt = Math.round((parseFloat(e.target.value) || 0) * 100) / 100;
  setPref("fee", amt > 0 ? { amt, day: dayKey() } : null);
  say(amt > 0 ? `Table fee ${usd(amt)}: Net today counts it.` : "No table fee today.", "good");
  draw();
};

// ---- Day report: the show on one sheet — by how it was paid, against the stickers, the biggest sale — to share as
// text or as a spreadsheet file
function reportOf(m) {
  const cents = (n) => Math.round(n * 100) / 100, sum = (a, f) => cents(a.reduce((n, r) => n + (f(r) || 0), 0));
  const sales = m.rows.filter((r) => r.kind === "sold"), buys = m.rows.filter((r) => r.kind === "bought");
  const byPay = {};
  for (const r of sales) {
    const k = r.now.pay || (r.st === "selling" ? "Being recorded" : "Not set");
    byPay[k] = { n: (byPay[k]?.n || 0) + 1, amt: cents((byPay[k]?.amt || 0) + (r.now.sold || 0)) };
  }
  const st = sales.filter((r) => r.now.list > 0 && r.now.sold != null), gd = sales.filter((r) => r.now.value > 0 && r.now.sold != null);
  const top = [...sales].sort((a, b) => (b.now.sold || 0) - (a.now.sold || 0))[0] || null;
  return { sales, buys, byPay, top, fee: m.fee, net: cents(m.soldTotal - m.boughtTotal - m.fee),
    stN: st.length, stSold: sum(st, (r) => r.now.sold), stList: sum(st, (r) => r.now.list),
    gdN: gd.length, gdSold: sum(gd, (r) => r.now.sold), gdGuide: sum(gd, (r) => r.now.value) };
}
const signedUsd = (v) => `${v < 0 ? "−" : ""}${usd(Math.abs(v))}`;
function reportLines(m) {
  const d = reportOf(m), pct = (a, b) => (b > 0 ? `${Math.round((a / b) * 100)}%` : "—");
  const lines = [
    ["Sold", `${usd(m.soldTotal)} · ${plural(m.counts.sold, "card")}`],
    ...Object.entries(d.byPay).sort((a, b) => b[1].amt - a[1].amt).map(([k, v]) => [`  ${k}`, `${usd(v.amt)} · ${v.n}`]),
    ["Bought", `${usd(m.boughtTotal)} · ${plural(m.boughtN, "card")}`],
    ...(d.fee ? [["Table fee", usd(d.fee)]] : []),
    [d.fee ? "Net after the table" : "Net (sold − bought)", signedUsd(d.net)],
    ...(d.top ? [["Biggest sale", `${usd(d.top.now.sold)} — ${d.top.now.name}`]] : []),
    ...(d.stN ? [["Against the stickers", `${pct(d.stSold, d.stList)} — ${usd(d.stSold)} on ${usd(d.stList)} of stickers (${plural(d.stN, "card")})`]] : []),
    ...(d.gdN ? [["Against the price guide", `${pct(d.gdSold, d.gdGuide)} — ${usd(d.gdSold)} on ${usd(d.gdGuide)} (${plural(d.gdN, "card")})`]] : []),
    ...(m.profit != null ? [["Profit where the cost is in", `${signedUsd(m.profit)} on ${plural(m.profitN, "card")}`]] : []),
    ...(m.needPaid ? [["Cost still to fill in (✍)", plural(m.needPaid, "sold card")]] : []),
    ["In stock here", `${m.stockN ? usd(m.stockValue) : "—"} · ${plural(m.stockN, "card")}`],
  ];
  return { d, lines };
}
const reportDay = () => new Date().toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
function reportText(m) {
  const { d, lines } = reportLines(m);
  return [`Card show — ${reportDay()}`, "", ...lines.map(([k, v]) => `${k}: ${v}`), "", "Sold:", ...d.sales.map((r) => `• ${r.now.name}${r.now.grade && !/^raw$/i.test(r.now.grade) ? ` (${r.now.grade})` : ""}: ${usd(r.now.sold)}${r.now.list > 0 ? ` [sticker ${usd(r.now.list)}]` : ""}${r.now.sku ? ` ${r.now.sku}` : ""}`),
    ...(d.buys.length ? ["", "Bought:", ...d.buys.map((r) => `• ${r.now.name}${r.now.grade && !/^raw$/i.test(r.now.grade) ? ` (${r.now.grade})` : ""}: ${r.now.paid != null ? usd(r.now.paid) : "?"}${r.now.sku ? ` ${r.now.sku}` : ""}`)] : [])].join("\n");
}
function reportCSV(m) {
  const cell = (v) => { const s = v == null ? "" : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const head = ["Card", "Grade", "Number", "Status", "Sticker", "Price guide", "Sold for", "Paid", "Profit", "Paid with", "Box", "PSA cert"];
  const order = { sold: 0, bought: 1, open: 2 };
  const rows = [...m.rows].sort((a, b) => order[a.kind] - order[b.kind]).map((r) => [r.now.name, r.now.grade || "Raw", r.now.sku, r.kind === "sold" ? "Sold" : r.kind === "bought" ? "Bought" : STATUS_LABEL[r.st], r.now.list, r.now.value, r.kind === "sold" ? r.now.sold : "", r.now.paid, r.kind === "sold" && r.now.paid != null && r.now.sold != null ? Math.round((r.now.sold - r.now.paid) * 100) / 100 : "", r.now.pay, r.now.loc, certAt(r.p, r.c, r.i)]);
  return [head, ...rows].map((x) => x.map(cell).join(",")).join("\r\n");
}
function openReport() {
  const m = lastModel || model(), { lines } = reportLines(m);
  $("#reportTitle").textContent = `Day report — ${reportDay()}`;
  setHTML($("#reportBody"), `<dl class="rep">${lines.map(([k, v]) => `<div${/^(Bought|Net|Profit|Table)/.test(k.trim()) ? ' class="priv"' : ""}><dt>${esc(k.trim())}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl><p class="fine">From the inventory rows on the computer, as this iPad has them now. A sale still being recorded counts with what you typed.</p>`);
  $("#reportSheet").showModal();
}
async function shareFile(name, text, type) {
  let file = null;
  try { file = new File([text], name, { type }); } catch { /* an old browser: the copy sheet below */ }
  if (file && navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return; } catch (e) { if (e?.name === "AbortError") return; }
  }
  try {
    const a = document.createElement("a"), url = URL.createObjectURL(file || new Blob([text], { type }));
    Object.assign(a, { href: url, download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    say(`${name} saved.`, "good");
  } catch {
    $("#shareText").value = text;
    $("#shareSheet").showModal();
    $("#shareText").select();
  }
}
$("#repText").onclick = async () => {
  const text = reportText(lastModel || model());
  if (navigator.share) { try { await navigator.share({ title: "Card show report", text }); return; } catch (e) { if (e?.name === "AbortError") return; } }
  $("#shareText").value = text;
  $("#shareSheet").showModal();
  $("#shareText").select();
};
$("#repCsv").onclick = () => shareFile(`card-show-${dayKey()}.csv`, reportCSV(lastModel || model()), "text/csv");
$("#repClose").onclick = () => $("#reportSheet").close();
$("#sum").onclick = (e) => {
  if (e.target.closest("[data-report]")) openReport();
  else if (e.target.closest("[data-hide]")) setHide(!prefs.hide);
};

// ---- Select → Paid by… / What we paid… : one answer for many cards (each goes to its own inventory row, the same
// ✎ Edit save)
let bulk = null; // { mode: "pay" | "cost", pay }
const bulkRows = () => pickedRows().filter((r) => r.now.inInv && r.st !== "removed" && (bulk?.mode !== "pay" || r.st === "sold"));
const costSplit = (rows) => (rows.every((r) => r.now.sold > 0) ? "sold" : rows.every((r) => r.now.list > 0) ? "sticker" : rows.every((r) => r.now.value > 0) ? "value" : "even");
function drawBulk() {
  if (!bulk) return;
  const rows = bulkRows(), pay = bulk.mode === "pay";
  $("#bulkTitle").textContent = pay ? `How ${plural(rows.length, "sale")} ${rows.length === 1 ? "was" : "were"} paid` : `What you paid for ${plural(rows.length, "card")}`;
  $("#bulkPayBox").hidden = !pay;
  $("#bulkCostBox").hidden = pay;
  if (pay) setHTML($("#bulkPay"), optsHTML(SELL_PAY, bulk.pay));
  const total = Math.round((parseFloat($("#bulkTotal").value) || 0) * 100) / 100, by = costSplit(rows), shares = pay ? [] : lotShares(rows, total, by);
  setHTML($("#bulkList"), rows.map((r, k) => `<div><span class="nm">${esc(r.now.name)}</span><span class="px">${pay ? usd(r.now.sold) : total > 0 ? usd(shares[k]) : "—"}</span><small>${gradeChip(r.now.grade)} ${esc(r.now.sku)}${pay ? ` · now: ${esc(r.now.pay || "not set")}` : r.now.paid != null ? ` · now: paid ${usd(r.now.paid)}` : " · ✍ not in yet"}</small></div>`).join(""));
  $("#bulkFine").textContent = pay ? "Each sale's inventory row gets it; the day report adds them up by how they were paid."
    : `One amount for the stack, split to the cent ${by === "sold" ? "by what each sold for" : by === "sticker" ? "by sticker" : by === "value" ? "by price-guide value" : "evenly"}. It replaces what was there.`;
  $("#bulkGo").textContent = pay ? `Set ${plural(rows.length, "sale")} to ${bulk.pay}` : total > 0 ? `Save ${usd(total)} over ${plural(rows.length, "card")}` : "Save";
}
function openBulk(mode) {
  bulk = { mode, pay: prefs.payment };
  if (!bulkRows().length) return say(mode === "pay" ? "Tick sold cards first." : "Tick cards that are in inventory first.", "bad");
  if (storeBefore("1.7.0")) return say("Changing cards from here comes with the MJC store's update (1.7.0), waiting on the store deploy on the computer.", "bad");
  $("#bulkTotal").value = "";
  drawBulk();
  $("#bulkSheet").showModal();
  if (mode === "cost") setTimeout(() => $("#bulkTotal").focus(), 60);
}
$("#bulkForm").onsubmit = async (e) => {
  e.preventDefault();
  if (!bulk) return;
  const rows = bulkRows(), pay = bulk.mode === "pay";
  const total = Math.round((parseFloat($("#bulkTotal").value) || 0) * 100) / 100;
  if (!pay && !(total >= 0 && String($("#bulkTotal").value).trim() !== "")) { say("Type what you paid for all of them (0 if they were free).", "bad"); return $("#bulkTotal").focus(); }
  const shares = pay ? [] : total > 0 ? lotShares(rows, total, costSplit(rows)) : rows.map(() => 0);
  $("#bulkGo").disabled = true;
  let ok = 0;
  for (const [k, r] of rows.entries()) {
    if (!(await sendEdit(r.p, r.i, pay ? { payment: bulk.pay } : { cost: shares[k] }, true))) break;
    ok++;
  }
  $("#bulkGo").disabled = false;
  if (ok === rows.length) {
    say(pay ? `${plural(ok, "sale")} set to ${bulk.pay} — saving on the computer.` : `${usd(total)} over ${plural(ok, "card")} — saving on the computer.`, "good");
    $("#bulkSheet").close();
    picking = null;
    draw();
  } else if (ok) say(`${ok} of ${rows.length} sent — press Save again for the rest.`, "bad");
};
$("#bulkCancel").onclick = () => $("#bulkSheet").close();
$("#bulkTotal").oninput = drawBulk;
$("#bulkPay").onclick = (e) => { const b = e.target.closest("[data-v]"); if (b && bulk) { bulk.pay = b.dataset.v; drawBulk(); } };
$("#bulkSheet").addEventListener("close", () => { bulk = null; });
$("#lotPayBtn").onclick = () => openBulk("pay");
$("#lotCostBtn").onclick = () => openBulk("cost");
$("#lotShowBtn").onclick = () => openCustomer(pickedRows().filter(sellable).map((r) => custItem(r.now)));

// ---- Stock mode's box, and Enter saves what's being typed on a card's sheet
$("#boxName").onchange = (e) => {
  setPref("box", String(e.target.value || "").replace(/\s+/g, " ").trim().slice(0, 60));
  say(prefs.box ? `Stock pictures from here on go in “${prefs.box}”.` : "No box: stock pictures go in with no location.", "good");
};
$("#detailBody").addEventListener("keydown", (e) => {
  if (e.key !== "Enter" || e.target.tagName !== "INPUT") return;
  const p = byName($("#detail").dataset.name);
  if (!p) return;
  e.preventDefault();
  if (e.target.dataset.e && sheetVals.edit) saveEdit(p, sheetVals.edit.i);
  else if (e.target.dataset.costin != null) saveCost(p, +e.target.dataset.costin);
  else if (e.target.id === "sheetPaid" && canAdd(p)) { $("#detail").close(); addPictures([p], { paid: sheetPaid() }); }
});

// ---- the scanner updates itself. Joseph at a show (12/05): "why does my console look different" — the page on his
// iPad was from before that morning's update, and a Home Screen page never reloads by itself. The page asks for the
// small worker file every few minutes (and whenever it comes back to the front); when the version in it is newer
// than this page's, the page reloads itself at a quiet moment — no sheet open, nothing being typed, nothing still
// sending. Once per version, so a store still serving the old page can't loop it; Settings says what's running.
const newerV = (a, b) => { const x = String(a).split(".").map(Number), y = String(b).split(".").map(Number); for (let k = 0; k < 3; k++) if ((x[k] || 0) !== (y[k] || 0)) return (x[k] || 0) > (y[k] || 0); return false; };
let updateTo = null;
async function checkUpdate() {
  try {
    const r = await fetch("phone-sw.js", { cache: "no-store" });
    const v = r.ok ? (await r.text()).match(/const V = "(\d+\.\d+\.\d+)"/)?.[1] : null;
    if (v && newerV(v, PAGE_V)) updateTo = v;
  } catch {
    /* no signal: the next check */
  }
  applyUpdate();
}
function applyUpdate() {
  if (!updateTo || ls.get("phoneReloadedFor", "") === updateTo) return;
  const quiet = !document.querySelector("dialog[open]") && !busy && !jeff.busy && !queueCount() && !picking && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || "") && Date.now() - lastShotAt > 20000;
  if (!quiet) return;
  ls.set("phoneReloadedFor", updateTo);
  swReg?.update().catch(() => {});
  say(`Updating the scanner to ${updateTo}…`, "good");
  setTimeout(() => location.reload(), 900);
}

// ---------------------------------------------------------------- Jeffery (3.31)
// Joseph, 12/05 at a show: "make a MJC mascot add him to the bottom right corner ... tied into gemini so we can ask
// him questions ... our little ai helper within our iPad management system, also animate him so he does little moves
// and feels alive." He is a face for the Ask the computer already has: a question goes to Card Research Bot (through
// the store, answered like a search; or straight on the home Wi-Fi), which answers from its own records or from a
// Google search. Here: the figure in the corner and his moves, the chat sheet, and the line he says when a sale
// lands. He changes nothing himself — a card he names gets a button that opens it through Find in my inventory.
const jeff = { log: [], busy: false, seq: 0, card: null, fresh: false, sayTimer: 0, moveTimer: 0 };
{
  const kept = ls.get("jeffLog", null);
  if (kept && kept.day === dayKey() && Array.isArray(kept.log)) jeff.log = kept.log.slice(-30);
}
const jeffSave = () => ls.set("jeffLog", { day: dayKey(), log: jeff.log.slice(-30) });
const JEFF_MOVES = [["hop", 700], ["wave", 1100], ["juggle", 3700], ["spark", 1000]];
/** One of his little moves: hop, wave, juggle, spark, cheer */
function jeffMove(kind, ms = 1100) {
  const el = $("#jeff");
  el.classList.remove("hop", "wave", "juggle", "spark", "cheer");
  void el.offsetWidth; // the same move twice in a row starts again
  el.classList.add(kind);
  clearTimeout(jeff.moveTimer);
  jeff.moveTimer = setTimeout(() => el.classList.remove(kind), ms);
}
/** A line in the bubble next to him (a tap on it opens the chat); empty = put it away */
function jeffSays(text, ms = 6500) {
  const b = $("#jeffSay");
  clearTimeout(jeff.sayTimer);
  b.hidden = !text || !prefs.jeff;
  b.textContent = text || "";
  if (text) jeff.sayTimer = setTimeout(() => (b.hidden = true), ms);
}
function drawJeffCorner() {
  $("#jeff").hidden = !prefs.jeff;
  document.body.classList.toggle("jeffOn", Boolean(prefs.jeff)); // (the page leaves him room: see .jeffOn in the styles)
  $("#jeff").classList.toggle("think", jeff.busy);
  if (!prefs.jeff) $("#jeffSay").hidden = true;
}
/** A sale just landed: he jumps, and says what the day is at (not the amounts while money is hidden) */
function jeffCheer(soldNow) {
  if (!prefs.jeff || soldNow.length > 3 || document.querySelector("dialog[open]")) return; // (a page just opened lists the whole day: no party)
  jeffMove("cheer", 1300);
  const sum = soldNow.reduce((n, v) => n + (v.price || 0), 0);
  setTimeout(() => jeffSays(prefs.hide ? "Cha-ching! Another one sold." : `Cha-ching! ${usd(sum)} — that's ${usd(model().soldTotal)} sold today.`), 500);
}
/** His answers come as plain text or simple Markdown (a market answer): paragraphs, bold, bullets, links */
function mdLite(text) {
  const inline = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/\[([^\]]{1,80})\]\((https:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  const out = [];
  let list = [];
  const flush = () => { if (list.length) out.push(`<ul>${list.map((l) => `<li>${inline(l)}</li>`).join("")}</ul>`); list = []; };
  for (const raw of String(text || "").split(/\n+/)) {
    const l = raw.trim();
    if (!l || /^\|?[\s:|-]{3,}$/.test(l)) continue; // an empty line, a table's rule
    const b = l.match(/^(?:[-*•]|\d+[.)])\s+(.*)$/);
    if (b) { list.push(b[1]); continue; }
    flush();
    const h = l.match(/^#{1,4}\s+(.*)$/);
    out.push(h ? `<p><b>${inline(h[1])}</b></p>` : `<p>${inline(/^\|.*\|$/.test(l) ? l.replace(/^\||\|$/g, "").split("|").map((x) => x.trim()).filter(Boolean).join(" · ") : l)}</p>`);
  }
  flush();
  return out.join("");
}
const JEFF_IDEAS = ["How's today going?", "How much came in as cash?", "What's my best card in stock?", "Which sales still need what we paid?", "What's hot in the market right now?"];
const JEFF_CARD_IDEAS = ["What should I take for this card?", "What is this card going for lately?", "How's today going?"];
function drawJeff() {
  drawJeffCorner();
  const el = $("#jeffLog");
  const hello = `<div class="jeffMsg him"><p>Hey${prefs.who ? ` ${esc(prefs.who)}` : ""}! I'm Jeffery. Ask me how today is going, about a card, your inventory, your profit — or what something is worth out there.</p></div>`;
  const one = (m) => m.who === "me" ? `<div class="jeffMsg me">${esc(m.text)}</div>`
    : `<div class="jeffMsg him${m.error ? " bad" : ""}">${mdLite(m.text)}${m.counted ? `<span class="how">What I counted: ${esc(m.counted)}</span>` : ""}${m.route === "market" ? `<span class="how">From a Google search just now${m.sources?.length ? ` — ${m.sources.map((s) => `<a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.title || "source")}</a>`).join(" · ")}` : ""}. Check it before you price off it.</span>` : ""}${m.cards?.length ? `<span class="jacts">${m.cards.map((c) => `<button type="button" class="copy" data-jcard="${esc(c.sku)}">${c.status === "sold" ? "Look at" : "Open"} ${esc(c.sku)}</button>`).join("")}</span>` : ""}</div>`;
  if (setHTML(el, hello + jeff.log.map(one).join("") + (jeff.busy ? `<div class="jeffMsg him"><span class="jeffDots" role="status" aria-label="Jeffery is thinking"><i></i><i></i><i></i></span></div>` : ""))) el.scrollTop = el.scrollHeight;
  const last = [...jeff.log].reverse().find((m) => m.who === "jeff");
  // (opened from a card's sheet: that card's questions first, whatever was talked about before)
  const ideas = jeff.busy ? [] : jeff.fresh && jeff.card ? JEFF_CARD_IDEAS : last && !last.error && last.followups?.length ? last.followups : jeff.card ? JEFF_CARD_IDEAS : JEFF_IDEAS;
  setHTML($("#jeffChips"), ideas.map((q) => `<button type="button" class="copy" data-jq="${esc(q)}">${esc(q)}</button>`).join(""));
  $("#jeffGo").disabled = jeff.busy;
  $("#jeffSub").textContent = jeff.card ? `About: ${jeff.card.name}${jeff.card.grade && jeff.card.grade !== "Raw" ? ` (${jeff.card.grade})` : ""}` : "MJC's helper. Ask about today, a card, your inventory or the market.";
}
/** Through the store: the question rides an ask, a computer answers on the question's own picture-shaped name */
async function jeffThroughStore(data, seq) {
  const pic = `phone-${session}-${70000 + Math.floor(Math.random() * 9999)}-s.jpg`;
  const res = await api(API.add, json({ kind: "ask", pic, i: 0, cards: [], names: [], data, by: prefs.who }));
  const j = await res.json().catch(() => ({}));
  if (res.status === 401) linkGone = true;
  if (!res.ok) throw new Error(res.status === 400 && /which pictures/i.test(j.error || "") ? "I need the MJC store's update (1.7.0) to hear you." : j.error || `The store said ${res.status}`);
  const end = Date.now() + 80000; // a market answer is a Google search: it can take half a minute
  while (Date.now() < end && seq === jeff.seq) {
    await new Promise((ok) => setTimeout(ok, 1500));
    const r = await api(API.status(session)).catch(() => null);
    const s = r?.ok ? (await r.json().catch(() => ({}))).pictures?.[pic] : null;
    if (s?.jeff) return s.jeff;
  }
  if (seq !== jeff.seq) return {};
  throw new Error(computerAge == null || computerAge > 60 ? "No computer is open — I think on the computer, so open Card Research Bot on one." : "The computer didn't answer in time — ask me again.");
}
async function askJeff(given) {
  const q = String(given || "").replace(/\s+/g, " ").trim().slice(0, 400);
  if (!q || jeff.busy) return;
  // the last few turns go along so "what about the other one?" makes sense; the store carries 4000 characters
  const hist = [];
  for (let k = 0; k + 1 < jeff.log.length; k++) if (jeff.log[k].who === "me" && jeff.log[k + 1].who === "jeff" && !jeff.log[k + 1].error) hist.push({ q: jeff.log[k].text.slice(0, 300), a: jeff.log[k + 1].text.slice(0, 500) });
  const data = { q, hist: hist.slice(-3), ...(jeff.card ? { card: jeff.card } : {}) };
  while (data.hist.length && JSON.stringify(data).length > 3600) data.hist.shift();
  jeff.log.push({ who: "me", text: q, at: Date.now() });
  jeff.busy = true;
  jeff.fresh = false;
  const seq = ++jeff.seq;
  $("#jeffQ").value = "";
  drawJeff();
  let ans;
  try {
    if (CLOUD) ans = await jeffThroughStore(data, seq);
    else {
      const res = await api("/api/scan/ask", json({ data, by: prefs.who }));
      ans = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(ans.error || `The computer said ${res.status}`);
    }
  } catch (err) {
    ans = { error: /load failed|failed to fetch/i.test(err.message) || navigator.onLine === false ? "No signal — I can't reach the computer right now." : err.message };
  }
  if (seq !== jeff.seq) return; // a new chat was started while he was thinking
  jeff.busy = false;
  jeff.log.push({ who: "jeff", text: ans.error || ans.answer || "I've got nothing on that one — ask me another way?", error: Boolean(ans.error), route: ans.route || "", counted: ans.counted || "", cards: ans.cards || [], followups: ans.followups || [], sources: ans.sources || [], at: Date.now() });
  jeffSave();
  drawJeff();
  jeffMove(ans.error ? "wave" : "hop", 900);
  if (!$("#jeffSheet").open) jeffSays(ans.error ? "Hmm — tap me, that one didn't work." : "Got it — tap me for the answer.");
}
/** The chat. `card` = what the question is about (from a card's sheet), or nothing */
function openJeff(card = null) {
  jeff.card = card;
  jeff.fresh = Boolean(card);
  jeffSays("");
  drawJeff();
  if (!$("#jeffSheet").open) $("#jeffSheet").showModal();
  $("#jeffLog").scrollTop = $("#jeffLog").scrollHeight;
}
$("#jeff").onclick = () => openJeff();
$("#jeffSay").onclick = () => openJeff();
$("#jeffClose").onclick = () => $("#jeffSheet").close();
$("#jeffForm").onsubmit = (e) => { e.preventDefault(); askJeff($("#jeffQ").value); };
$("#jeffChips").onclick = (e) => { const b = e.target.closest("[data-jq]"); if (b) askJeff(b.dataset.jq); };
$("#jeffNew").onclick = () => { jeff.seq++; jeff.busy = false; jeff.log = []; jeff.card = null; jeffSave(); drawJeff(); };
$("#jeffLog").onclick = (e) => {
  const b = e.target.closest("[data-jcard]");
  if (!b) return;
  // his card opens the way a typed number does: Find in my inventory (in stock → its Sell)
  $("#jeffSheet").close();
  openMine();
  $("#fQ").value = b.dataset.jcard;
  runMine(b.dataset.jcard, true);
};
$("#jeffSet").onchange = (e) => {
  setPref("jeff", e.target.checked);
  drawJeffCorner();
  say(e.target.checked ? "Jeffery is back in the corner." : "Jeffery is put away. Settings brings him back.");
};
// he moves by himself now and then (never while a sheet is open, the page is hidden, or motion is turned down)
setInterval(() => {
  if (!prefs.jeff || document.hidden || jeff.busy || document.querySelector("dialog[open]") || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  if (Math.random() < 0.6) jeffMove(...JEFF_MOVES[Math.floor(Math.random() * JEFF_MOVES.length)]);
}, 9000);

// ---------------------------------------------------------------- start

applyTheme();
// Opening the page after hours away starts a new session (the last one's pictures are on the computer already).
{
  const last = Math.max(0, ...pics.map((p) => p.at || 0));
  if (pics.length && Date.now() - last > SESSION_GAP) startSession(`New session — the last pictures were taken ${when(last)}. They're in History; nothing was removed.`);
}
document.body.classList.toggle("hideMoney", Boolean(prefs.hide));
setTab(prefs.tab);
openWelcome(false);
drawJeffCorner();
// once a day he says hello — after the first-time welcome (or any sheet) is out of the way
const jeffHello = (tries = 0) => {
  if (!prefs.jeff || ls.get("jeffHello", "") === dayKey()) return;
  if (document.querySelector("dialog[open]")) { if (tries < 60) setTimeout(() => jeffHello(tries + 1), 2000); return; }
  ls.set("jeffHello", dayKey());
  jeffMove("wave", 1100);
  jeffSays(`Hey${prefs.who ? ` ${prefs.who}` : ""}! I'm Jeffery — tap me and ask about today, a card, or the market.`, 9000);
};
setTimeout(jeffHello, 2600);
pump();
poll();
setInterval(() => { refreshSheet(); drawPill(); applyUpdate(); }, 2500);
setTimeout(checkUpdate, 15000);
setInterval(checkUpdate, 5 * 60000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) checkUpdate(); });
