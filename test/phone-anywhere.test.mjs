// 3.20: the phone scanner from anywhere. With the MJC store connected, the phone sends its pictures to the store (any
// Wi-Fi, cell data); the bot whose window is open takes each waiting picture into its own scan inbox (the same one the
// home-Wi-Fi phone uses), tells the store what it read for the phone, hands the phone's ＋ Add requests to Bulk scan,
// and puts its own phone page on the store. A stand-in store plays the real one's part; no network calls leave the PC.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const TOKEN = "z".repeat(64);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(4000, 9), Buffer.from([0xff, 0xd9])]);

// ---- the stand-in store: the scanner's admin side, as the real one answers it
const S = { by: {}, key: "k".repeat(32), waiting: [], files: new Map(), claims: [], deleted: [], statuses: [], page: null, adds: [], addsDone: [], newKeys: 0 };
const stub = http.createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const raw = Buffer.concat(chunks).toString("utf8");
    const j = raw ? JSON.parse(raw) : {};
    const send = (status, body) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    const url = new URL(req.url, "http://x");
    // a signed download link: no sync key needed (like S3's)
    if (url.pathname.startsWith("/dl/")) return res.writeHead(200, { "content-type": "image/jpeg" }).end(S.files.get(decodeURIComponent(url.pathname.slice(4))));
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { error: "Not authorized." });
    if (req.method === "GET" && url.pathname === "/admin/scan") {
      return send(200, { key: S.key, waiting: S.waiting.map((name) => ({ name, at: new Date(Date.now() - 5000).toISOString(), by: S.by[name] || "" })), adds: S.adds, activeAt: new Date().toISOString(), pageVersion: S.page?.version || null, reading: url.searchParams.get("reading") });
    }
    let m;
    if (req.method === "POST" && (m = url.pathname.match(/^\/admin\/scan\/claim\/(.+)$/))) {
      const name = decodeURIComponent(m[1]);
      if (!S.waiting.includes(name)) return send(409, { error: "Another computer took it." });
      S.waiting = S.waiting.filter((n) => n !== name);
      S.claims.push({ name, device: j.device });
      return send(200, { ok: true, url: `http://127.0.0.1:${stub.address().port}/dl/${encodeURIComponent(name)}` });
    }
    if (req.method === "DELETE" && (m = url.pathname.match(/^\/admin\/scan\/pic\/(.+)$/))) return S.deleted.push(decodeURIComponent(m[1])), send(200, { ok: true });
    if (req.method === "PUT" && url.pathname === "/admin/scan/status") return S.statuses.push(j.sessions), send(200, { ok: true });
    if (req.method === "PUT" && url.pathname === "/admin/scan/page") return (S.page = j), send(200, { ok: true, version: j.version });
    if (req.method === "DELETE" && (m = url.pathname.match(/^\/admin\/scan\/add\/(.+)$/))) {
      S.addsDone.push(decodeURIComponent(m[1]));
      S.adds = S.adds.filter((a) => a.id !== decodeURIComponent(m[1]));
      return send(200, { ok: true });
    }
    if (req.method === "POST" && url.pathname === "/admin/scan/key") return (S.key = String(++S.newKeys).padStart(32, "n")), send(200, { key: S.key });
    if (url.pathname === "/admin/team") return send(200, { collections: {} });
    send(200, { ok: true });
  });
});
await new Promise((r) => stub.listen(0, "127.0.0.1", r));
const STORE = `http://127.0.0.1:${stub.address().port}`;

const kids = [];
after(() => (kids.forEach((k) => k.kill()), stub.close()));
async function startBot(seed) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "tcrb-anywhere-"));
  seed?.(home);
  const port = 45000 + Math.floor(Math.random() * 2000);
  const child = spawn(process.execPath, ["server.js"], { cwd: root, env: { ...process.env, CARD_BOT_HOME: home, PORT: String(port), NO_BROWSER: "1", GEMINI_API_KEY: "", PSA_API_TOKEN: "", SHARE_ON_NETWORK: "0", MJC_API_URL: STORE, MJC_SYNC_TOKEN: TOKEN }, stdio: ["ignore", "pipe", "pipe"] });
  kids.push(child);
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  const base = await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("server didn't start: " + out)), 15000);
    const check = () => {
      const mm = out.match(/running → (http:\/\/[^\s]+)/);
      if (mm) (clearTimeout(t), resolve(mm[1].replace(/\/$/, "")));
      else setTimeout(check, 100);
    };
    check();
  });
  const call = async (method, url, body) => {
    const r = await fetch(base + url, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    let b = null;
    try { b = JSON.parse(text); } catch {}
    return { status: r.status, body: b, text };
  };
  const stop = () => new Promise((r) => (child.once("exit", r), child.kill()));
  return { call, base, home, stop, out: () => out };
}
/** wait until fn() is truthy, while the bot's window "is open" (Bulk scan looks at the inbox every 3 s, as the page does) */
async function until(bot, fn, ms = 25000) {
  const end = Date.now() + ms;
  for (;;) {
    const list = (await bot.call("GET", "/api/scan/inbox")).body;
    const v = await fn(list);
    if (v) return v;
    if (Date.now() > end) throw new Error("timed out\n" + bot.out().slice(-1500));
    await new Promise((r) => setTimeout(r, 500));
  }
}

