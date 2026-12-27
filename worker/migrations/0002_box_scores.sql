-- v4 Container Gamble: daily ROI runs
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
