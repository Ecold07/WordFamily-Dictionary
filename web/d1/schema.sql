CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS entries_doc (
  w_lower TEXT PRIMARY KEY,
  headword TEXT NOT NULL,
  zh_brief TEXT NOT NULL DEFAULT '',
  pos_brief TEXT NOT NULL DEFAULT '',
  has_family INTEGER NOT NULL DEFAULT 0,
  has_seg INTEGER NOT NULL DEFAULT 0,
  freq_rank INTEGER NOT NULL DEFAULT 999999,
  payload_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS suggest_idx (
  w_lower TEXT PRIMARY KEY,
  headword TEXT NOT NULL,
  zh_brief TEXT NOT NULL DEFAULT '',
  pos_brief TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'word',
  has_family INTEGER NOT NULL DEFAULT 0,
  has_seg INTEGER NOT NULL DEFAULT 0,
  score INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_suggest_prefix ON suggest_idx(w_lower, score DESC);

CREATE TABLE IF NOT EXISTS aliases_idx (
  form_lower TEXT NOT NULL,
  lemma_lower TEXT NOT NULL,
  headword TEXT NOT NULL,
  kind TEXT NOT NULL,
  PRIMARY KEY (form_lower, lemma_lower)
);

CREATE TABLE IF NOT EXISTS morpheme_list (
  part TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  category TEXT NOT NULL,
  gloss TEXT NOT NULL,
  member_count INTEGER NOT NULL DEFAULT 0,
  examples_json TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE IF NOT EXISTS morpheme_members (
  part TEXT NOT NULL,
  w_lower TEXT NOT NULL,
  headword TEXT NOT NULL,
  zh_brief TEXT NOT NULL DEFAULT '',
  has_family INTEGER NOT NULL DEFAULT 0,
  score INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (part, w_lower)
);
CREATE INDEX IF NOT EXISTS idx_mm_part_score ON morpheme_members(part, score DESC);