test("a picture sent from anywhere lands in this computer's scan inbox; what was read goes back for the phone; the phone's ＋ Add reaches Bulk scan", { timeout: 90000 }, async () => {
  const bot = await startBot();

  // the bot puts its own phone page on the store (all of it, at its version)
  const version = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
  await until(bot, () => S.page);
  assert.equal(S.page.version, version);
  for (const f of ["phone.html", "phone.js", "phone-sw.js", "apple-touch-icon.png", "icon.svg"]) assert.ok(S.page.files[f], f);
  assert.match(Buffer.from(S.page.files["phone.html"], "base64").toString(), /<title>Card Scanner<\/title>/);

  // the 📱 Phone window: the store's link (works anywhere), not the home Wi-Fi one
  const link = (await bot.call("GET", "/api/scan/phone-link")).body;
  assert.equal(link.cloud, true);
  assert.equal(link.url, `${STORE}/scan/?s=${S.key}`);
  assert.match(link.svg, /<svg/);

  // a picture waiting in the store → taken (by this computer, named), downloaded into the inbox, off the store
  S.files.set("phone-c1-0001-s.jpg", JPEG);
  S.by["phone-c1-0001-s.jpg"] = "Dad"; // 3.22: whose phone rides with the picture (11/15: Dad's scan was taken for Joseph's)
  S.waiting.push("phone-c1-0001-s.jpg");
  const inbox = await until(bot, (list) => list.find((x) => x.name === "phone-c1-0001-s.jpg"));
  assert.ok(inbox);
  assert.equal(inbox.by, "Dad", "Bulk scan knows whose phone it came from");
  assert.deepEqual(S.claims.map((c) => c.name), ["phone-c1-0001-s.jpg"]);
  assert.equal(S.claims[0].device, "This computer");
  assert.ok(fs.readFileSync(path.join(bot.home, "data", "scan-inbox", "phone-c1-0001-s.jpg")).equals(JPEG));
  await until(bot, () => S.deleted.includes("phone-c1-0001-s.jpg"));

  // what this computer does with it goes to the store for the phone (Bulk scan takes it: "reading")
  assert.equal((await bot.call("POST", "/api/scan/inbox/phone-c1-0001-s.jpg/claim")).status, 200);
  const seen = await until(bot, () => { const v = S.statuses.map((s) => s.c1?.["phone-c1-0001-s.jpg"]?.stage).filter(Boolean); return v.includes("reading") ? v : null; });
  assert.ok(seen.includes("reading"), JSON.stringify(seen));

  // a picture the store says is waiting, but this computer already has (a re-send): never a second copy
  S.files.set("phone-c1-0001-s.jpg", Buffer.concat([JPEG, Buffer.from("again")]));
  S.waiting.push("phone-c1-0001-s.jpg");
  await until(bot, () => S.deleted.filter((n) => n === "phone-c1-0001-s.jpg").length === 2);
  assert.ok(!fs.existsSync(path.join(bot.home, "data", "scan-inbox", "phone-c1-0001-s.jpg")), "still only the one in done/");

  // ＋ Add on the phone: Bulk scan sees it, adds what it trusts, says how many it left; the store's request is done
  S.adds.push({ id: "A1", names: ["phone-c1-0001-s.jpg"], paid: 25, by: "Dad", at: new Date().toISOString() });
  const asks = await until(bot, async () => {
    const a = (await bot.call("GET", "/api/scan/phone-adds")).body;
    return a.length ? a : null;
  });
  assert.deepEqual(asks.map((a) => [a.id, a.names, a.paid, a.by, a.cloud]), [["A1", ["phone-c1-0001-s.jpg"], 25, "Dad", true]]);
  // Bulk scan sends the add's own person (x-user), so the activity says who added it
  const done = await fetch(bot.base + "/api/scan/phone-adds/A1/done", { method: "POST", headers: { "content-type": "application/json", "x-user": "Dad" }, body: JSON.stringify({ left: { "phone-c1-0001-s.jpg": 1 }, missing: [], added: 2 }) });
  assert.equal(done.status, 200);
  assert.ok((await bot.call("GET", "/api/activity")).body.some((x) => x.who === "Dad" && /added 2 cards from the phone/.test(x.text)), "Dad's add is logged as Dad's");
  assert.deepEqual(S.addsDone, ["A1"]);
  const after = await until(bot, () => S.statuses.map((s) => s.c1?.["phone-c1-0001-s.jpg"]).filter((x) => x?.addLeft === 1).pop());
  assert.ok(after.addDoneAt > 0, "the phone stops showing 'adding…'");
  assert.deepEqual((await bot.call("GET", "/api/scan/phone-adds")).body, []);

  // a lost phone: a new link — the old key is gone from the 📱 Phone window
  const fresh = (await bot.call("POST", "/api/scan/phone-link/new")).body;
  assert.equal(fresh.url, `${STORE}/scan/?s=${S.key}`);
  assert.notEqual(S.key, "k".repeat(32));
  await bot.stop();
});

test("a computer whose window isn't open leaves the store's pictures for one that can read them", { timeout: 40000 }, async () => {
  const bot = await startBot();
  S.files.set("phone-c2-0001-s.jpg", JPEG);
  S.waiting.push("phone-c2-0001-s.jpg");
  // nobody polls the inbox here (the window is closed): 8 seconds, nothing taken
  await new Promise((r) => setTimeout(r, 8000));
  assert.ok(S.waiting.includes("phone-c2-0001-s.jpg"));
  assert.ok(!S.claims.some((c) => c.name === "phone-c2-0001-s.jpg"));
  // the window opens: taken
  await until(bot, (list) => list.find((x) => x.name === "phone-c2-0001-s.jpg"));
  await bot.stop();
});

test("the phone on the home Wi-Fi can ask for ＋ Add too (no store needed for that)", { timeout: 30000 }, async () => {
  const bot = await startBot();
  assert.equal((await bot.call("POST", "/api/scan/phone-add", { names: ["phone-c3-0002-s.jpg", "../../etc"], paid: "abc", by: " Joseph\t" })).status, 200);
  const a = (await bot.call("GET", "/api/scan/phone-adds")).body.find((x) => x.names.includes("phone-c3-0002-s.jpg"));
  assert.deepEqual([a.names, a.paid, a.by, a.cloud], [["phone-c3-0002-s.jpg"], 0, "Joseph", false]);
  // and a picture sent straight to this computer (home Wi-Fi or Tailscale) carries its person too
  const pic = await fetch(bot.base + "/api/scan/inbox?name=phone-c3-0003-s&by=Joseph", { method: "POST", headers: { "content-type": "image/jpeg" }, body: JPEG });
  assert.equal(pic.status, 200);
  assert.equal((await bot.call("GET", "/api/scan/inbox")).body.find((x) => x.name === "phone-c3-0003-s.jpg")?.by, "Joseph");
  assert.equal((await bot.call("POST", "/api/scan/phone-add", { names: [] })).status, 400);
  await bot.stop();
});

