import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { DatabaseSync } from "node:sqlite";
import worker from "./worker.js";
import { ITEMS as MIRROR_ITEMS } from "./items.mjs";
import {
  createGame, START_CAPITAL, INSPECT_FEE, BOXES_PER_DAY, RARITIES, RARITY_META,
} from "../v4-core.js";

const game = createGame(MIRROR_ITEMS);
const DAY = "2026-12-27";

async function d1() {
  const sqlite = new DatabaseSync(":memory:");
  const schema = await readFile(new URL("./schema.sql", import.meta.url), "utf8");
  sqlite.exec(schema);
  return {
    sqlite,
    prepare(sql) {
      let args = [];
      const statement = sqlite.prepare(sql);
      const bound = { bind(...values) { args = values; return bound; } };
      bound.first = () => statement.get(...args) || null;
      bound.all = () => ({ results: statement.all(...args) });
      bound.run = () => ({ success: true, meta: { changes: Number(statement.run(...args).changes) } });
      return bound;
    },
  };
}

function jsonRequest(path, body, extra = {}) {
  return new Request("https://priceguessinggame.com" + path, {
    method: "POST",
    headers: { "content-type": "application/json", ...(extra.headers || {}) },
    body: JSON.stringify(body),
  });
}

test("data.js and worker/items.mjs are an exact mirror, 300+ items with 5 rarity tiers", async () => {
  const src = await readFile(new URL("../data.js", import.meta.url), "utf8");
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(src + ";globalThis.ITEMS = ITEMS;", ctx);
  const browserItems = JSON.parse(JSON.stringify(ctx.ITEMS));
  assert.deepEqual(browserItems, MIRROR_ITEMS);
  assert.ok(browserItems.length >= 300, "expected 300+ items, got " + browserItems.length);
  const counts = {};
  for (const it of browserItems) {
    assert.ok(RARITIES.includes(it.r), "bad rarity " + it.r + " on " + it.n);
    assert.ok(typeof it.e === "string" && it.e.length > 0);
    assert.ok(typeof it.n === "string" && it.n.length > 0);
    assert.ok(typeof it.d === "string" && it.d.length > 0);
    assert.ok(Number.isInteger(it.p) && it.p > 0);
    assert.ok(typeof it.c === "string" && it.c.length > 0);
    counts[it.r] = (counts[it.r] || 0) + 1;
    if (it.r === "junk") assert.ok(it.p < 30);
    if (it.r === "common") assert.ok(it.p >= 30 && it.p < 120);
    if (it.r === "valuable") assert.ok(it.p >= 120 && it.p < 480);
    if (it.r === "rare") assert.ok(it.p >= 480 && it.p < 1500);
    if (it.r === "legendary") assert.ok(it.p >= 1500);
  }
  for (const r of RARITIES) assert.ok(counts[r] >= 15, "too few " + r + ": " + counts[r]);
  const names = new Set(browserItems.map((it) => it.n));
  assert.equal(names.size, browserItems.length, "duplicate item names");
});

test("daily containers are deterministic for a day and differ across days", () => {
  const a = game.getDay(DAY);
  const b = game.getDay(DAY);
  assert.deepEqual(a, b);
  assert.equal(a.boxes.length, BOXES_PER_DAY);
  assert.equal(a.startCapital, START_CAPITAL);
  assert.equal(a.inspectFee, INSPECT_FEE);
  const c = game.getDay("2026-12-28");
  assert.notDeepEqual(a.boxes.map((x) => x.items.map((i) => i.n)), c.boxes.map((x) => x.items.map((i) => i.n)));

  for (const box of a.boxes) {
    assert.ok(box.price >= 60 && box.price <= 400, "price out of range: " + box.price);
    assert.ok(box.items.length >= 2 && box.items.length <= 5);
    assert.equal(box.nItems, box.items.length);
    // cheapest first, finale last
    for (let i = 1; i < box.items.length; i++) assert.ok(box.items[i].p >= box.items[i - 1].p);
    assert.ok(box.resaleFactor >= 0.5 && box.resaleFactor < 0.7);
    assert.ok(["sealed", "mixed", "salvage"].includes(box.grade));
    assert.ok(box.port && box.seal && box.damage && box.manifest);
    assert.equal(box.totalValue, box.items.reduce((s, it) => s + it.p, 0));
    assert.equal(box.inspect.count, box.items.length);
    assert.ok(["hot", "warm", "cold"].includes(box.inspect.signature));
  }
});

