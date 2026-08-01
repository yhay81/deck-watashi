PRAGMA foreign_keys = ON;

CREATE TABLE decks (
  id TEXT PRIMARY KEY CHECK(length(id) = 32),
  edit_token_hash TEXT NOT NULL CHECK(length(edit_token_hash) = 64),
  creator_session_hash TEXT NOT NULL CHECK(length(creator_session_hash) = 64),
  title TEXT NOT NULL CHECK(length(title) BETWEEN 3 AND 60),
  author_alias TEXT NOT NULL CHECK(length(author_alias) BETWEEN 1 AND 24),
  format TEXT NOT NULL CHECK(format IN ('master-duel', 'ocg')),
  style TEXT NOT NULL CHECK(style IN ('competitive', 'control', 'fan', 'one-turn', 'theme')),
  category TEXT NOT NULL CHECK(length(category) BETWEEN 1 AND 30),
  main_deck TEXT NOT NULL,
  extra_deck TEXT NOT NULL,
  side_deck TEXT NOT NULL,
  main_count INTEGER NOT NULL CHECK(main_count BETWEEN 40 AND 60),
  extra_count INTEGER NOT NULL CHECK(extra_count BETWEEN 0 AND 15),
  side_count INTEGER NOT NULL CHECK(side_count BETWEEN 0 AND 15),
  explanation TEXT NOT NULL CHECK(length(explanation) BETWEEN 20 AND 1600),
  source_url TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'hidden')),
  is_qa INTEGER NOT NULL DEFAULT 0 CHECK(is_qa IN (0, 1)),
  created_at INTEGER NOT NULL DEFAULT(unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT(unixepoch())
);

CREATE INDEX decks_public_idx ON decks(is_qa, status, created_at DESC);
CREATE INDEX decks_format_idx ON decks(is_qa, status, format, style, created_at DESC);

CREATE TABLE reactions (
  deck_id TEXT NOT NULL REFERENCES decks(id) ON DELETE CASCADE,
  session_hash TEXT NOT NULL CHECK(length(session_hash) = 64),
  kind TEXT NOT NULL CHECK(kind IN ('reference', 'try', 'like')),
  is_qa INTEGER NOT NULL DEFAULT 0 CHECK(is_qa IN (0, 1)),
  created_at INTEGER NOT NULL DEFAULT(unixepoch()),
  PRIMARY KEY(deck_id, session_hash, kind)
);

CREATE TABLE reports (
  deck_id TEXT NOT NULL REFERENCES decks(id) ON DELETE CASCADE,
  reporter_hash TEXT NOT NULL CHECK(length(reporter_hash) = 64),
  reason TEXT NOT NULL CHECK(reason IN ('copied', 'personal', 'spam', 'unsafe')),
  is_qa INTEGER NOT NULL DEFAULT 0 CHECK(is_qa IN (0, 1)),
  created_at INTEGER NOT NULL DEFAULT(unixepoch()),
  PRIMARY KEY(deck_id, reporter_hash)
);

CREATE TABLE product_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL CHECK(name IN ('visited', 'searched', 'deck_created', 'deck_opened', 'list_copied', 'reacted', 'source_opened', 'returned')),
  session_hash TEXT NOT NULL CHECK(length(session_hash) = 64),
  deck_id TEXT,
  day TEXT NOT NULL CHECK(length(day) = 10),
  is_qa INTEGER NOT NULL DEFAULT 0 CHECK(is_qa IN (0, 1)),
  created_at INTEGER NOT NULL DEFAULT(unixepoch())
);

CREATE INDEX product_events_metric_idx ON product_events(is_qa, name, day, session_hash);