// 3.25, Joseph at a show: "if a client is trying to buy a card we should be able to scan the card, type the sales price
// and then later go back to the TCRB platform and finalize by saying how much we spent on the card initially".
test("3.25 Sell and Type a card from the phone: one computer each; sold where it was sold; ✍ cost to fill in later", { timeout: 60000 }, async () => {
  const bot = await startBot();
  // through the store: a sale of a card this computer never read waits for the one that read it (15 minutes) …
  S.adds.push({ id: "S1", names: [], kind: "sell", pic: "phone-show-0003-s.jpg", i: 0, cards: [{ name: "2023 Donruss Optic Victor Wembanyama #6", grade: "PSA 10", value: 140 }], price: 125, soldOn: "Card show", payment: "Venmo", buyer: "Mike", by: "Joseph", at: new Date().toISOString() });
  // … a typed card goes to the computer running the daily jobs; a garbled one never gets in
  S.adds.push({ id: "T1", names: [], typed: true, kind: "add", pic: "phone-show-0004-s.jpg", cards: [{ name: "1986 Fleer Michael Jordan #57", grade: "PSA 8" }], by: "Dad", at: new Date().toISOString() });
  S.adds.push({ id: "X1", names: [], kind: "sell", pic: "phone-show-0005-s.jpg", cards: [{ name: "no price" }], at: new Date().toISOString() });
  const asks = await until(bot, async () => {
    const a = (await bot.call("GET", "/api/scan/phone-adds")).body;
    return a.length >= 2 ? a : null;
  });
  const s1 = asks.find((a) => a.id === "S1"), t1 = asks.find((a) => a.id === "T1");
  assert.deepEqual([s1.kind, s1.pic, s1.price, s1.soldOn, s1.payment, s1.buyer, s1.by, s1.mine], ["sell", "phone-show-0003-s.jpg", 125, "Card show", "Venmo", "Mike", "Joseph", false]);
  assert.deepEqual([t1.typed, t1.kind, t1.cards[0].name, t1.by], [true, "add", "1986 Fleer Michael Jordan #57", "Dad"]);
  assert.equal(typeof t1.mine, "boolean");
  assert.ok(!asks.some((a) => a.id === "X1"), "a sale with no price never gets in");

  // on the home Wi-Fi: straight to this computer (always its own), cleaned
  const d = await bot.call("POST", "/api/scan/phone-add", { kind: "sell", typed: true, pic: "phone-show-0006-s.jpg", cards: [{ name: " 2024 Prizm Caitlin Clark #22 ", grade: "" }], price: "80.555", soldOn: "Mars", payment: "Store credit", by: "Dad" });
  assert.equal(d.status, 200);
  const l1 = (await bot.call("GET", "/api/scan/phone-adds")).body.find((a) => a.id === d.body.id);
  assert.deepEqual([l1.mine, l1.cloud, l1.cards[0].name, l1.cards[0].grade, l1.price, l1.soldOn, l1.payment], [true, false, "2024 Prizm Caitlin Clark #22", "Raw", 80.56, "Card show", "Cash"]);
  assert.equal((await bot.call("POST", "/api/scan/phone-add", { kind: "sell", pic: "phone-show-0007-s.jpg" })).status, 400, "no price");

  // what Bulk scan does for the typed sale (not in stock): in and out in one go, ✍ cost to fill in
  const cust = (await bot.call("POST", "/api/customers", { name: "Mike Smith" })).body;
  const add = await bot.call("POST", "/api/inventory/many", { items: [{ name: "2024 Prizm Caitlin Clark #22", grade: "Raw", category: "other", qty: 1, cost: 0, costPending: true, status: "in_stock" }] });
  const id = add.body.rows[0].id;
  const sale = await bot.call("POST", "/api/show/sale", { items: [{ id, qty: 1, price: 80.56 }], payment: "Cash", soldOn: "Local / cash", buyer: "mike smith", note: "Sold on Dad's phone" });
  assert.equal(sale.status, 200);
  assert.equal(sale.body.sale.soldOn, "Local / cash");
  assert.equal(sale.body.sale.customer, "Mike Smith", "the buyer's name matched a customer");
  const row = (await bot.call("GET", "/api/inventory")).body.find((r) => r.id === id);
  assert.deepEqual([row.status, row.soldPrice, row.soldOn, row.payment, row.costPending, row.cost], ["sold", 80.56, "Local / cash", "Cash", true, 0]);
  assert.equal((await bot.call("GET", "/api/attention")).body.costPending, 1);
  assert.equal((await bot.call("GET", "/api/books")).body.costPending, 1);
  // a buyer who isn't a customer goes in the note
  const add2 = await bot.call("POST", "/api/inventory/many", { items: [{ name: "Some card", grade: "PSA 9", qty: 1, cost: 10, status: "in_stock" }] });
  await bot.call("POST", "/api/show/sale", { items: [{ id: add2.body.rows[0].id, qty: 1, price: 30 }], payment: "Zelle", buyer: "Walk-up guy" });
  const row2 = (await bot.call("GET", "/api/inventory")).body.find((r) => r.id === add2.body.rows[0].id);
  assert.match(row2.notes || row2.note || JSON.stringify(row2), /Sold to Walk-up guy/);
  assert.equal(row2.soldOn, "Card show", "no where: a show, as before");
  assert.ok(!row2.costPending);

  // the phone hears it: sold, with the number
  assert.equal((await bot.call("POST", `/api/scan/phone-adds/${d.body.id}/done`, { sku: "CRB-0001" })).status, 200);
  const st = (await bot.call("GET", "/api/scan/phone-status?session=show")).body;
  const pic = st.pictures?.["phone-show-0006-s.jpg"] || st["phone-show-0006-s.jpg"];
  assert.deepEqual([pic.stage, pic.typed, pic.sold[0].price, pic.sold[0].sku, pic.cards[0].name], ["read", true, 80.56, "CRB-0001", "2024 Prizm Caitlin Clark #22"]);
  assert.ok(!(await bot.call("GET", "/api/activity")).body.some((x) => /cards from the phone/.test(x.text) && /Caitlin/.test(x.text)), "a sale isn't logged as an add");
  // the typed add through the store: done → off the store, and the phone sees it in inventory
  assert.equal((await bot.call("POST", "/api/scan/phone-adds/T1/done", { sku: "CRB-0002" })).status, 200);
  assert.ok(S.addsDone.includes("T1"));
  const t = await until(bot, () => S.statuses.map((s) => s.show?.["phone-show-0004-s.jpg"]).filter(Boolean).pop());
  assert.deepEqual([t.stage, t.skus], ["added", ["CRB-0002"]]);
  // a sale that went wrong on the computer says so on the phone
  S.adds = S.adds.filter((a) => a.id !== "T1");
  await bot.call("POST", "/api/scan/phone-adds/S1/done", { error: "Those cards were already sold." });
  const e = (await bot.call("GET", "/api/scan/phone-status?session=show")).body;
  assert.equal((e.pictures || e)["phone-show-0003-s.jpg"].askError, "Those cards were already sold.");

  // later, at the computer: what was paid → profit is real
  assert.equal((await bot.call("PATCH", `/api/inventory/${id}`, { cost: 40 })).status, 200);
  const fixed = (await bot.call("GET", "/api/inventory")).body.find((r) => r.id === id);
  assert.deepEqual([fixed.cost, Boolean(fixed.costPending)], [40, false]);
  assert.equal((await bot.call("GET", "/api/attention")).body.costPending, 0);
  await bot.stop();
});

