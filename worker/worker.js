// Price Guessing Game — edge API + static proxy
// Routes:
//   POST /api/score            — submit legacy daily price-guess score (server-side scoring)
//   GET  /api/leaderboard      — legacy price-guess board + community stats
//   POST /api/box/score        — submit v4 container-gamble run (server-side settlement, anti-cheat)
//   GET  /api/box/leaderboard  — v4 daily ROI board + all-time best ROI
//   GET  /api/health           — liveness
//   POST /api/auth/google      — verify Google ID token, create session, merge anon scores
//   GET  /api/auth/me          — current session identity
//   POST /api/auth/logout      — destroy session
//   POST /api/evt              — cookieless analytics (whitelist only; unknown → events_rejected)
//   GET  /<indexnow-key>.txt   — Bing IndexNow key (text/plain; not the Pages SPA)
// Everything else is proxied to the Pages deployment.
//
// Privacy-first analytics via D1 (DB / pgp-db):
//   Server-side page_view for HTML proxied to Pages (path, country, device, referrer).
//   POST /api/evt accepts { e, p, x1, x2 } from app.js.
//   No cookies, no IP, no pid/sub/email, no bid amounts, no file contents.
import { ITEMS } from "./items.mjs";
import { fetchOAuthProfile } from "./oauth.js";
import { createGame, START_CAPITAL, INSPECT_FEE } from "../v4-core.js";

const BOX_GAME = createGame(ITEMS);

const EPOCH = { y: 2026, m: 9, d: 4 }; // puzzle #1
const ITEMS_PER_UNIT = 5;
const SESSION_TTL = 30 * 86400; // 30 days
const AUTH_ORIGIN = "https://priceguessinggame.com";
const OAUTH_STATE_TTL = 1800;
const OAUTH_PROVIDERS = {
  google: { client: "GOOGLE_CLIENT_ID", secret: "GOOGLE_CLIENT_SECRET", authorize: "https://accounts.google.com/o/oauth2/v2/auth", scope: "openid email profile" },
  github: { client: "GITHUB_CLIENT_ID", secret: "GITHUB_CLIENT_SECRET", authorize: "https://github.com/login/oauth/authorize", scope: "read:user user:email" },
  x: { client: "X_CLIENT_ID", secret: "X_CLIENT_SECRET", authorize: "https://twitter.com/i/oauth2/authorize", scope: "users.read tweet.read" },
};
// Battle Royale: continuous 10-minute rounds, everyone plays the same unit
const BR_ROUND_MS = 600000;   // 10 min
const BR_GRACE_MS = 120000;   // submissions accepted 2 min past round end
const BR_ALIVE_MS = 15000;    // "live" freshness window for the scoreboard

// ---------- deterministic unit builder (must mirror app.js exactly) ----------
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
function buildUnit(seedStr) {
  const rng = mulberry32(hashStr(seedStr));
  const sorted = ITEMS.slice().sort((a, b) => a.p - b.p);
  const q = Math.floor(sorted.length / ITEMS_PER_UNIT);
  const picks = [];
  for (let i = 0; i < ITEMS_PER_UNIT; i++) {
    const lo = i * q;
    const hi = i === ITEMS_PER_UNIT - 1 ? sorted.length : (i + 1) * q;
    picks.push(sorted[lo + Math.floor(rng() * (hi - lo))]);
  }
  for (let j = picks.length - 1; j > 0; j--) {
    const k = Math.floor(rng() * (j + 1));
    [picks[j], picks[k]] = [picks[k], picks[j]];
  }
  return picks;
}
function scoreItem(guess, price) {
  const diffPct = Math.abs(guess - price) / price * 100;
  return Math.max(0, Math.round(100 - diffPct));
}

// ---------- helpers ----------
function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "access-control-allow-origin": "*",
      "cache-control": "no-store",
      ...headers,
    },
  });
}
// reflect origin for known hosts so pages.dev can send credentialed fetches
const CORS_ALLOW = ["https://priceguessinggame.com", "https://priceguessinggame.pages.dev"];
function withCors(request, resp) {
  const o = request.headers.get("Origin") || "";
  const out = new Response(resp.body, resp);
  if (CORS_ALLOW.includes(o) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o)) {
    out.headers.set("access-control-allow-origin", o);
    out.headers.set("access-control-allow-credentials", "true");
    out.headers.append("vary", "Origin");
  }
  return out;
}
function validDay(day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day || "")) return false;
  const t = Date.parse(day + "T00:00:00Z");
  if (isNaN(t)) return false;
  const epoch = Date.UTC(EPOCH.y, EPOCH.m - 1, EPOCH.d);
  const tomorrow = Date.now() + 86400000; // tolerate timezone-ahead clients
  return t >= epoch && t <= tomorrow;
}
function cleanName(name) {
  let n = String(name || "").replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (!n) n = "Anonymous Bidder";
  return n.slice(0, 24);
}
async function readBody(request) {
  try { return await request.json(); } catch (e) { return null; }
}
function getCookie(request, name) {
  const cookie = request.headers.get("Cookie") || "";
  const m = new RegExp("(?:^|;\\s*)" + name + "=([A-Za-z0-9_-]+)").exec(cookie);
  return m ? m[1] : null;
}

