// The three things the bot does. Each is a short pipeline:
//   our code fetches real sold prices (free)  +  Gemini reads photos / searches Google / writes JSON.

import { Job, explainError, MODEL, hasKey } from "./ai.js";
import * as pricecharting from "./sources/pricecharting.js";
import * as ygoprodeck from "./sources/ygoprodeck.js";
import * as onepiece from "./sources/onepiece.js";
import * as psa from "./sources/psa.js";
import { idCacheGet, idCacheSet, EXPENSE_KINDS, CONDITIONS, CONDITION_PARTS } from "./store.js";
import crypto from "node:crypto";

export const CATEGORIES = {
  all: "all five categories (baseball, basketball, football, Yu-Gi-Oh, One Piece)",
  baseball: "baseball cards",
  basketball: "basketball cards",
  football: "football cards",
  yugioh: "Yu-Gi-Oh! TCG cards",
  onepiece: "One Piece TCG cards",
  pokemon: "Pokémon TCG cards",
  hockey: "hockey cards",
  soccer: "soccer cards",
};
export const PERIODS = { daily: "the last 24-48 hours", weekly: "the last 7 days", monthly: "the last 30 days" };
const SPORTS = new Set(["baseball", "basketball", "football", "hockey", "soccer"]);
const TCG = new Set(["yugioh", "onepiece", "pokemon"]);
const CAT_ENUM = ["baseball", "basketball", "football", "hockey", "soccer", "yugioh", "onepiece", "pokemon", "other"];
export const kindOf = (category) => (SPORTS.has(category) ? "sports" : TCG.has(category) ? "tcg" : "any");

// ---- JSON-schema helpers ----
const S = (d) => ({ type: "string", description: d });
const SN = (d) => ({ type: ["string", "null"], description: d });
const N = (d) => ({ type: ["number", "null"], description: d });
const B = (d) => ({ type: "boolean", description: d });
const E = (values, d) => ({ type: "string", enum: values, description: d });
const A = (items, d) => ({ type: "array", items, description: d });
const O = (props) => ({ type: "object", properties: props, required: Object.keys(props) });

const today = () => new Date().toLocaleDateString("en-CA");
const AUDIENCE = "The user is a small trading card business (a parent and child buying, grading and reselling). Be concrete and practical.";
const NO_INVENTING = "Never invent a sale, a price, a population count or a URL. If something isn't in the data or your search results, say it's unknown.";

// Trim a price-page record to what the AI needs (keeps prompts small and cheap).
function priceSummary(pc) {
  if (!pc) return null;
  const sales = {};
  for (const [g, rows] of Object.entries(pc.recentSales || {})) sales[g] = rows.slice(0, 6).map((r) => `${r.date} $${r.price} ${r.title}`);
  return { source: pc.source, url: pc.url, title: pc.title, set: pc.set, value_by_grade: pc.priceGuide, sales_volume: pc.salesVolume, trend_pct: pc.trendPct, recent_sales: sales };
}

// ================================================================== card lookup

const CARD_ID = {
  card: O({
    name: S("Short display name, e.g. '2018 Panini Prizm Luka Doncic #280 Silver Prizm RC PSA 10'"),
    category: E(CAT_ENUM, "Card category"),
    player_or_character: S("Player or character"),
    year: SN("Year or season"),
    brand_set: SN("Manufacturer + set, e.g. 'Panini Prizm', 'Legend of Blue Eyes White Dragon', 'OP05 Awakening of the New Era'"),
    card_number: SN("Card number / set code, e.g. '280', 'LOB-001', 'OP05-119'"),
    parallel_or_variant: SN("Parallel, refractor, rarity or variant: 'Silver Prizm', 'Ultra Rare 1st Edition', 'Alternate Art Manga'; null if base"),
    team: SN("Team, if a sports card"),
    rookie: B("Rookie card (RC)"),
    autograph: B("Has an autograph"),
    memorabilia: B("Has a patch/relic"),
    serial_number: SN("Serial numbering like '/99' or '23/99', if visible"),
    grading_company: SN("PSA, BGS, SGC, CGC, TAG... if slabbed, else null"),
    grade: SN("Grade on the slab if graded (e.g. '10', '9.5'), else null"),
    cert_number: SN("Certification number printed on the slab label (digits only), if readable; else null"),
    condition_notes: S("What the photo shows about condition: centering, corners, edges, surface, print lines. 'No photo' if text only."),
    identification_confidence: E(["high", "medium", "low"], "How sure the identification is"),
    identification_notes: S("What was used to identify it and anything uncertain (e.g. 'could be the Silver or the base — check the back')"),
    search_query: S("Best search string to look this exact card up again"),
  }),
  price_searches: A(S("Search string"), "1-3 searches for a sold-price database, most specific first, e.g. 'luka doncic 2018 prizm 280 silver', 'luka doncic 2018 prizm 280'. Use name + set/year + number + parallel words; no grade words."),
  grade_odds: O({
    psa10_pct: N("For a RAW card: estimated % chance of PSA 10 from the visible condition; null if graded or no photo"),
    psa9_pct: N("Estimated % chance of PSA 9"),
    psa8_or_lower_pct: N("Estimated % chance of PSA 8 or lower"),
  }),
};

const ID_SYSTEM = `You identify trading cards from photos for a card business. Today is ${today()}.
Read everything visible: player/character, year, brand, set, card number, parallel/refractor colour, serial number,
rookie logo, autograph, patch, and slab label (company, grade, cert number). For Yu-Gi-Oh read the set code
(e.g. LOB-EN001), rarity foil and the 1st Edition stamp; for One Piece read the card number (OP05-119) and whether it's
an alternate art / manga / SP / parallel. Parallels change value 10-100x — be careful and say when unsure.
For raw cards, judge condition (centering, corners, edges, surface) and estimate realistic PSA grade odds
(most raw cards are NOT 10s; be conservative). If only text is given, identify the most likely card from it.`;

const CARD_REPORT = O({
  pricing: O({
    estimated_value_usd: N("Best estimate of what THIS card (this grade/condition) sells for today"),
    value_range_low: N("Low end of realistic recent sales"),
    value_range_high: N("High end of realistic recent sales"),
    basis: S("How the estimate was made, e.g. 'avg of last 6 PSA 10 eBay sales, Sep 28–Oct 16'"),
    recent_sales: A(
      O({ date: S("YYYY-MM-DD"), price: N("USD"), grade: S("Raw / PSA 10 / ..."), title: S("Listing title"), source: S("eBay, Goldin, TCGplayer...") }),
      "Most relevant recent completed sales (up to 12), newest first — only from the data given",
    ),
    grade_values: A(O({ grade: S("e.g. Ungraded, PSA 9, PSA 10, BGS 9.5"), value: N("USD") }), "Current value at each grade"),
    trend_summary: S("Price direction over 1, 3 and 12 months with numbers"),
  }),
  market: O({
    demand: E(["hot", "rising", "steady", "cooling", "cold"], "Current demand"),
    sales_volume: S("How liquid it is, e.g. '~1 sale per day graded'"),
    outlook: S("Short-term outlook and what could move the price (games, injuries, awards, set releases, banlist, reprints)"),
    recent_news: A(S("One dated news item"), "Recent news affecting value (can be empty)"),
  }),
  grading: O({
    recommendation: E(["grade_it", "maybe", "dont_grade", "already_graded"], "Should they send it to grade?"),
    reasoning: S("Math: raw value vs graded values × grade odds, minus ~$25-$75 grading + shipping, and the condition risk"),
  }),
  buy_sell: O({
    verdict: E(["buy", "hold", "sell", "pass"], "Overall call for a reseller"),
    max_buy_price: N("Most a reseller should pay to still profit after ~13% eBay fees"),
    list_price: N("Suggested listing price"),
    quick_sale_price: N("Price that sells fast"),
    reasoning: S("Why"),
  }),
  key_facts: A(S("Fact"), "Useful facts: print run, population, why it's desirable, look-alikes/fakes to watch for"),
  summary: S("2-4 sentence plain-English bottom line"),
});

const PICK = O({
  match_index: { type: ["integer", "null"], description: "Index of the candidate that is exactly this card (same parallel/variant), or null if none match" },
  reason: S("Why"),
});