test("3.26 Paid on a card already added, Type a card's search, ⚠ cards said to be right", { timeout: 60000 }, async () => {
  const bot = await startBot();
  // Paid from the phone (12/05: "I just added a Jordan card … I wasn't able to add how much I paid for it")
  const row = (await bot.call("POST", "/api/inventory/many", { items: [{ name: "1993 Fleer Michael Jordan #224", grade: "PSA 9", qty: 1, cost: 0, costPending: true, status: "in_stock" }] })).body.rows[0];
  const c = await bot.call("POST", "/api/scan/phone-add", { kind: "cost", pic: "phone-paid-0002-s.jpg", i: 0, sku: row.sku, paid: "45.5", cards: [{ name: "1993 Fleer Michael Jordan #224", grade: "PSA 9" }], names: [], by: "Joseph" });
  assert.equal(c.status, 200);
  assert.equal((await bot.call("POST", "/api/scan/phone-add", { kind: "cost", pic: "phone-paid-0002-s.jpg", sku: row.sku, paid: "" })).status, 400, "no amount");
  assert.equal((await bot.call("POST", "/api/scan/phone-add", { kind: "cost", pic: "phone-paid-0002-s.jpg", paid: 5 })).status, 400, "which card?");
  const free = await bot.call("POST", "/api/scan/phone-add", { kind: "cost", pic: "phone-paid-0003-s.jpg", i: 0, paid: 0, cards: [{ name: "A gift", grade: "Raw" }] });
  assert.equal(free.status, 200, "$0 is an answer");
  const asks = (await bot.call("GET", "/api/scan/phone-adds")).body;
  const ca = asks.find((a) => a.id === c.body.id);
  assert.deepEqual([ca.kind, ca.cost, ca.sku, ca.mine, ca.i], ["cost", 45.5, row.sku, true, 0]);
  assert.equal(asks.find((a) => a.id === free.body.id).cost, 0);
  // what Bulk scan does with it (phoneSellOrType): the row's cost, then done → the phone shows it saved
  assert.equal((await bot.call("PATCH", `/api/inventory/${row.id}`, { cost: 45.5 })).status, 200);
  const fixed = (await bot.call("GET", "/api/inventory")).body.find((r) => r.id === row.id);
  assert.deepEqual([fixed.cost, Boolean(fixed.costPending)], [45.5, false]);
  assert.equal((await bot.call("POST", `/api/scan/phone-adds/${c.body.id}/done`, { sku: row.sku })).status, 200);
  const st = (await bot.call("GET", "/api/scan/phone-status?session=paid")).body;
  const pic = (st.pictures || st)["phone-paid-0002-s.jpg"];
  assert.equal(pic.paidSet[0].paid, 45.5);
  assert.equal(pic.paidSet[0].sku, row.sku);
  assert.notEqual(pic.typed, true, "a cost ask never turns the picture into a typed card");
  assert.ok(!(await bot.call("GET", "/api/activity")).body.some((x) => /cards from the phone/.test(x.text) && /Jordan/.test(x.text)), "not logged as an add");

  // which card got which number goes back to the phone (its Paid finds the card's own number)
  await bot.call("DELETE", "/api/scan", { keys: ["phone-paid-0004-s.jpg"], added: { "phone-paid-0004-s.jpg": ["CRB-0101", "CRB-0102"] }, cardSkus: { "phone-paid-0004-s.jpg": { "Card A": "CRB-0101", "Card B": "CRB-0102" } } });
  const st4 = (await bot.call("GET", "/api/scan/phone-status?session=paid")).body;
  assert.deepEqual((st4.pictures || st4)["phone-paid-0004-s.jpg"].cardSkus, { "Card A": "CRB-0101", "Card B": "CRB-0102" });

  // ＋ Add with a ⚠ card its person said is right: the ask carries it (only real picture names)
  const o = await bot.call("POST", "/api/scan/phone-add", { names: ["phone-paid-0005-s.jpg"], paid: 120, ok: [{ pic: "phone-paid-0005-s.jpg", name: "2021 Donruss Cade Cunningham #211 Teal Laser" }, { pic: "nope", name: "x" }] });
  assert.equal(o.status, 200);
  const oa = (await bot.call("GET", "/api/scan/phone-adds")).body.find((a) => a.id === o.body.id);
  assert.deepEqual(oa.sure, [{ pic: "phone-paid-0005-s.jpg", name: "2021 Donruss Cade Cunningham #211 Teal Laser" }]);

  // the search: straight (home Wi-Fi) — too short is no search; a search never goes in as an ask
  const short = await bot.call("GET", "/api/scan/find?q=ab");
  assert.deepEqual([short.status, short.body.results], [200, []]);
  assert.equal((await bot.call("POST", "/api/scan/phone-add", { kind: "find", pic: "phone-paid-90001-s.jpg", q: "Topps 2025 Cooper Flagg" })).status, 400);
  // … and through the store: a computer answers on the search's own name, then takes the ask off the store
  S.adds.push({ id: "F1", names: [], kind: "find", pic: "phone-paid-90002-s.jpg", q: "zzqv no such card xq", at: new Date(Date.now() - 30000).toISOString() });
  const ans = await until(bot, () => S.statuses.map((s) => s.paid?.["phone-paid-90002-s.jpg"]).filter(Boolean).pop(), 40000);
  assert.equal(ans.stage, "find");
  assert.equal(ans.find.q, "zzqv no such card xq");
  assert.ok(Array.isArray(ans.find.results));
  await until(bot, () => S.addsDone.includes("F1"));
  assert.ok(!(await bot.call("GET", "/api/scan/phone-adds")).body.some((a) => a.id === "F1"), "a search is never an add");
  await bot.stop();
});

test("3.26.2 a ＋ Add for a picture read before the app restarted: it goes back in the inbox and is read again", { timeout: 30000 }, async () => {
  const now = Date.now();
  const bot = await startBot((home) => {
    const inbox = path.join(home, "data", "scan-inbox");
    for (const d of ["read", "done"]) fs.mkdirSync(path.join(inbox, d), { recursive: true });
    fs.writeFileSync(path.join(inbox, ".finished-folder"), "x");
    for (const n of ["phone-rr-0001-s.jpg", "phone-rr-0002-s.jpg"]) fs.writeFileSync(path.join(inbox, "read", n), JPEG);
    fs.writeFileSync(path.join(inbox, "done", "phone-rr-0003-s.jpg"), JPEG);
    fs.writeFileSync(path.join(inbox, "phone-status.json"), JSON.stringify({
      "phone-rr-0001-s.jpg": { stage: "read", at: now, cards: [{ name: "2025 Panini Prizm WNBA Paige Bueckers #5 Blue Velocity RC", grade: "PSA 9" }] },
      "phone-rr-0002-s.jpg": { stage: "added", at: now, skus: ["CRB-0001"] },
      "phone-rr-0003-s.jpg": { stage: "reading", at: now },
    }));
  });
  // the read one goes back; the added one and the one being read stay where they are; another computer's isn't here
  const r = await bot.call("POST", "/api/scan/reread", { names: ["phone-rr-0001-s.jpg", "phone-rr-0002-s.jpg", "phone-rr-0003-s.jpg", "phone-rr-0009-s.jpg", "../x.jpg"] });
  assert.deepEqual(r.body.back, ["phone-rr-0001-s.jpg"]);
  const inbox = (await bot.call("GET", "/api/scan/inbox")).body.map((f) => f.name);
  assert.ok(inbox.includes("phone-rr-0001-s.jpg"), "back in the inbox");
  assert.ok(!inbox.includes("phone-rr-0002-s.jpg"), "an added picture is never read again");
  const st = (await bot.call("GET", "/api/scan/phone-status?session=rr")).body;
  assert.equal((st.pictures || st)["phone-rr-0001-s.jpg"].stage, "sent", "the phone sees it waiting to be read");
  // asking again does nothing more
  assert.deepEqual((await bot.call("POST", "/api/scan/reread", { names: ["phone-rr-0001-s.jpg"] })).body.back, []);
  await bot.stop();
});