// ---------- cookieless analytics (I2B64 pattern) ----------
const EVENT_NAMES = new Set([
  "page_view", "game_start", "game_complete", "round_abandon", "share",
  "box_inspect", "box_buy", "box_open", "box_cashout", "collection_view",
]);
const ASSET_EXTS = /\.(css|js|mjs|map|png|jpe?g|gif|svg|webp|avif|ico|txt|xml|json|webmanifest|woff2?)$/i;
// Public Bing IndexNow key. Body of /418ec399e2124793900f12e9833f600b.txt must stay exactly this value.
const INDEXNOW_KEY = "418ec399e2124793900f12e9833f600b";
const INDEXNOW_PATH = "/" + INDEXNOW_KEY + ".txt";

function deviceType(ua) {
  if (!ua) return "unknown";
  if (/iPad|Tablet/i.test(ua)) return "tablet";
  if (/Mobi|Android|iPhone/i.test(ua)) return "mobile";
  return "desktop";
}

function clip(v, n) {
  return String(v == null ? "" : v).slice(0, n);
}

async function logEvent(env, name, page, x1, x2, country, device, referrer) {
  try {
    if (!env.DB) return;
    await env.DB.prepare(
      "INSERT INTO events (name, page, x1, x2, country, device, referrer) VALUES (?, ?, ?, ?, ?, ?, ?)"
    )
      .bind(clip(name, 24), clip(page, 120), clip(x1, 60), clip(x2, 60), clip(country, 4), clip(device, 10), clip(referrer, 180))
      .run();
  } catch (e) {
    // analytics must never break the site
  }
}

async function logRejected(env, name, page, reason) {
  try {
    if (!env.DB) return;
    await env.DB.prepare(
      "INSERT INTO events_rejected (name, page, reason) VALUES (?, ?, ?)"
    )
      .bind(clip(name, 24) || "unknown", clip(page, 120), clip(reason, 60))
      .run();
  } catch (e) {
    // analytics must never break the site
  }
}

function requestMeta(request) {
  return {
    country: request.cf && request.cf.country,
    device: deviceType(request.headers.get("user-agent")),
    referrer: request.headers.get("referer"),
  };
}

// POST /api/evt — { e, p, x1, x2 }; unknown names go to events_rejected (no silent drop)
async function handleEvt(request, env) {
  try {
    const d = (await readBody(request)) || {};
    const name = clip(d.e, 24);
    const page = clip(d.p, 120);
    const meta = requestMeta(request);
    if (EVENT_NAMES.has(name)) {
      await logEvent(env, name, page, d.x1, d.x2, meta.country, meta.device, meta.referrer);
    } else {
      await logRejected(env, name, page, "not_in_whitelist");
    }
  } catch (e) {
    // always 204
  }
  return new Response(null, { status: 204 });
}

// ---------- session helpers ----------
async function sessionUser(request, env) {
  const sid = getCookie(request, "pgg_session");
  if (!sid) return null;
  const row = await env.DB.prepare(
    `SELECT u.sub, u.name, u.email, u.picture FROM sessions s
     JOIN users u ON u.sub = s.sub
     WHERE s.sid = ?1 AND s.expires_at > ?2`
  ).bind(sid, Date.now()).first();
  return row || null;
}
function sessionCookie(sid, maxAge) {
  return { "set-cookie": `pgg_session=${sid}; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}; Path=/` };
}

// ---------- Google ID token verification (RS256 via JWKS) ----------
let jwksCache = null, jwksAt = 0;
async function getJwks() {
  if (jwksCache && Date.now() - jwksAt < 3600000) return jwksCache;
  const r = await fetch("https://www.googleapis.com/oauth2/v3/certs");
  jwksCache = await r.json();
  jwksAt = Date.now();
  return jwksCache;
}
function b64urlToBytes(s) {
  s = s.replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  const bin = atob(s);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}
async function verifyGoogleIdToken(token, clientId) {
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("malformed token");
  const header = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[0])));
  const payload = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[1])));
  if (header.alg !== "RS256") throw new Error("bad alg");
  if (!["https://accounts.google.com", "accounts.google.com"].includes(payload.iss)) throw new Error("bad issuer");
  if (payload.aud !== clientId) throw new Error("bad audience");
  if (!payload.sub || typeof payload.exp !== "number" || payload.exp * 1000 < Date.now()) throw new Error("expired");

  const jwks = await getJwks();
  const jwk = jwks.keys.find(k => k.kid === header.kid);
  if (!jwk) throw new Error("unknown key");
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const data = new TextEncoder().encode(parts[0] + "." + parts[1]);
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64urlToBytes(parts[2]).buffer, data);
  if (!ok) throw new Error("bad signature");
  return payload;
}