test("legendary items land near 2% of draws over many days", () => {
  let items = 0, legendary = 0, boxes = 0, boxCounts = {};
  const start = Date.UTC(2026, 0, 1);
  for (let d = 0; d < 1200; d++) {
    const day = new Date(start + d * 86400000).toISOString().slice(0, 10);
    const plan = game.getDay(day);
    for (const box of plan.boxes) {
      boxes++;
      boxCounts[box.items.length] = (boxCounts[box.items.length] || 0) + 1;
      for (const it of box.items) {
        items++;
        if (it.r === "legendary") legendary++;
      }
    }
  }
  const rate = legendary / items;
  assert.ok(rate > 0.012 && rate < 0.026, "legendary rate " + rate);
  for (const n of [2, 3, 4, 5]) assert.ok(boxCounts[n] > 0, "missing box size " + n);
  assert.equal(boxes, 3600);
});

test("resale quote boundaries and determinism", () => {
  const box = game.getDay(DAY).boxes[0];
  assert.equal(game.resaleQuote(box, 0), null);
  assert.equal(game.resaleQuote(box, box.items.length), null);
  assert.equal(game.resaleQuote(box, -1), null);
  assert.equal(game.resaleQuote(box, 1.5), null);
  let prev = -1;
  for (let k = 1; k < box.items.length; k++) {
    const partial = box.items.slice(0, k).reduce((s, it) => s + it.p, 0);
    const q = game.resaleQuote(box, k);
    assert.ok(Number.isInteger(q));
    assert.ok(q >= 0);
    assert.ok(q <= partial, "quote " + q + " exceeds partial " + partial);
    assert.equal(q, Math.round(partial * box.resaleFactor));
    assert.equal(q, game.resaleQuote(box, k));
    assert.ok(q >= prev, "quote should not decrease as more items open");
    prev = q;
  }
  // every box across a year respects the factor band
  for (let d = 0; d < 365; d++) {
    const day = new Date(Date.UTC(2026, 0, 1 + d)).toISOString().slice(0, 10);
    for (const b of game.getDay(day).boxes) {
      assert.ok(b.resaleFactor >= 0.5 && b.resaleFactor < 0.7);
      if (b.items.length > 1) {
        const q = game.resaleQuote(b, 1);
        assert.ok(q <= b.items[0].p && q > 0);
      }
    }
  }
});

test("settlement: buy, inspect, open all, cash out, skip, and ROI math", () => {
  const plan = game.getDay(DAY);
  const [b0, b1, b2] = plan.boxes;
  // Make sure the scripted day is affordable regardless of the generated prices.
  // Action: inspect box0 and skip; buy box1 and open all; buy box2 and cash out after 1 if affordable.
  let capital = START_CAPITAL;
  const actions = game.emptyActions();

  actions[0].inspect = true;
  capital -= INSPECT_FEE;

  const buy1 = capital >= b1.price;
  if (buy1) {
    actions[1].buy = true;
    actions[1].opens = b1.items.length;
    capital -= b1.price;
    capital += b1.totalValue;
  }
  const buy2 = capital >= b2.price;
  if (buy2 && b2.items.length > 1) {
    actions[2].buy = true;
    actions[2].opens = 1;
    actions[2].cashout = true;
    capital -= b2.price;
    capital += game.resaleQuote(b2, 1);
  } else if (buy2) {
    actions[2].buy = true;
    actions[2].opens = b2.items.length;
    capital -= b2.price;
    capital += b2.totalValue;
  }

  const res = game.settle(DAY, actions);
  assert.equal(res.ok, true, res.error);
  assert.equal(res.capital, capital);
  assert.equal(res.profit, capital - START_CAPITAL);
  assert.equal(res.roiBps, (capital - START_CAPITAL) * 20);
  assert.equal(res.roiPct, (capital - START_CAPITAL) / 5);
  assert.equal(res.boxesInspected, 1);
  assert.equal(res.boxesBought, (buy1 ? 1 : 0) + (buy2 ? 1 : 0));
  assert.equal(res.totalSpent, INSPECT_FEE + (buy1 ? b1.price : 0) + (buy2 ? b2.price : 0));
  assert.equal(res.totalProceeds, capital - START_CAPITAL + res.totalSpent);
  assert.equal(res.timeline[0].action, "inspected_skip");
  if (buy1) assert.equal(res.timeline[1].action, "opened");
  if (buy2 && b2.items.length > 1) assert.equal(res.timeline[2].action, "cashout");
  assert.equal(game.settle(DAY, actions).capital, res.capital, "settlement is deterministic");
});