test("3.27 the phone shows each card's inventory row (four prices) and changes it; a lot's cards carry the lot; a sold price fixed fixes its show sale", { timeout: 60000 }, async () => {
  const bot = await startBot();
  // the Cade lot (12/05): a slab sold from the phone for its share, with its sticker on the row
  const rows = (await bot.call("POST", "/api/inventory/many", { items: [
    { name: "2021 Panini Prizm Cade Cunningham #282 Silver Wave RC", grade: "PSA 10", qty: 1, cost: 0, costPending: true, value: 155, listPrice: 170, status: "in_stock" },
    { name: "1993 Fleer Michael Jordan #224", grade: "PSA 9", qty: 1, cost: 45, value: 45.69, status: "in_stock" },
  ] })).body.rows;
  const [cade, jordan] = rows;
  const sale = await bot.call("POST", "/api/show/sale", { items: [{ id: cade.id, qty: 1, price: 294.9 }], payment: "Other", soldOn: "Card show" });
  assert.equal(sale.status, 200);
  // the lot travels with each of its cards' sells
  const lotSell = await bot.call("POST", "/api/scan/phone-add", { kind: "sell", pic: "phone-ed-0001-s.jpg", i: 0, price: 294.9, cards: [{ name: cade.name, grade: "PSA 10" }], data: { lot: { total: 850, n: 5, by: "sticker" } } });
  assert.equal(lotSell.status, 200);
  const la = (await bot.call("GET", "/api/scan/phone-adds")).body.find((a) => a.id === lotSell.body.id);
  assert.deepEqual(la.lot, { total: 850, n: 5, by: "sticker" });
  assert.equal((await bot.call("POST", `/api/scan/phone-adds/${lotSell.body.id}/done`, { sku: cade.sku })).status, 200);
  await bot.call("DELETE", "/api/scan", { keys: ["phone-ed-0002-s.jpg"], added: { "phone-ed-0002-s.jpg": [jordan.sku] } });

  // the phone's status carries each card's row as it is now: name, grade, guide value, sticker, sold, paid (null = ✍)
  const pics = async () => { const b = (await bot.call("GET", "/api/scan/phone-status?session=ed")).body; return b.pictures || b; };
  let st = await pics();
  assert.deepEqual(st["phone-ed-0001-s.jpg"].inv[cade.sku], { n: cade.name, g: "PSA 10", v: 155, l: 170, s: 294.9, c: null, st: "sold", pay: "Other" });
  assert.deepEqual(st["phone-ed-0002-s.jpg"].inv[jordan.sku], { n: jordan.name, g: "PSA 9", v: 45.69, l: null, s: null, c: 45, st: "in_stock" });

  // ✎ Edit from the phone: only what's sent changes; empty Paid = not known; a bad amount is left out
  const e = await bot.call("POST", "/api/scan/phone-add", { kind: "edit", pic: "phone-ed-0001-s.jpg", i: 0, sku: cade.sku, cards: [{ name: cade.name }], data: { set: { name: "2021 Panini Prizm Cade Cunningham #282 Factory Set RC", soldPrice: "294.89", listPrice: 175, cost: "", value: -3 } }, by: "Joseph" });
  assert.equal(e.status, 200, e.text);
  const ea = (await bot.call("GET", "/api/scan/phone-adds")).body.find((a) => a.id === e.body.id);
  assert.deepEqual([ea.kind, ea.sku, ea.mine, ea.typed], ["edit", cade.sku, true, false]);
  assert.deepEqual(ea.set, { name: "2021 Panini Prizm Cade Cunningham #282 Factory Set RC", listPrice: 175, cost: null, soldPrice: 294.89 });
  assert.equal((await bot.call("POST", "/api/scan/phone-add", { kind: "edit", pic: "phone-ed-0001-s.jpg", sku: cade.sku, data: { set: { value: "abc" } } })).status, 400, "nothing to change");
  assert.equal((await bot.call("POST", "/api/scan/phone-add", { kind: "edit", pic: "phone-ed-0001-s.jpg", data: { set: { listPrice: 5 } } })).status, 400, "which card?");
  const rm = await bot.call("POST", "/api/scan/phone-add", { kind: "edit", pic: "phone-ed-0002-s.jpg", i: 0, sku: jordan.sku, data: { set: { remove: true } } });
  assert.deepEqual((await bot.call("GET", "/api/scan/phone-adds")).body.find((a) => a.id === rm.body.id).set, { remove: true });

  // what Bulk scan does with it (phoneSellOrType): the card editor's save on the row; a sold price fixes its show sale
  assert.equal((await bot.call("PATCH", `/api/inventory/${cade.id}`, { name: ea.set.name, listPrice: 175, cost: 0, costPending: true, soldPrice: 294.89 })).status, 200);
  const show = (await bot.call("GET", "/api/show")).body;
  assert.equal(show.today[0].items[0].price, 294.89);
  assert.equal(show.today[0].total, 294.89);
  assert.equal(show.totals.total, 294.89, "the day's total adds up");
  assert.equal((await bot.call("POST", `/api/scan/phone-adds/${e.body.id}/done`, { sku: cade.sku })).status, 200);
  assert.equal((await bot.call("DELETE", `/api/inventory/${jordan.id}`)).status, 200);
  assert.equal((await bot.call("POST", `/api/scan/phone-adds/${rm.body.id}/done`, { sku: jordan.sku })).status, 200);
  st = await pics();
  const p1 = st["phone-ed-0001-s.jpg"];
  assert.equal(p1.sold[0].price, 294.89, "the phone's sale follows");
  assert.ok(p1.edited[0]);
  assert.deepEqual(p1.inv[cade.sku], { n: "2021 Panini Prizm Cade Cunningham #282 Factory Set RC", g: "PSA 10", v: 155, l: 175, s: 294.89, c: null, st: "sold", pay: "Other" });
  assert.deepEqual(st["phone-ed-0002-s.jpg"].inv[jordan.sku], { gone: 1 }, "taken out: in the trash");
  assert.equal(st["phone-ed-0002-s.jpg"].removed[0].sku, jordan.sku);

  // through the store: a card changed on the computer reaches the phone within a relay tick
  await bot.call("PATCH", `/api/inventory/${cade.id}`, { cost: 120 });
  const pub = await until(bot, () => S.statuses.map((s) => s.ed?.["phone-ed-0001-s.jpg"]).filter((x) => x?.inv?.[cade.sku]?.c === 120).pop(), 30000);
  assert.equal(pub.inv[cade.sku].l, 175);
  await bot.stop();
});
test("3.29 the day's book: a card sold or bought today on a computer joins a phone session's list; a sale undone follows", { timeout: 60000 }, async () => {
  const bot = await startBot();
  const rows = (await bot.call("POST", "/api/inventory/many", { items: [
    { name: "2018 Panini Prizm Luka Doncic #280 RC", grade: "PSA 10", qty: 1, cost: 0, costPending: true, value: 229.26, listPrice: 250, status: "in_stock" },
    { name: "1993 Fleer Michael Jordan #224", grade: "PSA 9", qty: 1, cost: 45, value: 45.69, status: "in_stock" },
    { name: "1986 Topps Jerry Rice #161 RC", grade: "Raw", qty: 1, cost: 20, value: 46, status: "in_stock" },
    { name: "2023 Topps Chrome Somebody #1", grade: "Raw", qty: 1, cost: 0, costPending: true, value: 5, status: "in_stock" },
  ] })).body.rows;
  const [luka, jordan, rice, other] = rows;
  const pics = async (s = "bk") => (await bot.call("GET", `/api/scan/phone-status?session=${s}`)).body.pictures;
  const sale = await bot.call("POST", "/api/show/sale", { items: [{ id: luka.id, qty: 1, price: 219.68 }], payment: "Other", soldOn: "Card show" });
  assert.equal(sale.status, 200);
  assert.deepEqual(await pics(), {}, "no phone has a picture today: nothing to add to");
  // a phone's session with a picture today (the Jordan went into inventory from it)
  await bot.call("DELETE", "/api/scan", { keys: ["phone-bk-0001-s.jpg"], added: { "phone-bk-0001-s.jpg": [jordan.sku] } });
  let st = await pics();
  const book = () => Object.entries(st).filter(([, v]) => v.book);
  assert.deepEqual(book().map(([, v]) => v.skus[0]).sort(), [luka.sku, rice.sku].sort(), "sold today + bought today; not the phone's own card, not one with no cost");
  const [ln, lv] = book().find(([, v]) => v.skus[0] === luka.sku);
  assert.match(ln, /^phone-bk-8\d{4}-s\.jpg$/, "a name the store takes");
  assert.deepEqual([lv.stage, lv.mode, lv.sold[0].price, lv.cards[0].name, lv.cards[0].grade], ["added", "sell", 219.68, luka.name, "PSA 10"]);
  assert.deepEqual(lv.inv[luka.sku], { n: luka.name, g: "PSA 10", v: 229.26, l: 250, s: 219.68, c: null, st: "sold", pay: "Other" });
  const rv = book().find(([, v]) => v.skus[0] === rice.sku)[1];
  assert.deepEqual([rv.mode, rv.sold, rv.inv[rice.sku].c], ["buy", undefined, 20]);
  // asked again: the same entries, not more
  st = await pics();
  assert.equal(book().length, 2);
  // the sold price fixed on the computer, then the sale undone: the phone's entry follows
  await bot.call("PATCH", `/api/inventory/${sale.body.sale.items[0].soldRowId}`, { soldPrice: 210 });
  st = await pics();
  assert.equal(st[ln].sold[0].price, 210);
  assert.equal((await bot.call("POST", `/api/show/sale/${sale.body.sale.id}/undo`)).status, 200);
  st = await pics();
  assert.equal(st[ln].sold, undefined, "not sold any more");
  assert.equal(st[ln].inv[luka.sku].st, "in_stock");
  // the phone can change a book card like any other (its own row, by number)
  const e = await bot.call("POST", "/api/scan/phone-add", { kind: "edit", pic: ln, i: 0, sku: luka.sku, data: { set: { cost: 100 } } });
  assert.equal(e.status, 200, e.text);
  assert.equal((await bot.call("GET", "/api/scan/phone-adds")).body.find((a) => a.id === e.body.id).mine, true);
  // through the store: the book reaches the phone's session there too
  await bot.call("POST", "/api/show/sale", { items: [{ id: other.id, qty: 1, price: 4 }], payment: "Cash", soldOn: "Card show" });
  const pub = await until(bot, () => S.statuses.map((s) => Object.values(s.bk || {}).find((x) => x.book && x.skus[0] === other.sku)).filter(Boolean).pop(), 30000);
  assert.deepEqual([pub.mode, pub.sold[0].price, pub.inv[other.sku].s], ["sell", 4, 4]);
  await bot.stop();
});