// ---------- POST /api/auth/google ----------
async function handleAuthGoogle(request, env) {
  const clientId = env.GOOGLE_CLIENT_ID;
  if (!clientId) return json({ ok: false, error: "auth not configured" }, 503);
  const body = await readBody(request);
  if (!body || !body.credential) return json({ ok: false, error: "missing credential" }, 400);

  let payload;
  try { payload = await verifyGoogleIdToken(body.credential, clientId); }
  catch (e) { return json({ ok: false, error: "invalid token: " + e.message }, 401); }

  const sub = payload.sub;
  const name = cleanName(payload.name || payload.email || "Bidder");
  const email = typeof payload.email === "string" ? payload.email.slice(0, 120) : null;
  const picture = typeof payload.picture === "string" && /^https:\/\//.test(payload.picture) ? payload.picture : null;

  const db = env.DB;
  await db.prepare(
    `INSERT INTO users (sub, name, email, picture) VALUES (?1, ?2, ?3, ?4)
     ON CONFLICT(sub) DO UPDATE SET name = ?2, email = ?3, picture = ?4, last_login = datetime('now')`
  ).bind(sub, name, email, picture).run();

  // merge anonymous scores into the Google identity (avoid PK clashes)
  const anonPid = typeof body.anonPid === "string" && /^[A-Za-z0-9-]{8,64}$/.test(body.anonPid) && !body.anonPid.startsWith("g-") ? body.anonPid : null;
  if (anonPid) {
    await db.prepare(
      `UPDATE scores SET player_id = ?1, name = ?2
       WHERE player_id = ?3
         AND day NOT IN (SELECT day FROM scores WHERE player_id = ?1)`
    ).bind("g-" + sub, name, anonPid).run();
    await db.prepare(
      `UPDATE box_scores SET player_id = ?1, name = ?2
       WHERE player_id = ?3
         AND day NOT IN (SELECT day FROM box_scores WHERE player_id = ?1)`
    ).bind("g-" + sub, name, anonPid).run();
  }

  const sid = crypto.randomUUID() + "-" + Date.now().toString(36);
  await db.prepare(`INSERT INTO sessions (sid, sub, expires_at) VALUES (?1, ?2, ?3)`)
    .bind(sid, sub, Date.now() + SESSION_TTL * 1000).run();

  return json({ ok: true, name, picture, sub }, 200, sessionCookie(sid, SESSION_TTL));
}

// ---------- GET /api/auth/config ----------
async function handleAuthConfig(env) {
  return json({ ok: true, clientId: env.GOOGLE_CLIENT_ID || null });
}

// ---------- GET /api/auth/me ----------
async function handleAuthMe(request, env) {
  const user = await sessionUser(request, env);
  if (!user) return json({ ok: false }, 401);
  return json({ ok: true, sub: user.sub, name: user.name, picture: user.picture });
}

// ---------- POST /api/auth/logout ----------
async function handleAuthLogout(request, env) {
  const sid = getCookie(request, "pgg_session");
  if (sid) await env.DB.prepare(`DELETE FROM sessions WHERE sid = ?1`).bind(sid).run();
  return json({ ok: true }, 200, sessionCookie("", 0));
}

function randomToken(bytes = 32) {
  const data = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...data)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function stateCookie(nonce, maxAge = OAUTH_STATE_TTL) {
  return `pgg_oauth_nonce=${nonce}; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}; Path=/api/auth/oauth`;
}
function oauthRedirectUri() { return AUTH_ORIGIN + "/api/auth/oauth/callback"; }
function oauthCredentials(env, provider) {
  const cfg = OAUTH_PROVIDERS[provider];
  return cfg && env[cfg.client] && env[cfg.secret] ? cfg : null;
}

async function handleAuthProviders(env) {
  const providers = Object.keys(OAUTH_PROVIDERS).filter(id => oauthCredentials(env, id));
  return json({ ok: true, providers });
}

async function handleOAuthStart(request, env, provider) {
  const cfg = oauthCredentials(env, provider);
  if (!cfg) return json({ ok: false, error: "provider unavailable" }, 404);
  const state = randomToken();
  const nonce = randomToken();
  const verifier = provider === "x" ? randomToken(48) : null;
  const expiresAt = Date.now() + OAUTH_STATE_TTL * 1000;
  await env.DB.prepare(
    "INSERT INTO oauth_states (state, nonce, provider, verifier, expires_at) VALUES (?1, ?2, ?3, ?4, ?5)"
  ).bind(state, nonce, provider, verifier, expiresAt).run();

  const authorize = new URL(cfg.authorize);
  authorize.searchParams.set("client_id", env[cfg.client]);
  authorize.searchParams.set("redirect_uri", oauthRedirectUri());
  authorize.searchParams.set("response_type", "code");
  authorize.searchParams.set("scope", cfg.scope);
  authorize.searchParams.set("state", state);
  if (provider === "x") {
    authorize.searchParams.set("code_challenge_method", "S256");
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    authorize.searchParams.set("code_challenge", btoa(String.fromCharCode(...new Uint8Array(digest))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""));
  }
  return new Response(null, { status: 302, headers: { location: authorize.toString(), "cache-control": "no-store", "set-cookie": stateCookie(nonce) } });
}

