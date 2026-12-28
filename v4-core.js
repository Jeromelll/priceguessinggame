/* Price Guessing Game — v4 "Container Gamble" deterministic rules.
 *
 * Shared by the browser (app.js) and the Cloudflare Worker (worker/worker.js),
 * so daily box generation, pricing, resale quotes and settlement are identical
 * on both sides. Pure functions only — no DOM, no storage, no network.
 *
 * Usage:
 *   import { createGame } from "/v4-core.js";
 *   const game = createGame(ITEMS);
 *   const plan = game.getDay("2026-12-27");   // 3 sealed containers
 *   const result = game.settle(day, actions); // server-verifiable outcome
 */

export const START_CAPITAL = 500;
export const INSPECT_FEE = 20;
export const BOXES_PER_DAY = 3;
export const RARITIES = ["junk", "common", "valuable", "rare", "legendary"];

export const RARITY_META = {
  junk: { label: "Junk", zh: "垃圾", color: "#8a8175", weight: 1 },
  common: { label: "Common", zh: "普通", color: "#4a7c9b", weight: 2 },
  valuable: { label: "Valuable", zh: "值钱", color: "#2b8a3e", weight: 3 },
  rare: { label: "Rare", zh: "稀有", color: "#7048e8", weight: 4 },
  legendary: { label: "Legendary", zh: "传说", color: "#d98200", weight: 5 },
};

export const GRADES = {
  sealed: {
    key: "sealed",
    probs: { junk: 0.25, common: 0.38, valuable: 0.235, rare: 0.095, legendary: 0.04 },
  },
  mixed: {
    key: "mixed",
    probs: { junk: 0.42, common: 0.39, valuable: 0.14, rare: 0.04, legendary: 0.01 },
  },
  salvage: {
    key: "salvage",
    probs: { junk: 0.6, common: 0.3, valuable: 0.085, rare: 0.012, legendary: 0.003 },
  },
};

// Clues are noisy signals of the hidden grade — "factory seal" is usually a good sign,
// not a guarantee, and a re-taped box can still be a pleasant surprise.
export const SEAL_CLUES = {
  intact: ["Factory seal intact", "Factory seal intact — tamper strip untouched"],
  retaped: ["Seal broken, re-taped", "Seal cut, zip ties replaced"],
  open: ["No seal — top open", "Seal missing, lid loose"],
};
export const DAMAGE_CLUES = {
  clean: ["Mint — no visible damage", "Light shelf wear only", "One corner scuffed"],
  worn: ["Minor dents on two sides", "Light water marks on lid", "Forklift scuff on one panel"],
  heavy: ["Water staining, musty smell", "Crushed corner, contents shifted", "Rust along the bottom seam"],
};
const SEAL_MIX = {
  sealed: { intact: 0.8, retaped: 0.2, open: 0 },
  mixed: { intact: 0.18, retaped: 0.67, open: 0.15 },
  salvage: { intact: 0, retaped: 0.05, open: 0.95 },
};
const DAMAGE_MIX = {
  sealed: { clean: 0.8, worn: 0.2, heavy: 0 },
  mixed: { clean: 0.15, worn: 0.65, heavy: 0.2 },
  salvage: { clean: 0, worn: 0.2, heavy: 0.8 },
};

export const PORTS = {
  Electronics: ["Shenzhen, CN", "Busan, KR", "Ho Chi Minh City, VN", "Taipei, TW"],
  Collectibles: ["Yokohama, JP", "Rotterdam, NL", "London Gateway, UK", "New York, US"],
  Tools: ["Hamburg, DE", "Qingdao, CN", "Antwerp, BE", "Houston, US"],
  Home: ["Ho Chi Minh City, VN", "Jakarta, ID", "Rotterdam, NL", "Savannah, US"],
  Outdoors: ["Ningbo, CN", "Vancouver, CA", "Busan, KR", "Auckland, NZ"],
  Music: ["Hamburg, DE", "Yokohama, JP", "Nashville, US", "Rotterdam, NL"],
  Toys: ["Shenzhen, CN", "Yokohama, JP", "Jakarta, ID", "Los Angeles, US"],
  Fashion: ["Naples, IT", "Jebel Ali, AE", "Ho Chi Minh City, VN", "Le Havre, FR"],
  Misc: ["Rotterdam, NL", "Singapore, SG", "Santos, BR", "Durban, ZA"],
};