test("3.29.1 a read card that never went into inventory comes off the phone's list (scanned twice): an edit with no number takes only Remove", { timeout: 30000 }, async () => {
  const bot = await startBot();
  const before = (await bot.call("GET", "/api/inventory")).body.length;
  const wemby = { name: "2023 Donruss Optic Victor Wembanyama #225 RC", grade: "PSA 9" };
  // the same slab in a second picture: ✕ Remove on the phone — no inventory number, so nothing but Remove is kept
  const rm = await bot.call("POST", "/api/scan/phone-add", { kind: "edit", pic: "phone-dup-0002-s.jpg", i: 4, cards: [wemby], names: [], data: { set: { remove: true, listPrice: 50, name: "Something else" } }, by: "Joseph" });
  assert.equal(rm.status, 200, rm.text);
  const a = (await bot.call("GET", "/api/scan/phone-adds")).body.find((x) => x.id === rm.body.id);
  assert.deepEqual([a.kind, a.sku, a.i, a.mine, a.typed], ["edit", "", 4, true, false]);
  assert.deepEqual(a.set, { remove: true }, "a card with no row has nothing else to change");
  assert.equal(a.cards[0].grade, "PSA 9", "the computer is told which card (name and grade)");
  // anything else with no number is still "which card?"
  assert.equal((await bot.call("POST", "/api/scan/phone-add", { kind: "edit", pic: "phone-dup-0002-s.jpg", i: 4, data: { set: { name: "X", listPrice: 5 } } })).status, 400);
  assert.equal((await bot.call("POST", "/api/scan/phone-add", { kind: "edit", pic: "phone-dup-0002-s.jpg", i: 4, data: { set: { remove: "yes" } } })).status, 400);
  // the computer has nothing to change in inventory: it answers, and the picture's status says the card is off the list
  assert.equal((await bot.call("POST", `/api/scan/phone-adds/${rm.body.id}/done`, {})).status, 200);
  const b = (await bot.call("GET", "/api/scan/phone-status?session=dup")).body, st = b.pictures || b;
  const p = st["phone-dup-0002-s.jpg"];
  assert.ok(p.removed[4].at > 0);
  assert.equal(p.removed[4].sku, "");
  assert.equal(p.askError, null);
  assert.equal((await bot.call("GET", "/api/inventory")).body.length, before, "no inventory row was touched");
  assert.equal((await bot.call("GET", "/api/scan/phone-adds")).body.some((x) => x.id === rm.body.id), false);
  // it reaches a phone that is away (through the store) like any other answer
  const pub = await until(bot, () => S.statuses.map((s) => s.dup?.["phone-dup-0002-s.jpg"]).filter((x) => x?.removed?.[4]).pop(), 30000);
  assert.equal(pub.removed[4].sku, "");
  await bot.stop();
});