async function handleOAuthCallback(request, env, url) {
  const state = url.searchParams.get("state") || "";
  const code = url.searchParams.get("code") || "";
  const nonce = getCookie(request, "pgg_oauth_nonce");
  const clearNonce = { "set-cookie": stateCookie("", 0) };
  if (!state || !nonce) return json({ ok: false, error: "invalid oauth state" }, 400, clearNonce);

  // The matching, unexpired state is consumed in one D1 statement, so replay and races fail closed.
  const row = await env.DB.prepare(
    "DELETE FROM oauth_states WHERE state = ?1 AND nonce = ?2 AND expires_at > ?3 RETURNING provider, verifier"
  ).bind(state, nonce, Date.now()).first();
  if (!row) return json({ ok: false, error: "invalid oauth state" }, 400, clearNonce);
  if (!code || url.searchParams.has("error")) return json({ ok: false, error: "oauth authorization failed" }, 400, clearNonce);
  const cfg = oauthCredentials(env, row.provider);
  if (!cfg) return json({ ok: false, error: "provider unavailable" }, 503, clearNonce);

  let profile;
  try { profile = await fetchOAuthProfile(row.provider, env, code, oauthRedirectUri(), row.verifier); }
  catch (e) { return json({ ok: false, error: "oauth profile unavailable" }, 401, clearNonce); }
  if (!profile || typeof profile.sub !== "string" || !profile.sub || !["google", "github", "x"].includes(row.provider)) {
    return json({ ok: false, error: "oauth profile unavailable" }, 401, clearNonce);
  }
  const sub = row.provider === "google" ? profile.sub : row.provider + "-" + profile.sub;
  const name = cleanName(profile.name || profile.email || "Bidder");
  const email = typeof profile.email === "string" ? profile.email.slice(0, 120) : null;
  const picture = typeof profile.picture === "string" && /^https:\/\//.test(profile.picture) ? profile.picture.slice(0, 500) : null;
  await env.DB.prepare(
    `INSERT INTO users (sub, name, email, picture) VALUES (?1, ?2, ?3, ?4)
     ON CONFLICT(sub) DO UPDATE SET name = ?2, email = ?3, picture = ?4, last_login = datetime('now')`
  ).bind(sub, name, email, picture).run();
  const sid = crypto.randomUUID() + "-" + Date.now().toString(36);
  await env.DB.prepare("INSERT INTO sessions (sid, sub, expires_at) VALUES (?1, ?2, ?3)")
    .bind(sid, sub, Date.now() + SESSION_TTL * 1000).run();
  const headers = new Headers({ location: AUTH_ORIGIN + "/", "cache-control": "no-store" });
  headers.append("set-cookie", sessionCookie(sid, SESSION_TTL)["set-cookie"]);
  headers.append("set-cookie", clearNonce["set-cookie"]);
  return new Response(null, { status: 302, headers });
}

