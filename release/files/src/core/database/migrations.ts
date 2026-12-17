// Ordered, append-only migrations. Never edit a shipped migration; add a new one.

export interface Migration { version: number; name: string; sql: string }

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'initial_schema',
    sql: `
CREATE TABLE games (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL CHECK (length(trim(title)) > 0),
  normalized_title TEXT NOT NULL,
  developer TEXT,
  publisher TEXT,
  release_date TEXT,
  genres TEXT NOT NULL DEFAULT '[]',
  description TEXT,
  cover_url TEXT,
  background_url TEXT,
  official_url TEXT,
  favorite INTEGER NOT NULL DEFAULT 0 CHECK (favorite IN (0,1)),
  user_rating REAL CHECK (user_rating IS NULL OR (user_rating >= 0 AND user_rating <= 10)),
  notes TEXT,
  completion TEXT CHECK (completion IS NULL OR completion IN ('not-started','playing','completed','dropped')),
  added_at TEXT NOT NULL,
  origin TEXT NOT NULL CHECK (origin IN ('user','detected','platform','demo'))
);
CREATE UNIQUE INDEX idx_games_norm_title ON games(normalized_title);

CREATE TABLE game_editions (
  id INTEGER PRIMARY KEY,
  game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'edition' CHECK (kind IN ('edition','dlc')),
  UNIQUE (game_id, name)
);

CREATE TABLE platforms (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL
);

CREATE TABLE accounts (
  id INTEGER PRIMARY KEY,
  platform TEXT NOT NULL REFERENCES platforms(id) ON DELETE CASCADE,
  label TEXT NOT NULL,                 -- display name / account id only. NEVER a password.
  credential_ref TEXT,                 -- key into OS credential store; no secret stored here
  connected_at TEXT NOT NULL,
  UNIQUE (platform)
);

CREATE TABLE ownerships (
  id INTEGER PRIMARY KEY,
  game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  platform TEXT NOT NULL REFERENCES platforms(id),
  external_id TEXT,
  store_url TEXT,
  installed INTEGER NOT NULL DEFAULT 0 CHECK (installed IN (0,1)),
  install_path TEXT,
  install_size_bytes INTEGER CHECK (install_size_bytes IS NULL OR install_size_bytes >= 0),
  path_status TEXT NOT NULL DEFAULT 'unknown' CHECK (path_status IN ('ok','missing','unknown')),
  executable TEXT,
  update_status TEXT NOT NULL DEFAULT 'unknown' CHECK (update_status IN ('up-to-date','update-available','unknown')),
  update_checked_at TEXT,
  origin TEXT NOT NULL CHECK (origin IN ('user','detected','platform','demo')),
  UNIQUE (game_id, platform)
);
CREATE UNIQUE INDEX idx_own_external ON ownerships(platform, external_id) WHERE external_id IS NOT NULL;

CREATE TABLE playtime_records (
  id INTEGER PRIMARY KEY,
  game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  platform TEXT,
  started_at TEXT NOT NULL,
  seconds INTEGER NOT NULL CHECK (seconds >= 0),
  source TEXT NOT NULL CHECK (source IN ('local-tracked','imported'))
);

CREATE TABLE collections (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE CHECK (length(trim(name)) > 0)
);
CREATE TABLE collection_games (
  collection_id INTEGER NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
  game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  PRIMARY KEY (collection_id, game_id)
);

CREATE TABLE review_scores (
  id INTEGER PRIMARY KEY,
  game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  source_name TEXT NOT NULL,
  score REAL NOT NULL,
  scale_min REAL NOT NULL,
  scale_max REAL NOT NULL,
  scale_label TEXT NOT NULL,
  review_count INTEGER,
  url TEXT,
  fetched_at TEXT NOT NULL,
  origin TEXT NOT NULL CHECK (origin IN ('platform','demo','user')),
  CHECK (scale_max > scale_min),
  CHECK (score >= scale_min AND score <= scale_max),
  UNIQUE (game_id, source)
);

CREATE TABLE jobs (
  id INTEGER PRIMARY KEY,
  game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  platform TEXT NOT NULL REFERENCES platforms(id),
  kind TEXT NOT NULL CHECK (kind IN ('install','update')),
  status TEXT NOT NULL CHECK (status IN ('queued','requested','in-progress','completed','failed','cancelled')),
  progress REAL CHECK (progress IS NULL OR (progress >= 0 AND progress <= 1)),
  message TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
-- Prevent duplicate/conflicting active operations for the same game+platform.
CREATE UNIQUE INDEX idx_jobs_active ON jobs(game_id, platform)
  WHERE status IN ('queued','requested','in-progress');

CREATE TABLE sync_history (
  id INTEGER PRIMARY KEY,
  platform TEXT NOT NULL REFERENCES platforms(id),
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL CHECK (status IN ('ok','error','partial')),
  games_found INTEGER NOT NULL DEFAULT 0,
  message TEXT
);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`,
  },
  {
    // Streamers were added and then removed again; this clears the table on databases that already created it.
    version: 2,
    name: 'remove-streamers',
    sql: `DROP TABLE IF EXISTS streamers;`,
  },
  {
    version: 3,
    name: 'accounts-hidden-streams-downloads',
    sql: `
ALTER TABLE ownerships ADD COLUMN owner_account TEXT;
ALTER TABLE games ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0,1));
CREATE TABLE stream_favorites (
  id INTEGER PRIMARY KEY,
  platform TEXT NOT NULL CHECK (platform IN ('twitch')),
  channel_id TEXT NOT NULL,
  login TEXT NOT NULL,
  display_name TEXT NOT NULL,
  added_at TEXT NOT NULL,
  UNIQUE (platform, channel_id)
);
CREATE TABLE stream_watch (
  id INTEGER PRIMARY KEY,
  platform TEXT NOT NULL,
  channel TEXT NOT NULL,
  started_at TEXT NOT NULL,
  seconds INTEGER NOT NULL CHECK (seconds >= 0)
);
CREATE TABLE downloads (
  id INTEGER PRIMARY KEY,
  url TEXT NOT NULL,
  file_name TEXT NOT NULL,
  dir TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued','downloading','paused','completed','failed','canceled')),
  total_bytes INTEGER,
  received_bytes INTEGER NOT NULL DEFAULT 0,
  resumable INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at TEXT NOT NULL,
  finished_at TEXT
);
`,
  },
  {
    version: 4,
    name: 'store-accounts-install-templates',
    sql: `
CREATE TABLE store_accounts (
  id INTEGER PRIMARY KEY,
  platform TEXT NOT NULL,
  account_id TEXT NOT NULL,
  name TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('detected','user')),
  added_at TEXT NOT NULL,
  UNIQUE (platform, account_id)
);
CREATE TABLE install_templates (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  platform TEXT NOT NULL,
  account_id INTEGER REFERENCES store_accounts(id) ON DELETE SET NULL,
  drive TEXT,
  game_ids TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`,
  },
];