test("3.30 the show desk: Stock mode's add with its box, a sale by inventory number, Find in my inventory, Undo sale, the activity feed, the scanner's own version", { timeout: 60000 }, async () => {
  // the scanner updates itself: the page and its worker carry the release's version
  const version = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
  assert.equal(fs.readFileSync(path.join(root, "public", "phone-sw.js"), "utf8").match(/const V = "([\d.]+)"/)?.[1], version, "phone-sw.js: const V is this release");
  assert.equal(fs.readFileSync(path.join(root, "public", "phone.js"), "utf8").match(/const PAGE_V = "([\d.]+)"/)?.[1], version, "phone.js: const PAGE_V is this release");

  const bot = await startBot();
  const rows = (await bot.call("POST", "/api/inventory/many", { items: [
    { name: "2023 Donruss Optic Victor Wembanyama #225 RC", grade: "PSA 9", qty: 1, cost: 0, costPending: true, value: 47.79, listPrice: 50, status: "in_stock", location: "Case 2", facts: { cert: "172900385" } },
    { name: "1993 Fleer Michael Jordan #224", grade: "PSA 9", qty: 1, cost: 45, value: 45.69, status: "in_stock" },
    { name: "2020 Panini Prizm Joe Burrow #307 RC", grade: "PSA 9", qty: 1, cost: 0, costPending: true, value: 38, listPrice: 40, status: "in_stock", facts: { cert: "63677912" } },
  ] })).body.rows;
  const [wemby, jordan, burrow] = rows;
  const adds = async () => (await bot.call("GET", "/api/scan/phone-adds")).body;
  const pics = async (s = "sd") => (await bot.call("GET", `/api/scan/phone-status?session=${s}`)).body.pictures;

  // Stock mode: one picture's clean cards, with the box they go in — an add from here on
  const st = await bot.call("POST", "/api/scan/phone-add", { kind: "stock", pic: "phone-sd-0001-s.jpg", i: 0, cards: [], names: [], data: { location: "  Case 2 · Row A  " }, by: "Joseph" });
  assert.equal(st.status, 200, st.text);
  const sa = (await adds()).find((a) => a.id === st.body.id);
  assert.deepEqual([sa.kind, sa.typed, sa.names, sa.location, sa.stock, sa.by, sa.mine], ["add", false, ["phone-sd-0001-s.jpg"], "Case 2 · Row A", true, "Joseph", true]);
  assert.equal((await bot.call("POST", "/api/scan/phone-add", { kind: "stock", pic: "not-a-picture", data: { location: "x" } })).status, 400, "which picture?");
  assert.equal((await bot.call("POST", `/api/scan/phone-adds/${st.body.id}/done`, { left: {}, missing: [], added: 1 })).status, 200);

  // the status carries what the phone's search and its guard need: the cert and the box
  await bot.call("DELETE", "/api/scan", { keys: ["phone-sd-0001-s.jpg"], added: { "phone-sd-0001-s.jpg": [wemby.sku] }, cardSkus: { "phone-sd-0001-s.jpg": { [wemby.name]: wemby.sku } } });
  assert.deepEqual((await pics())["phone-sd-0001-s.jpg"].inv[wemby.sku], { n: wemby.name, g: "PSA 9", v: 47.79, l: 50, s: null, c: null, st: "in_stock", ct: "172900385", loc: "Case 2" });

  // Find in my inventory: a number, a PSA cert (a barcode scanner), words — a number or a cert is one card, no guide search
  const find = async (q) => (await bot.call("GET", `/api/scan/find?mine=1&q=${encodeURIComponent(q)}`)).body;
  for (const q of [wemby.sku, wemby.sku.toLowerCase(), String(parseInt(wemby.sku.replace(/\D/g, ""), 10)), "172900385", `sku ${parseInt(wemby.sku.replace(/\D/g, ""), 10)}`]) {
    const f = await find(q);
    assert.deepEqual([f.results, f.mine.map((x) => x.sku)], [[], [wemby.sku]], `found by “${q}”`);
  }
  const exact = (await bot.call("GET", `/api/scan/find?q=${encodeURIComponent("63677912")}`)).body;
  assert.deepEqual([exact.results, exact.mine[0].sku, exact.mine[0].list, exact.mine[0].status], [[], burrow.sku, 40, "in_stock"], "a cert never goes to the price guide");
  const words = await find("jordan psa 9");
  assert.deepEqual(words.mine.map((x) => [x.sku, x.value, x.cert]), [[jordan.sku, 45.69, ""]]);
  assert.deepEqual((await find("case 2")).mine.map((x) => x.sku), [wemby.sku], "by its box");
  assert.deepEqual((await find("zzzz nothing")).mine, []);
  // through the store the same search rides a find ask
  const fa = await bot.call("POST", "/api/scan/phone-add", { kind: "find", pic: "phone-sd-90001-s.jpg", q: "172900385", data: { mine: true } });
  assert.equal(fa.status, 400, "a search straight to the bot uses /api/scan/find");

  // a sale by inventory number (Find → Sell): the ask keeps the number; with no picture it's the daily-jobs computer's
  const bookName = `phone-sd-${80000 + (parseInt(burrow.sku.replace(/\D/g, ""), 10) % 10000)}-s.jpg`;
  const sell = await bot.call("POST", "/api/scan/phone-add", { kind: "sell", typed: false, pic: bookName, i: 0, price: 36, soldOn: "Card show", payment: "Cash", sku: burrow.sku, cards: [{ name: burrow.name, grade: "PSA 9", cert: "63677912" }], names: [], by: "Joseph" });
  assert.equal(sell.status, 200, sell.text);
  const sl = (await adds()).find((a) => a.id === sell.body.id);
  assert.deepEqual([sl.kind, sl.sku, sl.price, sl.payment, sl.cards[0].cert, sl.mine], ["sell", burrow.sku, 36, "Cash", "63677912", true]);
  // what Bulk scan does with it: that row through the register, then the answer
  const sale = await bot.call("POST", "/api/show/sale", { items: [{ id: burrow.id, qty: 1, price: 36 }], payment: "Cash", soldOn: "Card show" });
  assert.equal(sale.status, 200);
  assert.equal((await bot.call("POST", `/api/scan/phone-adds/${sell.body.id}/done`, { sku: burrow.sku })).status, 200);
  let now = await pics();
  const mine = Object.entries(now).filter(([, v]) => v.skus?.[0] === burrow.sku);
  assert.equal(mine.length, 1, "the sale shows once on the phone: on the day's book entry, not a second one");
  assert.deepEqual([mine[0][0], mine[0][1].book, mine[0][1].stage, mine[0][1].sold[0].price, mine[0][1].sold[0].sku, mine[0][1].cards[0].name, mine[0][1].inv[burrow.sku].st, mine[0][1].inv[burrow.sku].pay], [bookName, 1, "added", 36, burrow.sku, burrow.name, "sold", "Cash"]);
  assert.equal((await find("63677912")).mine[0].status, "sold", "found again: it says sold");

  // the register's sale a card was rung up in — what the phone's Undo sale undoes
  const by = (await bot.call("GET", `/api/show?sku=${encodeURIComponent(burrow.sku)}`)).body;
  assert.equal(by.sale.id, sale.body.sale.id);
  assert.equal((await bot.call("GET", "/api/show?sku=CRB-9999")).body.sale, null);

  // Undo sale from the phone: only with the card's number; the answer takes the sale off the picture
  const pic1 = "phone-sd-0001-s.jpg";
  const s1 = await bot.call("POST", "/api/scan/phone-add", { kind: "sell", pic: pic1, i: 0, price: 40, soldOn: "Card show", payment: "Other", sku: wemby.sku, cards: [{ name: wemby.name, grade: "PSA 9" }], by: "Joseph" });
  const w = await bot.call("POST", "/api/show/sale", { items: [{ id: wemby.id, qty: 1, price: 40 }], payment: "Other", soldOn: "Card show" });
  assert.equal((await bot.call("POST", `/api/scan/phone-adds/${s1.body.id}/done`, { sku: wemby.sku })).status, 200);
  assert.equal((await pics())[pic1].sold[0].price, 40);
  assert.equal((await bot.call("POST", "/api/scan/phone-add", { kind: "edit", pic: pic1, i: 0, data: { set: { unsell: true } } })).status, 400, "no number: nothing to undo");
  const un = await bot.call("POST", "/api/scan/phone-add", { kind: "edit", pic: pic1, i: 0, sku: wemby.sku, cards: [{ name: wemby.name, grade: "PSA 9" }], data: { set: { unsell: true }, sku: wemby.sku }, by: "Joseph" });
  assert.equal(un.status, 200, un.text);
  assert.deepEqual((await adds()).find((a) => a.id === un.body.id).set, { unsell: true });
  assert.equal((await bot.call("POST", `/api/show/sale/${w.body.sale.id}/undo`)).status, 200);
  assert.equal((await fetch(`${bot.base}/api/scan/phone-adds/${un.body.id}/done`, { method: "POST", headers: { "content-type": "application/json", "x-user": "Joseph" }, body: JSON.stringify({ sku: wemby.sku }) })).status, 200);
  now = await pics();
  assert.deepEqual([now[pic1].sold, now[pic1].cardSkus[wemby.name], now[pic1].inv[wemby.sku].st, now[pic1].inv[wemby.sku].s], [{}, wemby.sku, "in_stock", null], "back in stock under its own number");
  assert.equal((await bot.call("GET", "/api/show")).body.totals.total, 36, "the day's total is the one sale left");

  // every change from a phone is in the activity feed, with whose phone
  const feed = (await bot.call("GET", "/api/activity")).body;
  const line = feed.find((x) => /undid the sale of/.test(x.text || ""));
  assert.ok(line, JSON.stringify(feed.slice(0, 4)));
  assert.match(line.text, new RegExp(`📱 undid the sale of ${wemby.sku}`));
  assert.equal(line.who ?? line.by ?? line.user, "Joseph");
  await bot.stop();
});

