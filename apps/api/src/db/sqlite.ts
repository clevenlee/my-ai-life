import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { PROMPT_HARNESS_TAGS, PROMPT_SCENARIO_TAGS } from '@my-ai-life/shared';
import { getAppConfig, ROOT_DIR } from '../config/env.ts';
import { generateReadablePassword, generateToken, hashPassword } from '../utils/crypto.ts';
import { DB_SANITIZE_SCHEMA_VERSION, sanitizeDatabaseSecrets } from '../utils/privacy.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export { ROOT_DIR };
export const DB_PATH = getAppConfig().dbPath;
export const DEFAULT_ADMIN_ID = getAppConfig().defaultAdminId;
const SCHEMA_PATH = path.join(__dirname, 'schema.sql');
const VALID_ADMIN_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;

export class HttpError extends Error {
  public readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.name = 'HttpError';
    this.statusCode = statusCode;
  }
}

export function getValidatedDefaultAdminId(): string {
  const adminId = String(getAppConfig().defaultAdminId || '').trim();
  if (!VALID_ADMIN_ID_RE.test(adminId)) {
    throw new Error(`DEFAULT_ADMIN_ID 格式非法（仅允许 1-64 位字母、数字、下划线或短横线）: ${adminId}`);
  }
  return adminId;
}

export function getAdminCredFilePath(dbPath: string): string {
  const envCred = (process.env.MY_AI_LIFE_CRED_FILE || '').trim();
  if (envCred) {
    return path.isAbsolute(envCred) ? envCred : path.resolve(ROOT_DIR, envCred);
  }
  const dbDir = path.resolve(path.dirname(dbPath));
  const defaultDataDir = path.resolve(ROOT_DIR, 'data');
  if (dbDir !== defaultDataDir) {
    return path.join(dbDir, '.admin-initial-password.txt');
  }
  return path.join(defaultDataDir, '.admin-initial-password.txt');
}

let savepointSeq = 0;

/**
 * Execute `fn` inside a SQLite SAVEPOINT, safely supporting both standalone and nested transactions.
 */
export function runInSavepoint<T>(db: DatabaseSync, label: string, fn: () => T): T {
  savepointSeq += 1;
  const safeLabel = label.replace(/[^a-zA-Z0-9_]/g, '_').slice(0, 32) || 'sp';
  const spName = `sp_${safeLabel}_${savepointSeq}`;
  db.exec(`SAVEPOINT ${spName};`);
  try {
    const res = fn();
    db.exec(`RELEASE SAVEPOINT ${spName};`);
    return res;
  } catch (err) {
    try {
      db.exec(`ROLLBACK TO SAVEPOINT ${spName}; RELEASE SAVEPOINT ${spName};`);
    } catch (rbErr) {
      console.warn(`[sqlite] savepoint rollback failed (${spName}):`, rbErr);
    }
    throw err;
  }
}

let dbInstance: DatabaseSync | null = null;

function tableColumns(db: DatabaseSync, table: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  return new Set(rows.map((r) => r.name));
}

function tableExists(db: DatabaseSync, table: string): boolean {
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(table) as { name?: string } | undefined;
  return Boolean(row?.name);
}

/**
 * Lossless idempotent migration from single-user v1 schema to multi-user v2 + multi-device v3 schema.
 * All pre-existing data is assigned to the configured default admin user.
 */