// How many items sit in each container slot (slot 0 cheap → slot 2 pricey).
const SLOT_COUNTS = [
  [2, 2, 2, 3],          // box 0: 75% two items, 25% three
  [2, 3, 3, 3, 4],       // box 1: mostly three
  [3, 4, 4, 4, 5],       // box 2: 3–5 items
];

// The auctioneer prices containers from a capped "book value" (no single item counts
// above $400 when pricing), then applies a deterministic factor that straddles 1.0 so
// some containers are priced above their book value and some below. Legendary finds
// are pure upside on top of that.
const PRICE_VALUE_CAP = 900;
const PRICE_FACTOR_MIN = 0.72;
const PRICE_FACTOR_MAX = 1.46;
const PRICE_MIN = 60;
const PRICE_MAX = 400;

const CATEGORY_WEIGHT = {
  Electronics: 0.9, Collectibles: 0.5, Tools: 3.4, Home: 2.6, Outdoors: 2.9,
  Music: 2.0, Toys: 1.0, Fashion: 0.6, Misc: 1.6,
};

export function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function pad2(n) { return n < 10 ? "0" + n : "" + n; }

export function dayKeyOf(date) {
  return date.getFullYear() + "-" + pad2(date.getMonth() + 1) + "-" + pad2(date.getDate());
}

function pick(rng, arr) {
  return arr[Math.floor(rng() * arr.length)];
}

function weightedKey(rng, weights) {
  const x = rng();
  let acc = 0;
  const keys = Object.keys(weights);
  for (const k of keys) {
    acc += weights[k];
    if (x < acc) return k;
  }
  return keys[keys.length - 1];
}

function sum(arr) { let t = 0; for (let i = 0; i < arr.length; i++) t += arr[i]; return t; }

function round5(n) { return Math.round(n / 5) * 5; }

/** Deterministic pseudo-weight in kg for an item (clue only). */
export function itemWeight(it) {
  const base = CATEGORY_WEIGHT[it.c] != null ? CATEGORY_WEIGHT[it.c] : 1.5;
  const valuePart = Math.min(6, Math.sqrt(it.p) / 14);
  const jitter = (hashStr(it.n) % 1000) / 1000; // 0..1
  return Math.round((base + valuePart + jitter * 1.6) * 10) / 10;
}

export function rarityOfItem(it) {
  if (it.r && RARITY_META[it.r]) return it.r;
  if (it.p < 30) return "junk";
  if (it.p < 120) return "common";
  if (it.p < 480) return "valuable";
  if (it.p < 1500) return "rare";
  return "legendary";
}