test("3.31 Jeffery: a question from the phone is answered on its own name (like a search) and is never an add; what he reads is this computer's own count", { timeout: 60000 }, async () => {
  const bot = await startBot();
  const rows = (await bot.call("POST", "/api/inventory/many", { items: [
    { name: "2025 Panini Mosaic Josh Allen Uptowns SSP", grade: "Raw", qty: 1, cost: 0, costPending: true, value: 350, listPrice: 375, status: "in_stock" },
    { name: "1993 Fleer Michael Jordan #224", grade: "PSA 9", qty: 1, cost: 45, value: 45.69, status: "in_stock", location: "Case 2" },
  ] })).body.rows;
  const allen = rows.find((r) => /Josh Allen/.test(r.name));
  assert.equal((await bot.call("POST", "/api/show/sale", { items: [{ id: allen.id, qty: 1, price: 340 }], payment: "Cash", soldOn: "Card show" })).status, 200);

  // what he reads: the day's numbers, counted by code from the same inventory the day book uses (this computer only)
  const snap = await bot.call("GET", "/api/jeffery/snapshot");
  assert.equal(snap.status, 200);
  assert.match(snap.text, /Sold today: \$340\.00 on 1 lines\. By how it was paid: Cash \$340\.00\./);
  assert.match(snap.text, /against their stickers: \$340\.00 on \$375\.00 of stickers = 91%/);
  assert.match(snap.text, /Bought today: \$45\.00 \(1 cards\)\./);
  assert.match(snap.text, /Net today \(sold − bought\): \$295\.00\./);
  assert.match(snap.text, /Sold today with what was paid NOT entered yet: 1 cards/);
  assert.match(snap.text, new RegExp(`${allen.sku} \| 2025 Panini Mosaic Josh Allen Uptowns SSP \| Raw \| SOLD \d{4}-\d\d-\d\d for \$340\.00 \(Cash\) at Card show, 91% of its sticker`));
  assert.match(snap.text, /1993 Fleer Michael Jordan #224 \| PSA 9 \| in stock \| guide \$45\.69 \| sticker — \| paid \$45\.00 \| in Case 2/);
  // … and the day book the iPad shows says the same day (the computer's own day, not the UTC one)
  const show = (await bot.call("GET", "/api/show")).body;
  assert.equal(show.totals.total, 340);

  // straight from the phone (home Wi-Fi): no question is no ask; with no Gemini key he says so — an answer, not a crash
  assert.equal((await bot.call("POST", "/api/scan/ask", { data: { q: "?" } })).status, 400);
  const direct = await bot.call("POST", "/api/scan/ask", { data: { q: "How's today going?", hist: [{ q: "hi", a: "hello" }], card: { name: "x", sku: allen.sku } }, by: "Joseph" });
  assert.equal(direct.status, 200);
  assert.equal(direct.body.q, "How's today going?");
  assert.match(direct.body.error, /Gemini key/);
  // a question never goes in as an add
  assert.equal((await bot.call("POST", "/api/scan/phone-add", { kind: "ask", pic: "phone-jf-70001-s.jpg", data: { q: "How's today going?" } })).status, 400);

  // through the store: a computer answers on the question's own name, then takes the ask off the store
  S.adds.push({ id: "J1", names: [], kind: "ask", pic: "phone-jf-70002-s.jpg", data: { q: "What did the Josh Allen sell for?" }, by: "Joseph", at: new Date(Date.now() - 30000).toISOString() });
  const ans = await until(bot, () => S.statuses.map((s) => s.jf?.["phone-jf-70002-s.jpg"]).filter(Boolean).pop(), 40000);
  assert.equal(ans.stage, "find", "answered like a search, so the store forgets it after ten minutes");
  assert.equal(ans.jeff.q, "What did the Josh Allen sell for?");
  assert.match(ans.jeff.error, /Gemini key/);
  await until(bot, () => S.addsDone.includes("J1"));
  assert.ok(!(await bot.call("GET", "/api/scan/phone-adds")).body.some((a) => a.id === "J1"), "a question is never an add");
  // a question with nothing in it is left alone (no answer, no crash)
  S.adds.push({ id: "J2", names: [], kind: "ask", pic: "phone-jf-70003-s.jpg", data: {}, at: new Date(Date.now() - 30000).toISOString() });
  await new Promise((r) => setTimeout(r, 4000));
  assert.ok(!S.statuses.some((s) => s.jf?.["phone-jf-70003-s.jpg"]));
  // nothing he was asked changed a thing
  assert.equal((await bot.call("GET", "/api/show")).body.totals.total, 340);
  await bot.stop();
});