// ---------- POST /api/score ----------
async function handleScore(request, env) {
  const body = await readBody(request);
  if (!body) return json({ ok: false, error: "bad json" }, 400);

  const day = String(body.day || "");
  const guesses = Array.isArray(body.guesses) ? body.guesses : null;

  if (!validDay(day)) return json({ ok: false, error: "bad day" }, 400);
  if (!guesses || guesses.length !== ITEMS_PER_UNIT ||
      !guesses.every(g => Number.isInteger(g) && g >= 1 && g <= 9999999)) {
    return json({ ok: false, error: "bad guesses" }, 400);
  }

  // identity: Google session wins over anonymous client-provided id
  const user = await sessionUser(request, env);
  let pid, name;
  if (user) {
    pid = "g-" + user.sub;
    name = user.name;
  } else {
    pid = String(body.pid || "");
    name = cleanName(body.name);
    if (!/^[A-Za-z0-9-]{8,64}$/.test(pid)) return json({ ok: false, error: "bad pid" }, 400);
  }

  // server-side scoring from the canonical item set (anti-cheat)
  // Mirrors app.js: base 100 - diffPct, plus green-streak bonus (+10, +20, +30, +40).
  const unit = buildUnit("daily-" + day);
  let total = 0, greens = 0, streak = 0, bonus = 0;
  for (let i = 0; i < ITEMS_PER_UNIT; i++) {
    const s = scoreItem(guesses[i], unit[i].p);
    total += s;
    const diffPct = Math.abs(guesses[i] - unit[i].p) / unit[i].p * 100;
    if (diffPct <= 10) {
      greens++;
      streak++;
      if (streak >= 2) bonus += (streak - 1) * 10;
    } else {
      streak = 0;
    }
  }
  total += bonus;

  const db = env.DB;
  await db.prepare(
    `INSERT INTO scores (day, player_id, name, total, greens, guesses)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6)
     ON CONFLICT(day, player_id) DO UPDATE SET
       name = ?3, total = excluded.total, greens = excluded.greens,
       guesses = ?6, updated_at = datetime('now')
     WHERE excluded.total > scores.total`
  ).bind(day, pid, name, total, greens, JSON.stringify(guesses)).run();

  const stats = await db.prepare(
    `SELECT COUNT(*) AS players, AVG(total) AS avg_total FROM scores WHERE day = ?1`
  ).bind(day).first();
  const better = await db.prepare(
    `SELECT COUNT(*) AS n FROM scores WHERE day = ?1 AND total > ?2`
  ).bind(day, total).first();

  // community average bid per item (sample cap 500)
  let community = null;
  const rows = await db.prepare(
    `SELECT guesses FROM scores WHERE day = ?1 ORDER BY updated_at DESC LIMIT 500`
  ).bind(day).all();
  if (rows.results && rows.results.length) {
    community = [0, 0, 0, 0, 0];
    let cnt = 0;
    for (const r of rows.results) {
      try {
        const g = JSON.parse(r.guesses);
        if (Array.isArray(g) && g.length === ITEMS_PER_UNIT) {
          for (let i = 0; i < ITEMS_PER_UNIT; i++) community[i] += g[i];
          cnt++;
        }
      } catch (e) { /* skip malformed */ }
    }
    if (cnt > 0) community = community.map(v => Math.round(v / cnt));
    else community = null;
  }

  const players = stats ? stats.players : 0;
  return json({
    ok: true,
    total,
    bonus,
    greens,
    rank: (better ? better.n : 0) + 1,
    players,
    avgTotal: stats && stats.avg_total != null ? Math.round(stats.avg_total) : null,
    community,
  });
}

// ---------- GET /api/leaderboard ----------
async function handleLeaderboard(request, env, url) {
  const day = url.searchParams.get("day") || "";
  if (!validDay(day)) return json({ ok: false, error: "bad day" }, 400);
  const db = env.DB;

  const today = await db.prepare(
    `SELECT player_id, name, total, greens FROM scores
     WHERE day = ?1 ORDER BY total DESC, updated_at ASC LIMIT 20`
  ).bind(day).all();
  const stats = await db.prepare(
    `SELECT COUNT(*) AS players, AVG(total) AS avg_total FROM scores WHERE day = ?1`
  ).bind(day).first();
  const alltime = await db.prepare(
    `SELECT g.player_id AS player_id, g.name AS name, g.best AS best, c.games AS games
     FROM (SELECT player_id, name, MAX(total) AS best FROM scores GROUP BY player_id ORDER BY best DESC LIMIT 20) g
     JOIN (SELECT player_id, COUNT(*) AS games FROM scores GROUP BY player_id) c
       ON c.player_id = g.player_id
     ORDER BY g.best DESC LIMIT 20`
  ).all();

  return json({
    ok: true,
    today: {
      list: today.results || [],
      players: stats ? stats.players : 0,
      avgTotal: stats && stats.avg_total != null ? Math.round(stats.avg_total) : null,
    },
    alltime: alltime.results || [],
  });
}