function migrateSchema(db: DatabaseSync): void {
  const adminId = getValidatedDefaultAdminId();
  const addOwnerTables = [
    'timeline_turns',
    'orca_dispatches',
    'wechat_milestones',
    'prompt_cases',
    'sync_runs',
  ];
  for (const tbl of addOwnerTables) {
    if (tableExists(db, tbl) && !tableColumns(db, tbl).has('owner_user_id')) {
      db.exec(`ALTER TABLE ${tbl} ADD COLUMN owner_user_id TEXT NOT NULL DEFAULT '${adminId}';`);
    }
  }

  if (tableExists(db, 'projects') && !tableColumns(db, 'projects').has('owner_user_id')) {
    db.exec(`
      BEGIN TRANSACTION;
      ALTER TABLE projects RENAME TO _projects_v1;
      CREATE TABLE projects (
        owner_user_id TEXT NOT NULL DEFAULT '${adminId}',
        id TEXT NOT NULL,
        label TEXT NOT NULL,
        local_path TEXT NOT NULL DEFAULT '',
        sort_order INTEGER NOT NULL DEFAULT 100,
        PRIMARY KEY (owner_user_id, id)
      );
      INSERT INTO projects(owner_user_id, id, label, local_path, sort_order)
      SELECT '${adminId}', id, label, local_path, sort_order FROM _projects_v1;
      DROP TABLE _projects_v1;
      COMMIT;
    `);
  }

  if (tableExists(db, 'weeks') && !tableColumns(db, 'weeks').has('owner_user_id')) {
    db.exec(`
      BEGIN TRANSACTION;
      ALTER TABLE weeks RENAME TO _weeks_v1;
      CREATE TABLE weeks (
        owner_user_id TEXT NOT NULL DEFAULT '${adminId}',
        iso_week TEXT NOT NULL,
        monday TEXT NOT NULL,
        sunday TEXT NOT NULL,
        sealed INTEGER NOT NULL DEFAULT 0,
        sealed_at TEXT,
        content_hash TEXT NOT NULL DEFAULT '',
        PRIMARY KEY (owner_user_id, iso_week)
      );
      INSERT INTO weeks(owner_user_id, iso_week, monday, sunday, sealed, sealed_at, content_hash)
      SELECT '${adminId}', iso_week, monday, sunday, sealed, sealed_at, content_hash FROM _weeks_v1;
      DROP TABLE _weeks_v1;
      COMMIT;
    `);
  }

  if (tableExists(db, 'session_watermarks') && !tableColumns(db, 'session_watermarks').has('owner_user_id')) {
    db.exec(`
      BEGIN TRANSACTION;
      ALTER TABLE session_watermarks RENAME TO _sw_v1;
      CREATE TABLE session_watermarks (
        owner_user_id TEXT NOT NULL DEFAULT '${adminId}',
        session_id TEXT NOT NULL,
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
      INSERT INTO session_watermarks(
        owner_user_id, session_id, repo, agent, mode, child_count,
        started_cn, ended_cn, message_count, extracted_turns, native_mtime, updated_at
      )
      SELECT '${adminId}', session_id, repo, agent, mode, child_count,
             started_cn, ended_cn, message_count, extracted_turns, native_mtime, updated_at
      FROM _sw_v1;
      DROP TABLE _sw_v1;
      COMMIT;
    `);
  }

  if (tableExists(db, 'efficiency_snapshots') && !tableColumns(db, 'efficiency_snapshots').has('owner_user_id')) {
    db.exec(`
      BEGIN TRANSACTION;
      ALTER TABLE efficiency_snapshots RENAME TO _eff_v1;
      CREATE TABLE efficiency_snapshots (
        owner_user_id TEXT NOT NULL DEFAULT '${adminId}',
        section_key TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (owner_user_id, section_key)
      );
      INSERT INTO efficiency_snapshots(owner_user_id, section_key, payload_json, updated_at)
      SELECT '${adminId}', section_key, payload_json, updated_at FROM _eff_v1;
      DROP TABLE _eff_v1;
      COMMIT;
    `);
  }

  if (tableExists(db, 'prompt_favorites') && !tableColumns(db, 'prompt_favorites').has('user_id')) {
    db.exec(`
      BEGIN TRANSACTION;
      DROP INDEX IF EXISTS idx_fav_source_unique;
      ALTER TABLE prompt_favorites ADD COLUMN user_id TEXT NOT NULL DEFAULT '${adminId}';
      ALTER TABLE prompt_favorites ADD COLUMN source_owner_id TEXT;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_fav_user_source_unique
        ON prompt_favorites(user_id, source_type, source_id)
        WHERE source_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_fav_user ON prompt_favorites(user_id, updated_at DESC);
      COMMIT;
    `);
  }

  // v3 multi-machine columns on upload_logs & session_watermarks
  if (tableExists(db, 'upload_logs') && !tableColumns(db, 'upload_logs').has('device_id')) {
    db.exec('ALTER TABLE upload_logs ADD COLUMN device_id TEXT;');
    db.exec("ALTER TABLE upload_logs ADD COLUMN machine_code TEXT NOT NULL DEFAULT '';");
  }
  if (tableExists(db, 'session_watermarks') && !tableColumns(db, 'session_watermarks').has('device_id')) {
    db.exec("ALTER TABLE session_watermarks ADD COLUMN device_id TEXT NOT NULL DEFAULT '';");
  }

  // v4 prompt_cases enhancements: multi-select tags, attachments, soft-cancel trash, team hall of fame
  if (tableExists(db, 'prompt_cases')) {
    const cols = tableColumns(db, 'prompt_cases');
    if (!cols.has('tags_json')) db.exec("ALTER TABLE prompt_cases ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]';");
    if (!cols.has('attachments_json')) db.exec("ALTER TABLE prompt_cases ADD COLUMN attachments_json TEXT NOT NULL DEFAULT '[]';");
    if (!cols.has('status')) db.exec("ALTER TABLE prompt_cases ADD COLUMN status TEXT NOT NULL DEFAULT 'active';");
    if (!cols.has('canceled_at')) db.exec('ALTER TABLE prompt_cases ADD COLUMN canceled_at TEXT;');
    if (!cols.has('hall_status')) db.exec("ALTER TABLE prompt_cases ADD COLUMN hall_status TEXT NOT NULL DEFAULT 'none';");
    if (!cols.has('hall_stars')) db.exec('ALTER TABLE prompt_cases ADD COLUMN hall_stars INTEGER NOT NULL DEFAULT 0;');
    if (!cols.has('hall_review_note')) db.exec("ALTER TABLE prompt_cases ADD COLUMN hall_review_note TEXT NOT NULL DEFAULT '';");
    if (!cols.has('hall_submitted_at')) db.exec('ALTER TABLE prompt_cases ADD COLUMN hall_submitted_at TEXT;');
    if (!cols.has('hall_reviewed_at')) db.exec('ALTER TABLE prompt_cases ADD COLUMN hall_reviewed_at TEXT;');
    if (!cols.has('hall_reviewed_by')) db.exec('ALTER TABLE prompt_cases ADD COLUMN hall_reviewed_by TEXT;');
  }

  // v5 upload batch tracking for per-upload rollback/cleanup
  if (tableExists(db, 'timeline_turns')) {
    const tCols = tableColumns(db, 'timeline_turns');
    if (!tCols.has('upload_log_id')) db.exec('ALTER TABLE timeline_turns ADD COLUMN upload_log_id INTEGER;');
    if (!tCols.has('turn_index')) db.exec('ALTER TABLE timeline_turns ADD COLUMN turn_index INTEGER NOT NULL DEFAULT 0;');
    if (!tCols.has('is_correction')) db.exec('ALTER TABLE timeline_turns ADD COLUMN is_correction INTEGER NOT NULL DEFAULT 0;');
    if (!tCols.has('redacted_count')) db.exec('ALTER TABLE timeline_turns ADD COLUMN redacted_count INTEGER NOT NULL DEFAULT 0;');
  }
  if (tableExists(db, 'orca_dispatches') && !tableColumns(db, 'orca_dispatches').has('upload_log_id')) {
    db.exec('ALTER TABLE orca_dispatches ADD COLUMN upload_log_id INTEGER;');
  }
}

