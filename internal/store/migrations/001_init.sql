-- 001_init.sql  DocGraph V1.1 初始结构
-- PRAGMA 在 store.Open 中设置，不放在迁移里（journal_mode 不能在事务内切换）

CREATE TABLE documents (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  file_name     TEXT    NOT NULL,
  stored_path   TEXT    NOT NULL,
  ext           TEXT    NOT NULL,
  size_bytes    INTEGER NOT NULL,
  sha256        TEXT    NOT NULL,
  page_count    INTEGER,
  char_count    INTEGER,
  status        TEXT    NOT NULL DEFAULT 'uploaded',
  last_error    TEXT,
  created_at    TEXT    NOT NULL,
  updated_at    TEXT    NOT NULL
);
CREATE UNIQUE INDEX uq_documents_sha256 ON documents(sha256);
CREATE INDEX idx_documents_created ON documents(created_at DESC);

CREATE TABLE document_chunks (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  chunk_id      TEXT    NOT NULL UNIQUE,
  document_id   INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  order_index   INTEGER NOT NULL,
  section_title TEXT,
  section_path  TEXT,
  level         INTEGER NOT NULL DEFAULT 0,
  page_no       INTEGER,
  char_start    INTEGER NOT NULL,
  char_end      INTEGER NOT NULL,
  content       TEXT    NOT NULL,
  created_at    TEXT    NOT NULL
);
CREATE INDEX idx_chunks_doc_order ON document_chunks(document_id, order_index);

CREATE TABLE analysis_versions (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id       INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  version_no        INTEGER NOT NULL,
  parent_version_id INTEGER REFERENCES analysis_versions(id) ON DELETE SET NULL,
  source            TEXT    NOT NULL,
  note              TEXT,
  provider          TEXT,
  model_name        TEXT,
  prompt_version    TEXT,
  input_chars       INTEGER,
  prompt_tokens     INTEGER,
  completion_tokens INTEGER,
  elapsed_ms        INTEGER,
  extraction_json   TEXT    NOT NULL,
  is_current        INTEGER NOT NULL DEFAULT 0,
  created_at        TEXT    NOT NULL
);
CREATE UNIQUE INDEX uq_version_no ON analysis_versions(document_id, version_no);
CREATE UNIQUE INDEX uq_version_current ON analysis_versions(document_id) WHERE is_current = 1;

CREATE TABLE diagrams (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  version_id     INTEGER NOT NULL REFERENCES analysis_versions(id) ON DELETE CASCADE,
  diagram_type   TEXT    NOT NULL,
  diagram_key    TEXT    NOT NULL,
  title          TEXT    NOT NULL,
  mermaid_source TEXT    NOT NULL,
  node_map_json  TEXT    NOT NULL,
  order_index    INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX uq_diagram_key ON diagrams(version_id, diagram_type, diagram_key);

CREATE TABLE analysis_jobs (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id   INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  job_type      TEXT    NOT NULL,
  status        TEXT    NOT NULL,
  attempt       INTEGER NOT NULL DEFAULT 1,
  progress      INTEGER NOT NULL DEFAULT 0,
  stage         TEXT,
  error_code    TEXT,
  error_message TEXT,
  started_at    TEXT,
  finished_at   TEXT,
  created_at    TEXT    NOT NULL
);
CREATE UNIQUE INDEX uq_job_active ON analysis_jobs(document_id, job_type)
  WHERE status IN ('queued','running');

CREATE TABLE app_settings (
  key         TEXT PRIMARY KEY,
  value       TEXT,
  is_secret   INTEGER NOT NULL DEFAULT 0,
  updated_at  TEXT NOT NULL
);