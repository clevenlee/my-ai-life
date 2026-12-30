PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

-- 1. Key-value metadata
CREATE TABLE IF NOT EXISTS app_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 2. Users (register -> pending -> admin approval -> active)
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member',         -- 'admin' | 'member'
  status TEXT NOT NULL DEFAULT 'pending',      -- 'pending' | 'active' | 'disabled'
  ingest_token TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  approved_at TEXT,
  last_login_at TEXT
);

-- 2b. Multi-machine ingest credentials (per user, with hardware fingerprint binding!)
CREATE TABLE IF NOT EXISTS user_ingest_devices (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  machine_code TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  ingest_token TEXT NOT NULL UNIQUE,
  bound_fingerprint TEXT,
  bound_hostname TEXT,
  bound_platform TEXT,
  bound_os_user TEXT,
  status TEXT NOT NULL DEFAULT 'active',       -- 'active' | 'revoked'
  upload_count INTEGER NOT NULL DEFAULT 0,
  last_upload_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(user_id, machine_code),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_devices_user ON user_ingest_devices(user_id, created_at DESC);

-- 2c. Per-device sealed weeks so Machine A & Machine B never block each other's incremental uploads
CREATE TABLE IF NOT EXISTS device_sealed_weeks (
  device_id TEXT NOT NULL,
  iso_week TEXT NOT NULL,
  sealed_at TEXT NOT NULL,
  PRIMARY KEY (device_id, iso_week),
  FOREIGN KEY (device_id) REFERENCES user_ingest_devices(id) ON DELETE CASCADE
);

-- 3. Auth sessions
CREATE TABLE IF NOT EXISTS user_sessions (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  ip TEXT NOT NULL DEFAULT '',
  user_agent TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON user_sessions(user_id);

-- 4. Explicit sharing matrix (owner shares their AI records with viewer)
CREATE TABLE IF NOT EXISTS user_shares (
  owner_user_id TEXT NOT NULL,
  viewer_user_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (owner_user_id, viewer_user_id),
  FOREIGN KEY (owner_user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (viewer_user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_shares_viewer ON user_shares(viewer_user_id);

-- 5. Login audit logs
CREATE TABLE IF NOT EXISTS login_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT,
  username TEXT NOT NULL,
  success INTEGER NOT NULL DEFAULT 0,
  reason TEXT NOT NULL DEFAULT '',
  ip TEXT NOT NULL DEFAULT '',
  user_agent TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_login_logs_time ON login_logs(created_at DESC);

-- 6. Remote / local upload audit logs
CREATE TABLE IF NOT EXISTS upload_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  device_id TEXT,
  machine_code TEXT NOT NULL DEFAULT '',
  source_host TEXT NOT NULL DEFAULT '',
  mode TEXT NOT NULL DEFAULT 'incremental',
  status TEXT NOT NULL DEFAULT 'completed',
  added_turns INTEGER NOT NULL DEFAULT 0,
  updated_turns INTEGER NOT NULL DEFAULT 0,
  added_orca INTEGER NOT NULL DEFAULT 0,
  sealed_weeks_skipped INTEGER NOT NULL DEFAULT 0,
  duration_sec REAL NOT NULL DEFAULT 0,
  message TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_upload_logs_user ON upload_logs(user_id, created_at DESC);

-- 7. Usage tracking logs (API / module usage counts per user)
CREATE TABLE IF NOT EXISTS usage_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  module TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_usage_logs_user ON usage_logs(user_id, created_at DESC);

-- 8. Projects registry (per user)
CREATE TABLE IF NOT EXISTS projects (
  owner_user_id TEXT NOT NULL DEFAULT 'usr_admin',
  id TEXT NOT NULL,
  label TEXT NOT NULL,
  local_path TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 100,
  PRIMARY KEY (owner_user_id, id)
);

-- 9. Natural weeks (Monday-Sunday, per user)
CREATE TABLE IF NOT EXISTS weeks (
  owner_user_id TEXT NOT NULL DEFAULT 'usr_admin',
  iso_week TEXT NOT NULL,
  monday TEXT NOT NULL,
  sunday TEXT NOT NULL,
  sealed INTEGER NOT NULL DEFAULT 0,
  sealed_at TEXT,
  content_hash TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (owner_user_id, iso_week)
);

-- 10. Session watermarks (per user)
CREATE TABLE IF NOT EXISTS session_watermarks (
  owner_user_id TEXT NOT NULL DEFAULT 'usr_admin',
  session_id TEXT NOT NULL,
  device_id TEXT NOT NULL DEFAULT '',
  repo TEXT NOT NULL,
  agent TEXT NOT NULL,
  mode TEXT NOT NULL,
  child_count INTEGER NOT NULL DEFAULT 0,
  started_cn TEXT,
  ended_cn TEXT,
  message_count INTEGER NOT NULL DEFAULT 0,
  extracted_turns INTEGER NOT NULL DEFAULT 0,
  native_mtime INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (owner_user_id, session_id)
);

-- 11. Human-AI conversation turns (per user)
CREATE TABLE IF NOT EXISTS timeline_turns (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL DEFAULT 'usr_admin',
  upload_log_id INTEGER,
  session_id TEXT NOT NULL,
  repo TEXT NOT NULL,
  agent TEXT NOT NULL,
  mode TEXT NOT NULL,
  iso_week TEXT NOT NULL,
  time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  duration TEXT NOT NULL DEFAULT '',
  duration_sec INTEGER NOT NULL DEFAULT 0,
  importance TEXT NOT NULL DEFAULT 'minor',
  is_raw_prompt_nav INTEGER NOT NULL DEFAULT 0,
  outline_text TEXT NOT NULL,
  title TEXT NOT NULL,
  prompt TEXT NOT NULL,
  output TEXT NOT NULL DEFAULT '',
  prompt_chars INTEGER NOT NULL DEFAULT 0,
  output_chars INTEGER NOT NULL DEFAULT 0,
  tool_calls INTEGER NOT NULL DEFAULT 0,
  work_type TEXT NOT NULL DEFAULT '功能实现',
  turn_index INTEGER NOT NULL DEFAULT 0,
  is_correction INTEGER NOT NULL DEFAULT 0,
  redacted_count INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_turns_owner_week_time ON timeline_turns(owner_user_id, iso_week, time);
CREATE INDEX IF NOT EXISTS idx_turns_owner_repo_time ON timeline_turns(owner_user_id, repo, time);

-- 12. Orca cross-harness dispatches (per user)
CREATE TABLE IF NOT EXISTS orca_dispatches (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL DEFAULT 'usr_admin',
  upload_log_id INTEGER,
  parent_turn_id TEXT,
  repo TEXT NOT NULL,
  run_id TEXT NOT NULL,
  iso_week TEXT NOT NULL,
  time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  duration TEXT NOT NULL DEFAULT '',
  duration_min REAL NOT NULL DEFAULT 0,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'completed',
  assignee_handle TEXT NOT NULL DEFAULT 'antigravity',
  prompt TEXT NOT NULL DEFAULT '',
  output TEXT NOT NULL DEFAULT '',
  prompt_chars INTEGER NOT NULL DEFAULT 0,
  output_chars INTEGER NOT NULL DEFAULT 0,
  verdict TEXT NOT NULL DEFAULT 'agy_fit',
  verdict_label TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_orca_owner_parent ON orca_dispatches(owner_user_id, parent_turn_id);

-- 13. WeChat / manual major milestones (per user)
CREATE TABLE IF NOT EXISTS wechat_milestones (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL DEFAULT 'usr_admin',
  iso_week TEXT NOT NULL,
  repo TEXT NOT NULL,
  time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  nav_summary TEXT NOT NULL,
  title TEXT NOT NULL,
  prompt TEXT NOT NULL,
  output TEXT NOT NULL DEFAULT '',
  attachments_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wechat_owner_week ON wechat_milestones(owner_user_id, iso_week, time);

-- 14. Curated Prompt Clinic cases (per user + Team Hall of Fame)
CREATE TABLE IF NOT EXISTS prompt_cases (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL DEFAULT 'usr_admin',
  curated_batch TEXT NOT NULL,
  locked INTEGER NOT NULL DEFAULT 1,
  tag TEXT NOT NULL,
  tags_json TEXT NOT NULL DEFAULT '[]',
  repo TEXT NOT NULL,
  iso_week TEXT NOT NULL,
  anchor_id TEXT NOT NULL DEFAULT '',
  time TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  highlights_json TEXT NOT NULL DEFAULT '[]',
  original_prompt TEXT NOT NULL,
  corrections_json TEXT NOT NULL DEFAULT '[]',
  outcome TEXT NOT NULL DEFAULT '',
  improved_prompt TEXT NOT NULL DEFAULT '',
  attachments_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'active',
  canceled_at TEXT,
  hall_status TEXT NOT NULL DEFAULT 'none',
  hall_stars INTEGER NOT NULL DEFAULT 0,
  hall_review_note TEXT NOT NULL DEFAULT '',
  hall_submitted_at TEXT,
  hall_reviewed_at TEXT,
  hall_reviewed_by TEXT,
  sort_order INTEGER NOT NULL DEFAULT 100
);
CREATE INDEX IF NOT EXISTS idx_prompts_owner ON prompt_cases(owner_user_id, status, sort_order);
CREATE INDEX IF NOT EXISTS idx_prompts_hall ON prompt_cases(hall_status, hall_stars DESC);

-- 14b. Uploaded attachments & images for prompt cases
CREATE TABLE IF NOT EXISTS prompt_attachments (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  is_image INTEGER NOT NULL DEFAULT 0,
  storage_name TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_prompt_att_owner ON prompt_attachments(owner_user_id, created_at DESC);

-- 14c. Managed Prompt Tags (editable & disable-able, NEVER deletable)
CREATE TABLE IF NOT EXISTS prompt_tags (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  group_type TEXT NOT NULL DEFAULT 'scenario',  -- 'scenario' | 'harness'
  enabled INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 100,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_prompt_tags_group ON prompt_tags(group_type, sort_order);

-- 15. Personal-level Prompt Favorites (strictly private per user_id!)
CREATE TABLE IF NOT EXISTS prompt_favorites (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'usr_admin',
  source_owner_id TEXT,
  source_type TEXT NOT NULL,          -- 'timeline' | 'prompt_case' | 'custom'
  source_id TEXT,
  repo TEXT NOT NULL DEFAULT 'general',
  iso_week TEXT,
  category TEXT NOT NULL DEFAULT '常用模板',
  tags_json TEXT NOT NULL DEFAULT '[]',
  title TEXT NOT NULL,
  prompt_text TEXT NOT NULL,
  improved_text TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_fav_user_source_unique
  ON prompt_favorites(user_id, source_type, source_id)
  WHERE source_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_fav_user ON prompt_favorites(user_id, updated_at DESC);

-- 16. Efficiency snapshots (merged per user across all devices)
CREATE TABLE IF NOT EXISTS efficiency_snapshots (
  owner_user_id TEXT NOT NULL DEFAULT 'usr_admin',
  section_key TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (owner_user_id, section_key)
);

-- 16b. Per-device efficiency snapshots so multi-machine uploads merge cleanly without overwriting
CREATE TABLE IF NOT EXISTS device_efficiency_snapshots (
  owner_user_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  section_key TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (owner_user_id, device_id, section_key)
);

-- 17. Admin local sync audit history
CREATE TABLE IF NOT EXISTS sync_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_user_id TEXT NOT NULL DEFAULT 'usr_admin',
  mode TEXT NOT NULL,
  status TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  duration_sec REAL,
  added_turns INTEGER NOT NULL DEFAULT 0,
  updated_turns INTEGER NOT NULL DEFAULT 0,
  added_orca INTEGER NOT NULL DEFAULT 0,
  sealed_weeks_skipped INTEGER NOT NULL DEFAULT 0,
  message TEXT NOT NULL DEFAULT ''
);

-- 18. AI Native Arena per-user evaluation reports (dynamic dimensions, private coaching isolated)
CREATE TABLE IF NOT EXISTS ai_arena_reports (
  id TEXT PRIMARY KEY,
  period_type TEXT NOT NULL,
  period_key TEXT NOT NULL,
  user_id TEXT NOT NULL,
  rule_version TEXT NOT NULL,
  source_hash TEXT NOT NULL,
  dimensions_json TEXT NOT NULL,
  bonus_score REAL NOT NULL DEFAULT 0,
  total_score REAL NOT NULL,
  tier TEXT NOT NULL,
  is_star_of_month INTEGER NOT NULL DEFAULT 0,
  public_highlight TEXT NOT NULL DEFAULT '',
  private_coaching TEXT NOT NULL DEFAULT '',
  analyzed_at TEXT NOT NULL,
  UNIQUE(period_type, period_key, user_id)
);
CREATE INDEX IF NOT EXISTS idx_arena_reports_period
  ON ai_arena_reports(period_type, period_key, total_score DESC);
CREATE INDEX IF NOT EXISTS idx_arena_reports_user
  ON ai_arena_reports(user_id, period_type, period_key DESC);

-- 19. AI Native Arena period-level markdown summary
CREATE TABLE IF NOT EXISTS ai_arena_period_summaries (
  period_type TEXT NOT NULL,
  period_key TEXT NOT NULL,
  rule_version TEXT NOT NULL,
  summary_markdown TEXT NOT NULL,
  analyzed_at TEXT NOT NULL,
  PRIMARY KEY (period_type, period_key)
);

-- 20. Pluggable External-Agent Structured Insight & Prompt Rewrite Cards
CREATE TABLE IF NOT EXISTS ai_insight_cards (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  period_type TEXT NOT NULL,
  period_key TEXT NOT NULL,
  rule_version TEXT NOT NULL DEFAULT 'v1.0',
  source_hash TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'prompt_rewrite',   -- 'prompt_rewrite' | 'workflow' | 'skill_rule' | 'security'
  severity TEXT NOT NULL DEFAULT 'medium',           -- 'high' | 'medium' | 'praise'
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  repo TEXT NOT NULL DEFAULT 'general',
  anchor_turn_id TEXT NOT NULL DEFAULT '',
  original_prompt TEXT NOT NULL DEFAULT '',
  suggested_prompt TEXT NOT NULL DEFAULT '',
  rule_snippet TEXT NOT NULL DEFAULT '',
  actions_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'open',               -- 'open' | 'adopted' | 'dismissed'
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_insight_cards_owner_period
  ON ai_insight_cards(owner_user_id, period_type, period_key, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_insight_cards_anchor
  ON ai_insight_cards(owner_user_id, anchor_turn_id);