function ensureAdminUser(db: DatabaseSync): void {
  const cfg = getAppConfig();
  const adminId = getValidatedDefaultAdminId();
  const existing = db.prepare('SELECT id FROM users WHERE username = ? OR role = ?').get(cfg.defaultAdminUsername, 'admin') as
    | { id: string }
    | undefined;
  if (existing) return;

  const initialPassword = cfg.adminInitialPassword || generateReadablePassword();
  const pwHash = hashPassword(initialPassword);
  const ingestToken = generateToken('mal_', 20);
  const ts = nowCnStr();

  db.prepare(
    `INSERT INTO users(
      id, username, display_name, password_hash, role, status, ingest_token, created_at, approved_at
    ) VALUES (?, ?, ?, ?, 'admin', 'active', ?, ?, ?)`,
  ).run(adminId, cfg.defaultAdminUsername, cfg.defaultAdminDisplayName, pwHash, ingestToken, ts, ts);

  const credFile = getAdminCredFilePath(cfg.dbPath);
  try {
    fs.mkdirSync(path.dirname(credFile), { recursive: true });
    fs.writeFileSync(
      credFile,
      `username: ${cfg.defaultAdminUsername}\npassword: ${initialPassword}\ngenerated_at: ${ts}\n`,
      { mode: 0o600 },
    );
  } catch (err) {
    console.warn(`[sqlite] failed to write admin initial password file (${credFile}):`, err);
  }
  console.log(`\n🔐 已初始化管理员账号: username=${cfg.defaultAdminUsername} / password=${initialPassword}\n`);
}