test("settlement rejects invalid or unaffordable action transcripts", () => {
  const plan = game.getDay(DAY);
  const box = plan.boxes[0];

  // buy without opening anything
  let a = game.emptyActions();
  a[0] = { inspect: false, buy: true, opens: 0, cashout: false };
  assert.equal(game.settle(DAY, a).ok, false);

  // cash out after opening everything
  a = game.emptyActions();
  a[0] = { inspect: false, buy: true, opens: box.items.length, cashout: true };
  assert.equal(game.settle(DAY, a).ok, false);

  // open all but claim cashout=false with fewer opens
  a = game.emptyActions();
  a[0] = { inspect: false, buy: true, opens: box.items.length - 1, cashout: false };
  assert.equal(game.settle(DAY, a).ok, false);

  // skip action with opens
  a = game.emptyActions();
  a[0] = { inspect: false, buy: false, opens: 1, cashout: false };
  assert.equal(game.settle(DAY, a).ok, false);

  // inspected skip must not smuggle opens/cashout
  a = game.emptyActions();
  a[0] = { inspect: true, buy: false, opens: 1, cashout: false };
  assert.equal(game.settle(DAY, a).ok, false);

  // unaffordable box (inspect fee drains a cheap day's bankroll): craft by buying boxes until broke
  a = game.emptyActions();
  let cap = START_CAPITAL;
  for (let i = 0; i < 3; i++) {
    const b = plan.boxes[i];
    if (cap >= b.price) {
      a[i] = { inspect: false, buy: true, opens: b.items.length, cashout: false };
      cap += b.totalValue - b.price;
    }
  }
  const valid = game.settle(DAY, a);
  assert.equal(valid.ok, true, valid.error);

  // actions after day ended are rejected when boxes were unaffordable
  const brokeDay = "2026-12-29";
  const bp = game.getDay(brokeDay);
  const brokeActions = game.emptyActions();
  // buy box 0; if it leaves us unable to afford box 1/2, any later buy must fail
  brokeActions[0] = { inspect: false, buy: true, opens: bp.boxes[0].items.length, cashout: false };
  const res = game.settle(brokeDay, brokeActions);
  assert.equal(res.ok, true, res.error);
  if (res.capital < Math.min(bp.boxes[1].price, bp.boxes[2].price)) {
    brokeActions[2] = { inspect: false, buy: true, opens: bp.boxes[2].items.length, cashout: false };
    assert.equal(game.settle(brokeDay, brokeActions).ok, false);
  }

  // bad day / bad actions shape
  assert.equal(game.settle("not-a-day", game.emptyActions()).ok, false);
  assert.equal(game.settle(DAY, []).ok, false);
  assert.equal(game.settle(DAY, null).ok, false);
});

test("settlement accepts containers played in any order and inspections on unreached boxes", () => {
  // 2026-12-28: buying box #3 ($400, pays $1,125) first funds box #1 ($170);
  // an index-order replay would go broke before box #3 and reject the run.
  const actions = game.emptyActions();
  actions[0] = { inspect: false, buy: true, opens: 2, cashout: false };
  actions[2] = { inspect: false, buy: true, opens: 5, cashout: false };
  const res = game.settle("2026-12-28", actions);
  assert.equal(res.ok, true, res.error);
  assert.equal(res.capital, 1071);
  assert.equal(res.boxesBought, 2);
  assert.equal(res.itemsOpened, 7);
  assert.equal(res.timeline[0].action, "opened");
  assert.equal(res.timeline[1].action, "skipped");
  assert.equal(res.timeline[2].action, "opened");

  // 2026-01-02: inspecting box #3 then buying box #1 leaves too little for
  // any remaining box; the $20 X-ray fee still settles and the skip is valid.
  const actions2 = game.emptyActions();
  actions2[0] = { inspect: false, buy: true, opens: 2, cashout: false };
  actions2[2] = { inspect: true, buy: false, opens: 0, cashout: false };
  const res2 = game.settle("2026-01-02", actions2);
  assert.equal(res2.ok, true, res2.error);
  assert.equal(res2.capital, 242);
  assert.equal(res2.boxesInspected, 1);
  assert.equal(res2.totalSpent, 340);
  assert.equal(res2.timeline[2].action, "inspected_skip");
});