// ---------- v4 Container Gamble: POST /api/box/score ----------
// The client submits only its action transcript; the server rebuilds the day's
// containers with the shared deterministic rules (v4-core.js) and settles it.
async function handleBoxScore(request, env) {
  const body = await readBody(request);
  if (!body) return json({ ok: false, error: "bad json" }, 400);
  const day = String(body.day || "");
  if (!validDay(day)) return json({ ok: false, error: "bad day" }, 400);
  if (!Array.isArray(body.actions)) return json({ ok: false, error: "bad actions" }, 400);

  const settled = BOX_GAME.settle(day, body.actions);
  if (!settled.ok) return json({ ok: false, error: settled.error }, 400);
  if (settled.boxesBought < 1) return json({ ok: false, error: "no boxes bought" }, 400);

  const user = await sessionUser(request, env);
  let pid, name;
  if (user) {
    pid = "g-" + user.sub;
    name = user.name;
  } else {
    pid = String(body.pid || "");
    name = cleanName(body.name);
    if (!/^[A-Za-z0-9-]{8,64}$/.test(pid)) return json({ ok: false, error: "bad pid" }, 400);
  }

  const db = env.DB;
  const bestItem = settled.bestFind ? settled.bestFind.n : null;
  const actionsJson = JSON.stringify(body.actions);
  await db.prepare(
    `INSERT INTO box_scores (day, player_id, name, capital, roi_bps, boxes_bought, items_opened, best_item, actions)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
     ON CONFLICT(day, player_id) DO UPDATE SET
       name = excluded.name, capital = excluded.capital, roi_bps = excluded.roi_bps,
       boxes_bought = excluded.boxes_bought, items_opened = excluded.items_opened,
       best_item = excluded.best_item, actions = excluded.actions, updated_at = datetime('now')
     WHERE excluded.capital > box_scores.capital`
  ).bind(day, pid, name, settled.capital, settled.roiBps, settled.boxesBought, settled.itemsOpened, bestItem, actionsJson).run();

  // The board keeps a player's best run for the day; rank against what is stored.
  const stored = await db.prepare(
    `SELECT capital, roi_bps FROM box_scores WHERE day = ?1 AND player_id = ?2`
  ).bind(day, pid).first();
  const finalCapital = stored ? stored.capital : settled.capital;
  const finalRoiBps = stored ? stored.roi_bps : settled.roiBps;

  const stats = await db.prepare(
    `SELECT COUNT(*) AS players, AVG(capital) AS avg_capital, AVG(roi_bps) AS avg_roi_bps FROM box_scores WHERE day = ?1`
  ).bind(day).first();
  const better = await db.prepare(
    `SELECT COUNT(*) AS n FROM box_scores WHERE day = ?1 AND capital > ?2`
  ).bind(day, finalCapital).first();

  return json({
    ok: true,
    day,
    capital: finalCapital,
    profit: finalCapital - START_CAPITAL,
    roiBps: finalRoiBps,
    boxesBought: settled.boxesBought,
    itemsOpened: settled.itemsOpened,
    bestFind: settled.bestFind,
    rank: (better ? better.n : 0) + 1,
    players: stats ? stats.players : 0,
    avgCapital: stats && stats.avg_capital != null ? Math.round(stats.avg_capital) : null,
    avgRoiBps: stats && stats.avg_roi_bps != null ? Math.round(stats.avg_roi_bps) : null,
  });
}

// ---------- v4 Container Gamble: GET /api/box/leaderboard?day= ----------
async function handleBoxLeaderboard(request, env, url) {
  const day = url.searchParams.get("day") || "";
  if (!validDay(day)) return json({ ok: false, error: "bad day" }, 400);
  const db = env.DB;

  const today = await db.prepare(
    `SELECT player_id, name, capital, roi_bps, boxes_bought, items_opened, best_item FROM box_scores
     WHERE day = ?1 ORDER BY capital DESC, updated_at ASC LIMIT 20`
  ).bind(day).all();
  const stats = await db.prepare(
    `SELECT COUNT(*) AS players, AVG(capital) AS avg_capital, AVG(roi_bps) AS avg_roi_bps FROM box_scores WHERE day = ?1`
  ).bind(day).first();
  const alltime = await db.prepare(
    `SELECT g.player_id AS player_id, g.name AS name, g.best_capital AS best_capital,
            g.best_roi_bps AS best_roi_bps, g.best_day AS best_day, c.games AS games
     FROM (SELECT player_id, name, MAX(capital) AS best_capital, MAX(roi_bps) AS best_roi_bps,
                  (SELECT day FROM box_scores b2 WHERE b2.player_id = b1.player_id ORDER BY capital DESC LIMIT 1) AS best_day
           FROM box_scores b1 GROUP BY player_id ORDER BY best_roi_bps DESC LIMIT 20) g
     JOIN (SELECT player_id, COUNT(*) AS games FROM box_scores GROUP BY player_id) c
       ON c.player_id = g.player_id
     ORDER BY g.best_roi_bps DESC LIMIT 20`
  ).all();

  return json({
    ok: true,
    startCapital: START_CAPITAL,
    inspectFee: INSPECT_FEE,
    today: {
      list: today.results || [],
      players: stats ? stats.players : 0,
      avgCapital: stats && stats.avg_capital != null ? Math.round(stats.avg_capital) : null,
      avgRoiBps: stats && stats.avg_roi_bps != null ? Math.round(stats.avg_roi_bps) : null,
    },
    alltime: alltime.results || [],
  });
}

// ---------- Battle Royale ----------
function brCurrentRound() { return Math.floor(Date.now() / BR_ROUND_MS); }
function brRoundStart(round) { return round * BR_ROUND_MS; }
function validRound(round) {
  if (!Number.isInteger(round)) return false;
  const cur = brCurrentRound();
  return round <= cur && round >= cur - 1; // current + 2-min grace for the previous
}
function brLeaderRow(r, now) {
  return {
    player_id: r.player_id, name: r.name, idx: r.idx, total: r.total,
    alive: now - r.updated_at < BR_ALIVE_MS,
  };
}