/**
 * Ensure every existing user has at least one default device migrated from `users.ingest_token`.
 */
function ensureDefaultDevices(db: DatabaseSync): void {
  const users = db.prepare('SELECT id, ingest_token, created_at FROM users').all() as {
    id: string;
    ingest_token: string;
    created_at: string;
  }[];
  for (const u of users) {
    const cnt = Number(
      (db.prepare('SELECT COUNT(*) as c FROM user_ingest_devices WHERE user_id = ?').get(u.id) as { c: number }).c,
    );
    if (cnt === 0 && u.ingest_token) {
      db.prepare(
        `INSERT OR IGNORE INTO user_ingest_devices(
          id, user_id, machine_code, label, ingest_token, status, created_at
        ) VALUES (?, ?, 'default-machine', '默认主设备', ?, 'active', ?)`,
      ).run(`dev_${u.id.replace(/^usr_/, '')}_def`, u.id, u.ingest_token, u.created_at || nowCnStr());
    }
  }
}

function ensureDefaultPromptTags(db: DatabaseSync): void {
  const ts = nowCnStr();
  const existsByName = db.prepare('SELECT id FROM prompt_tags WHERE name = ?');
  const ins = db.prepare(
    `INSERT OR IGNORE INTO prompt_tags(id, name, group_type, enabled, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, 1, ?, ?, ?)`,
  );
  PROMPT_SCENARIO_TAGS.forEach((name, idx) => {
    if (!existsByName.get(name)) {
      ins.run(`tag_sc_${idx + 1}_${Buffer.from(name).toString('hex').slice(0, 6)}`, name, 'scenario', idx + 1, ts, ts);
    }
  });
  PROMPT_HARNESS_TAGS.forEach((name, idx) => {
    if (!existsByName.get(name)) {
      const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '_') || Buffer.from(name).toString('hex').slice(0, 6);
      ins.run(`tag_hr_${slug}`, name, 'harness', 100 + idx + 1, ts, ts);
    }
  });
}

export function getDb(): DatabaseSync {
  if (dbInstance) return dbInstance;
  const dbPath = getAppConfig().dbPath;
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');

  migrateSchema(db);

  if (fs.existsSync(SCHEMA_PATH)) {
    db.exec(fs.readFileSync(SCHEMA_PATH, 'utf8'));
  }

  ensureAdminUser(db);
  ensureDefaultDevices(db);
  ensureDefaultPromptTags(db);
  ensureHistoricalPrivacySanitized(db);
  dbInstance = db;
  return db;
}

function ensureHistoricalPrivacySanitized(db: DatabaseSync): void {
  try {
    const row = db
      .prepare("SELECT value FROM app_meta WHERE key = 'privacy_sanitized_version'")
      .get() as { value?: string } | undefined;
    if (row?.value === DB_SANITIZE_SCHEMA_VERSION) return;
    const report = sanitizeDatabaseSecrets(db);
    const ts = nowCnStr();
    db.prepare(
      `INSERT INTO app_meta(key, value, updated_at) VALUES ('privacy_sanitized_version', ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ).run(DB_SANITIZE_SCHEMA_VERSION, ts);
    if (report.redactedHits > 0) {
      console.log(
        `🛡️ 已完成存量数据库隐私脱敏巡检 (${DB_SANITIZE_SCHEMA_VERSION})：更新 ${report.updatedRows} 行，掩码 ${report.redactedHits} 处敏感凭证/隐私数据`,
      );
    }
  } catch (err) {
    console.warn('[sqlite] historical privacy sanitization skipped due to error:', err);
  }
}

export function closeDb(): void {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
}

export function resetDbForTests(): void {
  closeDb();
}

export function nowCnStr(): string {
  const now = new Date();
  const cn = new Date(now.getTime() + 8 * 3600 * 1000);
  return cn.toISOString().slice(0, 19).replace('T', ' ');
}

export function parseJsonSafe<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}