export async function cardLookup({ images = [], text = "", fresh = false }, { onEvent, signal }) {
  const job = new Job({ kind: "lookup", onEvent, signal });

  // 1. Identify (vision -> JSON)
  job.step(images.length ? "Reading the card photo…" : "Working out which card you mean…");
  const parts = [];
  images.forEach((img, i) => {
    parts.push({ text: `Photo ${i + 1}${images.length > 1 ? (i === 0 ? " (front)" : " (back/other side)") : ""}:` });
    parts.push({ inlineData: { mimeType: img.mediaType, data: img.data } });
  });
  parts.push({ text: text?.trim() ? `Identify this card. Extra info from the user: ${text.trim()}` : "Identify this card." });
  // Same photo(s) + same note as before -> reuse the identification (saves free-tier quota).
  const cacheKey = images.length ? crypto.createHash("sha256").update(images.map((i) => i.data).join("|") + "|" + text.trim()).digest("hex") : null;
  let id = cacheKey && !fresh ? idCacheGet(cacheKey) : null;
  if (id) job.step("Seen this photo before — reusing the identification.");
  else {
    id = await job.generate({ system: ID_SYSTEM, parts, schema: O(CARD_ID) });
    // a backup reader's identification is neither trusted on the parallel nor remembered for this photo
    if (job.lastModel !== MODEL && id?.card) {
      id.card.identification_confidence = id.card.identification_confidence === "high" ? "medium" : id.card.identification_confidence;
      id.card.identification_notes = `Read by ${job.lastModel} because Google's main reader is overloaded — backup readers get parallels wrong; check the version by eye. ${id.card.identification_notes || ""}`.trim();
    } else if (cacheKey) idCacheSet(cacheKey, id);
  }
  const card = id.card;
  job.step(`Identified: ${card.name} (${card.identification_confidence} confidence)`);

  // 1b. Slab check: ask PSA what is really in that cert number.
  let slab = null;
  if (card.grading_company === "PSA" && card.cert_number && psa.hasToken()) {
    job.step(`Verifying PSA cert #${card.cert_number}…`);
    try {
      slab = await slabCheck(card);
    } catch (err) {
      job.step(`PSA check failed (${err.message})`);
    }
  }

  // 4 (started early). Google research is the slowest step and doesn't depend on the sold-price lookup,
  // so it runs while our scrapers work; the final report combines both.
  job.step("Researching news and the market on Google…");
  // Search is the one step a lookup can do without (Google's free tier has no search on Gemini 3 models, or Google is
  // overloaded): the report is then written from the real sold prices, and says news is unknown.
  const research = job.generate({
    system: `You are a trading card market researcher. Today is ${today()}. Use Google Search. ${NO_INVENTING}`,
    parts: [{
      text: `Card: ${card.name}${card.grading_company ? ` (${card.grading_company} ${card.grade})` : " (raw)"}.

Find, with dates: (1) news in the last 60 days that affects this card's value (performance, injuries, trades, awards,
milestones, set releases, banlist/tournament results, reprints); (2) notable recent sales or auction results
(eBay, Goldin, PWCC/Fanatics Collect, Heritage, TCGplayer) especially any spikes; (3) PSA/BGS/CGC population if
findable; (4) known fakes/reprints or look-alike parallels; (5) whether collector demand is rising or falling;
(6) recent sold prices by grade, in case the price database has no entry for this exact card.
Write compact notes with dates and numbers.`,
    }],
    search: true,
  }).catch((err) => {
    if (signal?.aborted) throw err;
    job.step(`No web research this time — ${explainError(err)}`);
    return "(No web research was possible this time. Use only the sold-price data; news, population and fakes are unknown — say so.)";
  });
  research.catch(() => {}); // awaited below — this only keeps a cancel during the scrapes from being "unhandled"
  // The set's checklist (runs alongside): is that number really this player, does that parallel exist?
  const checklist = checkChecklist([{ category: card.category, details: { year: card.year, set: card.brand_set, player: card.player_or_character, number: card.card_number, parallel: card.parallel_or_variant } }]).then((l) => l[0]).catch(() => null);

  // 2. Sold prices (our scrapers, free)
  const kind = kindOf(card.category);
  let candidates = [];
  for (const q of (id.price_searches || []).slice(0, 3)) {
    job.step(`Searching sold prices: "${q}"`);
    try {
      candidates = await pricecharting.search(q, 12, kind);
    } catch (err) {
      job.step(`Price search failed (${err.message})`);
    }
    if (candidates.length) break;
  }
  const extras = {};
  try {
    if (card.category === "yugioh") {
      job.step("Checking the Yu-Gi-Oh database…");
      extras.yugioh = (await ygoprodeck.lookup(card.player_or_character, 2)).map((c) => ({ ...c, printings: c.printings.filter((p) => !card.card_number || p.code === card.card_number || p.code.split("-")[0] === String(card.card_number).split("-")[0]).slice(0, 8) }));
    }
    if (card.category === "onepiece") {
      job.step("Checking One Piece TCGplayer prices…");
      extras.onepiece = await onepiece.lookup(`${card.player_or_character} ${card.card_number || ""}`, 10);
    }
  } catch (err) {
    job.step(`Card database lookup failed (${err.message})`);
  }

  // 3. Pick the exact matching price page
  let pc = null;
  if (candidates.length) {
    // Same photo + same candidate pages as last time → the same match (one call fewer on repeat lookups).
    const pickKey = cacheKey ? `${cacheKey}:pick:${crypto.createHash("sha256").update(candidates.map((c) => c.url).join("|")).digest("hex").slice(0, 16)}` : null;
    let pick = pickKey && !fresh ? idCacheGet(pickKey) : null;
    if (pick) job.step("Same price pages as last time — reusing the match.");
    else {
      pick = await job.generate({
        system: "You match a trading card to the correct entry in a price database. Parallels/variants/editions are separate entries and must match exactly; if the card is base, pick the base entry.",
        parts: [{ text: `Card: ${JSON.stringify(card)}\n\nCandidates:\n${candidates.map((c, i) => `${i}: ${c.name} | ${c.set}`).join("\n")}` }],
        schema: PICK,
        effort: "low",
      });
      if (pickKey) idCacheSet(pickKey, pick);
    }
    const chosen = Number.isInteger(pick.match_index) ? candidates[pick.match_index] : null;
    if (chosen) {
      job.step(`Reading recent sales: ${chosen.name} (${chosen.set})`);
      try {
        pc = await pricecharting.card(chosen.url, { withHistory: true });
      } catch (err) {
        job.step(`Couldn't read the sales page (${err.message})`);
      }
    } else job.step("No exact match in the sold-price database — leaning on web research.");
  }

  // 4. The Google research started in step 4-early.
  const notes = await research;
  const listed = await checklist;

  // 5. Final structured report
  job.step("Writing the report…");
  const report = await job.generate({
    system: `You are a trading card analyst writing a buy/sell/grade report. Today is ${today()}. ${AUDIENCE} ${NO_INVENTING}
Base prices on the SOLD data provided (real eBay completed sales) over asking prices; always say which grade a price is for.
For grading math use the grade odds given. eBay fees ≈ 13.25% + $0.40; grading ≈ $25-$75 + shipping.`,
    parts: [{
      text: `CARD: ${JSON.stringify(card)}
GRADE ODDS FROM PHOTO: ${JSON.stringify(id.grade_odds)}
${slab ? `PSA CERT LOOKUP: ${JSON.stringify(slab)}` : ""}
${listed?.note ? `SET CHECKLIST WARNING (from the price site's checklist — mention it in the summary): ${listed.note}` : ""}
SOLD-PRICE DATA: ${JSON.stringify(priceSummary(pc))}
${extras.yugioh ? `YU-GI-OH DATABASE: ${JSON.stringify(extras.yugioh)}` : ""}
${extras.onepiece ? `ONE PIECE TCGPLAYER PRICES: ${JSON.stringify(extras.onepiece)}` : ""}
WEB RESEARCH NOTES:
${notes}`,
    }],
    schema: CARD_REPORT,
  });

  const sources = [...(pc ? [{ title: pc.source + ": " + pc.title, url: pc.url }] : []), ...job.sources.values()].slice(0, 25);
  return {
    card,
    grade_odds: id.grade_odds,
    ...report,
    pricing: { ...report.pricing, pricecharting_url: pc?.url || null },
    price_guide: pc?.priceGuide || null,
    sales_volume_raw: pc?.salesVolume || null,
    history: pc?.history || null,
    slab,
    checklist: listed ? { set: listed.set, number: listed.number, note: listed.note, parallels: listed.parallels.slice(0, 30) } : null,
    sources,
    usage: job.finish(),
  };
}

// ================================================================== hottest cards

const HOT_LIST = O({
  market_summary: S("3-5 sentences on what is driving this market right now"),
  cards: A(
    O({
      rank: { type: "integer", description: "1 = hottest" },
      name: S("Specific card: year, set, player/character, number, parallel, grade if relevant. When several parallels of the same card are all hot, ONE entry that names them"),
      category: E(CAT_ENUM.filter((c) => c !== "other"), "Category"),
      why_hot: S("The concrete reason: performance, news, release, tournament results, price spike, sales volume"),
      recent_price: S("Recent sold price with grade, e.g. '$1,250 PSA 10 (Oct 14)'; 'unknown' if not in the notes"),
      price_change: S("Change over the period with numbers if known, e.g. '+38% in 7 days'; 'unknown' if not in the notes"),
      signal: E(["price_spike", "volume_spike", "news", "new_release", "tournament_meta", "milestone", "long_term_riser"], "Main signal"),
      opportunity: S("What a reseller could do: buy raw and grade, sell into the spike, wait for a dip, etc."),
      search_query: S("Sold-price database search: name + year + set + number + parallel, no grade words"),
      sources: A({ type: "integer" }, "The [n] source numbers in the notes that back this card (1-4 of them); empty if none"),
      evidence_date: SN("YYYY-MM-DD of the newest dated evidence for this card in the notes, or null"),
    }),
    "8-15 cards, ranked",
  ),
  watch_out: A(S("Item"), "Cards/segments cooling off or risky right now"),
});

// Where to look, per category: one targeted search each beats one broad search that skims every hobby.
const HOT_FOCUS = {
  baseball: "baseball cards — call-ups, breakout games, records, injuries and trades; the chase cards of new Topps / Bowman releases; prospect hype",
  basketball: "basketball cards — breakout games, rookies, awards races, injuries and trades; chase cards of new Panini / Topps releases",
  football: "football cards — breakout games, rookies, playoff races, injuries and trades; chase cards of new Panini / Topps releases",
  hockey: "hockey cards — rookies and Young Guns, breakout games, records, injuries; Upper Deck releases",
  soccer: "soccer cards — transfers, breakout players, tournaments; Topps / Panini releases",
  yugioh: "Yu-Gi-Oh! TCG cards — tournament meta and top decks (YCS, regionals), banlist changes, new set chase cards, TCGplayer market and buylist moves",
  onepiece: "One Piece TCG cards — new set releases and chase cards (alt arts, manga rares, SP), tournament results and the meta, TCGplayer prices",
  pokemon: "Pokémon TCG cards — new set chase cards, special illustration rares, reprints and sealed product, TCGplayer and graded sales",
};
const HOT_TRACKERS = "market trackers and communities (Card Ladder, Market Movers, 130point, PriceCharting, SportsCardsPro, TCGplayer, eBay sold listings, PSA, Reddit card subs, hobby YouTube)";

/**
 * Does the sold data back the claim? From the card's own sales page: the sales inside the period against the ones
 * before it, and the 1-month trend → { confirmed: true | false | null (no sales data), changePct, why, spark }.
 */
export function soldCheck(d, period, now = Date.now()) {
  const days = { daily: 2, weekly: 7, monthly: 30 }[period] || 7;
  const grade = ["Ungraded", "PSA 10"].find((g) => (d?.recentSales?.[g] || []).length) || Object.keys(d?.recentSales || {})[0] || (d?.trendPct?.Ungraded ? "Ungraded" : Object.keys(d?.trendPct || {})[0]) || "Ungraded";
  const rows = (d?.recentSales?.[grade] || []).filter((r) => Number.isFinite(Date.parse(r.date)) && r.price > 0);
  const cut = now - days * 86400000;
  const inside = rows.filter((r) => Date.parse(r.date) >= cut), before = rows.filter((r) => Date.parse(r.date) < cut);
  const avg = (l) => l.reduce((n, r) => n + r.price, 0) / l.length;
  const salesMove = inside.length && before.length ? Math.round(((avg(inside) - avg(before)) / avg(before)) * 1000) / 10 : null;
  const trend = d?.trendPct?.[grade]?.["1mo"] ?? null;
  const spark = (d?.history?.[grade] || d?.history?.Ungraded || []).slice(-12).map(([, v]) => v);
  const label = grade === "Ungraded" ? "raw" : grade;
  if (salesMove == null && trend == null) return { confirmed: null, changePct: null, why: "no sold data to check it against", grade: label, spark };
  const up = (salesMove != null && salesMove >= 10) || (trend != null && trend >= 10);
  const changePct = salesMove ?? trend;
  const why = salesMove != null
    ? `${label} sales in the last ${days === 2 ? "2 days" : days + " days"} average ${salesMove >= 0 ? "+" : ""}${salesMove}% vs the ones before${trend != null ? `; 1-month trend ${trend >= 0 ? "+" : ""}${trend}%` : ""}`
    : `1-month ${label} trend ${trend >= 0 ? "+" : ""}${trend}% (no sales inside the period)`;
  return { confirmed: up, changePct, why, grade: label, spark };
}

/**
 * The hot list without Google: your own watchlist and inventory, ranked by how much their real sold values moved.
 * For a key without search (Google's free tier) or when Google is down — numbers only, no news.
 */
export function trackedHotList({ category, period, trackedMovers = [], stockMovers = [], reason = "" }) {
  const seen = new Set();
  const cards = [...trackedMovers.map((m) => ({ ...m, from_: "watchlist" })), ...stockMovers.map((m) => ({ ...m, pct: Math.round(m.pct * 1000) / 10, from_: "inventory" }))]
    .filter((m) => m.pct > 0 && (category === "all" || !m.category || m.category === category))
    .filter((m) => !seen.has(String(m.name).toLowerCase()) && seen.add(String(m.name).toLowerCase()))
    .sort((a, b) => b.pct - a.pct)
    .slice(0, 15)
    .map((m, i) => ({
      rank: i + 1, name: m.grade && !String(m.name).includes(m.grade) ? `${m.name} ${m.grade}` : m.name, category: m.category || "other",
      why_hot: `Your ${m.from_}: sold value ${`$${m.from}`} → $${m.to} (+${m.pct}%) over ${PERIODS[period] || period}.`,
      recent_price: `$${m.to}`, price_change: `+${m.pct}%`, signal: "price_spike", opportunity: m.from_ === "inventory" ? "You own it — a good moment to list it." : "On your watchlist — check whether it's worth buying before it runs further.",
      search_query: m.name, sources: [], evidence_date: null, tracked: true,
    }));
  return {
    market_summary: `This list comes from your own tracked cards only — ${reason || "Google Search wasn't available"}. It ranks your watchlist and inventory by how much their real sold values rose ${PERIODS[period] || ""}; with Google Search it would also cover the whole market and the news behind each move.`,
    cards, watch_out: [], sources: [], tracked: true,
  };
}

export async function hotCards({ category, period, trackedMovers = [], stockMovers = [] }, { onEvent, signal }) {
  const job = new Job({ kind: "hot", onEvent, signal });
  const cats = category === "all" ? ["baseball", "basketball", "football", "yugioh", "onepiece"] : [category];
  // one targeted search per category for "all"; two angles (news, the market) for a single category
  const asks = category === "all"
    ? cats.map((c) => ({ label: CATEGORIES[c], focus: HOT_FOCUS[c], where: `news, new releases and ${HOT_TRACKERS}`, n: "4-6" }))
    : [{ label: `${CATEGORIES[category]} — the news`, focus: HOT_FOCUS[category], where: "news: games, results, injuries, trades, awards, records, releases, banlists", n: "6-8" }, { label: `${CATEGORIES[category]} — the market`, focus: HOT_FOCUS[category], where: HOT_TRACKERS + " — biggest sold-price and volume jumps", n: "6-8" }];
  job.step(`Searching Google for the hottest ${CATEGORIES[category]} (${period}) — ${asks.length} searches…`);
  const settled = await Promise.allSettled(asks.map((a) => job.generate({
    system: `You are a trading card market analyst. Today is ${today()}. Use Google Search. ${NO_INVENTING}`,
    parts: [{
      text: `Find the HOTTEST ${a.focus} over ${PERIODS[period]}: the specific cards with the biggest jumps in sold prices, sales volume and collector attention in that window. Search ${a.where}. Prefer evidence dated inside the window and give its date.
List ${a.n} specific cards (year, set, number, parallel) with the reason, any sold prices you found with dates, and the size of the move. Also note anything cooling off.
${trackedMovers.length ? `Our own watchlist moved like this over the period: ${JSON.stringify(trackedMovers.slice(0, 10))}` : ""}`,
    }],
    search: true,
    cite: true,
  }).then((text) => `=== ${a.label} ===\n${text}`)));
  if (signal?.aborted) throw new Error("Cancelled.");
  const notes = settled.filter((s) => s.status === "fulfilled").map((s) => s.value);
  if (!notes.length) {
    // no search at all (free-tier key, or Google down): the list from your own tracked cards, said plainly
    const reason = explainError(settled[0]?.reason);
    job.step(`No Google search this time — ${reason}`);
    job.step("Ranking your own tracked cards by their real sold-price moves instead…");
    return { ...trackedHotList({ category, period, trackedMovers, stockMovers, reason }), usage: job.finish() };
  }
  if (notes.length < asks.length) job.step(`${asks.length - notes.length} of the ${asks.length} searches didn't work — ranking from the rest.`);

  job.step("Ranking the list…");
  const hot = await job.generate({
    system: `Turn market research notes into a ranked hot-cards list. ${AUDIENCE} ${NO_INVENTING} The notes mark their sources as [n]; for each card list the [n] numbers that back it. Rank by the strength of the evidence — real sold prices and volume first, buzz last.`,
    parts: [{ text: `Period: ${period} (${PERIODS[period]}). Category: ${CATEGORIES[category]}. Today: ${today()}.\n\nNOTES:\n${notes.join("\n\n")}` }],
    schema: HOT_LIST,
  });
  for (const c of hot.cards || []) c.sources = [...new Set(c.sources || [])].map((n) => job.sourceList[n - 1]).filter(Boolean).slice(0, 4);

  // Each card checked against its own sold prices — confirmed moves rank above buzz.
  job.step("Checking real sold prices for each card…");
  await Promise.all(
    (hot.cards || []).slice(0, 15).map(async (c) => {
      try {
        const [top] = await pricecharting.search(c.search_query, 3, kindOf(c.category));
        if (!top) return void (c.sold = { confirmed: null, why: "no sales page found for it" });
        const d = await pricecharting.card(top.url, { withHistory: true });
        const lastSales = Object.entries(d.recentSales).map(([g, rows]) => ({ grade: g, ...rows[0] }));
        c.price_check = {
          matched: `${d.title} (${d.set})`,
          url: d.url,
          ungraded: d.priceGuide.Ungraded ?? null,
          psa10: d.priceGuide["PSA 10"] ?? null,
          trend_1mo: d.trendPct.Ungraded?.["1mo"] ?? d.trendPct["PSA 10"]?.["1mo"] ?? null,
          last_sale: lastSales.sort((a, b) => (a.date < b.date ? 1 : -1))[0] || null,
        };
        c.sold = soldCheck(d, period);
      } catch (err) {
        c.sold = { confirmed: null, why: /robot check/.test(err.message) ? "couldn't search the price site (it needs its API token — Settings)" : "the price check didn't work this time" };
      }
    }),
  );
  // confirmed by sold prices first, then no data either way, then the ones sold prices don't back; the model's order inside each
  const tier = (c) => (c.sold?.confirmed === true ? 0 : c.sold?.confirmed === false ? 2 : 1);
  hot.cards = (hot.cards || []).map((c, i) => ({ ...c, aiRank: c.rank ?? i + 1 })).sort((a, b) => tier(a) - tier(b) || a.aiRank - b.aiRank).map((c, i) => ({ ...c, rank: i + 1 }));
  return { ...hot, searches: notes.length, sources: [...job.sources.values()].slice(0, 30), usage: job.finish() };
}

// ================================================================== free questions

export async function ask({ question, history = [], cardContext = null }, { onEvent, signal }) {
  const job = new Job({ kind: "ask", onEvent, signal });
  job.step("Searching Google…");
  const ctx = [
    cardContext ? `The user is asking about this card report: ${JSON.stringify(cardContext).slice(0, 6000)}` : "",
    history.length ? `Earlier in this conversation:\n${history.map((h) => `Q: ${h.q}\nA: ${h.a}`).join("\n\n").slice(-6000)}` : "",
  ].filter(Boolean).join("\n\n");

  const raw = await job.generate({
    system: `You are a trading card research assistant for a small card business (sports cards, Yu-Gi-Oh, One Piece). Today is ${today()}.
Answer with current information from Google Search — don't rely on memory for prices, releases or news. ${NO_INVENTING}
Format the answer in Markdown (short headings, bullets, tables where useful). End with one line exactly like:
FOLLOWUPS: question one | question two | question three`,
    parts: [{ text: (ctx ? ctx + "\n\n" : "") + "Question: " + question }],
    search: true,
  });

  const m = raw.match(/\n?FOLLOWUPS:\s*(.+)\s*$/i);
  return {
    answer_markdown: (m ? raw.slice(0, m.index) : raw).trim(),
    follow_up_ideas: m ? m[1].split("|").map((s) => s.trim()).filter(Boolean).slice(0, 4) : [],
    sources: [...job.sources.values()].slice(0, 20),
    usage: job.finish(),
  };
}

// ================================================================== PSA slab check

const norm = (v) => String(v ?? "").toLowerCase().replace(/[^a-z0-9.]/g, "");

/** Compare what we read off the slab with what PSA has on file for that cert. */
export async function slabCheck(card) {
  const c = await psa.cert(card.cert_number);
  if (!c.found) return { verified: false, warning: "PSA has no record of this cert number — re-check the digits; if they're right, the slab may be fake.", cert: c };
  const mismatches = [];
  if (card.grade && norm(c.grade).replace(/[a-z]/g, "") && !norm(c.grade).includes(norm(card.grade))) mismatches.push(`grade: slab shows ${card.grade}, PSA says ${c.grade}`);
  if (card.year && c.year && !norm(c.year).includes(norm(card.year).slice(0, 4))) mismatches.push(`year: ${card.year} vs PSA ${c.year}`);
  if (card.card_number && c.cardNumber && norm(c.cardNumber) !== norm(card.card_number).replace(/^0+/, "") && norm(c.cardNumber) !== norm(card.card_number)) mismatches.push(`card #: ${card.card_number} vs PSA ${c.cardNumber}`);
  const subj = norm(card.player_or_character).slice(0, 6);
  if (subj && c.subject && !norm(c.subject).includes(subj)) mismatches.push(`subject: ${card.player_or_character} vs PSA ${c.subject}`);
  let pop = null, images = null;
  try {
    pop = await psa.population(c.specId);
  } catch {
    /* population is a bonus */
  }
  try {
    images = await psa.images(c.certNumber);
  } catch {
    /* photos are a bonus */
  }
  return {
    images,
    verified: mismatches.length === 0,
    warning: mismatches.length ? "What's on the slab doesn't match PSA's record — could be a misread photo, or a fake/re-labelled slab. Check the cert on psacard.com." : null,
    mismatches,
    cert: c,
    population: pop,
  };
}

// ================================================================== lot / binder page

const LOT_ID = O({
  cards: A(
    O({
      position: S("Where it is, e.g. 'top row, 2nd' or 'photo 2'"),
      name: S("Year + set + player/character + number + parallel"),
      category: E(CAT_ENUM, "Category"),
      grade: S("'Raw', or the slab grade like 'PSA 10' / 'BGS 9.5'"),
      price_search: S("Sold-price database search: name + year + set + number + parallel, no grade words"),
      condition_note: S("Very short condition note for raw cards ('looks clean', 'corner wear'); '' for slabs"),
      confidence: E(["high", "medium", "low"], "How sure the identification is"),
      photo: { type: "integer", description: "Which photo the card is in (1 = the first photo)" },
      box: { type: "array", items: { type: "integer" }, description: "Where the whole card (the whole slab, for graded cards) is in that photo: [ymin, xmin, ymax, xmax], each 0-1000" },
      cert: S("The certification number printed on a slab label (digits only); '' for raw cards or when it can't be read"),
    }),
    "Every card you can see, up to 40",
  ),
  unreadable: { type: "integer", description: "How many cards were visible but couldn't be identified" },
  notes: S("Anything the buyer should know (damage, possible reprints, duplicates)"),
});

// [ymin, xmin, ymax, xmax] in 0-1000, ordered and in range — or null when the model gave no usable box.
function cleanBox(b) {
  if (!Array.isArray(b) || b.length !== 4 || !b.every((v) => Number.isFinite(+v))) return null;
  const [y0, x0, y1, x1] = b.map((v) => Math.min(1000, Math.max(0, Math.round(+v))));
  const box = [Math.min(y0, y1), Math.min(x0, x1), Math.max(y0, y1), Math.max(x0, x1)];
  return box[2] - box[0] >= 20 && box[3] - box[1] >= 20 ? box : null;
}

const PICK_MANY = O({
  matches: A(O({ card: { type: "integer", description: "Card index" }, match_index: { type: ["integer", "null"], description: "Matching candidate index or null" } }), "One entry per card"),
});

export async function lotLookup({ images = [], text = "" }, { onEvent, signal }) {
  const job = new Job({ kind: "lot", onEvent, signal });
  job.step(images.length > 1 ? `Reading every card in ${images.length} photos…` : "Reading every card in the photo…");
  const parts = [];
  images.forEach((img, i) => {
    parts.push({ text: `Photo ${i + 1}:` });
    parts.push({ inlineData: { mimeType: img.mediaType, data: img.data } });
  });
  parts.push({ text: `Identify every card in these photos (a lot, binder page, pile, or scans of single cards).${text?.trim() ? " Extra info: " + text.trim() : ""}` });
  const lot = await job.generate({
    system: `You identify trading cards in photos of lots, binder pages, piles and scanner output for a card dealer. Today is ${today()}. A photo may hold one card or many. List every card you can see, photo by photo, left to right, top to bottom, with the photo it is in and a tight box around the whole card (the whole slab for graded cards) so it can be cut out as its own picture. Read numbers, parallels and slab labels (including the cert number) carefully; mark confidence honestly.`,
    parts,
    schema: LOT_ID,
  });
  const cards = (lot.cards || []).slice(0, 40).map((c) => ({ ...c, photo: Math.min(Math.max(1, c.photo || 1), images.length || 1), box: cleanBox(c.box), cert: String(c.cert || "").replace(/\D/g, "") }));
  job.step(`Found ${cards.length} cards — looking up sold prices…`);
  await checkCerts(cards, job);
  const rows = await priceCards(cards, job);
  const priced = rows.filter((r) => r.value != null);
  return {
    cards: rows,
    unreadable: lot.unreadable || 0,
    notes: lot.notes,
    total: Math.round(priced.reduce((n, r) => n + r.value, 0) * 100) / 100,
    priced: priced.length,
    usage: job.finish(),
  };
}

const titleCase = (s) => String(s || "").toLowerCase().replace(/\b([a-z])([a-z']*)/g, (_, a, b) => a.toUpperCase() + b).replace(/\b(Rc|Psa|Bgs|Sgc|Cgc|Dna|Ssp|Sp)\b/g, (w) => w.toUpperCase());

/**
 * PSA slabs with a readable cert: PSA's own record is the exact card and grade (free, with the PSA token).
 * A grade read off the label that disagrees with PSA's record is flagged, and PSA's is used.
 */
async function checkCerts(cards, job) {
  if (!psa.hasToken()) return;
  const slabs = cards.filter((c) => c.cert?.length >= 6 && /^PSA\b/i.test(c.grade));
  if (!slabs.length) return;
  job.step(`Checking ${slabs.length} PSA cert number${slabs.length === 1 ? "" : "s"} with PSA…`);
  await Promise.all(slabs.map(async (c) => {
    try {
      const r = await psa.cert(c.cert);
      if (!r.found) return void (c.certNote = "PSA has no record of this cert number — check the slab (a misread digit, or not a real PSA slab)");
      const num = String(r.grade || "").match(/(\d+(\.\d)?)\s*$/)?.[1];
      const psaGrade = num ? `PSA ${num}` : c.grade;
      const name = titleCase([r.year, r.brand, r.subject, r.cardNumber ? "#" + r.cardNumber : "", r.variety].filter(Boolean).join(" "));
      c.certNote = psaGrade !== c.grade ? `The label was read as ${c.grade}; PSA's record says ${psaGrade} — using PSA's` : "✓ Card and grade match PSA's record";
      Object.assign(c, { name: name || c.name, grade: psaGrade, price_search: [r.year, r.brand, r.subject, r.cardNumber, r.variety].filter(Boolean).join(" ") || c.price_search, confidence: "high", certUrl: r.url, certVerified: true });
    } catch {
      /* PSA down or out of calls: keep what was read off the label */
    }
  }));
}

/**
 * A set code (OP04-019, LOB-EN001) names exactly one set, so when the price page is that code, its set name wins over
 * the reader's (11/5: a PSA 10 OP04-019 was read as "Kingdom of Ruin"; OP04 is Kingdoms of Intrigue). → new details or null
 */
export function pageSet(details, page) {
  const code = details?.number;
  if (!code || !page?.set || !/^[A-Z0-9]{2,6}-[A-Z]{0,3}\d{1,4}[A-Z]?$/i.test(code)) return null;
  if (numKey(parseEntry(page.title)?.number) !== numKey(code) || page.set === details.set) return null;
  return { ...details, set: page.set };
}

/** Each card → its exact sold-price page (parallels must match) → value at its grade. */
async function priceCards(cards, job) {
  const candidates = await Promise.all(cards.map((c) => (c.price_search ? pricecharting.search(withLeague(c.price_search, c), 8, kindOf(c.category)).catch(() => []) : [])));
  let picks = [];
  if (candidates.some((l) => l.length)) {
    job.step("Matching each card to its exact price page…");
    const listing = cards
      .map((c, i) => `CARD ${i}: ${c.name} (${c.grade})\n${candidates[i].map((x, j) => `  ${j}: ${x.name} | ${x.set}`).join("\n") || "  (no candidates)"}`)
      .join("\n");
    picks = (await job.generate({
      system: "Match each trading card to the correct price-database entry. Parallels/variants must match exactly; base cards match base entries. Use null when nothing matches.",
      parts: [{ text: listing }],
      schema: PICK_MANY,
      effort: "low",
    })).matches || [];
  }
  return Promise.all(
    cards.map(async (c, i) => {
      const pick = picks.find((p) => p.card === i);
      const chosen = Number.isInteger(pick?.match_index) ? candidates[i][pick.match_index] : null;
      let value = null, url = null, matched = null, volume = null, details = null;
      if (chosen) {
        try {
          const d = await pricecharting.card(chosen.url);
          value = pricecharting.valueAtGrade(d, c.grade);
          url = d.url;
          matched = `${d.title} (${d.set})`;
          volume = Object.values(d.salesVolume || {})[0] || null;
          details = pageSet(c.details, d);
        } catch {
          /* leave unpriced */
        }
      }
      return { ...c, value, url, matched, volume, ...(details ? { details, name: nameOf(details) || c.name } : {}) };
    }),
  );
}

// ================================================================== bulk scan: find the cards, then read each one up close
// One picture of a page squeezes every card into a fraction of the image the model sees, which is where card
// numbers, serial stamps and parallels get lost. So a scan is two steps: a quick pass that only finds the
// cards, then each card cut out at full resolution (with its back, when scanned) and read on its own.

// What can spoil a card's close-up, caught while the cards are still on the table (the phone asks for a retake).
export const PHOTO_PROBLEMS = ["none", "glare", "blurry", "cut_off", "too_small", "covered"];
const HOLDERS = ["none", "sleeve", "toploader", "one_touch", "slab", "binder_page"];
const LOCATE = O({
  cards: A(O({
    photo: { type: "integer", description: "Which photo it is in (1 = the first)" },
    box: { type: "array", items: { type: "integer" }, description: "[ymin, xmin, ymax, xmax] around the whole card — the whole slab or holder if it's in one — each 0-1000" },
    problem: E(PHOTO_PROBLEMS, "What would stop the card's name, number or parallel being read from this photo: glare over the card, blurry, cut off by the edge, too small in the photo, covered by something; none if it reads fine"),
    holder: E(HOLDERS, "What the card is in"),
  }), "Every trading card in the photos"),
});

/** A page's cards in rows, top to bottom, each row left to right. */
export function readingRows(boxes) {
  const cy = (b) => (b[0] + b[2]) / 2, cx = (b) => (b[1] + b[3]) / 2;
  const sorted = [...boxes].sort((a, b) => cy(a) - cy(b));
  const rows = [];
  for (const b of sorted) {
    const row = rows.find((r) => Math.abs(cy(r[0]) - cy(b)) < (r[0][2] - r[0][0]) / 2);
    row ? row.push(b) : rows.push([b]);
  }
  return rows.map((r) => r.sort((a, b) => cx(a) - cx(b)));
}
/** Reading order for a page: rows top to bottom, left to right within a row. */
export const readingOrder = (boxes) => readingRows(boxes).flat();

export async function locateCards({ images = [] }, { onEvent, signal }) {
  const job = new Job({ kind: "scan-find", onEvent, signal });
  job.step(`Finding the cards in ${images.length} picture${images.length === 1 ? "" : "s"}…`);
  const parts = [];
  images.forEach((img, i) => {
    parts.push({ text: `Photo ${i + 1}:` });
    parts.push({ inlineData: { mimeType: img.mediaType, data: img.data } });
  });
  parts.push({ text: "Find every trading card in these photos." });
  const r = await job.generate({
    system: "You find trading cards in scans and photos so each one can be cut out as its own picture. Give a tight box around each whole card (around the whole slab, toploader or one-touch when the card is in one). Fronts and backs both count as cards. Include a card cut off by the edge of the photo and mark it cut_off. For each card say honestly if glare, blur, size or something covering it would stop its name, number or parallel being read — the person can retake it while it is still on the table.",
    parts,
    schema: LOCATE,
    effort: "low",
  });
  return { photos: placeCards(images.length, r.cards), usage: job.finish() };
}

/**
 * The finder's answer → per photo, the boxes in reading order and a note for each card (what spoils its photo, what
 * it's in, where it sits on the page: "row 2, card 3" — the way a binder page is counted).
 */
export function placeCards(photoCount, cards = []) {
  const found = Array.from({ length: photoCount }, () => []);
  for (const c of cards || []) {
    const box = cleanBox(c.box);
    const list = found[(c.photo || 1) - 1];
    if (box && list && list.length < 40) list.push({ box, problem: PHOTO_PROBLEMS.includes(c.problem) ? c.problem : "none", holder: HOLDERS.includes(c.holder) ? c.holder : "none" });
  }
  return found.map((list, i) => {
    const rows = readingRows(list.map((x) => x.box));
    const placed = rows.flatMap((row, r) => row.map((box, k) => ({ ...list.find((x) => x.box === box), position: list.length > 1 ? `row ${r + 1}, card ${k + 1}` : "" })));
    return { photo: i + 1, boxes: placed.map((x) => x.box), notes: placed.map(({ problem, holder, position }) => ({ problem, holder, position })) };
  });
}

// The condition of a raw card from its photos, in the inventory's own scale (lib/store.js) — the bulk scan and the
// pre-grade check both ask for exactly these.
const CONDITION_FIELDS = {
  condition: E([...CONDITIONS, "n/a"], "RAW cards: the condition from the pictures — NM looks fresh from the pack, LP minor wear, MP clear wear, HP heavy wear, DMG creases/tears. n/a for slabs"),
  corners: E([...CONDITION_PARTS.corners, "n/a"], "RAW cards: the worst corner you can see; n/a for slabs or when the photo can't show it"),
  edges: E([...CONDITION_PARTS.edges, "n/a"], "RAW cards: the edges; n/a for slabs or when the photo can't show it"),
  surface: E([...CONDITION_PARTS.surface, "n/a"], "RAW cards: the surface; n/a for slabs or when glare hides it"),
  centering: SN("RAW cards: front centering from the borders, written like '55/45 L/R · 60/40 T/B' (the bigger side first); null for slabs, borderless cards or when the photo is at an angle"),
  psa10_pct: N("RAW cards: estimated % chance of a PSA 10 from what the photos show (most raw cards are not 10s); null for slabs"),
  psa9_pct: N("RAW cards: estimated % chance of a PSA 9; null for slabs"),
};
// the same identity fields as a single-card lookup (one definition of what a card is), plus scan-only fields
const SCAN_CARD = O({
  card: { type: "integer", description: "Which card: the N in 'Card N'" },
  ...CARD_ID.card.properties,
  price_search: S("Sold-price database search: year + set + player/character + card number + parallel words; no grade words"),
  parallel_check: SN("When the parallel/variant can't be confirmed from these pictures (chrome base vs refractor, foil vs non-foil, the colour of a border, 1st Edition stamp), what exactly to check by eye; null when sure"),
  sticker_price: N("The seller's asking price when a price sticker or a handwritten price label is on the card's holder, sleeve, top loader or slab: the dollars as a number ('$40' → 40). null when there is no price label, or it isn't one price for this one card ('2/$5') — never a guess, never the grade, a serial number or the cert number"),
  ...CONDITION_FIELDS,
});
const SCAN_RULES = `
Each card has its own close-up, and its back when there is one (backs show the card number, year, set and often the
parallel or "Refractor"). Read the slab label exactly: company, the grade number and its words (e.g. NM-MT 8 = 8), the
cert number; a raw card has no grade (null) — never guess one. Name a parallel only when the pictures show it (rainbow
sheen, coloured border, the word on the back, a stamped serial); otherwise call it base and fill parallel_check.
Read stamped serial numbers digit by digit ('23/99'). One entry per card, numbered as given — never merge or skip one.
For raw cards judge condition, centering and the PSA odds from what the photos really show — be conservative (most
raw cards are not gem mint) and use n/a / null when glare or the angle hides it.
A price sticker or a handwritten price on the holder, sleeve or slab is the seller's asking price: its dollars go in
sticker_price (null when there is none) — it is never part of the card's name, number, serial or grade.`;

const GRADE_WORDS = /\b(PSA|BGS|SGC|CGC|TAG|HGA|BECKETT)\s*(DNA\s*)?\d+(\.\d)?\b/gi;
const blank = (v) => v == null || /^(null|none|n\/a|base|-)?$/i.test(String(v).trim());

/** One model answer → the card as the app keeps it: display name, "PSA 8"-style grade, tags, details. */
export function normalizeRead(c, k) {
  if (!c) return { photo: k, name: "Couldn't read this card — check it", category: "other", grade: "Raw", confidence: "low", condition_note: "", price_search: "", cert: "", tags: [], details: {} };
  const company = blank(c.grading_company) || /^raw$/i.test(c.grading_company) ? "" : String(c.grading_company).trim().toUpperCase();
  const num = String(c.grade ?? "").match(/\d+(\.\d)?/)?.[0];
  const grade = company ? `${company}${num ? " " + num : ""}` : "Raw";
  const year = blank(c.year) ? "" : String(c.year).trim();
  const set = blank(c.brand_set) ? "" : String(c.brand_set).trim();
  const number = blank(c.card_number) ? "" : String(c.card_number).trim().replace(/^#/, "");
  const parallel = blank(c.parallel_or_variant) ? "" : String(c.parallel_or_variant).trim();
  const serial = blank(c.serial_number) ? "" : String(c.serial_number).trim().replace(/^#/, "");
  const name = [set.startsWith(year) ? "" : year, set, blank(c.player_or_character) ? "" : c.player_or_character, number ? "#" + number : "", parallel, serial, c.rookie ? "RC" : "", c.autograph ? "Auto" : "", c.memorabilia ? "Relic" : ""]
    .filter(Boolean).join(" ").replace(/\s+/g, " ").trim() || String(c.name || "").replace(GRADE_WORDS, "").replace(/\s+/g, " ").trim() || "Unnamed card";
  const wnba = leagueOf({ set, team: blank(c.team) ? "" : c.team, name: c.name }, c.category || "other") === "WNBA";
  const tags = [c.rookie && "rookie", c.autograph && "auto", c.memorabilia && "relic", serial && "numbered", wnba && "wnba", parallel && parallel.toLowerCase().slice(0, 30)].filter(Boolean);
  return {
    photo: k, name, category: c.category || "other", grade,
    confidence: c.identification_confidence || "medium",
    condition_note: blank(c.condition_notes) ? "" : c.condition_notes,
    price_search: c.price_search || c.search_query || name,
    cert: String(c.cert_number || "").replace(/\D/g, ""),
    parallel_check: blank(c.parallel_check) ? null : c.parallel_check,
    id_notes: c.identification_notes || "",
    tags,
    details: { year, set, player: blank(c.player_or_character) ? "" : String(c.player_or_character).trim(), number, parallel, serial, team: blank(c.team) ? "" : String(c.team).trim(), rookie: Boolean(c.rookie), autograph: Boolean(c.autograph), relic: Boolean(c.memorabilia), company, gradeRead: c.grade ?? null },
    condition: company ? null : scanCondition(c),
    // 3.30: the dealer's price sticker, when the picture shows one — the card's Sticker in inventory
    sticker: Number.isFinite(+c.sticker_price) && +c.sticker_price > 0 && +c.sticker_price < 100000 ? Math.round(+c.sticker_price * 100) / 100 : null,
  };
}

/**
 * A raw card's condition as the reader saw it, in the inventory's own fields (scale, corners, edges, surface,
 * centering) — so "What to grade next" and the website use it — marked as a photo estimate with its PSA odds.
 */
export function scanCondition(c) {
  const pick = (v, list) => (list.includes(v) ? v : "");
  const pct = (v) => (Number.isFinite(+v) && v !== null && v !== "" ? Math.max(0, Math.min(100, Math.round(+v))) : null);
  const out = {
    scale: pick(c.condition, CONDITIONS),
    corners: pick(c.corners, CONDITION_PARTS.corners),
    edges: pick(c.edges, CONDITION_PARTS.edges),
    surface: pick(c.surface, CONDITION_PARTS.surface),
    centering: blank(c.centering) ? "" : String(c.centering).trim().slice(0, 40),
  };
  if (!Object.values(out).some(Boolean)) return null;
  const p10 = pct(c.psa10_pct), p9 = pct(c.psa9_pct);
  out.notes = `Estimated from the ${c.from || "scan"} photo${p10 != null ? ` · PSA 10 ~${p10}%` : ""}${p9 != null ? ` · PSA 9 ~${p9}%` : ""}`;
  return out;
}

// ================================================================== checklist check
// The reader can misread a card number or name a parallel the set never had; the price site's checklist
// (every entry for that card number in that set) can't. A mismatch is flagged for a person to look at.

const WORDS = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean);
const PARALLEL_NOISE = new Set(["prizm", "prizms", "refractor", "refractors", "parallel", "variation", "foil", "holo"]);
const SET_STOP = new Set(["the", "of", "and", "cards", "card", "set", "series", "trading"]);
const SPORT_WORD = new Set(["baseball", "basketball", "football", "hockey", "soccer"]);
// The WNBA's teams by the nickname a card prints (2026: 15 teams). A basketball card from one of them is a WNBA card.
const WNBA_TEAMS = new Set(["dream", "sky", "sun", "wings", "fever", "aces", "sparks", "lynx", "liberty", "mercury", "storm", "mystics", "valkyries", "tempo", "fire"]);
/**
 * "WNBA" for a WNBA card — its set or name says so, its sales page is a WNBA set, or its team is a WNBA team — else "".
 * WNBA cards are basketball cards with sets of their own on the price sites ("2024 Panini Prizm WNBA") and their own
 * section on the website. d = the card's facts ({ set, team, name }); extra = more text to look in (its sales page).
 */
export function leagueOf(d = {}, category = "basketball", extra = "") {
  if (category && category !== "basketball") return "";
  if (/\bwnba\b/i.test(`${d.set || ""} ${d.name || ""} ${extra || ""}`)) return "WNBA";
  return WNBA_TEAMS.has(WORDS(d.team).pop() || "") ? "WNBA" : "";
}
/** A price-site search for a WNBA card names the league (its sets are "… WNBA"; without it the NBA set of the same name wins). */
const withLeague = (q, c) => (q && leagueOf({ ...c.details, name: c.name }, c.category) === "WNBA" && !/\bwnba\b/i.test(q) ? `${q} WNBA` : q);
// the versions that look like the base card in a flat photo
const LOOKS_LIKE_BASE = /^(silver( prizm)?|refractor|holo( prizm)?|silver holo)$/i;

/** "Victor Wembanyama [Silver] #136" or "Monkey.D.Luffy [Alternate Art] OP05-119" → { player, parallel, number } */
export function parseEntry(name) {
  const m = String(name || "").match(/^(.*?)\s*(?:\[([^\]]*)\])?\s*(?:#\s*([\w.-]+)|([A-Z0-9]{2,6}-[A-Z]{0,3}\d{1,4}[A-Z]?))\s*$/);
  return m ? { player: m[1].trim(), parallel: (m[2] || "").trim(), number: m[3] || m[4] } : null;
}
// #036 = #36, LOB-EN001 = LOB-001
const numKey = (x) => String(x || "").toLowerCase().replace(/^#/, "").replace(/-(en|e)(?=\d)/, "-").replace(/(^|\D)0+(?=\d)/g, "$1");
const lastName = (s) => WORDS(s).filter((w) => !["jr", "sr", "ii", "iii", "iv"].includes(w)).pop() || "";
const playerMatches = (read, listed) => !lastName(read) || WORDS(listed).includes(lastName(read));
/**
 * Is the read parallel a version the checklist lists? "Silver Prizm" = [Silver]; "Gold" = [Gold Sparkle] (less
 * specific is fine); "Gold Shimmer" ≠ [Gold] (a word the listing doesn't have); "Refractor" = [Refractor] only.
 */
export function parallelMatches(read, listed) {
  const sig = (s) => WORDS(s).filter((w) => !PARALLEL_NOISE.has(w) && !/^\d+$/.test(w));
  const A = sig(read), B = sig(listed);
  if (!A.length || !B.length) return WORDS(read).filter((w) => !/^\d+$/.test(w)).join(" ") === WORDS(listed).join(" ");
  return A.every((w) => B.includes(w));
}

// words a price search carries that never name a set (the grade, the grader, a rookie mark)
const NOT_A_SET = new Set(["psa", "bgs", "bvg", "sgc", "cgc", "csg", "tag", "gem", "mint", "mt", "rc", "rookie"]);
/** The price-site entries of the card's own set — the closest set name wins (2023 Panini Prizm, not 2023 Panini Prizm
 * Draft Picks or the Japanese printing); with a number, only that number's entries. An insert's name the reader put in
 * its price search but not in the set ("My House") picks that insert's set: the price site lists each insert as a set
 * of its own, all sharing card numbers (11/15: a PSA 10 Wembanyama My House #6 was checked against Splash #6). */
function setEntries(card, entries, number) {
  const d = card?.details || {};
  const year = String(d.year || "").match(/\d{4}/)?.[0] || "";
  const want = WORDS(d.set).filter((w) => !SET_STOP.has(w) && w !== year);
  const known = new Set([...want, ...WORDS(d.player), ...WORDS(d.parallel), ...WORDS(d.team)]);
  const seen = [...new Set(WORDS(card?.price_search))].filter((w) => !known.has(w) && !/^\d+$/.test(w) && !SET_STOP.has(w) && !SPORT_WORD.has(w) && !NOT_A_SET.has(w));
  const sport = SPORT_WORD.has(card.category) ? card.category : null;
  const wnba = leagueOf({ ...d, name: card.name }, card.category) === "WNBA";
  const found = [];
  for (const e of entries || []) {
    const p = parseEntry(e.name);
    if (!p || (number && numKey(p.number) !== numKey(number))) continue;
    const setW = WORDS(e.set);
    if (year && /\b(19|20)\d{2}\b/.test(e.set) && !setW.includes(year)) continue;
    if (sport && setW.some((w) => SPORT_WORD.has(w)) && !setW.includes(sport)) continue;
    if (card.category === "basketball" && (wnba ? !setW.includes("wnba") : d.team && setW.includes("wnba"))) continue;
    const hit = want.filter((w) => setW.includes(w)).length;
    if (want.length && hit / want.length < 0.6) continue;
    const price = parseFloat(String(e.ungraded || "").replace(/[^0-9.]/g, "")); // the raw price the search shows
    const insert = setW.filter((w) => seen.includes(w)).length;
    found.push({ ...p, set: e.set, price: Number.isFinite(price) ? price : null, hit, insert, extra: setW.filter((w) => !want.includes(w) && !seen.includes(w) && w !== year && w !== "wnba" && !SET_STOP.has(w) && !SPORT_WORD.has(w)).length });
  }
  if (!found.length) return [];
  const best = Math.max(...found.map((x) => x.hit));
  const top = found.filter((x) => x.hit === best);
  const most = Math.max(...top.map((x) => x.insert));
  const fewest = Math.min(...top.filter((x) => x.insert === most).map((x) => x.extra));
  return top.filter((x) => x.insert === most && x.extra === fewest);
}

/**
 * A card read without its number (a front-only scan — the number is on the back): when the player has exactly one
 * card number in that set on the price site (base and parallels share it; inserts are sets of their own there), that's it.
 * entries = price-site search results for year + set + player. → the number, or null when it can't be told.
 */
export function numberFromChecklist(card, entries) {
  const d = card?.details || {};
  if (d.number || !d.player || !(d.set || d.year)) return null;
  const mine = setEntries(card, entries, null).filter((x) => playerMatches(d.player, x.player));
  const nums = [...new Set(mine.map((x) => numKey(x.number)))];
  return nums.length === 1 ? mine[0].number : null;
}

/**
 * One read card against its set's checklist. entries = price-site search results for that set + number.
 * → null when the set/number isn't found (no verdict — never a false alarm), else
 *   { set, number, players, parallels, note } — note is set only when something doesn't add up, or when the read
 *   version fits several listed ones ("Red" = Red, Red Ice, Red Wave…: they sell for very different prices).
 */
export function checklistCheck(card, entries) {
  const d = card?.details || {};
  if (!d.number || !(d.set || d.year)) return null;
  const inSet = setEntries(card, entries, d.number);
  if (!inSet.length) return null;
  const set = inSet[0].set;
  const players = [...new Set(inSet.map((x) => x.player))];
  const theirs = d.player ? inSet.filter((x) => playerMatches(d.player, x.player)) : inSet;
  const out = { set, number: d.number, players, parallels: [...new Set(inSet.map((x) => x.parallel || "Base"))].slice(0, 60), note: null };
  if (d.player && !theirs.length) {
    out.note = `Checklist: #${d.number} in ${set} is ${players.slice(0, 2).join(" / ")}, not ${d.player} — check the number and the player.`;
  } else if (!d.parallel) {
    // read as the base card, but the set has a Silver / Refractor / Holo of it: in a flat photo they look alike (the
    // shine only shows when the card is tilted), so only a person can settle it — flagged when it's worth the look
    // — except in a graded slab: its label prints the parallel ("MY HOUSE-HOLO"), so a label read as the base is the base
    const twin = theirs.find((x) => LOOKS_LIKE_BASE.test(x.parallel || ""));
    const base = theirs.find((x) => !x.parallel);
    const slabbed = /^(PSA|BGS|BVG|SGC|CGC|CSG|TAG)\s*\d/i.test(card.grade || "");
    if (twin && !slabbed && (!(twin.price > 0) || (twin.price >= 5 && !(base?.price > 0 && twin.price < base.price * 2)))) {
      const worth = twin.price > 0 ? ` (~$${Math.round(twin.price)} raw${base?.price > 0 ? ` vs ~$${Math.round(base.price)} for the base` : ""})` : "";
      out.note = `Checklist: #${d.number} in ${set} also comes as ${twin.parallel}${worth}, which looks like the base in a photo — tilt the card under a light (it shines rainbow) and fix it if so.`;
      out.lookalike = true; // a person's check: a second look at the same flat photo can't settle it
    }
  } else {
    const listed = [...new Set(theirs.map((x) => x.parallel).filter(Boolean))];
    const fits = listed.filter((p) => parallelMatches(d.parallel, p));
    if (!fits.length) {
      out.note = `Checklist: no "${d.parallel}" version of #${d.number} is listed for ${set}${listed.length ? ` (listed: ${listed.slice(0, 8).join(", ")}${listed.length > 8 ? "…" : ""})` : ""} — check the parallel.`;
    } else if (fits.length > 1) {
      out.note = `Checklist: "${d.parallel}" fits ${fits.length} versions of #${d.number} in ${set} (${fits.slice(0, 6).join(", ")}${fits.length > 6 ? "…" : ""}) and they sell for different prices — check which one.`;
      out.ambiguous = true;
    }
  }
  return out;
}

/** Each card → its checklist verdict (searches run alongside the price lookups; one search per query). A sports
 * card read without its number gets it from the set's checklist first ({ numberFrom: "checklist" }). */
async function checkChecklist(cards) {
  const searches = new Map();
  const find = (q, kind) => {
    if (!searches.has(q)) searches.set(q, pricecharting.search(q, 60, kind).catch(() => []));
    return searches.get(q);
  };
  return Promise.all(cards.map(async (c) => {
    try {
      const kind = kindOf(c.category);
      let d = c.details || {}, numberFrom = null;
      if (!d.number && kind === "sports" && d.player && (d.set || d.year)) {
        const n = numberFromChecklist(c, await find(withLeague([d.year, d.set, d.player].filter(Boolean).join(" "), c), kind));
        if (n) (d = { ...d, number: n }), (numberFrom = "checklist");
      }
      if (!d.number) return null;
      const q = kind !== "sports" && /-/.test(d.number) ? d.number : withLeague([d.year, d.set, d.number].filter(Boolean).join(" "), c);
      const ck = checklistCheck({ ...c, details: d }, await find(q, kind));
      return ck && numberFrom ? { ...ck, numberFrom } : ck;
    } catch {
      return null;
    }
  }));
}

/** A checklist verdict onto its read card: the number it found (a front-only scan), and the verdict itself. */
function applyChecklist(c, ck) {
  if (!ck) return { ...c, checklist: null };
  const out = { ...c, checklist: c.certVerified ? { ...ck, note: null } : ck }; // PSA's own record outranks the checklist (it names the card its own way)
  if (ck.numberFrom && !c.details?.number) {
    out.details = { ...c.details, number: ck.number };
    out.name = nameOf(out.details) || c.name;
  }
  return out;
}

/**
 * Close read: each card's own picture (and back) → identity, PSA check, checklist check, price.
 * cards: [{ front, back? }]; hints: this shop's past corrections ("parallel was read as base but it was Silver").
 */
export async function readCards({ cards = [], hints = [] }, { onEvent, signal }) {
  const job = new Job({ kind: "scan-read", onEvent, signal });
  job.step(`Reading ${cards.length} card${cards.length === 1 ? "" : "s"} up close…`);
  const parts = [];
  cards.forEach((c, i) => {
    parts.push({ text: `Card ${i + 1} — front:` });
    parts.push({ inlineData: { mimeType: c.front.mediaType, data: c.front.data } });
    if (c.back) {
      parts.push({ text: `Card ${i + 1} — back:` });
      parts.push({ inlineData: { mimeType: c.back.mediaType, data: c.back.data } });
    }
  });
  parts.push({ text: `Identify each of these ${cards.length} cards.` });
  const learned = hints.length ? `\nThis shop has corrected these readings before — look twice at the same things:\n- ${hints.join("\n- ")}` : "";
  const out = await job.generate({ system: ID_SYSTEM + SCAN_RULES + learned, parts, schema: O({ cards: A(SCAN_CARD, "One entry per card, in the order given") }), detail: true });
  const byNum = new Map((out.cards || []).map((c) => [c.card, c]));
  const read = cards.map((_, i) => normalizeRead(byNum.get(i + 1), i + 1));
  // Google's backup models misread parallels with full confidence (11/5: base and Silver swapped, a Red Ice called Red,
  // each "sure"), so their reads are marked for a check by eye and get no second look from a backup either
  const backup = job.lastModel !== MODEL ? job.lastModel : null;
  if (backup) {
    job.step(`Read by ${backup} because Google's main reader is overloaded — backup readers get parallels wrong, so each card is marked for a check by eye (or scan them again later).`);
    read.forEach((c) => Object.assign(c, { readBy: backup, confidence: c.confidence === "high" ? "medium" : c.confidence }));
  }
  job.step("Looking up sold prices and checking each card against its set's checklist…");
  await checkCerts(read, job);
  const [priced, lists] = await Promise.all([priceCards(read, job), checkChecklist(read)]);
  const rows = priced.map((c, i) => applyChecklist(c, lists[i]));
  // the unsure ones get a second, closer look — with the set's real list of versions to choose from
  const changed = backup ? [] : await lookTwice(rows, cards, job, signal);
  if (changed.length) {
    const again = changed.map((i) => rows[i]);
    const [repriced, recheck] = await Promise.all([priceCards(again, job), checkChecklist(again)]);
    changed.forEach((i, k) => (rows[i] = applyChecklist(repriced[k], recheck[k])));
  }
  // a sure second look that kept one of several look-alike versions (picked from the list) settles the question
  rows.forEach((c, i) => c.lookedTwice?.sure && c.checklist?.ambiguous && !changed.includes(i) && (rows[i] = { ...c, checklist: { ...c.checklist, note: null, ambiguous: false } }));
  return { cards: rows, usage: job.finish() };
}

// ================================================================== pre-grade check
// Before cards go to the grader: each card's own photos (front + back) looked at the way a grader would — centering
// from the borders, corners, edges, surface — so a likely 7 isn't sent at $80 a card.

const PRECHECK = O({
  cards: A(O({
    card: { type: "integer", description: "Which card: the N in 'Card N'" },
    ...CONDITION_FIELDS,
    worst_flaw: S("The one thing most likely to cost it a grade (e.g. 'top-left corner soft', '65/35 left to right', 'print line across the front'), or 'none seen'"),
  }), "One entry per card, in the order given"),
});

/**
 * Type a card on the phone (3.26, Joseph: "if I type in Topps 2025 cooper flag it should display a bunch of options and I
 * should be able to select it"). The options are the price guide's own cards (its search already forgives a
 * misspelling like "flag" for Flagg) — real pages with their raw price, never made up. When the guide finds fewer
 * than 3, Gemini rewrites what was typed the way the guide names cards and the guide is asked again; what's shown is
 * still only the guide's.
 */
export async function findCards(q, { signal } = {}) {
  const query = String(q || "").replace(/\s+/g, " ").trim().slice(0, 120);
  if (query.length < 3) return { query, fixed: null, results: [] };
  const money = (v) => {
    const n = typeof v === "number" ? v : parseFloat(String(v ?? "").replace(/[$,\s]/g, ""));
    return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
  };
  const shape = (r) => ({ name: String(r.name || "").slice(0, 120), set: String(r.set || "").slice(0, 120), url: r.url, raw: money(r.ungraded) });
  let results = await pricecharting.search(query, 12).catch(() => []);
  let fixed = null;
  if (results.length < 3 && hasKey()) {
    try {
      const job = new Job({ kind: "find-card", signal });
      const r = await job.generate({
        system: "Someone typed a trading card search quickly on a phone at a card show. Rewrite it so a price guide (SportsCardsPro / PriceCharting) finds the card: fix misspelled player, brand and set names, put it as year, brand/set, player, card number when typed. Keep only what they typed — never add a number, parallel, grade or year they didn't type. Up to 3 searches, best first, 2 to 8 words each.",
        parts: [{ text: query }],
        schema: { type: "object", properties: { searches: { type: "array", items: { type: "string" } } }, required: ["searches"] },
      });
      job.finish();
      const seen = new Set(results.map((x) => x.url));
      for (const alt of (r.searches || []).map((s) => String(s).trim()).filter((s) => s && s.toLowerCase() !== query.toLowerCase()).slice(0, 3)) {
        const more = await pricecharting.search(alt, 12).catch(() => []);
        if (more.length && !fixed) fixed = alt;
        for (const x of more) if (!seen.has(x.url)) (seen.add(x.url), results.push(x));
        if (results.length >= 12) break;
      }
    } catch {
      /* the guide's own results, if any */
    }
  }
  return { query, fixed, results: results.slice(0, 12).map(shape).filter((x) => x.url) };
}

/** cards: [{ name, front, back? }] (JPEG parts) → per card { condition (inventory fields, an estimate), flaw } */
export async function precheckCards({ cards = [] }, { onEvent, signal }) {
  const job = new Job({ kind: "precheck", onEvent, signal });
  const out = [];
  for (let i = 0; i < cards.length; i += 10) {
    const part = cards.slice(i, i + 10);
    job.step(`Looking at ${part.length} card${part.length === 1 ? "" : "s"} the way a grader would…`);
    const parts = [];
    part.forEach((c, k) => {
      parts.push({ text: `Card ${k + 1} (${c.name}) — front:` }, { inlineData: { mimeType: c.front.mediaType, data: c.front.data } });
      if (c.back) parts.push({ text: `Card ${k + 1} — back:` }, { inlineData: { mimeType: c.back.mediaType, data: c.back.data } });
    });
    parts.push({ text: "Judge each raw card for grading." });
    const r = await job.generate({
      system: `You pre-grade raw trading cards from photos before they are sent to PSA. Judge centering from the borders (front; the back too when given), each corner, the edges and the surface (print lines, scratches, dents). Be strict and conservative — a grader is — and say n/a / null when glare or the angle hides something. ${NO_INVENTING}`,
      parts,
      schema: PRECHECK,
      detail: true,
    });
    const byNum = new Map((r.cards || []).map((c) => [c.card, c]));
    part.forEach((_, k) => {
      const a = byNum.get(k + 1);
      out.push(a ? { condition: scanCondition({ ...a, from: "pre-grade check" }), flaw: blank(a.worst_flaw) ? "" : String(a.worst_flaw).slice(0, 160) } : { condition: null, flaw: "" });
    });
  }
  return { cards: out, usage: job.finish() };
}

/** The display name from a card's fields (the order normalizeRead uses). */
const nameOf = (d) => [String(d.set || "").startsWith(d.year || "") ? "" : d.year, d.set, d.player, d.number ? "#" + d.number : "", d.parallel, d.serial, d.rookie ? "RC" : "", d.autograph ? "Auto" : "", d.relic ? "Relic" : ""]
  .filter(Boolean).join(" ").replace(/\s+/g, " ").trim();

/** Which read cards deserve a second look: unsure, flagged by the checklist, or a parallel to check — not a PSA-verified slab. */
export const needsSecondLook = (c) => !c.certVerified && (c.confidence === "low" || Boolean(c.parallel_check) || Boolean(c.checklist?.note && !c.checklist.lookalike));

const LOOK_AGAIN = O({
  cards: A(O({
    card: { type: "integer", description: "Which card: the N in 'Card N'" },
    player_or_character: S("Player or character"),
    card_number: SN("Card number / set code"),
    parallel_or_variant: SN("The version: when a list of versions is given, exactly one of them as written there; null for base"),
    sure: B("true when the pictures settle it"),
    what_decided: S("What in the pictures decided it, or what is still unclear (one short sentence)"),
  }), "One entry per card asked about"),
});

/**
 * A second, closer read of the cards the first one wasn't sure of. Picking from the versions the set's checklist
 * really has is far easier than reading a parallel cold. Updates rows in place; → indexes whose identity changed.
 */
async function lookTwice(rows, cards, job, signal) {
  const ask = rows.map((c, i) => i).filter((i) => needsSecondLook(rows[i]) && cards[i]?.front);
  if (!ask.length || signal?.aborted) return [];
  job.step(`Looking twice at ${ask.length} card${ask.length === 1 ? "" : "s"} the first read wasn't sure of…`);
  const parts = [];
  for (const i of ask) {
    const c = rows[i], ck = c.checklist;
    const versions = ck?.parallels?.length ? ` The checklist for #${ck.number} in ${ck.set} lists these versions: ${ck.parallels.join(", ")}${ck.players?.length ? ` (player: ${ck.players.slice(0, 2).join(" / ")})` : ""}.` : "";
    const doubt = [ck?.note, c.parallel_check && `Unsure: ${c.parallel_check}`, c.confidence === "low" && "The first read was low-confidence."].filter(Boolean).join(" ");
    parts.push({ text: `Card ${i + 1} — first read as "${c.name}".${versions} ${doubt}` });
    parts.push({ inlineData: { mimeType: cards[i].front.mediaType, data: cards[i].front.data } });
    if (cards[i].back) parts.push({ text: `Card ${i + 1} — back:` }, { inlineData: { mimeType: cards[i].back.mediaType, data: cards[i].back.data } });
  }
  parts.push({ text: `Look again at ${ask.length === 1 ? "this card" : `these ${ask.length} cards`} and settle what each one is.` });
  let out;
  try {
    out = await job.generate({
      system: `${ID_SYSTEM}\nThis is a second look at cards a first read wasn't sure of. Check the card number on the back, the player, and the exact version: border colour, refractor or prizm pattern, foil, stamps, serial numbering. When a list of versions is given, the answer must be one of them (or base). Only say sure when the pictures show it.`,
      parts,
      schema: LOOK_AGAIN,
      detail: true,
    });
  } catch (err) {
    if (signal?.aborted) throw err;
    job.step(`The second look didn't work this time (${err.message}) — the first read is kept.`);
    return [];
  }
  if (job.lastModel !== MODEL) {
    job.step(`The second look was made by ${job.lastModel} (Google's main reader is overloaded) — backup readers get parallels wrong, so the first read is kept and these stay marked for a check by eye.`);
    return [];
  }
  const changed = [];
  for (const a of out.cards || []) {
    const i = a.card - 1;
    if (!ask.includes(i)) continue;
    const c = rows[i], d = { ...c.details };
    const next = { player: blank(a.player_or_character) ? d.player : String(a.player_or_character).trim(), number: blank(a.card_number) ? d.number : String(a.card_number).trim().replace(/^#/, ""), parallel: blank(a.parallel_or_variant) || /^base$/i.test(a.parallel_or_variant) ? "" : String(a.parallel_or_variant).trim() };
    const moved = ["player", "number", "parallel"].some((k) => String(next[k] || "").toLowerCase() !== String(d[k] || "").toLowerCase());
    Object.assign(d, next);
    c.lookedTwice = { sure: Boolean(a.sure), note: String(a.what_decided || "").slice(0, 200), changed: moved };
    if (a.sure) Object.assign(c, { parallel_check: null, confidence: c.confidence === "low" ? "medium" : c.confidence });
    if (!moved) continue;
    c.details = d;
    c.name = nameOf(d) || c.name;
    c.tags = [d.rookie && "rookie", d.autograph && "auto", d.relic && "relic", d.serial && "numbered", d.parallel && d.parallel.toLowerCase().slice(0, 30)].filter(Boolean);
    c.price_search = [d.year, d.set, d.player, d.number, d.parallel].filter(Boolean).join(" ");
    changed.push(i);
  }
  return changed;
}

// ================================================================== ask your own business
// The AI never does the arithmetic: it turns the question into a filter + grouping (BIZ_QUERY), the code below
// counts the real records, and the AI only words the answer from those numbers.

const BIZ_QUERY = O({
  dataset: E(["sales", "stock", "expenses", "customers"], "sales = cards sold; stock = cards owned now; expenses = money spent; customers = the customer book"),
  text_any: A(S("A word or name"), "The card's name / player / team / set / tags must contain at least one of these. For a team, list its players too (Tigers → Tigers, Skubal, Greene, Torkelson, Carpenter…). Empty = every card."),
  category: E([...CAT_ENUM, "any"], "Card category, or any"),
  date_from: SN("YYYY-MM-DD or null — sales: sold date; stock: date added; expenses: date"),
  date_to: SN("YYYY-MM-DD or null"),
  platform: SN("Sales only — where it sold (eBay, Whatnot, TCGplayer, MJC site, Card show, Facebook, Local / cash) or null"),
  grade_has: SN("Grade text the card's grade must contain ('PSA 10', 'Raw', 'BGS') or null"),
  min_days_in_stock: N("Stock only: at least this many days since it was added, or null"),
  group_by: E(["none", "month", "category", "platform", "grade", "location", "card", "kind"], "How to split the result (kind = expense type)"),
  sort_by: E(["units", "revenue", "profit", "value", "cost", "days"], "Which number to sort groups by (largest first)"),
  explain: S("One plain sentence saying exactly what is counted, naming the words used"),
});

/** Run a BIZ_QUERY on the shop's records → { totals, groups, rows }. Pure: the server passes the records in. */
export function runBusinessQuery(q, { inventory = [], expenses = [], customers = [], feeFor = () => 0, today = new Date().toISOString().slice(0, 10) }) {
  const words = (q.text_any || []).map((w) => String(w).toLowerCase().trim()).filter((w) => w.length >= 2);
  const hay = (r) => [r.name, r.facts?.player, r.facts?.team, r.facts?.set, (r.tags || []).join(" ")].join(" ").toLowerCase();
  const inDates = (d) => (!q.date_from || (d || "") >= q.date_from) && (!q.date_to || (d || "") <= q.date_to);
  const r2 = (v) => Math.round(v * 100) / 100;
  const days = (from, to) => (from ? Math.max(0, Math.round((Date.parse(to || today) - Date.parse(from)) / 86400000)) : null);
  let rows = [];
  if (q.dataset === "expenses") {
    rows = expenses.filter((e) => inDates(e.date) && (!words.length || words.some((w) => `${e.kind} ${e.note}`.toLowerCase().includes(w)))).map((e) => ({ name: e.note || e.kind, kind: e.kind, month: e.date.slice(0, 7), units: 1, cost: e.amount }));
  } else if (q.dataset === "customers") {
    rows = customers.filter((c) => !words.length || words.some((w) => `${c.name} ${c.collects}`.toLowerCase().includes(w))).map((c) => ({ name: c.name, units: c.bought || 0, revenue: c.spent || 0, value: c.credit || 0 }));
  } else {
    const sold = q.dataset === "sales";
    rows = inventory
      .filter((r) => (sold ? r.status === "sold" && r.soldPrice != null : r.status !== "sold"))
      .filter((r) => (!words.length || words.some((w) => hay(r).includes(w))) && (!q.category || q.category === "any" || r.category === q.category))
      .filter((r) => inDates(sold ? r.soldDate : String(r.added || "").slice(0, 10)) && (!q.grade_has || String(r.grade || "").toLowerCase().includes(String(q.grade_has).toLowerCase())))
      .filter((r) => !sold || !q.platform || String(r.soldOn || "").toLowerCase() === String(q.platform).toLowerCase())
      .filter((r) => sold || q.min_days_in_stock == null || days(String(r.added || "").slice(0, 10)) >= q.min_days_in_stock)
      .map((r) => ({
        name: r.name, grade: r.grade, category: r.category, platform: r.soldOn || "", location: r.location || "", month: String((sold ? r.soldDate : r.added) || "").slice(0, 7), units: r.qty,
        revenue: sold ? r2(r.soldPrice * r.qty) : 0, cost: r2((r.cost || 0) * r.qty), fees: sold ? r2(feeFor(r)) : 0,
        profit: sold ? r2((r.soldPrice - (r.cost || 0)) * r.qty - feeFor(r)) : 0, value: sold ? 0 : r2((r.value ?? r.cost ?? 0) * r.qty),
        days: sold ? days(r.purchased || String(r.added || "").slice(0, 10), r.soldDate) : days(String(r.added || "").slice(0, 10)),
      }));
  }
  const sum = (list, k) => r2(list.reduce((n, x) => n + (x[k] || 0), 0));
  const totalsOf = (list) => ({ rows: list.length, units: list.reduce((n, x) => n + (x.units || 0), 0), revenue: sum(list, "revenue"), profit: sum(list, "profit"), cost: sum(list, "cost"), fees: sum(list, "fees"), value: sum(list, "value"), avgDays: list.some((x) => x.days != null) ? Math.round(list.filter((x) => x.days != null).reduce((n, x) => n + x.days, 0) / list.filter((x) => x.days != null).length) : null });
  const key = { month: "month", category: "category", platform: "platform", grade: "grade", location: "location", card: "name", kind: "kind" }[q.group_by];
  const by = q.sort_by === "days" ? "avgDays" : q.sort_by || "units";
  const groups = key ? [...rows.reduce((m, x) => m.set(x[key] || "(none)", [...(m.get(x[key] || "(none)") || []), x]), new Map())].map(([k, list]) => ({ group: k, ...totalsOf(list) })).sort((a, b) => (q.group_by === "month" ? (a.group < b.group ? 1 : -1) : (b[by] ?? 0) - (a[by] ?? 0))).slice(0, 40) : [];
  return { totals: totalsOf(rows), groups, rows: [...rows].sort((a, b) => (b[q.sort_by === "days" ? "days" : by] ?? 0) - (a[q.sort_by === "days" ? "days" : by] ?? 0)).slice(0, 25) };
}

/** A question about the shop's own records → the query used, the real numbers, and a short answer from them. */
export async function askBusiness({ question, records }, { onEvent, signal }) {
  const job = new Job({ kind: "ask-business", onEvent, signal });
  job.step("Working out what to count…");
  const q = await job.generate({
    system: `You turn a card-shop owner's question about their own records into a query. Today is ${today()}. "This year" = from ${today().slice(0, 4)}-01-01. Pick the dataset, the words to match (for a team or a theme, list the players or names that belong to it), the dates and how to group the result. Never answer the question yourself.`,
    parts: [{ text: question }],
    schema: BIZ_QUERY,
    effort: "low",
  });
  job.step(q.explain);
  const result = runBusinessQuery(q, records);
  job.step("Writing the answer from the numbers…");
  const a = await job.generate({
    system: `You answer a card-shop owner's question about their own business using ONLY the numbers given (computed from their records). Quote numbers exactly as given; never estimate, add up or invent anything not in them. 2-4 short sentences, plain words, dollars with $. If the result is empty, say nothing matched and what was looked for.`,
    parts: [{ text: `QUESTION: ${question}
WHAT WAS COUNTED: ${q.explain}
TOTALS: ${JSON.stringify(result.totals)}
GROUPS: ${JSON.stringify(result.groups.slice(0, 20))}
TOP ROWS: ${JSON.stringify(result.rows.slice(0, 10))}` }],
    schema: O({ answer: S("The answer") }),
    effort: "low",
  });
  return { query: q, ...result, answer: a.answer, usage: job.finish() };
}

// ================================================================== Jeffery, the iPad's helper (3.31)
// Joseph, 12/05 at a card show: "add a little ai chatbot and make a MJC mascot ... tied into gemini so we can ask him
// questions ... he should be able to answer any questions about our inventory, prices, deals, market, profits."
// Jeffery is not a third brain. He is the two above with a face: one quick step reads the day's SNAPSHOT (amounts the
// code already counted, and the shop's cards) and either answers from it, or hands the question on — to the records
// query (askBusiness: the AI writes the query, the code counts) or to the market search (ask: Google Search). He never
// does the arithmetic and never makes up a price.

const JEFF = O({
  route: E(["answer", "records", "market"], "answer = the SNAPSHOT, the conversation or know-how about the scanner is enough. records = it needs counting the SNAPSHOT doesn't have. market = it needs current information from outside the shop."),
  answer: S("route answer: what Jeffery says — 1 to 4 short plain sentences, dollars with $. Otherwise an empty string."),
  hand_on: S("route records or market: the whole question to hand on, complete in itself (cards and people named in full, from the conversation). Otherwise an empty string."),
  cards: A(S("An inventory number exactly as in the SNAPSHOT, like CRB-0002"), "The cards the answer is about, at most 3, only numbers that are in the SNAPSHOT. Empty when it isn't about particular cards."),
  followups: A(S("A short question, under 8 words"), "2 or 3 next questions the owner might tap — questions Jeffery can answer, never something to do (not 'mark it sold')"),
});

const JEFF_HOWTO = `Scan tab: Selling | Buying | Stock on top. Upload takes a picture; the computer reads the card and its price sticker. Selling: "Sold at the sticker" is one tap, or type another price. Buying: type what you paid. Stock: cards you already own go into inventory by themselves, into the box you name. "Find a card" finds a card by name, inventory number or PSA cert (a barcode scanner works) and sells that exact card. Cards tab: every card, search, Select (tick cards → Sell as a lot, check an offer, Paid by…, What we paid…, Show customer), Day report (share as text or a spreadsheet), Hide money. Tap a card: Sell, Edit, Undo sale (two taps), Customer screen, Remove a mis-scan. Settings: table fee, hide money, your name. A second scan of a slab that is already sold says "Sold already". Everything lands in Card Research Bot on the computer, which is the record.`;

/** One question for Jeffery → { route, answer, cards, followups, sources, counted }. `snapshot` is text the server built
 *  from its own records; `records` are what askBusiness counts. */
export async function jeffery({ question, history = [], snapshot = "", records = {}, who = "" }, { onEvent, signal } = {}) {
  const job = new Job({ kind: "jeffery", onEvent, signal });
  const talk = history.slice(-3).map((h) => `Owner: ${h.q}\nJeffery: ${h.a}`).join("\n").slice(-2500);
  const j = await job.generate({
    system: `You are Jeffery, the mascot and helper of MJC Sports Cards. You live in the corner of the shop's iPad scanner and talk to the owners${who ? ` (this is ${who})` : ""}, usually at a card show: friendly, quick, a little playful, never long. Today is ${today()}.
You are given a SNAPSHOT: amounts the shop's computer already counted from its own records, and its cards.
- route "answer" when the SNAPSHOT, the conversation, or know-how about this scanner is enough. Quote amounts exactly as written. Never add up, average or estimate an amount that isn't written there. A percentage of two amounts that are both written is fine — say both amounts.
- route "records" when it needs counting the SNAPSHOT doesn't have: another day or period, one player or team, one grade, a breakdown, the customers, the expenses. Don't answer; put the full question in hand_on.
- route "market" when it needs current information from outside the shop: what a card that isn't in the SNAPSHOT is worth, recent sales, a trend, a release, news, whether to buy, hold or grade. Don't guess; put the full question in hand_on with the card named completely.
- In a card's line "guide" is the price guide's value when it was last checked, "sticker" the asking price on the card, "paid" what the shop paid ("?" = not entered yet).
- Never invent a card, a price, a sale or a customer. If it isn't in the SNAPSHOT, say so in a few words and offer to look it up.
- You can't change anything — no selling, adding, editing or undoing. When asked to, say in a few words where to tap (the know-how below).
- Plain sentences, no Markdown, no lists unless asked for one. An offer question ("should I take $X?"): say what share of the card's sticker and of its guide the offer is (both amounts are written, so that percentage is fine), the profit when what was paid is written, what is missing — then one short line on which way it leans. The owner decides.
How the scanner works (for know-how questions): ${JEFF_HOWTO}`,
    parts: [{ text: `SNAPSHOT\n${snapshot}\n\n${talk ? `EARLIER IN THIS CHAT\n${talk}\n\n` : ""}QUESTION: ${question}` }],
    schema: JEFF,
    effort: "low",
  });
  const cards = (Array.isArray(j.cards) ? j.cards : []).map((s) => String(s).trim().toUpperCase()).filter(Boolean).slice(0, 3);
  const followups = (Array.isArray(j.followups) ? j.followups : []).map((s) => String(s).trim()).filter(Boolean).slice(0, 3);
  const usage = job.finish();
  if (j.route === "records") {
    const r = await askBusiness({ question: j.hand_on || question, records }, { onEvent, signal });
    return { route: "records", answer: r.answer, counted: r.query?.explain || "", cards, followups, sources: [], usage };
  }
  if (j.route === "market") {
    // (the same market search the computer's Ask runs; the note only asks for an answer that fits a phone at a table)
    const r = await ask({ question: `${j.hand_on || question}\n\n(This is read on a phone at a card show: answer in under 130 words — the price range first, then what moves it. No table.)`, history: [] }, { onEvent, signal });
    // (his own next questions are short enough for a button; the search's ideas are sentences)
    return { route: "market", answer: r.answer_markdown, counted: "", cards, followups: followups.length ? followups : (r.follow_up_ideas || []).slice(0, 3), sources: (r.sources || []).slice(0, 4), usage };
  }
  return { route: "answer", answer: String(j.answer || "").trim() || "I don't have that one — ask me another way?", counted: "", cards, followups, sources: [], usage };
}

// ================================================================== listing writer

const LISTING = O({
  title: S("Listing title, max 80 characters, keyword-rich: year, brand, set, player/character, number, parallel, RC, grade"),
  description: S("Plain-text description: what it is, condition (honest, from the report), shipping/handling promise. 4-8 short lines."),
  item_specifics: A(O({ name: S("e.g. Player/Athlete, Sport, Set, Card Number, Parallel/Variety, Graded, Grade, Professional Grader, Year Manufactured, Manufacturer, Features"), value: S("Value") }), "eBay item specifics"),
  price: N("Suggested Buy It Now price (USD)"),
  best_offer_auto_accept: N("Auto-accept offers at or above this"),
  best_offer_auto_decline: N("Auto-decline offers below this"),
  auction_start: N("If running an auction instead, a sensible starting bid"),
  photo_tips: A(S("Tip"), "2-4 tips for photos that sell this card"),
});

export async function writeListing({ report, platform = "eBay" }, { onEvent, signal }) {
  const job = new Job({ kind: "listing", onEvent, signal });
  job.step(`Writing a ${platform} listing…`);
  const listing = await job.generate({
    system: `You write ${platform} listings for trading cards that sell fast at strong prices. Be accurate: never claim a grade, parallel, serial number or condition the report doesn't support. No ALL-CAPS spam, no emojis. Today is ${today()}.`,
    parts: [{ text: `Card report:\n${JSON.stringify({ card: report.card, pricing: report.pricing, buy_sell: report.buy_sell, market: report.market, slab: report.slab ? { verified: report.slab.verified, pop: report.slab.cert?.population } : null })}` }],
    schema: LISTING,
    effort: "low",
  });
  if (listing.title && listing.title.length > 80) listing.title = listing.title.slice(0, 80).replace(/\s+\S*$/, "");
  return { ...listing, platform, usage: job.finish() };
}

// ================================================================== inventory advisor

const ADVICE = O({
  summary: S("3-5 sentences: the state of this inventory right now and the single most important move"),
  actions: A(
    O({
      card: S("Which card (name + grade), exactly as in the inventory"),
      action: E(["sell_now", "list_it", "drop_price", "hold", "grade_it", "buy_more", "watch"], "What to do"),
      target_price: N("Suggested sale/list price in USD, or null"),
      urgency: E(["now", "this_week", "this_month"], "How soon"),
      reasoning: S("Why, with numbers (paid vs value, trend, news, liquidity)"),
    }),
    "5-15 actions, most valuable first",
  ),
  market_notes: A(S("Note"), "What in the wider market matters for this inventory (2-6 items)"),
  risks: A(S("Risk"), "What could go wrong (1-4 items)"),
});

export async function adviseInventory({ inventory, movers, hot, recentSales }, { onEvent, signal }) {
  const job = new Job({ kind: "advisor", onEvent, signal });
  const top = inventory.slice(0, 30);
  job.step(`Checking the market for your ${top.length} most valuable cards…`);
  const notes = await job.generate({
    system: `You are a trading card market analyst advising a small card business on its own inventory. Today is ${today()}. Use Google Search. ${NO_INVENTING}`,
    parts: [{
      text: `INVENTORY (top ${top.length} by value): ${JSON.stringify(top)}
WATCHLIST MOVERS (7/30 days): ${JSON.stringify(movers)}
${hot ? `LATEST HOT-CARDS SCAN (${hot.period}): ${JSON.stringify((hot.cards || []).slice(0, 10).map((c) => ({ name: c.name, why: c.why_hot, change: c.price_change })))}` : ""}
RECENT SALES: ${JSON.stringify(recentSales)}

For the biggest positions and anything that moved, search for current news and sales direction (last 30 days):
player performance/injuries/trades/awards, set releases and reprints, tournament meta and banlists, hobby sentiment.
Write compact dated notes per card group, plus general market conditions affecting these categories.`,
    }],
    search: true,
  }).catch((err) => {
    // the plan can still be made from the shop's own numbers and the watchlist's real price moves
    if (signal?.aborted) throw err;
    job.step(`No market search this time — ${explainError(err)}`);
    return "(No market search was possible. Plan only from the inventory, movers and sales given; say news is unknown.)";
  });
  job.step("Writing the plan…");
  const plan = await job.generate({
    system: `Turn inventory data + market notes into a concrete action plan for a reseller. ${AUDIENCE} ${NO_INVENTING}
Rules of thumb: sell into spikes; drop price on listings older than 3-4 weeks; grade raw cards only when the graded value clearly beats raw + fees; hold evergreen cards that dipped; never advise selling below cost without saying so.`,
    parts: [{ text: `INVENTORY: ${JSON.stringify(top)}\nMOVERS: ${JSON.stringify(movers)}\nNOTES:\n${notes}` }],
    schema: ADVICE,
  });
  return { ...plan, sources: [...job.sources.values()].slice(0, 20), usage: job.finish() };
}

// ================================================================== receipt → expense

const RECEIPT = O({
  vendor: S("Store or seller name as printed"),
  date: SN("Purchase date as YYYY-MM-DD, or null if it isn't on the receipt"),
  total: N("The final total paid in USD (after tax and shipping), or null if it can't be read clearly"),
  kind: E(EXPENSE_KINDS, "Best expense category for a trading card business"),
  note: S("Short description of what was bought, e.g. '200 toploaders + 100 penny sleeves' or 'PSA Value submission, 12 cards'"),
  confidence: E(["high", "medium", "low"], "How clearly the receipt could be read"),
});

/** A photo of a receipt or invoice → the fields of an expense (the owner checks them before saving). */
export async function readReceipt({ images = [] }, { onEvent, signal }) {
  const job = new Job({ kind: "receipt", onEvent, signal });
  job.step("Reading the receipt…");
  const parts = images.map((img) => ({ inlineData: { mimeType: img.mediaType, data: img.data } }));
  parts.push({ text: "Read this receipt for the business's expense log." });
  const r = await job.generate({
    system: `You read receipts and invoices for a small trading card business's bookkeeping. Today is ${today()}.
Use only what is printed. Never guess a total — if the total isn't clearly readable, return null.
Categories: grading fees (PSA, BGS, SGC, CGC, TAG) → "Grading"; postage, shipping labels → "Shipping"; toploaders, sleeves,
one-touches, team bags, boxes, mailers → "Supplies"; show tables and booths → "Card show / table"; marketplace or payment
fees → "Fees"; gas, hotel, tolls, parking → "Travel"; apps and subscriptions → "Software".`,
    parts,
    schema: RECEIPT,
    effort: "low",
  });
  return { ...r, usage: job.finish() };
}
