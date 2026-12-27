CREATE TABLE IF NOT EXISTS scores (
  day TEXT NOT NULL,
  player_id TEXT NOT NULL,
  name TEXT NOT NULL,
  total INTEGER NOT NULL,
  greens INTEGER NOT NULL,
  guesses TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (day, player_id)
);
CREATE INDEX IF NOT EXISTS idx_scores_day_total ON scores(day, total DESC);
CREATE INDEX IF NOT EXISTS idx_scores_player ON scores(player_id);
CREATE TABLE IF NOT EXISTS users (
  sub TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT,
  picture TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_login TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sessions (
  sid TEXT PRIMARY KEY,
  sub TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_sub ON sessions(sub);

-- Battle Royale rounds (10-minute rounds, everyone same unit)
CREATE TABLE IF NOT EXISTS br_scores (
  round INTEGER NOT NULL,
  player_id TEXT NOT NULL,
  name TEXT NOT NULL,
  idx INTEGER NOT NULL DEFAULT 0,        -- items completed (0..5)
  total INTEGER NOT NULL DEFAULT 0,
  greens INTEGER NOT NULL DEFAULT 0,
  guesses TEXT NOT NULL DEFAULT '[]',    -- JSON array of guesses so far
  updated_at INTEGER NOT NULL,           -- epoch ms, freshness signal
  PRIMARY KEY (round, player_id)
);
CREATE INDEX IF NOT EXISTS idx_br_round_total ON br_scores(round, total DESC);

-- Cookieless product analytics (no pid/sub/email/IP/bids/file contents)
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL DEFAULT (datetime('now')),
  name TEXT NOT NULL,
  page TEXT, x1 TEXT, x2 TEXT,
  country TEXT, device TEXT, referrer TEXT
);
CREATE INDEX IF NOT EXISTS idx_events_ts ON events(ts);
CREATE INDEX IF NOT EXISTS idx_events_name ON events(name);

CREATE TABLE IF NOT EXISTS events_rejected (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL DEFAULT (datetime('now')),
  name TEXT NOT NULL,
  page TEXT,
  reason TEXT NOT NULL
);

-- One-time OAuth state; nonce is bound to an HttpOnly browser cookie.
CREATE TABLE IF NOT EXISTS oauth_states (
  state TEXT PRIMARY KEY,
  nonce TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('google', 'github', 'x')),
  verifier TEXT,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_oauth_states_expires ON oauth_states(expires_at);

-- v4 Container Gamble: daily ROI runs (server-settled from the action transcript)
CREATE TABLE IF NOT EXISTS box_scores (
  day TEXT NOT NULL,
  player_id TEXT NOT NULL,
  name TEXT NOT NULL,
  capital INTEGER NOT NULL,
  roi_bps INTEGER NOT NULL,
  boxes_bought INTEGER NOT NULL,
  items_opened INTEGER NOT NULL,
  best_item TEXT,
  actions TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (day, player_id)
);
CREATE INDEX IF NOT EXISTS idx_box_scores_day_capital ON box_scores(day, capital DESC);
CREATE INDEX IF NOT EXISTS idx_box_scores_player ON box_scores(player_id);