// POST /api/br/guess — one item at a time, sequential, server-scored
async function handleBrGuess(request, env) {
  const body = await readBody(request);
  if (!body) return json({ ok: false, error: "bad json" }, 400);
  const round = body.round;
  const idx = body.idx;
  const guess = body.guess;
  if (!validRound(round)) return json({ ok: false, error: "round closed" }, 400);
  if (!Number.isInteger(idx) || idx < 0 || idx >= ITEMS_PER_UNIT) return json({ ok: false, error: "bad idx" }, 400);
  if (!Number.isInteger(guess) || guess < 1 || guess > 9999999) return json({ ok: false, error: "bad guess" }, 400);

  const user = await sessionUser(request, env);
  let pid, name;
  if (user) {
    pid = "g-" + user.sub;
    name = user.name;
  } else {
    pid = String(body.pid || "");
    name = cleanName(body.name);
    if (!/^[A-Za-z0-9-]{8,64}$/.test(pid)) return json({ ok: false, error: "bad pid" }, 400);
  }

  const db = env.DB;
  const prev = await db.prepare(
    `SELECT idx, total, greens, guesses FROM br_scores WHERE round = ?1 AND player_id = ?2`
  ).bind(round, pid).first();
  if (prev && prev.idx >= ITEMS_PER_UNIT) return json({ ok: false, error: "already finished" }, 400);
  if (idx !== (prev ? prev.idx : 0)) return json({ ok: false, error: "out of sync", serverIdx: prev ? prev.idx : 0 }, 409);

  const unit = buildUnit("br-" + round);
  const item = unit[idx];
  const s = scoreItem(guess, item.p);
  const diffPct = Math.abs(guess - item.p) / item.p * 100;
  const total = (prev ? prev.total : 0) + s;
  const greens = (prev ? prev.greens : 0) + (diffPct <= 10 ? 1 : 0);
  const guessesArr = prev ? JSON.parse(prev.guesses || "[]") : [];
  guessesArr.push(guess);
  const now = Date.now();

  await db.prepare(
    `INSERT INTO br_scores (round, player_id, name, idx, total, greens, guesses, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
     ON CONFLICT(round, player_id) DO UPDATE SET
       name = ?3, idx = ?4, total = ?5, greens = ?6, guesses = ?7, updated_at = ?8`
  ).bind(round, pid, name, idx + 1, total, greens, JSON.stringify(guessesArr), now).run();

  const better = await db.prepare(
    `SELECT COUNT(*) AS n FROM br_scores WHERE round = ?1 AND total > ?2`
  ).bind(round, total).first();
  const players = await db.prepare(
    `SELECT COUNT(*) AS n FROM br_scores WHERE round = ?1`
  ).bind(round).first();
  const top = await db.prepare(
    `SELECT player_id, name, idx, total, updated_at FROM br_scores
     WHERE round = ?1 ORDER BY total DESC, updated_at ASC LIMIT 10`
  ).bind(round).all();

  return json({
    ok: true,
    round,
    idx: idx + 1,
    itemScore: s,
    total,
    greens,
    rank: (better ? better.n : 0) + 1,
    players: players ? players.n : 1,
    roundEnd: brRoundStart(round) + BR_ROUND_MS,
    leaders: (top.results || []).map(r => brLeaderRow(r, now)),
  });
}

// GET /api/br/state?round=&pid=
async function handleBrState(request, env, url) {
  let round = parseInt(url.searchParams.get("round") || "", 10);
  if (!Number.isInteger(round)) round = brCurrentRound();
  if (!validRound(round)) return json({ ok: false, error: "bad round" }, 400);
  const pid = url.searchParams.get("pid") || null;
  const now = Date.now();
  const db = env.DB;

  const top = await db.prepare(
    `SELECT player_id, name, idx, total, updated_at FROM br_scores
     WHERE round = ?1 ORDER BY total DESC, updated_at ASC LIMIT 20`
  ).bind(round).all();
  const players = await db.prepare(
    `SELECT COUNT(*) AS n FROM br_scores WHERE round = ?1`
  ).bind(round).first();
  let me = null;
  if (pid) {
    const row = await db.prepare(
      `SELECT idx, total FROM br_scores WHERE round = ?1 AND player_id = ?2`
    ).bind(round, pid).first();
    if (row) me = { idx: row.idx, total: row.total };
  }

  return json({
    ok: true,
    round,
    now,
    roundStart: brRoundStart(round),
    roundEnd: brRoundStart(round) + BR_ROUND_MS,
    finished: now > brRoundStart(round) + BR_ROUND_MS,
    players: players ? players.n : 0,
    me,
    leaders: (top.results || []).map(r => brLeaderRow(r, now)),
  });
}