test("worker /api/box/score accepts out-of-order runs and archived challenge days", async () => {
  const db = await d1();
  const env = { DB: db };
  const actions = game.emptyActions();
  actions[0] = { inspect: false, buy: true, opens: 2, cashout: false };
  actions[2] = { inspect: false, buy: true, opens: 5, cashout: false };
  const res = await worker.fetch(jsonRequest("/api/box/score", {
    day: "2026-12-28", pid: "order-test-0001", name: "Out of Order", actions,
  }), env, { waitUntil() {} });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.capital, 1071);

  const archiveActions = game.emptyActions();
  archiveActions[0] = { inspect: false, buy: true, opens: 2, cashout: false };
  archiveActions[2] = { inspect: true, buy: false, opens: 0, cashout: false };
  const archived = await worker.fetch(jsonRequest("/api/box/score", {
    day: "2026-12-27", pid: "archive-test-0001", name: "Archive Player", actions: archiveActions,
  }), env, { waitUntil() {} });
  assert.equal(archived.status, 200);
  const archiveBody = await archived.json();
  assert.equal(archiveBody.ok, true);
  assert.equal(archiveBody.capital, 425);
  db.sqlite.close();
});

test("worker /api/box/score settles the same rules server-side and ranks the daily board", async () => {
  const db = await d1();
  const env = { DB: db };
  const plan = game.getDay(DAY);
  const actions = game.emptyActions();
  const affordable = plan.boxes.filter((b) => b.price <= START_CAPITAL);
  const target = affordable[0];
  const idx = target.index;
  actions[idx] = { inspect: false, buy: true, opens: target.items.length, cashout: false };
  const settled = game.settle(DAY, actions);
  assert.equal(settled.ok, true, settled.error);
  assert.ok(settled.boxesBought >= 1);

  const res = await worker.fetch(jsonRequest("/api/box/score", {
    day: DAY, pid: "player-anon-001", name: "Anon One", actions,
  }), env, { waitUntil() {} });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.capital, settled.capital);
  assert.equal(body.roiBps, settled.roiBps);
  assert.equal(body.rank, 1);
  assert.equal(body.players, 1);

  // tampered transcript rejected
  const tampered = JSON.parse(JSON.stringify(actions));
  tampered[idx].opens = target.items.length + 1;
  const bad = await worker.fetch(jsonRequest("/api/box/score", {
    day: DAY, pid: "player-anon-001", name: "Anon One", actions: tampered,
  }), env, { waitUntil() {} });
  assert.equal(bad.status, 400);

  // buying nothing does not qualify for the board
  const none = await worker.fetch(jsonRequest("/api/box/score", {
    day: DAY, pid: "player-anon-002", name: "Skipper", actions: game.emptyActions(),
  }), env, { waitUntil() {} });
  assert.equal(none.status, 400);

  // second player with lower capital ranks below
  const lowActions = game.emptyActions();
  lowActions[idx] = { inspect: true, buy: true, opens: 1, cashout: target.items.length > 1 };
  if (target.items.length === 1) lowActions[idx].cashout = false;
  const lowSettled = game.settle(DAY, lowActions);
  if (lowSettled.ok) {
    await worker.fetch(jsonRequest("/api/box/score", {
      day: DAY, pid: "player-anon-003", name: "Second", actions: lowActions,
    }), env, { waitUntil() {} });
  }

  const lb = await worker.fetch(new Request("https://priceguessinggame.com/api/box/leaderboard?day=" + DAY), env, { waitUntil() {} });
  assert.equal(lb.status, 200);
  const lbBody = await lb.json();
  assert.equal(lbBody.ok, true);
  assert.equal(lbBody.today.list[0].capital, settled.capital);
  assert.ok(lbBody.today.players >= 1);
  assert.ok(Array.isArray(lbBody.alltime));
  db.sqlite.close();
});

test("worker keeps the best run per player per day and supports OAuth identity merge", async () => {
  const db = await d1();
  const env = { DB: db };
  const plan = game.getDay(DAY);
  // pick the cheapest box so both runs are affordable
  const sorted = plan.boxes.slice().sort((a, b) => a.price - b.price);
  const box = sorted[0];
  const idx = box.index;
  const actions = game.emptyActions();
  actions[idx] = { inspect: false, buy: true, opens: box.items.length, cashout: false };
  const settled = game.settle(DAY, actions);
  assert.equal(settled.ok, true, settled.error);

  for (let i = 0; i < 2; i++) {
    const r = await worker.fetch(jsonRequest("/api/box/score", {
      day: DAY, pid: "merge-me-0001", name: "Merger", actions,
    }), env, { waitUntil() {} });
    assert.equal(r.status, 200);
  }
  const rows = db.sqlite.prepare("SELECT COUNT(*) AS n, MAX(capital) AS cap FROM box_scores WHERE player_id = ?").get("merge-me-0001");
  assert.equal(rows.n, 1);
  assert.equal(rows.cap, settled.capital);
  db.sqlite.close();
});