export function createGame(items) {
  const bank = items.map((it) => ({
    e: it.e, n: it.n, d: it.d, p: it.p, c: it.c, r: rarityOfItem(it),
  }));

  const categories = [];
  for (const it of bank) if (categories.indexOf(it.c) < 0) categories.push(it.c);

  const byRarity = {};
  for (const r of RARITIES) byRarity[r] = bank.filter((it) => it.r === r);
  const byCatRarity = {};
  for (const c of categories) {
    byCatRarity[c] = {};
    for (const r of RARITIES) byCatRarity[c][r] = byRarity[r].filter((it) => it.c === c);
  }

  function meanOf(list) {
    if (!list.length) return 0;
    let t = 0; for (const it of list) t += it.p;
    return t / list.length;
  }
  function bookMean(list) {
    if (!list.length) return 0;
    let t = 0; for (const it of list) t += Math.min(it.p, PRICE_VALUE_CAP);
    return t / list.length;
  }

  /** Capped book value of an item of rarity r drawn for a theme (mirrors draw logic). */
  function expectedRarityValue(theme, r) {
    const themePool = byCatRarity[theme] && byCatRarity[theme][r];
    if (themePool && themePool.length) return bookMean(themePool);
    return bookMean(byRarity[r]);
  }

  function expectedItemValue(grade, theme) {
    const probs = GRADES[grade].probs;
    let ev = 0;
    for (const r of RARITIES) ev += probs[r] * expectedRarityValue(theme, r);
    return ev;
  }

  function drawRarity(rng, probs) {
    const x = rng();
    let acc = 0;
    for (const r of RARITIES) {
      acc += probs[r];
      if (x < acc) return r;
    }
    return "junk";
  }

  function drawItem(rng, rarity, theme, used) {
    const themePool = (byCatRarity[theme] && byCatRarity[theme][rarity]) || [];
    const useTheme = themePool.length > 0 && rng() < 0.72;
    let pool = useTheme ? themePool : byRarity[rarity];
    let fresh = pool.filter((it) => !used[it.n]);
    if (!fresh.length) fresh = pool;
    const it = fresh[Math.floor(rng() * fresh.length)];
    used[it.n] = true;
    return it;
  }

  function buildBox(day, index) {
    const rng = mulberry32(hashStr("v4-box|" + day + "|" + index));
    const gradeRoll = rng();
    const grade = gradeRoll < 0.30 ? "sealed" : gradeRoll < 0.75 ? "mixed" : "salvage";
    const theme = categories[Math.floor(rng() * categories.length)];
    const ports = PORTS[theme] || PORTS.Misc;
    const port = ports[Math.floor(rng() * ports.length)];
    const counts = SLOT_COUNTS[index];
    const nItems = counts[Math.floor(rng() * counts.length)];
    const factorRoll = rng();
    const priceFactor = PRICE_FACTOR_MIN + factorRoll * (PRICE_FACTOR_MAX - PRICE_FACTOR_MIN);
    const resaleFactor = Math.round((0.5 + rng() * 0.2) * 10000) / 10000;

    const used = {};
    const items = [];
    for (let i = 0; i < nItems; i++) {
      const rarity = drawRarity(rng, GRADES[grade].probs);
      items.push(drawItem(rng, rarity, theme, used));
    }
    items.sort((a, b) => (a.p - b.p) || (a.n < b.n ? -1 : a.n > b.n ? 1 : 0));

    const ev = nItems * expectedItemValue(grade, theme);
    let price = round5(ev * priceFactor);
    if (price < PRICE_MIN) price = PRICE_MIN;
    if (price > PRICE_MAX) price = PRICE_MAX;

    const sealClass = weightedKey(rng, SEAL_MIX[grade]);
    const damageClass = weightedKey(rng, DAMAGE_MIX[grade]);
    const seal = pick(rng, SEAL_CLUES[sealClass]);
    const damage = pick(rng, DAMAGE_CLUES[damageClass]);

    // Partial manifest: categories of every item except the finale (last, priciest).
    const manifestCounts = {};
    for (let i = 0; i < items.length - 1; i++) {
      manifestCounts[items[i].c] = (manifestCounts[items[i].c] || 0) + 1;
    }
    const manifestParts = Object.keys(manifestCounts).map((c) => c + " ×" + manifestCounts[c]);
    manifestParts.push("1× [illegible]");

    const totalValue = sum(items.map((it) => it.p));
    const weightKg = Math.round(sum(items.map(itemWeight)) * 10) / 10;
    const topRarity = items.reduce((best, it) => (RARITIES.indexOf(it.r) > RARITIES.indexOf(best) ? it.r : best), "junk");
    const signature = (topRarity === "rare" || topRarity === "legendary") ? "hot" : topRarity === "valuable" ? "warm" : "cold";

    return {
      index,
      day,
      grade,
      theme,
      port,
      seal,
      sealClass,
      damage,
      damageClass,
      weightKg,
      nItems,
      price,
      priceFactor: Math.round(priceFactor * 10000) / 10000,
      expectedValue: Math.round(ev),
      manifest: manifestParts.join(", "),
      items: items.map((it) => ({ e: it.e, n: it.n, d: it.d, p: it.p, c: it.c, r: it.r })),
      totalValue,
      resaleFactor,
      inspect: {
        count: nItems,
        weightKg,
        topRarity,
        signature,
      },
    };
  }

  function getDay(day) {
    const boxes = [];
    for (let i = 0; i < BOXES_PER_DAY; i++) boxes.push(buildBox(day, i));
    return { day, startCapital: START_CAPITAL, inspectFee: INSPECT_FEE, boxes };
  }

  function openedValue(box, openedCount) {
    let t = 0;
    for (let i = 0; i < openedCount && i < box.items.length; i++) t += box.items[i].p;
    return t;
  }

  function resaleQuote(box, openedCount) {
    if (!Number.isInteger(openedCount) || openedCount < 1 || openedCount >= box.items.length) return null;
    return Math.round(openedValue(box, openedCount) * box.resaleFactor);
  }

  function emptyActions() {
    return [
      { inspect: false, buy: false, opens: 0, cashout: false },
      { inspect: false, buy: false, opens: 0, cashout: false },
      { inspect: false, buy: false, opens: 0, cashout: false },
    ];
  }

  /** Validate + settle a full day of actions. Deterministic and server-verifiable. */
  function settle(day, actions) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day || "")) return { ok: false, error: "bad day" };
    if (!Array.isArray(actions) || actions.length !== BOXES_PER_DAY) return { ok: false, error: "bad actions" };
    const plan = getDay(day);
    const parsed = [];
    let inspected = 0;

    for (let i = 0; i < BOXES_PER_DAY; i++) {
      const a = actions[i];
      if (!a || typeof a !== "object") return { ok: false, error: "missing action " + i };
      const inspect = a.inspect === true;
      const buy = a.buy === true;
      const cashout = a.cashout === true;
      const opens = a.opens;
      if (inspect) inspected++;
      if (!buy) {
        if (opens !== 0 || cashout) return { ok: false, error: "bad skip action " + i };
      } else {
        const n = plan.boxes[i].items.length;
        if (!Number.isInteger(opens) || opens < 1 || opens > n) return { ok: false, error: "bad opens " + i };
        if (cashout) {
          if (opens >= n) return { ok: false, error: "cannot cash out after all opened " + i };
        } else if (opens !== n) {
          return { ok: false, error: "must open all or cash out " + i };
        }
      }
      parsed.push({ inspect, buy, cashout, opens });
    }

    // The transcript is indexed by container, not by play order: a player can
    // inspect/buy/skip any container in any order. Settlement is additive in
    // cash (fees − prices + proceeds), so find a chronological order in which
    // every buy was actually affordable. Prefer index order, then the other five.
    const PERMS = [
      [0, 1, 2], [0, 2, 1], [1, 0, 2],
      [1, 2, 0], [2, 0, 1], [2, 1, 0],
    ];
    const totalFees = inspected * INSPECT_FEE;
    let chosen = null;
    for (const perm of PERMS) {
      let capital = START_CAPITAL;
      let processed = 0;
      let ok = true;
      for (let p = 0; p < BOXES_PER_DAY; p++) {
        let minRemaining = Infinity;
        for (let q = p; q < BOXES_PER_DAY; q++) {
          minRemaining = Math.min(minRemaining, plan.boxes[perm[q]].price);
        }
        if (capital < minRemaining) {
          // Can't afford any remaining container → the day is over here.
          for (let q = p; q < BOXES_PER_DAY; q++) {
            if (parsed[perm[q]].buy) { ok = false; break; }
          }
          break;
        }
        const idx = perm[p];
        const box = plan.boxes[idx];
        const a = parsed[idx];
        if (a.buy) {
          if (capital < box.price) { ok = false; break; }
          capital -= box.price;
          capital += a.cashout ? resaleQuote(box, a.opens) : box.totalValue;
        }
        processed++;
      }
      if (ok && capital - totalFees >= 0) {
        chosen = { processed, capital: capital - totalFees };
        break;
      }
    }
    if (!chosen) return { ok: false, error: "actions cannot be settled in any play order" };

    let bought = 0, itemsOpened = 0, spent = totalFees, proceeds = 0, legendaryCount = 0;
    let bestFind = null;
    const timeline = [];
    for (let i = 0; i < BOXES_PER_DAY; i++) {
      const box = plan.boxes[i];
      const a = parsed[i];
      if (a.buy) {
        const gained = a.cashout ? resaleQuote(box, a.opens) : box.totalValue;
        bought++;
        spent += box.price;
        proceeds += gained;
        itemsOpened += a.opens;
        timeline.push({ box: i, action: a.cashout ? "cashout" : "opened", opens: a.opens, paid: box.price, gained });
        for (let k = 0; k < a.opens; k++) {
          const it = box.items[k];
          if (it.r === "legendary") legendaryCount++;
          if (!bestFind || it.p > bestFind.p) bestFind = { n: it.n, p: it.p, r: it.r, e: it.e, d: it.d };
        }
      } else {
        timeline.push({ box: i, action: a.inspect ? "inspected_skip" : "skipped", paid: a.inspect ? INSPECT_FEE : 0, gained: 0 });
      }
    }

    const capital = chosen.capital;
    const profit = capital - START_CAPITAL;
    return {
      ok: true,
      day,
      capital,
      profit,
      roiBps: profit * 20, // (capital-500)/500*10000 = profit*20
      roiPct: profit / 5,
      boxesProcessed: chosen.processed,
      boxesBought: bought,
      boxesInspected: inspected,
      itemsOpened,
      totalSpent: spent,
      totalProceeds: proceeds,
      bestFind,
      legendaryCount,
      timeline,
    };
  }

  return {
    items: bank,
    categories,
    getDay,
    buildBox,
    expectedItemValue,
    openedValue,
    resaleQuote,
    emptyActions,
    settle,
  };
}

export default createGame;