// ---------- fetch handler ----------
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    // http -> https 301 on the canonical host
    if (url.protocol === "http:") {
      url.protocol = "https:";
      return Response.redirect(url.toString(), 301);
    }

    // www -> apex 301（需在 Cloudflare 加 www DNS 记录并把 www 路由/自定义域指到本 Worker 才生效）
    if (url.hostname === "www.priceguessinggame.com") {
      url.hostname = "priceguessinggame.com";
      return Response.redirect(url.toString(), 301);
    }

    if ((path === "/api/auth/oauth/start" || path === "/api/auth/oauth/callback") && url.hostname !== "priceguessinggame.com") {
      return Response.redirect(AUTH_ORIGIN + path + url.search, 302);
    }

    if (request.method === "OPTIONS") {
      return withCors(request, new Response(null, {
        status: 204,
        headers: {
          "access-control-allow-methods": "GET, POST, OPTIONS",
          "access-control-allow-headers": "content-type",
        },
      }));
    }

    if (path === "/api/health") return withCors(request, json({ ok: true, ts: Date.now() }));

    if (path === "/api/evt" && request.method === "POST") {
      try { return withCors(request, await handleEvt(request, env)); }
      catch (e) { return withCors(request, new Response(null, { status: 204 })); }
    }

    if (path === "/api/auth/config" && request.method === "GET") {
      try { return withCors(request, await handleAuthConfig(env)); }
      catch (e) { return json({ ok: false, error: "server error" }, 500); }
    }
    if (path === "/api/auth/providers" && request.method === "GET") {
      try { return withCors(request, await handleAuthProviders(env)); }
      catch (e) { return json({ ok: false, error: "server error" }, 500); }
    }
    if (path === "/api/auth/oauth/start" && request.method === "GET") {
      try {
        const provider = url.searchParams.get("provider") || "";
        return withCors(request, await handleOAuthStart(request, env, provider));
      } catch (e) { return json({ ok: false, error: "server error" }, 500); }
    }
    if (path === "/api/auth/oauth/callback" && request.method === "GET") {
      try { return withCors(request, await handleOAuthCallback(request, env, url)); }
      catch (e) { return json({ ok: false, error: "server error" }, 500); }
    }

    if (path === "/api/auth/google" && request.method === "POST") {
      try { return withCors(request, await handleAuthGoogle(request, env)); }
      catch (e) { return json({ ok: false, error: "server error" }, 500); }
    }
    if (path === "/api/auth/me" && request.method === "GET") {
      try { return withCors(request, await handleAuthMe(request, env)); }
      catch (e) { return json({ ok: false, error: "server error" }, 500); }
    }
    if (path === "/api/auth/logout" && request.method === "POST") {
      try { return withCors(request, await handleAuthLogout(request, env)); }
      catch (e) { return json({ ok: false, error: "server error" }, 500); }
    }

    if (path === "/api/score" && request.method === "POST") {
      try { return withCors(request, await handleScore(request, env)); }
      catch (e) { return json({ ok: false, error: "server error" }, 500); }
    }

    if (path === "/api/leaderboard" && request.method === "GET") {
      try { return withCors(request, await handleLeaderboard(request, env, url)); }
      catch (e) { return json({ ok: false, error: "server error" }, 500); }
    }

    if (path === "/api/box/score" && request.method === "POST") {
      try { return withCors(request, await handleBoxScore(request, env)); }
      catch (e) { return json({ ok: false, error: "server error" }, 500); }
    }

    if (path === "/api/box/leaderboard" && request.method === "GET") {
      try { return withCors(request, await handleBoxLeaderboard(request, env, url)); }
      catch (e) { return json({ ok: false, error: "server error" }, 500); }
    }

    if (path === "/api/br/guess" && request.method === "POST") {
      try { return withCors(request, await handleBrGuess(request, env)); }
      catch (e) { return json({ ok: false, error: "server error" }, 500); }
    }
    if (path === "/api/br/state" && request.method === "GET") {
      try { return withCors(request, await handleBrState(request, env, url)); }
      catch (e) { return json({ ok: false, error: "server error" }, 500); }
    }

    // IndexNow verifies this URL with a plain-text GET. Pages is an SPA: unknown paths
    // are index.html (200, text/html). Return the key here so the proxy never runs.
    if (path === INDEXNOW_PATH && (request.method === "GET" || request.method === "HEAD")) {
      return new Response(INDEXNOW_KEY + "\n", {
        status: 200,
        headers: {
          "content-type": "text/plain; charset=utf-8",
          "cache-control": "public, max-age=86400",
          "x-content-type-options": "nosniff",
        },
      });
    }

    // everything else → Pages (server-side page_view for HTML only; no client page_view)
    if (request.method === "GET" && !path.startsWith("/api/") && !ASSET_EXTS.test(path)) {
      const meta = requestMeta(request);
      ctx.waitUntil(logEvent(env, "page_view", path || "/", "", "", meta.country, meta.device, meta.referrer));
    }
    url.hostname = "priceguessinggame.pages.dev";
    const resp = await fetch(new Request(url.toString(), request));
    const out = new Response(resp.body, resp);
    out.headers.delete("set-cookie");
    return out;
  },
};
