/* Price Guessing Game — core app (v4)
 * Main mode: Daily Containers — a deterministic "container gamble" shared with the
 * Worker via v4-core.js. Legacy modes kept playable: Price Guess (daily 5-find +
 * Endless practice) and Higher / Lower. Vanilla JS, no build step.
 */
import { createGame, START_CAPITAL, INSPECT_FEE, RARITIES, RARITY_META } from "/v4-core.js";
"use strict";

(function () {
  // ---------- Config ----------
  var EPOCH = { y: 2026, m: 9, d: 4 }; // puzzle #1
  var ITEMS_PER_UNIT = 5;
  var MAX_SCORE = 600;
  var STORAGE_STATS = "pgg_stats_v1";
  var STORAGE_PID = "pgg_pid_v1";
  var STORAGE_ANON_PID = "pgg_anon_pid_v1";
  var STORAGE_NAME = "pgg_name_v1";
  var DAILY_PREFIX = "pgg_daily_";
  var RUN_PREFIX = "pgg_run_";
  var CLOSER_PREFIX = "pgg_closer_";
  var LANG_KEY = "pgg_" + "lang_" + "v4";
  var SOUND_KEY = "pgg_" + "sound_" + "v4";
  var BOX_STATS_KEY = "pgg_" + "boxstats_" + "v4";
  var BOX_RUN_PREFIX = "pgg_box_run_v4_";
  var COLLECTION_KEY = "pgg_" + "collection_" + "v4";
  var GAME = createGame(window.ITEMS);
  // Session cookie is authoritative; this mirrors the signed-in profile for UI.
  var auth = { ready: false, user: null, clientId: null, providers: [] };
  var SANS = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif";
  var SERIF = "'Iowan Old Style', 'Palatino Linotype', Palatino, Georgia, serif";

  // ---------- Utils ----------
  function $(id) { return document.getElementById(id); }

  function fmtMoney(n) {
    var v = Math.round(Math.abs(n || 0));
    return (n < 0 ? "-$" : "$") + v.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  }

  function fmtRoi(bps) {
    if (bps == null) return "0%";
    var pct = bps / 100;
    var txt = Math.abs(pct).toFixed(Math.abs(pct % 1) < 0.05 ? 0 : 1);
    return (pct > 0 ? "+" : pct < 0 ? "-" : "") + txt + "%";
  }

  function fmtRoiSigned(bps) { return fmtRoi(bps); }

  function lowerFirst(s) { s = String(s || ""); return s.charAt(0).toLowerCase() + s.slice(1); }

  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function hashStr(s) {
    var h = 2166136261;
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function pad2(n) { return n < 10 ? "0" + n : "" + n; }
  function dateKey(d) { return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()); }
  function todayDate() { var n = new Date(); return new Date(n.getFullYear(), n.getMonth(), n.getDate()); }
  function addDays(d, n) { var x = new Date(d.getTime()); x.setDate(x.getDate() + n); return x; }
  function parseDayKey(s) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || "");
    if (!m) return null;
    var d = new Date(+m[1], +m[2] - 1, +m[3]);
    if (d.getFullYear() !== +m[1] || d.getMonth() !== +m[2] - 1 || d.getDate() !== +m[3]) return null;
    return d;
  }
  function puzzleNum(d) {
    var a = Date.UTC(EPOCH.y, EPOCH.m - 1, EPOCH.d);
    var b = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
    return Math.floor((b - a) / 86400000) + 1;
  }
  function fmtDate(d) {
    return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  }
  function readJSON(key) {
    try { return JSON.parse(localStorage.getItem(key)); } catch (e) { return null; }
  }
  function writeJSON(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) {}
  }
  function removeKey(key) { try { localStorage.removeItem(key); } catch (e) {} }

  // ---------- Item pool / deterministic unit builder ----------
  function buildUnit(seedStr, pool) {
    var src = (pool && pool.length >= ITEMS_PER_UNIT) ? pool : ITEMS;
    var rng = mulberry32(hashStr(seedStr));
    var sorted = src.slice().sort(function (a, b) { return a.p - b.p; });
    var q = Math.floor(sorted.length / ITEMS_PER_UNIT);
    var picks = [];
    for (var i = 0; i < ITEMS_PER_UNIT; i++) {
      var lo = i * q;
      var hi = (i === ITEMS_PER_UNIT - 1) ? sorted.length : (i + 1) * q;
      picks.push(sorted[lo + Math.floor(rng() * (hi - lo))]);
    }
    for (var j = picks.length - 1; j > 0; j--) {
      var k = Math.floor(rng() * (j + 1));
      var tmp = picks[j]; picks[j] = picks[k]; picks[k] = tmp;
    }
    return picks;
  }

  // ---------- Scoring ----------
  function tierOf(diffPct) {
    if (diffPct <= 10) return { emoji: "🟩", label: diffPct <= 3 ? "🎯 Bullseye!" : "🟩 Nailed it!", cls: "t-green", key: "green" };
    if (diffPct <= 25) return { emoji: "🟨", label: "🟨 Close call!", cls: "t-yellow", key: "yellow" };
    if (diffPct <= 50) return { emoji: "🟧", label: "🟧 In the ballpark.", cls: "t-orange", key: "orange" };
    return { emoji: "🟥", label: "🟥 Way off!", cls: "t-red", key: "red" };
  }

  function scoreItem(guess, price) {
    var diffPct = Math.abs(guess - price) / price * 100;
    var base = Math.max(0, Math.round(100 - diffPct));
    return { diffPct: diffPct, base: base, score: base, tier: tierOf(diffPct), green: diffPct <= 10 };
  }

  // Sequential scoring: consecutive green finds add +10, +20, +30, +40. Max 600.
  function nextResult(guess, price, greenStreak) {
    var r = scoreItem(guess, price);
    var streak = r.green ? (greenStreak || 0) + 1 : 0;
    var bonus = (r.green && streak >= 2) ? (streak - 1) * 10 : 0;
    r.bonus = bonus;
    r.greenStreak = streak;
    r.points = r.base + bonus;
    return r;
  }

  function computeResults(unit, guesses) {
    var results = [], streak = 0;
    for (var i = 0; i < guesses.length; i++) {
      var r = nextResult(guesses[i], unit[i].p, streak);
      streak = r.greenStreak;
      results.push(r);
    }
    return results;
  }

  function totalOf(results) {
    var t = 0;
    for (var i = 0; i < results.length; i++) t += results[i].points;
    return t;
  }
  function greensOf(results) {
    var n = 0;
    for (var i = 0; i < results.length; i++) if (results[i].green) n++;
    return n;
  }
  function bestStreakOf(results) {
    var m = 0;
    for (var i = 0; i < results.length; i++) if (results[i].greenStreak > m) m = results[i].greenStreak;
    return m;
  }
  function rankTitle(total) {
    if (total >= 540) return { name: "Auction Master!", emoji: "🏆", display: "Auction Master! 🏆" };
    if (total >= 420) return { name: "Sharp Eye!", emoji: "🎯", display: "Sharp Eye! 🎯" };
    if (total >= 280) return { name: "Solid Picker!", emoji: "👍", display: "Solid Picker! 👍" };
    return { name: "Rough Unit!", emoji: "😅", display: "Rough Unit! 😅" };
  }

  // ---------- Player identity ----------
  function pidGet() {
    var pid = null;
    try { pid = localStorage.getItem(STORAGE_PID); } catch (e) {}
    if (!pid || !/^[A-Za-z0-9-]{8,64}$/.test(pid)) {
      pid = (typeof crypto !== "undefined" && crypto.randomUUID) ? crypto.randomUUID()
        : "pid-" + Date.now().toString(36) + "-" + Math.floor(Math.random() * 1e9).toString(36);
      try { localStorage.setItem(STORAGE_PID, pid); } catch (e) {}
    }
    return pid;
  }
  function nameGet() {
    var n = null;
    try { n = localStorage.getItem(STORAGE_NAME); } catch (e) {}
    if (!n) {
      n = "Bidder-" + Math.floor(1000 + Math.random() * 9000);
      try { localStorage.setItem(STORAGE_NAME, n); } catch (e) {}
    }
    return n;
  }
  function nameSet(n) {
    n = String(n || "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 24);
    if (!n) return nameGet();
    try { localStorage.setItem(STORAGE_NAME, n); } catch (e) {}
    return n;
  }

  // ---------- Analytics (cookieless; whitelist enforced by Worker) ----------
  function apiBase() {
    return location.hostname.indexOf("pages.dev") >= 0 ? "https://priceguessinggame.com" : "";
  }

  function track(name, x1, x2) {
    try {
      var body = JSON.stringify({ e: name, p: location.pathname, x1: x1 || "", x2: x2 || "" });
      var url = apiBase() + "/api/evt";
      if (navigator.sendBeacon && navigator.sendBeacon(url, new Blob([body], { type: "application/json" }))) return;
      fetch(url, { method: "POST", body: body, keepalive: true }).catch(function () {});
    } catch (e) { /* analytics must never break the game */ }
  }

  // ---------- Optional sign-in (Google / GitHub / X) ----------
  function fetchOpts(extra) {
    var o = { credentials: "include" };
    for (var k in (extra || {})) o[k] = extra[k];
    return o;
  }

  function effectivePid() {
    return auth.user && auth.user.sub ? "g-" + auth.user.sub : pidGet();
  }

  function loadGis(cb) {
    var s = document.createElement("script");
    s.src = "https://accounts.google.com/gsi/client";
    s.async = true; s.defer = true;
    s.onload = cb;
    document.head.appendChild(s);
  }

  function initAuth() {
    Promise.all([
      fetch(apiBase() + "/api/auth/config", fetchOpts()).then(function (r) { return r.ok ? r.json() : null; }),
      fetch(apiBase() + "/api/auth/providers", fetchOpts()).then(function (r) { return r.ok ? r.json() : null; }),
      fetch(apiBase() + "/api/auth/me", fetchOpts()).then(function (r) { return r.ok ? r.json() : null; })
    ])
      .then(function (results) {
        var config = results[0], providers = results[1], user = results[2];
        auth.clientId = config && config.ok ? config.clientId : null;
        auth.providers = providers && providers.ok && Array.isArray(providers.providers) ? providers.providers : [];
        auth.ready = true;
        if (user && user.ok) auth.user = user;
        renderOAuthButtons();
        updateUserChip();
        refreshNameChip();
      })
      .then(function () {
        if (!auth.clientId || auth.providers.indexOf("google") >= 0) return;
        loadGis(function () {
          if (!window.google || !google.accounts || !google.accounts.id) return;
          google.accounts.id.initialize({ client_id: auth.clientId, callback: onGoogleCredential });
          renderGButton();
        });
      })
      .catch(function () {});
  }

  function renderGButton() {
    var box = $("gbtn");
    if (!box) return;
    if (!auth.ready || !auth.clientId || auth.providers.indexOf("google") >= 0 || !window.google || !google.accounts || !google.accounts.id) {
      box.hidden = true;
      return;
    }
    if (!auth.user && box.childElementCount === 0) {
      google.accounts.id.renderButton(box, { theme: "outline", size: "medium", text: "signin", shape: "pill" });
    }
    box.hidden = !!auth.user;
  }

  function renderOAuthButtons() {
    var box = $("oauth-buttons");
    if (!box) return;
    box.textContent = "";
    var labels = { google: "Continue with Google", github: "Continue with GitHub", x: "Continue with X" };
    auth.providers.forEach(function (provider) {
      if (!labels[provider]) return;
      var a = document.createElement("a");
      a.className = "oauth-button oauth-" + provider;
      a.href = "https://priceguessinggame.com/api/auth/oauth/start?provider=" + encodeURIComponent(provider);
      a.textContent = labels[provider];
      box.appendChild(a);
    });
    box.hidden = !!auth.user || box.childElementCount === 0;
  }

  function updateUserChip() {
    var chip = $("user-chip"), img = $("user-pic"), nm = $("user-name"), out = $("logout-btn");
    if (!chip) return;
    if (auth.user) {
      nm.textContent = auth.user.name || "Signed in";
      if (auth.user.picture) { img.src = auth.user.picture; img.hidden = false; }
      else { img.removeAttribute("src"); img.hidden = true; }
      chip.hidden = false;
      out.hidden = false;
    } else {
      chip.hidden = true;
      out.hidden = true;
    }
    renderOAuthButtons();
    renderGButton();
  }

  function onGoogleCredential(resp) {
    if (!resp || !resp.credential) return;
    fetch(apiBase() + "/api/auth/google", fetchOpts({
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ credential: resp.credential, anonPid: pidGet() })
    }))
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        if (!d || !d.ok) return;
        try { localStorage.setItem(STORAGE_ANON_PID, pidGet()); } catch (e) {}
        auth.user = { sub: d.sub, name: d.name, picture: d.picture };
        updateUserChip();
        refreshNameChip();
        loadLeaderboard();
      })
      .catch(function () {});
  }

  function signOut() {
    fetch(apiBase() + "/api/auth/logout", fetchOpts({ method: "POST" }))
      .catch(function () {})
      .then(function () {
        auth.user = null;
        try {
          var anon = localStorage.getItem(STORAGE_ANON_PID);
          if (anon) localStorage.setItem(STORAGE_PID, anon);
        } catch (e) {}
        updateUserChip();
        refreshNameChip();
        loadLeaderboard();
      });
  }

  function refreshNameChip() {
    var chips = [el.nameChip, el.boxNameChip];
    for (var i = 0; i < chips.length; i++) {
      var chip = chips[i];
      if (!chip) continue;
      if (auth.user && auth.user.name) {
        chip.textContent = "Playing as " + auth.user.name + " ✅";
        chip.title = "Signed in — sign out from the leaderboard section";
      } else {
        chip.textContent = "Playing as " + nameGet() + " ✏️";
        chip.title = "Change your bidder name";
      }
    }
  }

  // ---------- Leaderboard ----------
  function submitScore(run) {
    if (!run || run.kind !== "daily" || !run.isToday) return;
    var payload = { day: run.dayKey, pid: pidGet(), name: nameGet(), guesses: run.guesses.slice() };
    el.rankLine.hidden = false;
    el.rankLine.textContent = "Ranking your unit against the world…";
    fetch(apiBase() + "/api/score", fetchOpts({
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload)
    })).then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
      if (state.run !== run) return;
      if (!d || !d.ok) { el.rankLine.textContent = ""; el.rankLine.hidden = true; return; }
      var pct = d.players ? Math.round((d.rank - 1) / d.players * 100) : 0;
      var line = "🏆 Rank #" + d.rank + " of " + d.players + " bidder" + (d.players === 1 ? "" : "s") + " today";
      if (d.players > 1) line += " — top " + Math.max(1, pct + (pct === 0 ? 0 : 1)) + "%";
      el.rankLine.textContent = line;
      if (d.community) augmentResultsList(d.community);
      loadLeaderboard();
    }).catch(function () {
      if (state.run === run) el.rankLine.hidden = true;
    });
  }

  function augmentResultsList(community) {
    var lis = el.resultsList.children;
    for (var i = 0; i < lis.length && i < community.length; i++) {
      var detail = lis[i].querySelector(".rl-detail");
      if (!detail || detail.querySelector(".rl-avg")) continue;
      var avg = document.createElement("span");
      avg.className = "rl-avg";
      avg.textContent = "players avg " + fmtMoney(community[i]);
      avg.title = "Average bid by all players on this find today";
      detail.appendChild(avg);
    }
  }

  function loadLeaderboard() {
    var day = dateKey(todayDate());
    fetch(apiBase() + "/api/box/leaderboard?day=" + day, fetchOpts())
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        if (!d || !d.ok) {
          el.lbStats.textContent = "Leaderboard is warming up — check back shortly.";
          renderLbList(el.lbToday, [], "today");
          renderLbList(el.lbAlltime, [], "alltime");
          return;
        }
        el.lbWrap.hidden = false;
        el.lbStats.textContent = d.today.players
          ? d.today.players + " player" + (d.today.players === 1 ? "" : "s") + " played today · average " +
            (d.today.avgCapital != null ? fmtMoney(d.today.avgCapital) : "—") +
            (d.today.avgRoiBps != null ? " (" + fmtRoi(d.today.avgRoiBps) + " ROI)" : "")
          : "No containers opened today yet — be the first!";
        renderLbList(el.lbToday, d.today.list, "today");
        renderLbList(el.lbAlltime, d.alltime, "alltime");
      })
      .catch(function () {
        el.lbStats.textContent = "Leaderboard is warming up — check back shortly.";
        renderLbList(el.lbToday, [], "today");
        renderLbList(el.lbAlltime, [], "alltime");
      });
  }

  function renderLbList(ol, list, mode) {
    ol.innerHTML = "";
    if (!list || !list.length) {
      var li = document.createElement("li");
      li.className = "lb-empty";
      li.textContent = "— empty —";
      ol.appendChild(li);
      return;
    }
    var me = effectivePid();
    for (var i = 0; i < list.length; i++) {
      var row = list[i];
      var li2 = document.createElement("li");
      var medal = i === 0 ? "🥇" : i === 1 ? "🥈" : i === 2 ? "🥉" : "#" + (i + 1);
      var isMe = row.player_id === me;
      li2.innerHTML = '<span class="lb-rank"></span><span class="lb-name"></span>' +
        '<span class="lb-meta"></span><span class="lb-pts"></span>';
      li2.querySelector(".lb-rank").textContent = medal;
      li2.querySelector(".lb-name").textContent = (row.name || "Anonymous") + (isMe ? " (you)" : "");
      if (isMe) li2.className = "lb-me";
      var meta = [];
      if (mode === "today") {
        meta.push(fmtRoi(row.roi_bps));
        meta.push((row.boxes_bought || 0) + " box" + (row.boxes_bought === 1 ? "" : "es"));
        li2.querySelector(".lb-pts").textContent = fmtMoney(row.capital);
      } else {
        meta.push(fmtRoi(row.best_roi_bps));
        meta.push((row.games || 0) + " day" + (row.games === 1 ? "" : "s"));
        li2.querySelector(".lb-pts").textContent = fmtMoney(row.best_capital);
      }
      li2.querySelector(".lb-meta").textContent = meta.join(" · ");
      li2.title = mode === "today" && row.best_item ? "Best find: " + row.best_item : "";
      ol.appendChild(li2);
    }
  }

  // ---------- Local stats ----------
  function statsLoad() {
    var s = readJSON(STORAGE_STATS) || {};
    if (!Array.isArray(s.history)) s.history = [];
    if (!s.practice || typeof s.practice !== "object") s.practice = { played: 0, best: 0 };
    return s;
  }
  function statsSave(s) { writeJSON(STORAGE_STATS, s); }

  function currentStreak(s) {
    if (!s || !s.lastPuzzle) return 0;
    var today = dateKey(todayDate());
    var yesterday = dateKey(addDays(todayDate(), -1));
    if (s.lastPuzzle === today || s.lastPuzzle === yesterday) return s.streak || 0;
    return 0;
  }

  function recordDailyStats(run, total, greens) {
    var s = statsLoad();
    var today = run.dayKey;
    var already = s.lastPuzzle === today || s.history.some(function (h) { return h && h.d === today; });
    if (!already) {
      s.played = (s.played || 0) + 1;
      var yKey = dateKey(addDays(run.date, -1));
      s.streak = (s.lastPuzzle === yKey) ? (s.streak || 0) + 1 : 1;
      if ((s.streak || 0) > (s.maxStreak || 0)) s.maxStreak = s.streak;
      if (!s.best || total > s.best) s.best = total;
      s.lastPuzzle = today;
      s.history.push({ d: today, total: total, greens: greens });
      s.history = s.history.filter(Boolean).sort(function (a, b) { return a.d < b.d ? -1 : 1; }).slice(-60);
      statsSave(s);
    } else if (!s.best || total > s.best) {
      s.best = total;
      statsSave(s);
    }
    return s;
  }

  function recordPractice(total) {
    var s = statsLoad();
    s.practice.played = (s.practice.played || 0) + 1;
    if (!s.practice.best || total > s.practice.best) s.practice.best = total;
    statsSave(s);
    return s;
  }

  function renderStats() {
    var s = boxStatsLoad();
    if (s.played) {
      el.stats.hidden = false;
      el.statStreak.textContent = boxStreak(s);
      el.statBest.textContent = s.bestRoiBps != null ? fmtRoi(s.bestRoiBps) : "0%";
      el.statPlayed.textContent = s.played;
    } else {
      el.stats.hidden = true;
    }
  }

  // ---------- DOM refs ----------
  var el = {
    heroKicker: $("hero-kicker"), stats: $("stats"), statStreak: $("stat-streak"), statBest: $("stat-best"), statPlayed: $("stat-played"),
    tabBoxes: $("tab-boxes"), tabCollection: $("tab-collection"), tabQuiz: $("tab-quiz"), tabCloser: $("tab-closer"),
    challengeBanner: $("challenge-banner"), quizPanel: $("quiz-panel"), boxPanel: $("box-panel"), collectionPanel: $("collection-panel"),
    boxTitle: $("box-title"), boxDate: $("box-date"), boxCapital: $("box-capital"), boxProgress: $("box-progress"),
    boxChallengeBanner: $("box-challenge-banner"), boxBoard: $("box-board"), boxList: $("box-list"), boxIntro: $("box-intro"),
    boxOpen: $("box-open"), boxOpenKicker: $("box-open-kicker"), boxOpenTitle: $("box-open-title"), boxOpenClues: $("box-open-clues"),
    boxOpenValue: $("box-open-value"), boxOpenPaid: $("box-open-paid"), boxRevealStage: $("box-reveal-stage"),
    flipCard: $("flip-card"), flipInner: $("flip-inner"), flipFront: $("flip-front"),
    ffRarity: $("ff-rarity"), ffEmoji: $("ff-emoji"), ffName: $("ff-name"), ffDesc: $("ff-desc"), ffValue: $("ff-value"),
    boxOpenedList: $("box-opened-list"), boxOpenActions: $("box-open-actions"), boxOpenBtn: $("box-open-btn"),
    boxCashoutBtn: $("box-cashout-btn"), cashoutNote: $("cashout-note"), boxBoxResult: $("box-box-result"),
    boxBoxResultLine: $("box-box-result-line"), boxContinueBtn: $("box-continue-btn"), boxFinishBtn: $("box-finish-btn"), boxBoardFinish: $("box-board-finish"),
    boxResults: $("box-results"), boxResultsKicker: $("box-results-kicker"), boxResultsTitle: $("box-results-title"),
    boxResultsCapital: $("box-results-capital"), boxResultsRoi: $("box-results-roi"), boxResultsSub: $("box-results-sub"),
    boxChallengeResult: $("box-challenge-result"), boxRankLine: $("box-rank-line"), boxShareCanvas: $("box-share-canvas"),
    boxBestFind: $("box-best-find"), boxResultsList: $("box-results-list"), boxShareBtn: $("box-share-btn"),
    boxChallengeBtn: $("box-challenge-btn"), boxDownloadBtn: $("box-download-btn"), boxShareHint: $("box-share-hint"),
    boxNameChip: $("box-name-chip"), boxCountdown: $("box-countdown"), boxCountdownTime: $("box-countdown-time"),
    boxStreakStrip: $("box-streak-strip"), boxCollectionCta: $("box-collection-cta"), boxQuizCta: $("box-quiz-cta"),
    collectionTitle: $("collection-title"), collectionSummary: $("collection-summary"), collectionGrid: $("collection-grid"),
    soundToggle: $("sound-toggle"), langToggle: $("lang-toggle"),
    unitMeta: $("unit-meta"), unitTitle: $("unit-title"), unitDate: $("unit-date"),
    progress: $("progress"), scoreChip: $("score-chip"), scoreChipVal: $("score-chip-val"),

    practiceSetup: $("practice-setup"), practiceCats: $("practice-cats"), practiceDiff: $("practice-diff"),
    practiceStart: $("practice-start"), practiceStats: $("practice-stats"),

    itemCard: $("item-card"), itemCat: $("item-cat"), itemNum: $("item-num"), itemEmoji: $("item-emoji"),
    itemName: $("item-name"), itemDesc: $("item-desc"), bidInput: $("bid-input"), bidBtn: $("bid-btn"), bidHint: $("bid-hint"),

    revealCard: $("reveal-card"), revealEmoji: $("reveal-emoji"), revealName: $("reveal-name"),
    revealTier: $("reveal-tier"), revealPrice: $("reveal-price"), revealGuess: $("reveal-guess"),
    revealRealMini: $("reveal-real-mini"), compareFill: $("compare-fill"), markerReal: $("marker-real"),
    markerGuess: $("marker-guess"), revealScore: $("reveal-score"), revealCombo: $("reveal-combo"), nextBtn: $("next-btn"),

    resultsCard: $("results-card"), resultsKicker: $("results-kicker"), resultsTitle: $("results-title"),
    resultsScore: $("results-score"), resultsSub: $("results-sub"), challengeResult: $("challenge-result"),
    rankLine: $("rank-line"), shareCanvas: $("share-canvas"), resultsList: $("results-list"),
    shareBtn: $("share-btn"), challengeBtn: $("challenge-btn"), downloadBtn: $("download-btn"),
    shareHint: $("share-hint"), nameChip: $("name-chip"), countdown: $("countdown"), countdownTime: $("countdown-time"),
    streakStrip: $("streak-strip"), practiceCta: $("practice-cta"), againBtn: $("again-btn"),

    closerCard: $("closer-card"), closerSub: $("closer-sub"), closerBadge: $("closer-badge"), closerCat: $("closer-cat"),
    closerNum: $("closer-num"), closerEmoji: $("closer-emoji"), closerName: $("closer-name"), closerDesc: $("closer-desc"),
    closerInputRow: $("closer-input-row"), closerInput: $("closer-input"), closerGuessBtn: $("closer-guess-btn"),
    closerHint: $("closer-hint"), closerHistory: $("closer-history"), closerResult: $("closer-result"),
    closerResultTier: $("closer-result-tier"), closerReal: $("closer-real"), closerResultLine: $("closer-result-line"),
    closerShareBtn: $("closer-share-btn"), closerPracticeBtn: $("closer-practice-btn"), closerShareHint: $("closer-share-hint"),
    closerStatsLine: $("closer-stats-line"), closerDist: $("closer-dist"), closerBackBtn: $("closer-back-btn"),

    lbStats: $("lb-stats"), lbWrap: $("lb-wrap"), lbToday: $("lb-today"), lbAlltime: $("lb-alltime")
  };
  el.revealLine = el.revealCard.querySelector(".reveal-line");

  // ---------- State ----------
  var state = {
    tab: "boxes",
    baseDate: todayDate(),
    challenge: null,
    practice: { cat: "All", diff: "normal" },
    run: null,
    closer: null,
    lang: "en",
    sound: true,
    box: null,
    boxChallenge: null
  };
  var countdownTimer = null;
  var boxCountdownTimer = null;
  var boxOpenBusy = false;
  var audioCtx = null;

  // ---------- Run lifecycle (Daily / Archive / Practice) ----------
  function maybeAbandon() {
    try {
      if (state.tab === "boxes" || state.tab === "collection") return;
      if (state.tab === "closer" && closer) {
        if (!closer.done && closer.guesses.length && !closer.abandoned) {
          closer.abandoned = true;
          track("round_abandon", "closer", String(closer.guesses.length));
        }
        return;
      }
      var run = state.run;
      if (run && !run.done && run.guesses.length && !run.abandoned) {
        run.abandoned = true;
        track("round_abandon", run.kind === "practice" ? "practice" : "daily", String(run.guesses.length));
      }
    } catch (e) { /* analytics must never break the game */ }
  }

  function applyTab(tab) {
    state.tab = tab;
    var map = { boxes: el.tabBoxes, collection: el.tabCollection, quiz: el.tabQuiz, closer: el.tabCloser };
    Object.keys(map).forEach(function (k) {
      var b = map[k];
      if (!b) return;
      b.classList.toggle("is-on", k === tab);
      b.setAttribute("aria-selected", k === tab ? "true" : "false");
    });
    el.boxPanel.hidden = tab !== "boxes";
    el.collectionPanel.hidden = tab !== "collection";
    el.quizPanel.hidden = tab !== "quiz";
    el.closerCard.hidden = tab !== "closer";
    if (tab !== "quiz") el.challengeBanner.hidden = true;
    if (tab !== "boxes") el.boxChallengeBanner.hidden = true;
  }

  function updateChallengeBanner() {
    var run = state.run;
    if (state.tab === "quiz" && run && run.challenge) {
      el.challengeBanner.hidden = false;
      el.challengeBanner.textContent = "🎯 Friend challenge — they scored " + run.challenge.score + "/600 on this unit. Beat it!";
    } else {
      el.challengeBanner.hidden = true;
    }
  }

  function setHeader(kickerText, title, dateText) {
    if (kickerText && el.heroKicker) el.heroKicker.textContent = kickerText;
    el.unitTitle.textContent = title;
    el.unitDate.textContent = dateText;
  }

  function renderProgress(run) {
    el.progress.hidden = false;
    el.progress.innerHTML = "";
    for (var i = 0; i < ITEMS_PER_UNIT; i++) {
      var dot = document.createElement("span");
      dot.className = "dot";
      if (i < run.results.length) dot.classList.add("dot-" + run.results[i].tier.cls);
      else if (i === run.idx && !run.done) dot.classList.add("dot-current");
      el.progress.appendChild(dot);
    }
  }

  function renderScoreChip(run) {
    var t = totalOf(run.results);
    if (run.results.length > 0) {
      el.scoreChip.hidden = false;
      el.scoreChipVal.textContent = t;
    } else {
      el.scoreChip.hidden = true;
    }
  }

  function showItem(run) {
    var it = run.unit[run.idx];
    el.practiceSetup.hidden = true;
    el.resultsCard.hidden = true;
    el.revealCard.hidden = true;
    el.itemCard.hidden = false;
    el.itemCat.textContent = it.c;
    el.itemNum.textContent = "Find " + (run.idx + 1) + " of " + ITEMS_PER_UNIT;
    el.itemEmoji.textContent = it.e;
    el.itemName.textContent = it.n;
    if (run.hiddenNotes) {
      el.itemDesc.textContent = "Condition notes hidden — Pro mode. Price it from the name and category.";
      el.itemDesc.classList.add("pro-mode-note");
    } else {
      el.itemDesc.textContent = it.d;
      el.itemDesc.classList.remove("pro-mode-note");
    }
    el.bidInput.value = "";
    el.bidHint.textContent = "";
    renderProgress(run);
    renderScoreChip(run);
    setTimeout(function () {
      if (state.run === run && run.idx < ITEMS_PER_UNIT && !run.done) {
        try { el.bidInput.focus({ preventScroll: true }); } catch (e) {}
      }
    }, 60);
  }

  function saveProgress(run) {
    if (run.kind === "practice" || run.done) return;
    writeJSON(RUN_PREFIX + run.dayKey, { guesses: run.guesses });
  }

  function submitGuess() {
    var run = state.run;
    if (!run || run.done || run.idx >= ITEMS_PER_UNIT) return;
    var raw = el.bidInput.value.trim();
    if (!/^\d{1,7}$/.test(raw) || parseInt(raw, 10) < 1) {
      el.bidHint.textContent = "Enter a whole dollar amount, e.g. 250.";
      el.bidInput.focus();
      return;
    }
    var guess = parseInt(raw, 10);
    var it = run.unit[run.idx];
    var prevStreak = run.results.length ? run.results[run.results.length - 1].greenStreak : 0;
    var r = nextResult(guess, it.p, prevStreak);
    run.guesses.push(guess);
    run.results.push(r);
    saveProgress(run);
    renderReveal(run, it, guess, r);
    renderScoreChip(run);
  }

  function renderReveal(run, it, guess, r) {
    el.itemCard.hidden = true;
    el.revealCard.hidden = false;
    el.resultsCard.hidden = true;
    el.revealEmoji.textContent = it.e;
    el.revealName.textContent = it.n;
    el.revealTier.textContent = r.tier.label;
    el.revealTier.className = "reveal-tier " + r.tier.cls;
    el.revealPrice.textContent = fmtMoney(it.p);
    el.revealGuess.textContent = fmtMoney(guess);
    el.revealRealMini.textContent = fmtMoney(it.p);

    var max = Math.max(guess, it.p) * 1.12;
    var gp = Math.max(0, Math.min(100, guess / max * 100));
    var rp = Math.max(0, Math.min(100, it.p / max * 100));
    el.markerGuess.style.left = gp + "%";
    el.markerReal.style.left = rp + "%";
    el.compareFill.style.left = Math.min(gp, rp) + "%";
    el.compareFill.style.width = Math.abs(gp - rp) + "%";

    var delta = Math.abs(guess - it.p);
    var dir = guess === it.p ? "exact" : (guess < it.p ? "low" : "high");
    var diffStr = r.diffPct < 0.5 ? "<1%" : Math.round(r.diffPct) + "%";
    if (delta === 0) el.revealLine.textContent = "Exact price — 0% off.";
    else el.revealLine.textContent = "You were " + fmtMoney(delta) + " " + dir + " — " + diffStr + " off.";

    el.revealScore.textContent = "+" + r.points + " pts";
    if (r.bonus > 0) {
      el.revealCombo.hidden = false;
      el.revealCombo.textContent = "🔥 " + r.greenStreak + " green streak · +" + r.bonus + " bonus";
    } else {
      el.revealCombo.hidden = true;
    }
    el.nextBtn.textContent = run.idx === ITEMS_PER_UNIT - 1
      ? (run.kind === "practice" ? "See practice results →" : "See my score →")
      : "Next find →";
    renderProgress(run);
  }

  function nextStep() {
    var run = state.run;
    if (!run) return;
    run.idx++;
    if (run.idx < ITEMS_PER_UNIT) showItem(run);
    else finishRun(run);
  }

  function finishRun(run) {
    if (run.done) return;
    run.done = true;
    run.idx = ITEMS_PER_UNIT;
    var total = totalOf(run.results);
    var greens = greensOf(run.results);
    if (run.kind === "practice") {
      recordPractice(total);
      track("game_complete", "practice", String(total));
    } else {
      writeJSON(DAILY_PREFIX + run.dayKey, { guesses: run.guesses, total: total, greens: greens });
      removeKey(RUN_PREFIX + run.dayKey);
      if (run.isToday) recordDailyStats(run, total, greens);
      track("game_complete", "daily", String(total));
    }
    renderResults(run);
    if (run.kind === "daily" && run.isToday) submitScore(run);
  }

  function startDaily(date) {
    maybeAbandon();
    applyTab("quiz");
    var dayKey = dateKey(date);
    var isToday = dayKey === dateKey(todayDate());
    var num = puzzleNum(date);
    var unit = buildUnit("daily-" + dayKey);
    var challenge = (state.challenge && state.challenge.dayKey === dayKey) ? state.challenge : null;
    var run = {
      kind: isToday ? "daily" : "archive",
      date: date, dayKey: dayKey, isToday: isToday, challenge: challenge,
      unit: unit, guesses: [], results: [], idx: 0, done: false, restored: false,
      hiddenNotes: false
    };
    state.run = run;
    el.practiceSetup.hidden = true;
    el.shareHint.textContent = "";

    if (isToday) {
      setHeader("Daily Unit #" + Math.max(1, num) + " · Free · No sign-up",
        "Daily Unit #" + (num >= 1 ? num : "Preview"),
        fmtDate(date) + " · Same 5 finds for everyone");
    } else {
      setHeader("Archive play · Free · No sign-up",
        "Archive Unit #" + (num >= 1 ? num : "Preview"),
        fmtDate(date) + " · Replay a past unit");
    }

    // Finished today (or archive) → show results again.
    var saved = readJSON(DAILY_PREFIX + dayKey);
    if (saved && Array.isArray(saved.guesses) && saved.guesses.length === ITEMS_PER_UNIT) {
      run.guesses = saved.guesses.slice(0, ITEMS_PER_UNIT).map(function (g) { return parseInt(g, 10) || 1; });
      run.results = computeResults(run.unit, run.guesses);
      run.idx = ITEMS_PER_UNIT;
      run.done = true;
      run.restored = true;
      updateChallengeBanner();
      renderResults(run);
      if (run.kind === "daily" && run.isToday) submitScore(run);
      return;
    }

    // Resume an in-progress daily/archive run.
    var prog = readJSON(RUN_PREFIX + dayKey);
    if (prog && Array.isArray(prog.guesses) && prog.guesses.length > 0 && prog.guesses.length < ITEMS_PER_UNIT) {
      run.guesses = prog.guesses.slice(0, ITEMS_PER_UNIT - 1).map(function (g) { return parseInt(g, 10) || 1; });
      run.results = computeResults(run.unit, run.guesses);
      run.idx = run.guesses.length;
    }

    updateChallengeBanner();
    if (run.idx === 0) track("game_start", "daily", dayKey);
    showItem(run);
  }

  // ---------- Practice (Endless) ----------
  function initPracticeControls() {
    var cats = ["All"];
    ITEMS.forEach(function (it) { if (cats.indexOf(it.c) < 0) cats.push(it.c); });
    el.practiceCats.innerHTML = "";
    cats.forEach(function (cat) {
      var b = document.createElement("button");
      b.type = "button";
      b.className = "chip";
      b.dataset.cat = cat;
      b.textContent = cat === "All" ? "All finds" : cat;
      b.addEventListener("click", function () { state.practice.cat = cat; renderPracticeSetup(); });
      el.practiceCats.appendChild(b);
    });
    Array.prototype.forEach.call(el.practiceDiff.querySelectorAll(".chip"), function (b) {
      b.addEventListener("click", function () { state.practice.diff = b.dataset.diff; renderPracticeSetup(); });
    });
  }

  function renderPracticeSetup() {
    Array.prototype.forEach.call(el.practiceCats.querySelectorAll(".chip"), function (b) {
      b.classList.toggle("is-on", b.dataset.cat === state.practice.cat);
    });
    Array.prototype.forEach.call(el.practiceDiff.querySelectorAll(".chip"), function (b) {
      b.classList.toggle("is-on", b.dataset.diff === state.practice.diff);
    });
    var cat = state.practice.cat;
    el.practiceStart.textContent = "Deal 5 finds" + (cat === "All" ? "" : " · " + cat);
    var s = statsLoad();
    var p = s.practice;
    el.practiceStats.textContent = p && p.played
      ? "Practice best: " + p.best + "/600 · " + p.played + " round" + (p.played === 1 ? "" : "s") + " played"
      : "Pro mode hides condition notes — much harder. Practice never affects the daily leaderboard.";
  }

  function showPracticeSetup() {
    applyTab("quiz");
    el.practiceSetup.hidden = false;
    el.itemCard.hidden = true;
    el.revealCard.hidden = true;
    el.resultsCard.hidden = true;
    el.progress.hidden = true;
    el.scoreChip.hidden = true;
    el.challengeBanner.hidden = true;
    setHeader("Endless practice · Free · No sign-up", "Endless Practice", "Unlimited rounds · pick a category");
    state.run = null;
    renderPracticeSetup();
  }

  function startPractice() {
    maybeAbandon();
    applyTab("quiz");
    var cat = state.practice.cat;
    var pro = state.practice.diff === "pro";
    var pool = cat === "All" ? ITEMS : ITEMS.filter(function (it) { return it.c === cat; });
    var seed = "practice-" + Date.now() + "-" + Math.random();
    var unit = buildUnit(seed, pool);
    var run = {
      kind: "practice", date: todayDate(), dayKey: dateKey(todayDate()), isToday: false,
      challenge: null, unit: unit, guesses: [], results: [], idx: 0, done: false,
      hiddenNotes: pro, cat: cat, diff: pro ? "pro" : "normal"
    };
    state.run = run;
    el.shareHint.textContent = "";
    setHeader("Endless practice · No sign-up",
      "Endless · " + (cat === "All" ? "All finds" : cat),
      "Unlimited practice" + (pro ? " · Pro mode (notes hidden)" : " · Standard mode"));
    el.challengeBanner.hidden = true;
    track("game_start", "practice", (cat === "All" ? "all" : cat) + (pro ? ":pro" : ""));
    showItem(run);
  }

  // ---------- Results rendering + share card ----------
  function renderResults(run) {
    var total = totalOf(run.results);
    var greens = greensOf(run.results);
    var bestStreak = bestStreakOf(run.results);
    var rank = rankTitle(total);
    var isPractice = run.kind === "practice";
    var s = recordOrLoadStats(run, total, greens);

    el.practiceSetup.hidden = true;
    el.itemCard.hidden = true;
    el.revealCard.hidden = true;
    el.resultsCard.hidden = false;
    el.challengeBanner.hidden = state.tab !== "quiz";

    if (run.kind === "practice") {
      el.resultsKicker.textContent = "Endless practice · " + (run.cat === "All" ? "All finds" : run.cat) + (run.diff === "pro" ? " · Pro" : "");
    } else if (run.kind === "archive") {
      el.resultsKicker.textContent = "Archive Unit #" + Math.max(1, puzzleNum(run.date)) + " · " + fmtDate(run.date);
    } else {
      el.resultsKicker.textContent = "Daily Unit #" + Math.max(1, puzzleNum(run.date)) + " · " + fmtDate(run.date);
    }
    el.resultsTitle.textContent = rank.display;
    el.resultsScore.textContent = total;
    var sub = greens + "/5 greens";
    if (bestStreak >= 2) sub += " · best green streak " + bestStreak + " 🔥";
    if (run.kind === "daily") sub += " · " + currentStreak(s) + "-day streak";
    el.resultsSub.textContent = sub;

    // Challenge comparison
    if (run.challenge) {
      el.challengeResult.hidden = false;
      var cs = run.challenge.score;
      if (total > cs) el.challengeResult.textContent = "🎯 Challenge beaten! Your friend scored " + cs + "/600 — you won by " + (total - cs) + ".";
      else if (total === cs) el.challengeResult.textContent = "🎯 Dead heat! You and your friend both scored " + cs + "/600.";
      else el.challengeResult.textContent = "🎯 Challenge: your friend scored " + cs + "/600 — you came " + (cs - total) + " short.";
    } else {
      el.challengeResult.hidden = true;
    }

    el.rankLine.hidden = true;
    el.shareHint.textContent = "";

    // Per-find list
    el.resultsList.innerHTML = "";
    for (var j = 0; j < run.unit.length; j++) {
      var it = run.unit[j];
      var r = run.results[j];
      var li = document.createElement("li");
      li.innerHTML = '<span class="rl-emoji"></span><span class="rl-body"><span class="rl-name"></span><span class="rl-detail"></span></span><span class="rl-pts"></span>';
      li.querySelector(".rl-emoji").textContent = r.tier.emoji;
      li.querySelector(".rl-name").textContent = it.n;
      var diffStr = r.diffPct < 0.5 ? "exact" : Math.round(r.diffPct) + "% off";
      li.querySelector(".rl-detail").textContent = "You guessed " + fmtMoney(run.guesses[j]) + " · worth " + fmtMoney(it.p) + " · " + diffStr;
      var pts = li.querySelector(".rl-pts");
      pts.textContent = "+" + r.base;
      if (r.bonus > 0) {
        var b = document.createElement("span");
        b.className = "rl-bonus";
        b.textContent = "+" + r.bonus + " streak";
        pts.appendChild(b);
      }
      el.resultsList.appendChild(li);
    }

    // Buttons per mode
    el.challengeBtn.hidden = isPractice;
    el.shareBtn.textContent = isPractice ? "Share practice score" : "Share result";
    el.againBtn.hidden = !isPractice;
    el.practiceCta.hidden = false;
    el.practiceCta.textContent = isPractice ? "Change category / difficulty" : "Keep playing — Endless practice →";

    el.nameChip.hidden = false;
    refreshNameChip();

    if (run.kind === "daily" && run.isToday) {
      startCountdown();
      renderStreakStrip();
      el.streakStrip.hidden = false;
    } else {
      el.countdown.hidden = true;
      el.streakStrip.hidden = true;
    }

    drawShareCard(run, total, greens, bestStreak, rank);
    renderStats();
    renderProgress(run);
    renderScoreChip(run);
    updateChallengeBanner();
  }

  function recordOrLoadStats(run, total, greens) {
    if (run.kind === "daily" && run.isToday && !run.restored) {
      return recordDailyStats(run, total, greens);
    }
    return statsLoad();
  }

  function renderStreakStrip() {
    var s = statsLoad();
    el.streakStrip.innerHTML = "";
    var today = todayDate();
    var doneMap = {};
    s.history.forEach(function (h) { if (h && h.d) doneMap[h.d] = h.total; });
    for (var i = 6; i >= 0; i--) {
      var d = addDays(today, -i);
      var k = dateKey(d);
      var cell = document.createElement("div");
      cell.className = "day-cell";
      var lab = document.createElement("span");
      lab.className = "dc-label";
      lab.textContent = d.toLocaleDateString("en-US", { weekday: "short" }).slice(0, 1);
      var mark = document.createElement("span");
      mark.className = "dc-mark";
      var done = Object.prototype.hasOwnProperty.call(doneMap, k) || i === 0;
      if (done) { mark.textContent = "✓"; cell.classList.add("is-done"); }
      else { mark.textContent = "·"; cell.classList.add("is-miss"); }
      if (i === 0) cell.classList.add("is-today");
      cell.title = k + (done ? (doneMap[k] != null ? " · " + doneMap[k] + "/600" : " · played today") : " · no play");
      cell.appendChild(lab);
      cell.appendChild(mark);
      el.streakStrip.appendChild(cell);
    }
  }

  function roundRect(ctx, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  function drawShareCard(run, total, greens, bestStreak, rank) {
    var c = el.shareCanvas;
    if (!c || !c.getContext) return;
    var ctx = c.getContext("2d");
    var W = c.width, H = c.height;
    ctx.clearRect(0, 0, W, H);
    ctx.textBaseline = "alphabetic";

    ctx.fillStyle = "#f7f2e8";
    ctx.fillRect(0, 0, W, H);

    var grad = ctx.createLinearGradient(0, 0, W, 470);
    grad.addColorStop(0, "#f06a1d");
    grad.addColorStop(1, "#bd3d0b");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, 470);

    ctx.fillStyle = "rgba(255,255,255,0.07)";
    ctx.beginPath(); ctx.arc(950, 90, 180, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(880, 430, 110, 0, Math.PI * 2); ctx.fill();

    // Brand + date
    ctx.fillStyle = "#fff7ea";
    ctx.font = "800 42px " + SANS;
    ctx.textAlign = "left";
    ctx.fillText("PriceGuessingGame", 72, 112);
    ctx.textAlign = "right";
    ctx.font = "800 26px " + SANS;
    ctx.fillStyle = "rgba(255,247,234,0.88)";
    var kicker = run.kind === "practice" ? "ENDLESS PRACTICE" :
      (run.kind === "archive" ? "ARCHIVE #" + puzzleNum(run.date) : "DAILY #" + puzzleNum(run.date));
    ctx.fillText(kicker.toUpperCase(), 1008, 102);
    ctx.font = "600 26px " + SANS;
    ctx.fillText(fmtDate(run.date).toUpperCase(), 1008, 140);

    // Score
    ctx.textAlign = "left";
    ctx.font = "800 26px " + SANS;
    ctx.fillStyle = "rgba(255,247,234,0.82)";
    ctx.fillText("YOU SCORED", 72, 220);
    ctx.fillStyle = "#fffdf8";
    ctx.font = "900 200px " + SANS;
    var totalStr = String(total);
    ctx.fillText(totalStr, 64, 412);
    var tw = ctx.measureText(totalStr).width;
    ctx.font = "800 54px " + SANS;
    ctx.fillStyle = "rgba(255,247,234,0.86)";
    ctx.fillText("/600", 64 + tw + 18, 408);

    // Tier title
    ctx.textAlign = "center";
    ctx.fillStyle = "#211b15";
    ctx.font = "700 68px " + SERIF;
    ctx.fillText(rank.name, 540, 594);

    // Tier tiles
    var colors = { green: "#2b8a3e", yellow: "#e8a800", orange: "#f76707", red: "#d63939" };
    var marks = { green: "✓", yellow: "≈", orange: "~", red: "✕" };
    var tile = 132, gap = 22, rowW = 5 * tile + 4 * gap, x0 = (W - rowW) / 2, y0 = 648;
    ctx.textBaseline = "middle";
    for (var i = 0; i < 5; i++) {
      var x = x0 + i * (tile + gap);
      var r = run.results[i];
      ctx.fillStyle = r ? colors[r.tier.key] : "#e8ddcc";
      roundRect(ctx, x, y0, tile, tile, 30);
      ctx.fill();
      if (r) {
        ctx.fillStyle = "#fffdf8";
        ctx.font = "800 68px " + SANS;
        ctx.fillText(marks[r.tier.key], x + tile / 2, y0 + tile / 2 + 4);
      }
    }
    ctx.textBaseline = "alphabetic";

    // Stats + CTA + URL
    ctx.fillStyle = "#74695c";
    ctx.font = "700 38px " + SANS;
    var line = greens + "/5 greens";
    if (bestStreak >= 2) line += "  ·  " + bestStreak + "-green streak 🔥";
    ctx.fillText(line, 540, 878);

    ctx.fillStyle = "#211b15";
    ctx.font = "700 56px " + SERIF;
    ctx.fillText("Can you beat my score?", 540, 996);

    var pillW = 700, pillH = 96, px = (W - pillW) / 2, py = 1064;
    ctx.fillStyle = "#e8590c";
    roundRect(ctx, px, py, pillW, pillH, 48);
    ctx.fill();
    ctx.fillStyle = "#fff7ea";
    ctx.font = "800 42px " + SANS;
    ctx.fillText("priceguessinggame.com", 540, py + 61);

    ctx.fillStyle = "#74695c";
    ctx.font = "600 28px " + SANS;
    ctx.fillText("Free daily price guessing game", 540, 1254);
  }

  function shareText(run) {
    var total = totalOf(run.results);
    var greens = greensOf(run.results);
    var bestStreak = bestStreakOf(run.results);
    var rows = "";
    for (var i = 0; i < run.results.length; i++) rows += run.results[i].tier.emoji;
    var head;
    if (run.kind === "practice") {
      head = "🏷️ Price Guessing Game — Endless practice (" + (run.cat === "All" ? "All finds" : run.cat) + ")";
    } else if (run.kind === "archive") {
      head = "🏷️ Price Guessing Game — Archive #" + Math.max(1, puzzleNum(run.date));
    } else {
      head = "🏷️ Price Guessing Game #" + Math.max(1, puzzleNum(run.date));
    }
    var lines = [head, rows + "  " + total + "/600", greens + "/5 greens" + (bestStreak >= 2 ? " · " + bestStreak + "-green streak 🔥" : "")];
    if (run.kind === "practice") {
      lines.push("Can you guess the price?");
      lines.push("https://priceguessinggame.com");
    } else {
      lines.push("Can you guess the price?");
      lines.push("https://priceguessinggame.com/?challenge=" + total + "&d=" + run.dayKey);
    }
    return lines.join("\n");
  }

  function shareResult() {
    var run = state.run;
    if (!run) return;
    var txt = shareText(run);
    track("share", run.kind === "practice" ? "practice" : "daily", "result");
    if (navigator.share && /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent)) {
      navigator.share({ title: "Price Guessing Game", text: txt }).catch(function () { copyText(txt, el.shareHint, "Copied! Paste it anywhere — no spoilers included."); });
      return;
    }
    copyText(txt, el.shareHint, "Copied! Paste it anywhere — no spoilers included.");
  }

  function shareChallenge() {
    var run = state.run;
    if (!run || run.kind === "practice") return;
    var total = totalOf(run.results);
    var url = "https://priceguessinggame.com/?challenge=" + total + "&d=" + run.dayKey;
    var txt = "🎯 Beat my " + total + "/600 on the Price Guessing Game:\n" + url;
    copyText(txt, el.shareHint, "Challenge link copied — send it to a friend.");
    track("share", "daily", "challenge");
  }

  function downloadCard() {
    var run = state.run;
    if (!run || !el.shareCanvas) return;
    var c = el.shareCanvas;
    function save(blob) {
      var url = URL.createObjectURL(blob);
      var a = document.createElement("a");
      a.href = url;
      a.download = "price-guessing-game-" + run.dayKey + ".png";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
      el.shareHint.textContent = "Share card saved as PNG.";
    }
    if (c.toBlob) c.toBlob(function (blob) { if (blob) save(blob); }, "image/png");
    else el.shareHint.textContent = "Could not generate the image in this browser.";
    track("share", run.kind === "practice" ? "practice" : "daily", "image");
  }

  function copyText(txt, hintEl, okMsg) {
    function done() { hintEl.textContent = okMsg || "Copied!"; }
    function fallback() {
      var ta = document.createElement("textarea");
      ta.value = txt; document.body.appendChild(ta); ta.select();
      try { document.execCommand("copy"); done(); }
      catch (e) { hintEl.textContent = "Copy failed — select the text below:\n" + txt; }
      document.body.removeChild(ta);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(txt).then(done, fallback);
    } else { fallback(); }
  }

  // ---------- Countdown ----------
  function startCountdown() {
    el.countdown.hidden = false;
    if (countdownTimer) clearInterval(countdownTimer);
    function tick() {
      var now = new Date();
      var mid = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0);
      var ms = mid - now;
      if (ms <= 0) { el.countdownTime.textContent = "00:00:00"; return; }
      var h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, sec = Math.floor(ms / 1000) % 60;
      el.countdownTime.textContent = pad2(h) + ":" + pad2(m) + ":" + pad2(sec);
    }
    tick();
    countdownTimer = setInterval(tick, 1000);
  }

  // ---------- Higher / Lower (Close Call) ----------
  var closer = null;

  function closerItemFor(d) {
    var rng = mulberry32(hashStr("closer-" + dateKey(d)));
    return ITEMS[Math.floor(rng() * ITEMS.length)];
  }
  function closerEval(guess, price) {
    var pct = Math.abs(guess - price) / price * 100;
    return {
      pct: pct, win: pct <= 5,
      cls: pct <= 5 ? "cl-green" : (pct <= 25 ? "cl-yellow" : "cl-red"),
      arrow: guess < price ? "▲" : (guess > price ? "▼" : "✓")
    };
  }

  function startCloser(practice) {
    maybeAbandon();
    applyTab("closer");
    el.challengeBanner.hidden = true;
    var today = todayDate();
    var dayKey = dateKey(today);
    var item, saved = null;
    if (practice) {
      var rng = mulberry32(hashStr("closer-practice-" + Date.now() + "-" + Math.random()));
      item = ITEMS[Math.floor(rng() * ITEMS.length)];
    } else {
      item = closerItemFor(today);
      saved = readJSON(CLOSER_PREFIX + dayKey);
    }
    closer = {
      date: today, dayKey: dayKey, item: item, guesses: [], done: false, won: false,
      counted: practice ? true : false, practice: !!practice, hint: "", abandoned: false
    };
    if (saved && Array.isArray(saved.guesses)) {
      closer.guesses = saved.guesses.slice(0, 6).map(function (g) { return parseInt(g, 10) || 1; });
      closer.counted = !!saved.counted;
    }
    for (var i = 0; i < closer.guesses.length; i++) {
      if (closerEval(closer.guesses[i], closer.item.p).win) { closer.done = true; closer.won = true; }
    }
    if (closer.guesses.length >= 6) closer.done = true;

    el.closerInputRow.hidden = false;
    el.closerInput.value = "";
    el.closerHint.textContent = "";
    el.closerShareHint.textContent = "";
    el.closerResult.hidden = true;
    el.closerEmoji.textContent = closer.item.e;
    el.closerName.textContent = closer.item.n;
    el.closerDesc.textContent = closer.item.d;
    el.closerCat.textContent = closer.item.c;
    el.closerBadge.textContent = closer.practice ? "Practice" : "Daily";
    el.closerSub.innerHTML = closer.practice
      ? "One mystery item. Six guesses. Land within <strong>5%</strong> of the real price."
      : "Today’s item. Six guesses. Land within <strong>5%</strong> of the real price.";
    setHeader("Higher / Lower · Free · No sign-up", "Higher / Lower", closer.practice ? "Practice item" : fmtDate(today) + " · One new item daily");
    el.heroKicker.textContent = "Higher / Lower · Free · No sign-up";

    if (!closer.done) track("game_start", "closer", closer.practice ? "practice" : dayKey);
    renderCloser();
    if (!closer.done) setTimeout(function () { try { el.closerInput.focus({ preventScroll: true }); } catch (e) {} }, 60);
  }

  function renderCloser() {
    if (!closer) return;
    var price = closer.item.p;
    el.closerHistory.innerHTML = "";
    for (var i = 0; i < closer.guesses.length; i++) {
      var g = closer.guesses[i];
      var r = closerEval(g, price);
      var li = document.createElement("li");
      li.className = r.cls;
      var gs = document.createElement("span");
      gs.className = "cl-guess";
      gs.textContent = fmtMoney(g);
      var ar = document.createElement("span");
      ar.className = "cl-arrow";
      ar.textContent = r.win ? "✓" : r.arrow;
      var off = document.createElement("span");
      off.className = "cl-off";
      if (r.win) off.textContent = "within 5%";
      else off.textContent = fmtMoney(Math.abs(g - price)) + (r.arrow === "▲" ? " low" : " high") + " · " + Math.round(r.pct) + "%";
      li.appendChild(gs); li.appendChild(ar); li.appendChild(off);
      el.closerHistory.appendChild(li);
    }

    el.closerNum.textContent = closer.done
      ? (closer.won ? "Won in " + closer.guesses.length : "Out of guesses")
      : "Guess " + (closer.guesses.length + 1) + " of 6";

    var s = statsLoad();
    var c = s.closer;
    if (closer.practice) {
      el.closerStatsLine.textContent = "Practice item — doesn’t affect your daily streak.";
    } else {
      el.closerStatsLine.textContent = c && c.played
        ? "🔥 Streak " + (c.streak || 0) + " · " + c.wins + "/" + c.played + " won" + (c.best ? " · Best: " + c.best + " guess" + (c.best === 1 ? "" : "es") : "")
        : "";
    }
    renderCloserDist(closer.practice ? null : c);

    el.closerInputRow.hidden = closer.done;
    if (closer.done) {
      el.closerHint.textContent = "";
      el.closerResult.hidden = false;
      if (closer.won) {
        el.closerResultTier.textContent = "🔒 Locked it in " + closer.guesses.length + " guess" + (closer.guesses.length === 1 ? "" : "es") + "!";
        el.closerResultTier.className = "reveal-tier t-green";
      } else {
        el.closerResultTier.textContent = "💸 Out of guesses!";
        el.closerResultTier.className = "reveal-tier t-red";
      }
      el.closerReal.textContent = fmtMoney(price);
      var best = null, bestPct = Infinity;
      for (var j = 0; j < closer.guesses.length; j++) {
        var pct = Math.abs(closer.guesses[j] - price) / price * 100;
        if (pct < bestPct) { bestPct = pct; best = closer.guesses[j]; }
      }
      el.closerResultLine.textContent = "Real price was " + fmtMoney(price) + " — your closest guess was " +
        fmtMoney(best) + " (" + Math.round(bestPct) + "% off).";
    } else {
      el.closerResult.hidden = true;
      el.closerHint.textContent = closer.hint;
    }
  }

  function closerGuess() {
    if (!closer || closer.done) return;
    var raw = el.closerInput.value.trim();
    if (!/^\d{1,7}$/.test(raw) || parseInt(raw, 10) < 1) {
      el.closerHint.textContent = "Enter a whole dollar amount, e.g. 250.";
      el.closerInput.focus();
      return;
    }
    var guess = parseInt(raw, 10);
    closer.guesses.push(guess);
    el.closerInput.value = "";
    var r = closerEval(guess, closer.item.p);
    if (r.win) { closer.done = true; closer.won = true; closer.hint = ""; }
    else if (closer.guesses.length >= 6) { closer.done = true; closer.hint = ""; }
    else {
      var diff = Math.abs(guess - closer.item.p);
      closer.hint = r.arrow === "▲"
        ? "Higher ▲ — real price is " + fmtMoney(diff) + " above your guess."
        : "Lower ▼ — real price is " + fmtMoney(diff) + " below your guess.";
    }
    if (!closer.practice) {
      writeJSON(CLOSER_PREFIX + closer.dayKey, { guesses: closer.guesses, counted: closer.counted });
    }
    if (closer.done && !closer.counted) {
      closer.counted = true;
      if (!closer.practice) writeJSON(CLOSER_PREFIX + closer.dayKey, { guesses: closer.guesses, counted: true });
      updateCloserStats();
      track("game_complete", "closer", (closer.won ? "win:" : "lose:") + closer.guesses.length);
    }
    renderCloser();
    if (!closer.done) el.closerInput.focus();
  }

  function updateCloserStats() {
    var s = statsLoad();
    var c = s.closer = s.closer || { played: 0, wins: 0, streak: 0, maxStreak: 0, best: null, dist: [0, 0, 0, 0, 0, 0] };
    if (!Array.isArray(c.dist) || c.dist.length < 6) c.dist = [0, 0, 0, 0, 0, 0];
    c.played++;
    if (closer.won) {
      c.wins++;
      var used = closer.guesses.length;
      c.dist[used - 1]++;
      if (!c.best || used < c.best) c.best = used;
      var y = dateKey(addDays(closer.date, -1));
      c.streak = (s.lastCloser === y) ? (c.streak || 0) + 1 : 1;
      if ((c.streak || 0) > (c.maxStreak || 0)) c.maxStreak = c.streak;
    } else {
      c.streak = 0;
    }
    s.lastCloser = closer.dayKey;
    statsSave(s);
  }

  function renderCloserDist(c) {
    var ul = el.closerDist;
    if (!ul) return;
    if (!c || !c.played) { ul.hidden = true; return; }
    var dist = c.dist || [0, 0, 0, 0, 0, 0];
    var max = 1;
    for (var i = 0; i < 6; i++) if (dist[i] > max) max = dist[i];
    ul.innerHTML = "";
    ul.hidden = false;
    var title = document.createElement("li");
    title.className = "cd-title";
    title.textContent = "Guess distribution (wins)";
    ul.appendChild(title);
    for (var j = 0; j < 6; j++) {
      var li = document.createElement("li");
      li.innerHTML = '<span class="cd-label"></span><span class="cd-bar-wrap"><span class="cd-bar"></span></span><span class="cd-count"></span>';
      li.querySelector(".cd-label").textContent = j + 1;
      li.querySelector(".cd-bar").style.width = Math.max(8, Math.round(dist[j] / max * 100)) + "%";
      li.querySelector(".cd-count").textContent = dist[j];
      ul.appendChild(li);
    }
  }

  function closerShare() {
    if (!closer) return;
    var rows = "";
    for (var i = 0; i < closer.guesses.length; i++) {
      var r = closerEval(closer.guesses[i], closer.item.p);
      rows += r.win ? "✅" : (r.cls === "cl-yellow" ? "🟨" : "🟥");
    }
    var head = closer.practice
      ? "🏷️ Price Guessing Game — Higher/Lower practice"
      : "🏷️ Price Guessing Game — Higher/Lower #" + Math.max(1, puzzleNum(new Date()));
    var res = closer.won
      ? "Locked in " + closer.guesses.length + "/6 guesses"
      : "0/6 — the price got away";
    var txt = head + "\n" + rows + "  " + res + "\nCan you lock the price?\nhttps://priceguessinggame.com";
    copyText(txt, el.closerShareHint, "Copied! Paste it anywhere — no spoilers included.");
    track("share", "closer", "result");
  }


  // ======================================================================
  // v4 — Daily Containers ("container gamble")
  // ======================================================================
  function L(en, zh) { return state.lang === "zh" ? zh : en; }

  function rarityLabel(r) {
    var m = RARITY_META[r] || RARITY_META.common;
    return L(m.label, m.zh);
  }

  function applyLang() {
    document.documentElement.lang = state.lang === "zh" ? "zh-CN" : "en";
    var nodes = document.querySelectorAll("[data-zh]");
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      if (n.dataset.enHtml == null) n.dataset.enHtml = n.innerHTML;
      n.innerHTML = state.lang === "zh" ? n.dataset.zh : n.dataset.enHtml;
    }
    var ens = document.querySelectorAll(".lang-en");
    var zhs = document.querySelectorAll(".lang-zh");
    for (var j = 0; j < ens.length; j++) ens[j].hidden = state.lang === "zh";
    for (var k = 0; k < zhs.length; k++) zhs[k].hidden = state.lang !== "zh";
    if (el.langToggle) el.langToggle.textContent = state.lang === "zh" ? "EN" : "中文";
    renderSoundToggle();
    renderStats();
  }

  function renderSoundToggle() {
    if (!el.soundToggle) return;
    el.soundToggle.textContent = state.sound === false ? "🔇" : "🔊";
    el.soundToggle.title = state.sound === false ? L("Sound off", "音效已关") : L("Sound on", "音效已开");
  }

  function toggleSound() {
    state.sound = state.sound === false;
    try { localStorage.setItem(SOUND_KEY, state.sound ? "on" : "off"); } catch (e) {}
    renderSoundToggle();
  }

  function toggleLang() {
    state.lang = state.lang === "zh" ? "en" : "zh";
    try { localStorage.setItem(LANG_KEY, state.lang); } catch (e) {}
    applyLang();
    if (state.tab === "boxes" && state.box) {
      if (state.box.st.done) renderBoxResults();
      else if (state.box.st.active !== null) renderBoxOpening();
      else renderBoxBoard();
    } else if (state.tab === "collection") {
      renderCollection();
    }
  }

  function playRaritySound(rarity) {
    if (state.sound === false) return;
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!audioCtx) audioCtx = new AC();
      if (audioCtx.state === "suspended") audioCtx.resume();
      var seqs = {
        junk: [160],
        common: [330],
        valuable: [392, 523],
        rare: [440, 554, 659],
        legendary: [523, 659, 784, 1046]
      };
      var types = { junk: "sawtooth", common: "triangle", valuable: "triangle", rare: "triangle", legendary: "triangle" };
      var seq = seqs[rarity] || seqs.common;
      var t0 = audioCtx.currentTime;
      for (var i = 0; i < seq.length; i++) {
        var osc = audioCtx.createOscillator();
        var gain = audioCtx.createGain();
        osc.type = types[rarity] || "triangle";
        osc.frequency.value = seq[i];
        var start = t0 + i * 0.085;
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.exponentialRampToValue ? gain.gain.exponentialRampToValueAtTime(rarity === "junk" ? 0.05 : 0.1, start + 0.02) : gain.gain.linearRampToValueAtTime(0.08, start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.22);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(start);
        osc.stop(start + 0.24);
      }
    } catch (e) { /* sound is optional */ }
  }

  // ---------- Box stats / collection persistence ----------
  function boxStatsLoad() {
    var s = readJSON(BOX_STATS_KEY) || {};
    if (!Array.isArray(s.history)) s.history = [];
    return s;
  }
  function boxStatsSave(s) { writeJSON(BOX_STATS_KEY, s); }
  function boxStreak(s) {
    if (!s || !s.lastPuzzle) return 0;
    var today = dateKey(todayDate());
    var yesterday = dateKey(addDays(todayDate(), -1));
    if (s.lastPuzzle === today || s.lastPuzzle === yesterday) return s.streak || 0;
    return 0;
  }
  function collectionLoad() {
    var c = readJSON(COLLECTION_KEY);
    if (!c || typeof c !== "object" || !c.items || typeof c.items !== "object") c = { items: {} };
    return c;
  }
  function collectionSave(c) { writeJSON(COLLECTION_KEY, c); }
  function addToCollection(it, dayKey) {
    if (!it || (it.r !== "rare" && it.r !== "legendary")) return false;
    var c = collectionLoad();
    var prev = c.items[it.n];
    c.items[it.n] = { day: prev ? prev.day : dayKey, count: prev ? (prev.count || 1) + 1 : 1, last: dayKey };
    collectionSave(c);
    return !prev;
  }

  function recordBoxStats(ctx, res) {
    var s = boxStatsLoad();
    var already = s.lastPuzzle === ctx.dayKey || s.history.some(function (h) { return h && h.d === ctx.dayKey; });
    if (!already) {
      s.played = (s.played || 0) + 1;
      var yKey = dateKey(addDays(ctx.date, -1));
      s.streak = (s.lastPuzzle === yKey) ? (s.streak || 0) + 1 : 1;
      if (s.streak > (s.maxStreak || 0)) s.maxStreak = s.streak;
      if (s.bestRoiBps == null || res.roiBps > s.bestRoiBps) s.bestRoiBps = res.roiBps;
      if (s.bestCapital == null || res.capital > s.bestCapital) s.bestCapital = res.capital;
      s.boxesBought = (s.boxesBought || 0) + res.boxesBought;
      s.lastPuzzle = ctx.dayKey;
      s.history.push({ d: ctx.dayKey, capital: res.capital, roiBps: res.roiBps, bought: res.boxesBought, best: res.bestFind ? res.bestFind.n : null });
      s.history = s.history.filter(Boolean).sort(function (a, b) { return a.d < b.d ? -1 : 1; }).slice(-60);
      boxStatsSave(s);
    } else {
      var changed = false;
      if (s.bestRoiBps == null || res.roiBps > s.bestRoiBps) { s.bestRoiBps = res.roiBps; changed = true; }
      if (s.bestCapital == null || res.capital > s.bestCapital) { s.bestCapital = res.capital; changed = true; }
      if (changed) boxStatsSave(s);
    }
  }

  // ---------- Box state ----------
  function newBoxState(dayKey) {
    return {
      day: dayKey, capital: START_CAPITAL, started: false, done: false, active: null, result: null,
      boxes: [0, 1, 2].map(function () {
        return { inspected: false, bought: false, opened: 0, cashout: false, resolved: false, proceeds: null, skipped: false };
      })
    };
  }
  function boxActionsFromState(st) {
    return st.boxes.map(function (b) {
      return { inspect: !!b.inspected, buy: !!b.bought, opens: b.bought ? b.opened : 0, cashout: !!b.cashout };
    });
  }
  function saveBoxState() {
    if (!state.box) return;
    writeJSON(BOX_RUN_PREFIX + state.box.dayKey, state.box.st);
  }
  function markBoxStarted() {
    var ctx = state.box;
    if (!ctx || ctx.st.started) return;
    ctx.st.started = true;
    saveBoxState();
    track("game_start", "box", ctx.dayKey);
  }
  function boxDayEnded() {
    var ctx = state.box;
    if (!ctx) return true;
    var st = ctx.st, plan = ctx.plan;
    var minRem = Infinity, any = false;
    for (var i = 0; i < 3; i++) {
      if (st.boxes[i].resolved) continue;
      any = true;
      if (plan.boxes[i].price < minRem) minRem = plan.boxes[i].price;
    }
    if (!any) return true;
    return st.capital < minRem;
  }

  function renderBoxHeader() {
    var ctx = state.box;
    if (!ctx) return;
    var st = ctx.st;
    var num = Math.max(1, puzzleNum(ctx.date));
    el.boxTitle.textContent = (ctx.isToday ? L("Daily Containers #", "每日赌石箱 #") : L("Archive Containers #", "存档赌石箱 #")) + num;
    el.boxDate.textContent = fmtDate(ctx.date) + L(" · Same 3 containers for everyone", " · 全球同题 3 箱");
    el.boxCapital.textContent = fmtMoney(st.capital);
    el.boxProgress.innerHTML = "";
    for (var i = 0; i < 3; i++) {
      var b = st.boxes[i];
      var dot = document.createElement("span");
      dot.className = "dot";
      if (b.resolved) {
        if (b.skipped) dot.classList.add("dot-skip");
        else dot.classList.add((b.proceeds || 0) >= ctx.plan.boxes[i].price ? "dot-win" : "dot-loss");
      } else if (st.active === i) dot.classList.add("dot-current");
      el.boxProgress.appendChild(dot);
    }
    if (state.boxChallenge && state.boxChallenge.dayKey === ctx.dayKey && !st.done) {
      el.boxChallengeBanner.hidden = false;
      el.boxChallengeBanner.textContent = L(
        "🎯 Friend challenge — they finished with " + fmtMoney(state.boxChallenge.capital) + ". Beat it!",
        "🎯 好友挑战 — 对方当天本金 " + fmtMoney(state.boxChallenge.capital) + "，超过他！"
      );
    } else {
      el.boxChallengeBanner.hidden = true;
    }
  }

  function clueRow(label, value) {
    var row = document.createElement("div");
    row.className = "bc-clue";
    var k = document.createElement("span");
    k.className = "bc-k";
    k.textContent = label;
    var v = document.createElement("span");
    v.className = "bc-v";
    v.textContent = value;
    row.appendChild(k);
    row.appendChild(v);
    return row;
  }

  function makeBoxCard(i) {
    var ctx = state.box, st = ctx.st, box = ctx.plan.boxes[i], b = st.boxes[i];
    var card = document.createElement("article");
    card.className = "box-card grade-" + box.grade + (b.resolved ? " is-resolved" : "");

    var top = document.createElement("div");
    top.className = "bc-top";
    var numEl = document.createElement("span");
    numEl.className = "bc-num";
    numEl.textContent = L("Container #", "集装箱 #") + (i + 1);
    var tag = document.createElement("span");
    tag.className = "bc-tag";
    tag.textContent = L("Shipping container", "海运集装箱");
    top.appendChild(numEl);
    top.appendChild(tag);
    card.appendChild(top);

    var clues = document.createElement("div");
    clues.className = "bc-clues";
    clues.appendChild(clueRow(L("Origin port", "来源港口"), box.port));
    clues.appendChild(clueRow(L("Weight", "重量"), box.weightKg.toFixed(1) + " kg"));
    clues.appendChild(clueRow(L("Seal", "封条"), box.seal));
    clues.appendChild(clueRow(L("Damage", "破损"), box.damage));
    clues.appendChild(clueRow(L("Manifest", "装箱单"), box.manifest));
    card.appendChild(clues);

    if (b.inspected) {
      var xr = document.createElement("div");
      var sig = box.inspect.signature;
      var sigTxt = sig === "hot" ? L("high-value signature detected", "检测到高价值信号")
        : sig === "warm" ? L("moderate signature", "中等价值信号")
        : L("no high-value signature", "无高价值信号");
      xr.className = "bc-xray sig-" + sig;
      xr.textContent = "🩻 " + L("X-ray", "X 光") + ": " + box.inspect.count + L(" items", " 件") + " · " + sigTxt;
      card.appendChild(xr);
    }

    var priceRow = document.createElement("div");
    priceRow.className = "bc-price-row";
    var priceEl = document.createElement("span");
    priceEl.className = "bc-price";
    priceEl.textContent = fmtMoney(box.price);
    var note = document.createElement("span");
    note.className = "bc-price-note";
    note.textContent = L("buyout price", "一口价");
    priceRow.appendChild(priceEl);
    priceRow.appendChild(note);
    card.appendChild(priceRow);

    if (b.resolved) {
      var res = document.createElement("div");
      res.className = "bc-resolved";
      if (b.skipped) {
        res.textContent = L("Skipped", "已跳过") + (b.inspected ? L(" · wasted $20 X-ray", " · 白花 $20 X 光") : "");
      } else {
        var pl = (b.proceeds || 0) - box.price;
        res.textContent = (b.cashout ? L("Cashed out ", "转卖 ") : L("Opened ", "开完 ")) + fmtMoney(b.proceeds) +
          " · " + L("paid ", "成本 ") + fmtMoney(box.price) + " · " + (pl >= 0 ? "+" : "") + fmtMoney(pl) +
          (b.inspected ? L(" (+$20 X-ray)", "（另 $20 X 光）") : "");
        res.classList.add(pl >= 0 ? "is-up" : "is-down");
      }
      card.appendChild(res);
    } else {
      var actions = document.createElement("div");
      actions.className = "bc-actions";
      var insBtn = document.createElement("button");
      insBtn.type = "button";
      insBtn.className = "btn btn-ghost btn-sm";
      if (b.inspected) {
        insBtn.disabled = true;
        insBtn.textContent = L("Inspected ✓", "已检查 ✓");
      } else if (st.capital < INSPECT_FEE) {
        insBtn.disabled = true;
        insBtn.textContent = L("X-ray $20", "X 光 $20");
      } else {
        insBtn.textContent = L("X-ray $20", "X 光 $20");
        insBtn.addEventListener("click", function () { boxInspect(i); });
      }
      actions.appendChild(insBtn);

      var buyBtn = document.createElement("button");
      buyBtn.type = "button";
      buyBtn.className = "btn btn-primary btn-sm";
      if (st.capital < box.price) {
        buyBtn.disabled = true;
        buyBtn.textContent = L("Need ", "差 ") + fmtMoney(box.price - st.capital);
      } else {
        buyBtn.textContent = L("Buy & open ", "买下并开箱 ") + fmtMoney(box.price);
        buyBtn.addEventListener("click", function () { boxBuy(i); });
      }
      actions.appendChild(buyBtn);

      var skipBtn = document.createElement("button");
      skipBtn.type = "button";
      skipBtn.className = "btn btn-text btn-sm";
      skipBtn.textContent = L("Skip", "跳过");
      skipBtn.addEventListener("click", function () { boxSkip(i); });
      actions.appendChild(skipBtn);
      card.appendChild(actions);
    }
    return card;
  }

  function renderBoxBoard() {
    var ctx = state.box;
    if (!ctx) return;
    var st = ctx.st;
    if (!st.done && st.active === null && boxDayEnded()) { finishDay(); return; }
    el.boxBoard.hidden = false;
    el.boxOpen.hidden = true;
    el.boxResults.hidden = true;
    renderBoxHeader();
    el.boxList.innerHTML = "";
    for (var i = 0; i < 3; i++) el.boxList.appendChild(makeBoxCard(i));
    var anyResolved = false;
    for (var j = 0; j < 3; j++) if (st.boxes[j].resolved) anyResolved = true;
    el.boxBoardFinish.hidden = !anyResolved;
    el.boxBoardFinish.textContent = L("Finish day — skip remaining & see results →", "结束今日 — 跳过剩余并查看结算 →");
  }

  function boxInspect(i) {
    var ctx = state.box;
    if (!ctx) return;
    var st = ctx.st, b = st.boxes[i];
    if (!b || b.bought || b.resolved || b.inspected) return;
    if (st.capital < INSPECT_FEE) return;
    markBoxStarted();
    st.capital -= INSPECT_FEE;
    b.inspected = true;
    saveBoxState();
    track("box_inspect", "box", String(i));
    renderBoxBoard();
  }

  function boxBuy(i) {
    var ctx = state.box;
    if (!ctx) return;
    var st = ctx.st, box = ctx.plan.boxes[i], b = st.boxes[i];
    if (!b || b.bought || b.resolved) return;
    if (st.capital < box.price) return;
    markBoxStarted();
    st.capital -= box.price;
    b.bought = true;
    b.opened = 0;
    b.cashout = false;
    b.resolved = false;
    st.active = i;
    saveBoxState();
    track("box_buy", "box", String(i));
    renderBoxOpening();
  }

  function boxSkip(i) {
    var ctx = state.box;
    if (!ctx) return;
    var st = ctx.st, b = st.boxes[i];
    if (!b || b.bought || b.resolved) return;
    markBoxStarted();
    b.resolved = true;
    b.skipped = true;
    b.proceeds = 0;
    saveBoxState();
    if (boxDayEnded()) finishDay();
    else renderBoxBoard();
  }

  function boxFinishDay() {
    var ctx = state.box;
    if (!ctx) return;
    var st = ctx.st;
    if (st.done) { renderBoxResults(); return; }
    if (st.active !== null) {
      var active = st.boxes[st.active];
      if (!active || !active.bought || !active.resolved) return;
    }
    for (var i = 0; i < 3; i++) {
      if (st.boxes[i].bought && !st.boxes[i].resolved) return;
    }
    for (var j = 0; j < 3; j++) {
      var b = st.boxes[j];
      if (!b.bought && !b.resolved) {
        b.resolved = true;
        b.skipped = true;
        b.proceeds = 0;
      }
    }
    saveBoxState();
    finishDay();
  }

  function setFlipFront(it) {
    el.ffRarity.textContent = rarityLabel(it.r);
    el.ffRarity.className = "ff-rarity r-" + it.r;
    el.ffEmoji.textContent = it.e;
    el.ffName.textContent = it.n;
    el.ffDesc.textContent = it.d;
    el.ffValue.textContent = fmtMoney(it.p);
    el.flipFront.className = "flip-face flip-front r-" + it.r;
  }

  function openedRow(it, idx, total) {
    var li = document.createElement("li");
    li.className = "bol-item r-" + it.r;
    var em = document.createElement("span");
    em.className = "bol-emoji";
    em.textContent = it.e;
    var body = document.createElement("span");
    body.className = "bol-body";
    var nm = document.createElement("span");
    nm.className = "bol-name";
    nm.textContent = it.n;
    var meta = document.createElement("span");
    meta.className = "bol-meta";
    var rar = document.createElement("span");
    rar.className = "rarity-badge r-" + it.r;
    rar.textContent = rarityLabel(it.r);
    meta.appendChild(rar);
    meta.appendChild(document.createTextNode(" " + it.d));
    body.appendChild(nm);
    body.appendChild(meta);
    var val = document.createElement("span");
    val.className = "bol-val";
    val.textContent = fmtMoney(it.p);
    li.appendChild(em);
    li.appendChild(body);
    li.appendChild(val);
    return li;
  }

  function renderBoxOpening() {
    var ctx = state.box;
    if (!ctx || ctx.st.active === null) { renderBoxBoard(); return; }
    var st = ctx.st, i = st.active, box = ctx.plan.boxes[i], b = st.boxes[i];
    if (!b || !b.bought) { st.active = null; renderBoxBoard(); return; }
    if (!b.resolved && b.opened >= box.items.length) { resolveActiveBox("opened"); return; }
    el.boxBoard.hidden = true;
    el.boxResults.hidden = true;
    el.boxOpen.hidden = false;
    renderBoxHeader();

    el.boxOpenKicker.textContent = L("Container #", "集装箱 #") + (i + 1) + " · " + box.port;
    el.boxOpenTitle.textContent = L("Buyout ", "一口价 ") + fmtMoney(box.price);
    el.boxOpenClues.textContent = box.weightKg.toFixed(1) + " kg · " + box.seal + " · " + box.damage +
      " · " + L("Manifest: ", "装箱单：") + box.manifest +
      (b.inspected ? " · 🩻 " + L("X-ray: ", "X 光：") + box.inspect.count + L(" items", " 件") : "");

    var opened = b.opened;
    var n = box.items.length;
    var partial = GAME.openedValue(box, opened);
    el.boxOpenValue.textContent = fmtMoney(b.resolved && b.cashout ? b.proceeds : partial);
    el.boxOpenPaid.textContent = L("paid ", "已付 ") + fmtMoney(box.price);

    el.boxOpenedList.innerHTML = "";
    for (var k = 0; k < opened; k++) el.boxOpenedList.appendChild(openedRow(box.items[k], k, n));

    if (opened > 0) {
      setFlipFront(box.items[opened - 1]);
      el.flipCard.classList.add("is-flipped");
    } else {
      el.flipCard.classList.remove("is-flipped");
    }

    if (b.resolved) {
      el.boxOpenActions.hidden = true;
      el.cashoutNote.hidden = true;
      el.boxBoxResult.hidden = false;
      var pl = (b.proceeds || 0) - box.price;
      var line = b.cashout
        ? L("Cashed out for " + fmtMoney(b.proceeds) + " after " + opened + " of " + n + " items · paid " + fmtMoney(box.price) + " · " + (pl >= 0 ? "+" : "") + fmtMoney(pl),
            "转卖给收货商 " + fmtMoney(b.proceeds) + "（开了 " + opened + "/" + n + " 件）· 成本 " + fmtMoney(box.price) + " · " + (pl >= 0 ? "+" : "") + fmtMoney(pl))
        : L("Opened all " + n + " items for " + fmtMoney(b.proceeds) + " · paid " + fmtMoney(box.price) + " · " + (pl >= 0 ? "+" : "") + fmtMoney(pl),
            "开完 " + n + " 件，总值 " + fmtMoney(b.proceeds) + " · 成本 " + fmtMoney(box.price) + " · " + (pl >= 0 ? "+" : "") + fmtMoney(pl));
      el.boxBoxResultLine.textContent = line;
      el.boxBoxResultLine.className = "bbr-line " + (pl >= 0 ? "is-up" : "is-down");
      var remaining = 0;
      for (var r = 0; r < 3; r++) if (r !== i && !st.boxes[r].resolved) remaining++;
      if (remaining > 0 && !boxDayEnded()) {
        el.boxFinishBtn.hidden = false;
        el.boxFinishBtn.textContent = L("Finish day & see results →", "结束今日并查看结算 →");
        el.boxContinueBtn.hidden = false;
        el.boxContinueBtn.className = "btn btn-ghost btn-wide";
        el.boxContinueBtn.textContent = L("Keep opening remaining containers →", "继续开剩余集装箱 →");
      } else {
        el.boxFinishBtn.hidden = true;
        el.boxContinueBtn.hidden = false;
        el.boxContinueBtn.className = "btn btn-primary btn-wide";
        el.boxContinueBtn.textContent = L("See day results →", "查看当日结算 →");
      }
    } else {
      el.boxOpenActions.hidden = false;
      el.boxBoxResult.hidden = true;
      el.boxOpenBtn.disabled = !!boxOpenBusy;
      el.boxOpenBtn.textContent = L("Open item " + (opened + 1) + " of " + n + " →", "开第 " + (opened + 1) + " / " + n + " 件 →");
      var quote = (opened >= 1 && opened < n) ? GAME.resaleQuote(box, opened) : null;
      if (quote != null) {
        el.boxCashoutBtn.hidden = false;
        el.boxCashoutBtn.disabled = !!boxOpenBusy;
        el.boxCashoutBtn.textContent = L("Cash out for " + fmtMoney(quote), "见好就收 " + fmtMoney(quote));
        el.cashoutNote.hidden = false;
        el.cashoutNote.textContent = L(
          "Sell the box + " + (n - opened) + " sealed item(s) to a buyer for " + Math.round(box.resaleFactor * 100) + "% of opened value.",
          "把箱子和剩余 " + (n - opened) + " 件未开物品转卖给收货商，按已开价值的 " + Math.round(box.resaleFactor * 100) + "% 结算。"
        );
      } else {
        el.boxCashoutBtn.hidden = true;
        el.cashoutNote.hidden = opened !== 0;
        if (opened === 0) el.cashoutNote.textContent = L("Open the first item to unlock the cash-out option.", "开出第一件后可选见好就收。");
      }
    }
  }

  function boxOpenNext() {
    var ctx = state.box;
    if (!ctx || ctx.st.active === null || boxOpenBusy) return;
    var st = ctx.st, i = st.active, box = ctx.plan.boxes[i], b = st.boxes[i];
    if (b.resolved || b.opened >= box.items.length) return;
    var it = box.items[b.opened];
    b.opened += 1;
    addToCollection(it, ctx.dayKey);
    saveBoxState();
    track("box_open", "box", it.r);
    boxOpenBusy = true;
    el.boxOpenBtn.disabled = true;
    el.boxCashoutBtn.disabled = true;
    el.flipCard.classList.remove("is-flipped");
    setFlipFront(it);
    void el.flipCard.offsetWidth;
    setTimeout(function () {
      el.flipCard.classList.add("is-flipped");
      playRaritySound(it.r);
    }, 30);
    setTimeout(function () {
      boxOpenBusy = false;
      if (!state.box || state.box.st !== st) return;
      if (b.opened === box.items.length && !b.resolved) resolveActiveBox("opened");
      else renderBoxOpening();
    }, 640);
  }

  function resolveActiveBox(mode) {
    var ctx = state.box;
    if (!ctx || ctx.st.active === null) return;
    var st = ctx.st, i = st.active, box = ctx.plan.boxes[i], b = st.boxes[i];
    if (!b || !b.bought || b.resolved) return;
    var proceeds;
    if (mode === "cashout") {
      proceeds = GAME.resaleQuote(box, b.opened);
      if (proceeds == null) return;
      b.cashout = true;
      track("box_cashout", "box", String(i));
    } else {
      if (b.opened !== box.items.length) return;
      proceeds = GAME.openedValue(box, b.opened);
    }
    b.resolved = true;
    b.proceeds = proceeds;
    b.skipped = false;
    st.capital += proceeds;
    saveBoxState();
    renderBoxOpening();
  }

  function boxContinue() {
    var ctx = state.box;
    if (!ctx) return;
    ctx.st.active = null;
    saveBoxState();
    if (boxDayEnded()) finishDay();
    else renderBoxBoard();
  }

  function finishDay() {
    var ctx = state.box;
    if (!ctx) return;
    var st = ctx.st;
    if (st.done) { renderBoxResults(); return; }
    var actions = boxActionsFromState(st);
    var res = GAME.settle(ctx.dayKey, actions);
    if (!res.ok) { console.error("box settle failed", res.error); return; }
    st.done = true;
    st.result = res;
    st.capital = res.capital;
    st.active = null;
    saveBoxState();
    if (ctx.isToday) recordBoxStats(ctx, res);
    track("game_complete", "box", String(res.roiBps));
    renderBoxResults();
    if (res.boxesBought > 0) submitBoxScore(res, actions);
  }

  function submitBoxScore(res, actions) {
    var ctx = state.box;
    if (!ctx) return;
    el.boxRankLine.hidden = false;
    el.boxRankLine.textContent = L("Ranking your haul against the world…", "正在把今日战绩送上排行榜…");
    fetch(apiBase() + "/api/box/score", fetchOpts({
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ day: ctx.dayKey, pid: pidGet(), name: nameGet(), actions: actions })
    })).then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
      if (!d || !d.ok) {
        el.boxRankLine.hidden = false;
        el.boxRankLine.textContent = L("Score not submitted — reload to retry.", "成绩未提交，刷新页面可重试。");
        return;
      }
      var pct = d.players ? Math.round((d.rank - 1) / d.players * 100) : 0;
      var line = ctx.isToday
        ? L(
            "🏆 Rank #" + d.rank + " of " + d.players + " player" + (d.players === 1 ? "" : "s") + " today",
            "🏆 今日第 " + d.rank + " 名 / 共 " + d.players + " 人"
          )
        : L(
            "🏆 Rank #" + d.rank + " of " + d.players + " player" + (d.players === 1 ? "" : "s") + " that day",
            "🏆 当日第 " + d.rank + " 名 / 共 " + d.players + " 人"
          );
      if (d.players > 1) {
        var topPct = Math.max(1, pct + (pct === 0 ? 0 : 1));
        line += L(" — top " + topPct + "%", " — 前 " + topPct + "%");
      }
      if (d.avgCapital != null) {
        line += L(" · field average " + fmtMoney(d.avgCapital), " · 全场平均 " + fmtMoney(d.avgCapital));
      }
      el.boxRankLine.textContent = line;
      loadLeaderboard();
    }).catch(function () {
      if (state.box === ctx) {
        el.boxRankLine.hidden = false;
        el.boxRankLine.textContent = L("Score not submitted — reload to retry.", "成绩未提交，刷新页面可重试。");
      }
    });
  }

  function startBoxes() {
    maybeAbandon();
    applyTab("boxes");
    el.heroKicker.textContent = L("Free daily container gamble · No sign-up", "免费每日赌石箱 · 无需注册");
    var date = state.baseDate;
    var dayKey = dateKey(date);
    var isToday = dayKey === dateKey(todayDate());
    var plan = GAME.getDay(dayKey);
    var st = readJSON(BOX_RUN_PREFIX + dayKey);
    if (!st || st.day !== dayKey || !Array.isArray(st.boxes) || st.boxes.length !== 3) st = newBoxState(dayKey);
    for (var i = 0; i < 3; i++) {
      var b = st.boxes[i] || {};
      st.boxes[i] = {
        inspected: !!b.inspected,
        bought: !!b.bought,
        opened: Math.max(0, Math.min(5, parseInt(b.opened, 10) || 0)),
        cashout: !!b.cashout,
        resolved: !!b.resolved,
        proceeds: b.proceeds == null ? null : b.proceeds,
        skipped: !!b.skipped
      };
    }
    if (st.active !== 0 && st.active !== 1 && st.active !== 2) st.active = null;
    if (st.active !== null && !st.boxes[st.active].bought) st.active = null;
    state.box = { dayKey: dayKey, date: date, isToday: isToday, plan: plan, st: st };
    el.boxShareHint.textContent = "";
    el.boxResults.hidden = true;
    el.boxOpen.hidden = true;
    renderBoxHeader();

    if (st.done) {
      if (!st.result) {
        var rr = GAME.settle(dayKey, boxActionsFromState(st));
        if (rr.ok) st.result = rr;
      }
      if (!st.result) {
        st = newBoxState(dayKey);
        state.box.st = st;
        saveBoxState();
      } else {
        renderBoxResults();
        if (st.result.boxesBought > 0) submitBoxScore(st.result, boxActionsFromState(st));
        return;
      }
    }
    if (st.active !== null) { renderBoxOpening(); return; }
    if (boxDayEnded()) { finishDay(); return; }
    renderBoxBoard();
  }

  function boxWorstItem(ctx) {
    var worst = null;
    for (var i = 0; i < 3; i++) {
      var b = ctx.st.boxes[i];
      if (!b.bought) continue;
      var box = ctx.plan.boxes[i];
      for (var k = 0; k < b.opened; k++) {
        var it = box.items[k];
        if (!worst || it.p < worst.p) worst = it;
      }
    }
    return worst;
  }

  function boxHeadline(res, ctx) {
    if (res.boxesBought === 0) return L("Walked away with $500 — skipped every box.", "一箱没买，揣着 $500 离场。");
    if (res.profit > 0) return L("Spent " + fmtMoney(res.totalSpent) + " · Opened " + fmtMoney(res.totalProceeds), "花 " + fmtMoney(res.totalSpent) + " · 开出 " + fmtMoney(res.totalProceeds));
    var worst = boxWorstItem(ctx);
    if (worst) return L("Spent " + fmtMoney(res.totalSpent) + " · all I got was a " + lowerFirst(worst.n), "花 " + fmtMoney(res.totalSpent) + " · 最惨只开出一个" + worst.n);
    return L("Spent " + fmtMoney(res.totalSpent) + " · opened " + fmtMoney(res.totalProceeds), "花 " + fmtMoney(res.totalSpent) + " · 开出 " + fmtMoney(res.totalProceeds));
  }

  function renderBoxResults() {
    var ctx = state.box;
    if (!ctx || !ctx.st.result) return;
    var st = ctx.st, res = st.result;
    el.boxBoard.hidden = true;
    el.boxOpen.hidden = true;
    el.boxResults.hidden = false;
    renderBoxHeader();

    var num = Math.max(1, puzzleNum(ctx.date));
    el.boxResultsKicker.textContent = (ctx.isToday ? L("Daily Containers #", "每日赌石箱 #") : L("Archive Containers #", "存档赌石箱 #")) + num + " · " + fmtDate(ctx.date);
    el.boxResultsTitle.textContent = res.profit > 0 ? L("In the Money! 💰", "赚到了！💰")
      : res.profit === 0 ? L("Broke Even", "保本收场")
      : L("That's the Gamble 💸", "赌石有风险 💸");
    el.boxResultsCapital.textContent = fmtMoney(res.capital);
    el.boxResultsRoi.textContent = fmtRoi(res.roiBps);
    el.boxResultsRoi.className = "roi-chip " + (res.roiBps >= 0 ? "is-up" : "is-down");
    el.boxResultsSub.textContent = L("Started with $500 · ", "起始本金 $500 · ") +
      L("profit ", "盈亏 ") + (res.profit >= 0 ? "+" : "") + fmtMoney(res.profit) +
      " · " + res.boxesBought + L(" box" + (res.boxesBought === 1 ? "" : "es") + " bought", " 个箱子") +
      " · " + res.itemsOpened + L(" items opened", " 件开出") +
      (res.boxesInspected ? " · " + res.boxesInspected + L(" X-rays", " 次 X 光") : "");

    if (state.boxChallenge && state.boxChallenge.dayKey === ctx.dayKey) {
      el.boxChallengeResult.hidden = false;
      var fc = state.boxChallenge.capital;
      if (res.capital > fc) el.boxChallengeResult.textContent = L("🎯 Challenge beaten! Your friend finished with " + fmtMoney(fc) + " — you won by " + fmtMoney(res.capital - fc) + ".", "🎯 击败好友！对方本金 " + fmtMoney(fc) + "，你多赚 " + fmtMoney(res.capital - fc) + "。");
      else if (res.capital === fc) el.boxChallengeResult.textContent = L("🎯 Dead heat! You both finished with " + fmtMoney(fc) + ".", "🎯 平局！你们都是 " + fmtMoney(fc) + "。");
      else el.boxChallengeResult.textContent = L("🎯 Challenge: your friend finished with " + fmtMoney(fc) + " — you came " + fmtMoney(fc - res.capital) + " short.", "🎯 好友挑战：对方 " + fmtMoney(fc) + "，你还差 " + fmtMoney(fc - res.capital) + "。");
    } else {
      el.boxChallengeResult.hidden = true;
    }
    el.boxRankLine.hidden = true;
    el.boxShareHint.textContent = "";

    if (res.bestFind) {
      el.boxBestFind.hidden = false;
      el.boxBestFind.innerHTML = "";
      var bfLabel = document.createElement("div");
      bfLabel.className = "bf-label";
      bfLabel.textContent = L("Best find", "最值钱的一件");
      var bfMain = document.createElement("div");
      bfMain.className = "bf-main";
      var bfEmoji = document.createElement("span");
      bfEmoji.className = "bf-emoji";
      bfEmoji.textContent = res.bestFind.e;
      var bfName = document.createElement("span");
      bfName.className = "bf-name";
      bfName.textContent = res.bestFind.n;
      var bfRar = document.createElement("span");
      bfRar.className = "rarity-badge r-" + res.bestFind.r;
      bfRar.textContent = rarityLabel(res.bestFind.r);
      var bfVal = document.createElement("strong");
      bfVal.className = "bf-val";
      bfVal.textContent = fmtMoney(res.bestFind.p);
      bfMain.appendChild(bfEmoji);
      bfMain.appendChild(bfName);
      bfMain.appendChild(bfRar);
      bfMain.appendChild(bfVal);
      el.boxBestFind.appendChild(bfLabel);
      el.boxBestFind.appendChild(bfMain);
    } else {
      el.boxBestFind.hidden = true;
    }

    el.boxResultsList.innerHTML = "";
    for (var i = 0; i < 3; i++) {
      var box = ctx.plan.boxes[i];
      var tl = null;
      for (var t = 0; t < res.timeline.length; t++) if (res.timeline[t].box === i) tl = res.timeline[t];
      var li = document.createElement("li");
      var emoji = document.createElement("span");
      emoji.className = "rl-emoji";
      var body = document.createElement("span");
      body.className = "rl-body";
      var nm = document.createElement("span");
      nm.className = "rl-name";
      var detail = document.createElement("span");
      detail.className = "rl-detail";
      var pts = document.createElement("span");
      pts.className = "rl-pts";
      if (!tl || tl.action === "skipped" || tl.action === "inspected_skip") {
        emoji.textContent = "⏭️";
        nm.textContent = L("Container #", "集装箱 #") + (i + 1) + " · " + box.port;
        detail.textContent = L("Skipped", "跳过") + (tl && tl.action === "inspected_skip" ? L(" · X-ray fee $20", " · X 光费 $20") : "");
        pts.textContent = "—";
      } else {
        var pl = tl.gained - tl.paid;
        emoji.textContent = tl.action === "cashout" ? "🤝" : "📦";
        nm.textContent = L("Container #", "集装箱 #") + (i + 1) + " · " + box.port +
          (tl.action === "cashout"
            ? L(" · cashed out after " + tl.opens + "/" + box.items.length, " · 开 " + tl.opens + "/" + box.items.length + " 件转卖")
            : L(" · opened all " + box.items.length, " · 开完 " + box.items.length + " 件"));
        detail.textContent = L("Paid ", "成本 ") + fmtMoney(tl.paid) + " → " + fmtMoney(tl.gained);
        pts.textContent = (pl >= 0 ? "+" : "") + fmtMoney(pl);
        pts.classList.add(pl >= 0 ? "is-up" : "is-down");
      }
      body.appendChild(nm);
      body.appendChild(detail);
      li.appendChild(emoji);
      li.appendChild(body);
      li.appendChild(pts);
      el.boxResultsList.appendChild(li);
    }

    el.boxShareBtn.textContent = L("Share result", "分享战绩");
    el.boxChallengeBtn.hidden = false;
    el.boxNameChip.hidden = false;
    refreshNameChip();

    if (ctx.isToday) {
      startBoxCountdown();
      renderBoxStreakStrip();
      el.boxStreakStrip.hidden = false;
    } else {
      el.boxCountdown.hidden = true;
      el.boxStreakStrip.hidden = true;
    }

    drawBoxShareCard(res, ctx);
    renderStats();
    renderBoxHeader();
  }

  function renderBoxStreakStrip() {
    var s = boxStatsLoad();
    el.boxStreakStrip.innerHTML = "";
    var today = todayDate();
    var doneMap = {};
    s.history.forEach(function (h) { if (h && h.d) doneMap[h.d] = h; });
    for (var i = 6; i >= 0; i--) {
      var d = addDays(today, -i);
      var k = dateKey(d);
      var cell = document.createElement("div");
      cell.className = "day-cell";
      var lab = document.createElement("span");
      lab.className = "dc-label";
      lab.textContent = d.toLocaleDateString("en-US", { weekday: "short" }).slice(0, 1);
      var mark = document.createElement("span");
      mark.className = "dc-mark";
      var h = doneMap[k];
      var done = !!h || i === 0;
      if (done) {
        mark.textContent = h ? fmtRoi(h.roiBps) : "✓";
        cell.classList.add("is-done");
        if (h && h.roiBps < 0) cell.classList.add("is-loss");
      } else {
        mark.textContent = "·";
        cell.classList.add("is-miss");
      }
      if (i === 0) cell.classList.add("is-today");
      cell.title = k + (h ? " · " + fmtMoney(h.capital) + " (" + fmtRoi(h.roiBps) + ")" : " · not played yet");
      cell.appendChild(lab);
      cell.appendChild(mark);
      el.boxStreakStrip.appendChild(cell);
    }
  }

  function startBoxCountdown() {
    el.boxCountdown.hidden = false;
    if (boxCountdownTimer) clearInterval(boxCountdownTimer);
    function tick() {
      var now = new Date();
      var mid = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0);
      var ms = mid - now;
      if (ms <= 0) { el.boxCountdownTime.textContent = "00:00:00"; return; }
      var h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, sec = Math.floor(ms / 1000) % 60;
      el.boxCountdownTime.textContent = pad2(h) + ":" + pad2(m) + ":" + pad2(sec);
    }
    tick();
    boxCountdownTimer = setInterval(tick, 1000);
  }

  // ---------- Collection ----------
  function showCollection() {
    maybeAbandon();
    applyTab("collection");
    el.heroKicker.textContent = L("Rare Finds Collection · Free · No sign-up", "稀有物图鉴 · 免费 · 无需注册");
    renderCollection();
    track("collection_view", "collection", "");
  }

  function renderCollection() {
    var col = collectionLoad();
    var all = GAME.items.filter(function (it) { return it.r === "rare" || it.r === "legendary"; });
    all.sort(function (a, b) {
      var d = RARITIES.indexOf(b.r) - RARITIES.indexOf(a.r);
      return d !== 0 ? d : b.p - a.p;
    });
    var found = 0, leg = 0, legFound = 0;
    for (var i = 0; i < all.length; i++) {
      if (all[i].r === "legendary") leg++;
      if (col.items[all[i].n]) { found++; if (all[i].r === "legendary") legFound++; }
    }
    el.collectionSummary.textContent = L(
      found + " / " + all.length + " rare finds discovered · " + legFound + " / " + leg + " legendary",
      "已发现 " + found + " / " + all.length + " 件稀有物 · 传说 " + legFound + " / " + leg
    );
    el.collectionGrid.innerHTML = "";
    for (var j = 0; j < all.length; j++) {
      var it = all[j], rec = col.items[it.n];
      var card = document.createElement("div");
      card.className = "coll-card r-" + it.r + (rec ? " is-found" : " is-missing");
      var em = document.createElement("div");
      em.className = "coll-emoji";
      em.textContent = rec ? it.e : "❔";
      var nm = document.createElement("div");
      nm.className = "coll-name";
      nm.textContent = rec ? it.n : L("???", "？？？");
      var rar = document.createElement("span");
      rar.className = "rarity-badge r-" + it.r;
      rar.textContent = rarityLabel(it.r);
      var val = document.createElement("div");
      val.className = "coll-val";
      val.textContent = rec ? fmtMoney(it.p) + (rec.count > 1 ? " ×" + rec.count : "") : L("Undiscovered", "未发现");
      var day = document.createElement("div");
      day.className = "coll-day";
      day.textContent = rec ? L("First found ", "首次开出 ") + rec.day : "";
      card.appendChild(em);
      card.appendChild(nm);
      card.appendChild(rar);
      card.appendChild(val);
      card.appendChild(day);
      el.collectionGrid.appendChild(card);
    }
  }

  // ---------- Box share card / share text ----------
  function fitCanvasText(ctx, text, maxWidth) {
    text = String(text || "");
    if (ctx.measureText(text).width <= maxWidth) return text;
    var t = text;
    while (t.length > 4 && ctx.measureText(t + "…").width > maxWidth) t = t.slice(0, -1);
    return t + "…";
  }

  function drawBoxShareCard(res, ctxBox) {
    var c = el.boxShareCanvas;
    if (!c || !c.getContext) return;
    var ctx = c.getContext("2d");
    var W = c.width, H = c.height;
    ctx.clearRect(0, 0, W, H);
    ctx.textBaseline = "alphabetic";

    ctx.fillStyle = "#f7f2e8";
    ctx.fillRect(0, 0, W, H);

    var grad = ctx.createLinearGradient(0, 0, W, 430);
    grad.addColorStop(0, "#f06a1d");
    grad.addColorStop(1, "#bd3d0b");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, 430);
    ctx.fillStyle = "rgba(255,255,255,0.07)";
    ctx.beginPath(); ctx.arc(950, 80, 180, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(870, 410, 110, 0, Math.PI * 2); ctx.fill();

    var num = Math.max(1, puzzleNum(ctxBox.date));
    ctx.fillStyle = "#fff7ea";
    ctx.font = "800 42px " + SANS;
    ctx.textAlign = "left";
    ctx.fillText("PriceGuessingGame", 72, 108);
    ctx.textAlign = "right";
    ctx.font = "800 26px " + SANS;
    ctx.fillStyle = "rgba(255,247,234,0.88)";
    ctx.fillText((ctxBox.isToday ? "DAILY CONTAINERS #" : "ARCHIVE CONTAINERS #") + num, 1008, 100);
    ctx.font = "600 26px " + SANS;
    ctx.fillText(fmtDate(ctxBox.date).toUpperCase(), 1008, 138);

    ctx.textAlign = "left";
    ctx.fillStyle = "rgba(255,247,234,0.82)";
    ctx.font = "800 26px " + SANS;
    ctx.fillText("FINAL CAPITAL", 72, 206);
    ctx.fillStyle = "#fffdf8";
    ctx.font = "900 156px " + SANS;
    var capStr = fmtMoney(res.capital);
    ctx.fillText(capStr, 64, 362);
    var cw = ctx.measureText(capStr).width;
    ctx.font = "800 44px " + SANS;
    ctx.fillStyle = res.roiBps >= 0 ? "#d3f9d8" : "#ffe0c2";
    ctx.fillText(fmtRoi(res.roiBps), Math.min(980, 64 + cw + 24), 356);

    ctx.textAlign = "center";
    ctx.fillStyle = "#211b15";
    ctx.font = "700 64px " + SERIF;
    ctx.fillText(res.profit > 0 ? "In the money!" : res.profit === 0 ? "Broke even" : "That's the gamble.", 540, 540);

    ctx.fillStyle = "#211b15";
    ctx.font = "700 42px " + SANS;
    ctx.fillText(fitCanvasText(ctx, boxHeadline(res, ctxBox), 920), 540, 610);

    // Best find card
    var cardY = 660;
    ctx.fillStyle = "#fffdf8";
    roundRect(ctx, 72, cardY, W - 144, 240, 28);
    ctx.fill();
    ctx.strokeStyle = "#e8ddcc";
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.textAlign = "left";
    ctx.fillStyle = "#74695c";
    ctx.font = "800 26px " + SANS;
    ctx.fillText("BEST FIND", 112, cardY + 52);
    if (res.bestFind) {
      ctx.font = "700 64px " + SANS;
      ctx.fillText(res.bestFind.e, 112, cardY + 140);
      ctx.fillStyle = "#211b15";
      ctx.font = "700 38px " + SERIF;
      ctx.fillText(fitCanvasText(ctx, res.bestFind.n, 560), 200, cardY + 116);
      ctx.fillStyle = "#74695c";
      ctx.font = "600 28px " + SANS;
      ctx.fillText(rarityLabel(res.bestFind.r).toUpperCase(), 200, cardY + 158);
      ctx.textAlign = "right";
      ctx.fillStyle = "#c2410c";
      ctx.font = "800 54px " + SANS;
      ctx.fillText(fmtMoney(res.bestFind.p), 1008, cardY + 140);
    } else {
      ctx.fillStyle = "#74695c";
      ctx.font = "600 34px " + SANS;
      ctx.fillText("No boxes opened — kept the $500.", 112, cardY + 140);
    }
    ctx.textAlign = "center";

    // Three container tiles
    var tileW = 280, tileGap = 28, x0 = (W - (3 * tileW + 2 * tileGap)) / 2, tileY = 950;
    for (var i = 0; i < 3; i++) {
      var x = x0 + i * (tileW + tileGap);
      var b = ctxBox.st.boxes[i];
      var box = ctxBox.plan.boxes[i];
      ctx.fillStyle = "#fffdf8";
      roundRect(ctx, x, tileY, tileW, 150, 22);
      ctx.fill();
      ctx.strokeStyle = "#e8ddcc";
      ctx.stroke();
      ctx.fillStyle = "#74695c";
      ctx.font = "800 22px " + SANS;
      ctx.fillText("BOX " + (i + 1), x + tileW / 2, tileY + 42);
      if (b.bought && b.resolved) {
        var pl = (b.proceeds || 0) - box.price;
        ctx.fillStyle = pl >= 0 ? "#2b8a3e" : "#d63939";
        ctx.font = "800 40px " + SANS;
        ctx.fillText((pl >= 0 ? "+" : "") + fmtMoney(pl), x + tileW / 2, tileY + 96);
        ctx.fillStyle = "#74695c";
        ctx.font = "600 22px " + SANS;
        ctx.fillText(fmtMoney(box.price) + " → " + fmtMoney(b.proceeds), x + tileW / 2, tileY + 128);
      } else {
        ctx.fillStyle = "#9b8f80";
        ctx.font = "700 34px " + SANS;
        ctx.fillText("Skipped", x + tileW / 2, tileY + 104);
      }
    }

    ctx.fillStyle = "#211b15";
    ctx.font = "700 54px " + SERIF;
    ctx.fillText("Can you beat my " + fmtMoney(res.capital) + "?", 540, 1190);

    var pillW = 720, pillH = 92, px = (W - pillW) / 2, py = 1232;
    ctx.fillStyle = "#e8590c";
    roundRect(ctx, px, py, pillW, pillH, 46);
    ctx.fill();
    ctx.fillStyle = "#fff7ea";
    ctx.font = "800 40px " + SANS;
    ctx.fillText("priceguessinggame.com", 540, py + 59);

    ctx.fillStyle = "#74695c";
    ctx.font = "600 26px " + SANS;
    ctx.fillText("Free daily container gamble", 540, 1334);
  }

  function boxShareText(res, ctxBox) {
    var num = Math.max(1, puzzleNum(ctxBox.date));
    var lines = [];
    lines.push(L("📦 Price Guessing Game — Daily Containers #" + num, "📦 Price Guessing Game — 每日赌石箱 #" + num));
    var sign = res.profit >= 0 ? "+" : "";
    lines.push(L(
      "Spent " + fmtMoney(res.totalSpent) + " · Opened " + fmtMoney(res.totalProceeds) + " (" + sign + fmtMoney(res.profit) + ", " + fmtRoi(res.roiBps) + ")",
      "花 " + fmtMoney(res.totalSpent) + " · 开出 " + fmtMoney(res.totalProceeds) + "（" + sign + fmtMoney(res.profit) + "，" + fmtRoi(res.roiBps) + "）"
    ));
    if (res.boxesBought === 0) {
      lines.push(L("Skipped every box — walked away with $500.", "一箱没买，揣着 $500 离场。"));
    } else if (res.profit <= 0) {
      var worst = boxWorstItem(ctxBox);
      if (worst) lines.push(L("All I got was a " + lowerFirst(worst.n) + " " + worst.e, "最惨只开出一个" + worst.n + " " + worst.e));
    }
    if (res.bestFind) {
      lines.push(L(
        "Best find: " + res.bestFind.e + " " + res.bestFind.n + " — " + fmtMoney(res.bestFind.p) + " (" + rarityLabel(res.bestFind.r) + ")",
        "最值钱：" + res.bestFind.e + " " + res.bestFind.n + " — " + fmtMoney(res.bestFind.p) + "（" + rarityLabel(res.bestFind.r) + "）"
      ));
    }
    var url = "https://priceguessinggame.com/?boxchallenge=" + res.capital + "&d=" + ctxBox.dayKey;
    lines.push(L("Can you beat my " + fmtMoney(res.capital) + "? " + url, "你能超过我的 " + fmtMoney(res.capital) + " 吗？ " + url));
    return lines.join("\n");
  }

  function boxShare() {
    var ctx = state.box;
    if (!ctx || !ctx.st.result) return;
    var txt = boxShareText(ctx.st.result, ctx);
    track("share", "box", "result");
    if (navigator.share && /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent)) {
      navigator.share({ title: "Price Guessing Game — Daily Containers", text: txt }).catch(function () {
        copyText(txt, el.boxShareHint, L("Copied! Paste it anywhere — no spoilers included.", "已复制，可粘贴到任何地方。"));
      });
      return;
    }
    copyText(txt, el.boxShareHint, L("Copied! Paste it anywhere — no spoilers included.", "已复制，可粘贴到任何地方。"));
  }

  function boxShareChallenge() {
    var ctx = state.box;
    if (!ctx || !ctx.st.result) return;
    var res = ctx.st.result;
    var url = "https://priceguessinggame.com/?boxchallenge=" + res.capital + "&d=" + ctx.dayKey;
    var txt = L("🎯 Beat my " + fmtMoney(res.capital) + " on the daily containers:\n" + url, "🎯 来超过我的 " + fmtMoney(res.capital) + " 每日赌石箱：\n" + url);
    copyText(txt, el.boxShareHint, L("Challenge link copied — send it to a friend.", "挑战链接已复制，发给好友吧。"));
    track("share", "box", "challenge");
  }

  function boxDownloadCard() {
    var ctx = state.box;
    if (!ctx || !el.boxShareCanvas) return;
    var c = el.boxShareCanvas;
    function save(blob) {
      var url = URL.createObjectURL(blob);
      var a = document.createElement("a");
      a.href = url;
      a.download = "price-guessing-game-boxes-" + ctx.dayKey + ".png";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
      el.boxShareHint.textContent = L("Share card saved as PNG.", "结果卡已保存为 PNG。");
    }
    if (c.toBlob) c.toBlob(function (blob) { if (blob) save(blob); }, "image/png");
    else el.boxShareHint.textContent = L("Could not generate the image in this browser.", "当前浏览器无法生成图片。");
    track("share", "box", "image");
  }

  // ---------- Mode switching ----------
  function switchTab(tab) {
    if (tab === state.tab) {
      if (tab === "quiz" && !(state.run && state.run.kind === "practice" && !state.run.done)) startDaily(state.baseDate);
      return;
    }
    maybeAbandon();
    if (tab === "boxes") startBoxes();
    else if (tab === "collection") showCollection();
    else if (tab === "quiz") startDaily(state.baseDate);
    else if (tab === "closer") startCloser(false);
  }

  // ---------- Init ----------
  function init() {
    // URL params: ?d=YYYY-MM-DD archive play, ?challenge=SCORE (legacy), ?boxchallenge=CAPITAL (v4)
    var params = new URLSearchParams(location.search);
    var today = todayDate();
    var chosen = today;
    var dParam = params.get("d");
    if (/^\d{4}-\d{2}-\d{2}$/.test(dParam || "")) {
      var dd = parseDayKey(dParam);
      if (dd && dd <= today) chosen = dd;
    }
    state.baseDate = chosen;
    var cRaw = params.get("challenge");
    if (/^\d{1,3}$/.test(cRaw || "")) {
      state.challenge = { score: Math.min(MAX_SCORE, parseInt(cRaw, 10)), dayKey: dateKey(chosen) };
    } else {
      state.challenge = null;
    }
    var bcRaw = params.get("boxchallenge");
    if (/^\d{1,6}$/.test(bcRaw || "")) {
      state.boxChallenge = { capital: parseInt(bcRaw, 10), dayKey: dateKey(chosen) };
    } else {
      state.boxChallenge = null;
    }
    try {
      var savedLang = localStorage.getItem(LANG_KEY);
      if (savedLang === "zh" || savedLang === "en") state.lang = savedLang;
    } catch (e) {}
    try {
      if (localStorage.getItem(SOUND_KEY) === "off") state.sound = false;
    } catch (e) {}

    // Legacy quiz events
    el.bidBtn.addEventListener("click", submitGuess);
    el.bidInput.addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); submitGuess(); } });
    el.nextBtn.addEventListener("click", nextStep);
    el.shareBtn.addEventListener("click", shareResult);
    el.challengeBtn.addEventListener("click", shareChallenge);
    el.downloadBtn.addEventListener("click", downloadCard);
    el.againBtn.addEventListener("click", startPractice);
    el.practiceStart.addEventListener("click", startPractice);
    el.practiceCta.addEventListener("click", function () {
      if (state.run && state.run.kind === "practice") { maybeAbandon(); showPracticeSetup(); }
      else { startPractice(); }
    });

    // v4 box events
    el.boxOpenBtn.addEventListener("click", boxOpenNext);
    el.boxCashoutBtn.addEventListener("click", function () { resolveActiveBox("cashout"); });
    el.boxContinueBtn.addEventListener("click", boxContinue);
    el.boxFinishBtn.addEventListener("click", boxFinishDay);
    el.boxBoardFinish.addEventListener("click", boxFinishDay);
    el.boxShareBtn.addEventListener("click", boxShare);
    el.boxChallengeBtn.addEventListener("click", boxShareChallenge);
    el.boxDownloadBtn.addEventListener("click", boxDownloadCard);
    el.boxCollectionCta.addEventListener("click", function () { switchTab("collection"); });
    el.boxQuizCta.addEventListener("click", function () { switchTab("quiz"); });
    el.boxNameChip.addEventListener("click", function () {
      if (auth.user) return;
      var n = prompt("Your bidder name (max 24 characters):", nameGet());
      if (n !== null) { nameSet(n); refreshNameChip(); }
    });
    if (el.langToggle) el.langToggle.addEventListener("click", toggleLang);
    if (el.soundToggle) el.soundToggle.addEventListener("click", toggleSound);

    // Tabs
    el.tabBoxes.addEventListener("click", function () { switchTab("boxes"); });
    el.tabCollection.addEventListener("click", function () { switchTab("collection"); });
    el.tabQuiz.addEventListener("click", function () { switchTab("quiz"); });
    el.tabCloser.addEventListener("click", function () { switchTab("closer"); });

    el.closerGuessBtn.addEventListener("click", closerGuess);
    el.closerInput.addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); closerGuess(); } });
    el.closerShareBtn.addEventListener("click", closerShare);
    el.closerPracticeBtn.addEventListener("click", function () { startCloser(true); });
    el.closerBackBtn.addEventListener("click", function () { switchTab("boxes"); });

    el.nameChip.addEventListener("click", function () {
      if (auth.user) return;
      var n = prompt("Your bidder name (max 24 characters):", nameGet());
      if (n !== null) { nameSet(n); refreshNameChip(); }
    });
    var logoutBtn = $("logout-btn");
    if (logoutBtn) logoutBtn.addEventListener("click", signOut);

    initPracticeControls();
    renderStats();
    refreshNameChip();
    loadLeaderboard();
    initAuth();
    applyLang();
    startBoxes();

    window.addEventListener("pagehide", maybeAbandon);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else { init(); }
})();
