import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { AuthUser, UserRole, UserStatus } from '@my-ai-life/shared';
import { getAppConfig } from '../config/env.ts';
import { getDb, HttpError, nowCnStr, runInSavepoint } from '../db/sqlite.ts';
import { generateToken, hashPassword, verifyPassword, verifyPasswordAsync } from '../utils/crypto.ts';

const SESSION_DAYS = 14;
const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const LOGIN_MAX_FAILURES = 12;
const VALID_HOST_RE = /^(?:\[[0-9a-fA-F:]+\]|[a-zA-Z0-9.-]+)(?::\d{1,5})?$/;

const loginFailureBuckets = new Map<string, number[]>();

export function resetLoginRateLimitForTests(): void {
  loginFailureBuckets.clear();
}

function getLoginRateLimitKey(ip: string, username: string): string {
  return `${ip || 'unknown'}::${username.trim().toLowerCase()}`;
}

function pruneLoginFailures(key: string, nowMs: number): number[] {
  const cutoff = nowMs - LOGIN_WINDOW_MS;
  const list = (loginFailureBuckets.get(key) || []).filter((ts) => ts >= cutoff);
  if (list.length === 0) {
    loginFailureBuckets.delete(key);
  } else {
    loginFailureBuckets.set(key, list);
  }
  if (loginFailureBuckets.size > 2000) {
    for (const [k, v] of loginFailureBuckets.entries()) {
      const kept = v.filter((ts) => ts >= cutoff);
      if (kept.length === 0) loginFailureBuckets.delete(k);
      else loginFailureBuckets.set(k, kept);
    }
  }
  return list;
}

function assertLoginNotRateLimited(ip: string, username: string): void {
  const key = getLoginRateLimitKey(ip, username);
  const recent = pruneLoginFailures(key, Date.now());
  if (recent.length >= LOGIN_MAX_FAILURES) {
    throw new HttpError(429, '登录失败次数过多，请 10 分钟后再试');
  }
}

function recordLoginFailure(ip: string, username: string): void {
  const nowMs = Date.now();
  const key = getLoginRateLimitKey(ip, username);
  const recent = pruneLoginFailures(key, nowMs);
  recent.push(nowMs);
  loginFailureBuckets.set(key, recent);
}

function clearLoginFailures(ip: string, username: string): void {
  loginFailureBuckets.delete(getLoginRateLimitKey(ip, username));
}

function sanitizeHost(raw: string, fallback: string): string {
  const first = raw.split(',')[0].trim();
  if (first && VALID_HOST_RE.test(first)) return first;
  return fallback;
}

function sanitizePrefix(raw: string, fallback: string): string {
  const first = raw.split(',')[0].trim();
  if (!first || first === '/') return '';
  if (
    !first.startsWith('/') ||
    first.includes('//') ||
    first.includes('..') ||
    first.includes('\\') ||
    /[\s@?#]/.test(first)
  ) {
    return fallback;
  }
  return `/${first.replace(/^\/+|\/+$/g, '')}`;
}

export function getClientIp(req: IncomingMessage): string {
  if (process.env.TRUST_PROXY === '1') {
    const fwd = req.headers['x-forwarded-for'];
    if (typeof fwd === 'string' && fwd.trim()) return fwd.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || '';
}

export function getBaseUrl(req: IncomingMessage): string {
  const cfg = getAppConfig();
  if (cfg.publicBaseUrl) return cfg.publicBaseUrl;

  const fallbackHost = `127.0.0.1:${cfg.port}`;
  const safeReqHost = sanitizeHost(String(req.headers.host || ''), fallbackHost);
  const trustProxy = process.env.TRUST_PROXY === '1';

  if (!trustProxy) {
    const prefix = sanitizePrefix(cfg.basePath || '', '');
    return `http://${safeReqHost}${prefix}`;
  }

  const host = sanitizeHost(String(req.headers['x-forwarded-host'] || ''), safeReqHost);
  const protoHeader = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  const proto = protoHeader === 'https' ? 'https' : 'http';
  const rawPrefix = String(
    req.headers['x-forwarded-prefix'] || req.headers['x-script-name'] || cfg.basePath || '',
  );
  const prefix = sanitizePrefix(rawPrefix, sanitizePrefix(cfg.basePath || '', ''));
  return `${proto}://${host}${prefix}`;
}

function mapAuthUser(row: Record<string, unknown>, baseUrl: string): AuthUser {
  const ingestToken = String(row.ingest_token || '');
  return {
    id: String(row.id),
    username: String(row.username),
    displayName: String(row.display_name || row.username),
    role: (row.role === 'admin' ? 'admin' : 'member') as UserRole,
    status: (row.status as UserStatus) || 'pending',
    ingestToken,
    ingestUrl: `${baseUrl}/api/ingest/push?token=${encodeURIComponent(ingestToken)}`,
    createdAt: String(row.created_at || ''),
    lastLoginAt: row.last_login_at ? String(row.last_login_at) : null,
  };
}

/**
 * Register a new member account in `pending` state awaiting administrator approval.
 */
export function registerUser(input: {
  username: string;
  displayName?: string;
  password: string;
}): { id: string; username: string; displayName: string; status: UserStatus } {
  const db = getDb();
  const username = input.username.trim().toLowerCase();
  const displayName = (input.displayName || input.username).trim();
  const password = input.password;

  if (!/^[a-z0-9_.-]{3,32}$/.test(username)) {
    throw new HttpError(400, '用户名须为 3-32 位小写字母、数字、下划线或点号');
  }
  if (password.length < 6) {
    throw new HttpError(400, '密码长度至少为 6 位');
  }

  const dup = db.prepare('SELECT id FROM users WHERE username = ?').get(username) as { id: string } | undefined;
  if (dup) {
    throw new HttpError(400, '该用户名已被注册');
  }

  const id = `usr_${crypto.randomBytes(6).toString('hex')}`;
  const pwHash = hashPassword(password);
  const ingestToken = generateToken('mal_', 20);
  const ts = nowCnStr();

  db.prepare(
    `INSERT INTO users(
      id, username, display_name, password_hash, role, status, ingest_token, created_at
    ) VALUES (?, ?, ?, ?, 'member', 'pending', ?, ?)`,
  ).run(id, username, displayName, pwHash, ingestToken, ts);

  return { id, username, displayName, status: 'pending' };
}

function finalizeLoginSuccess(
  row: Record<string, unknown>,
  username: string,
  ip: string,
  ua: string,
  ts: string,
  req: IncomingMessage,
): { token: string; user: AuthUser } {
  const db = getDb();
  const status = String(row.status || 'pending');
  if (status === 'pending') {
    db.prepare(
      'INSERT INTO login_logs(user_id, username, success, reason, ip, user_agent, created_at) VALUES (?, ?, 0, ?, ?, ?, ?)',
    ).run(String(row.id), username, '账号待管理员审核', ip, ua, ts);
    throw new HttpError(401, '账号正在等待管理员审核通过，请联系管理员确认后再登录');
  }
  if (status !== 'active') {
    db.prepare(
      'INSERT INTO login_logs(user_id, username, success, reason, ip, user_agent, created_at) VALUES (?, ?, 0, ?, ?, ?, ?)',
    ).run(String(row.id), username, '账号已禁用', ip, ua, ts);
    throw new HttpError(401, '账号已被管理员禁用');
  }

  clearLoginFailures(ip, username);
  const token = generateToken('sess_', 24);
  const expDate = new Date(Date.now() + (SESSION_DAYS * 86400 + 8 * 3600) * 1000)
    .toISOString()
    .slice(0, 19)
    .replace('T', ' ');

  db.prepare('DELETE FROM user_sessions WHERE expires_at < ?').run(ts);
  db.prepare(
    'INSERT INTO user_sessions(token, user_id, ip, user_agent, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(token, String(row.id), ip, ua, ts, expDate);

  db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(ts, String(row.id));
  db.prepare(
    'INSERT INTO login_logs(user_id, username, success, reason, ip, user_agent, created_at) VALUES (?, ?, 1, ?, ?, ?, ?)',
  ).run(String(row.id), username, '登录成功', ip, ua, ts);

  const refreshed = db.prepare('SELECT * FROM users WHERE id = ?').get(String(row.id)) as Record<string, unknown>;
  return { token, user: mapAuthUser(refreshed, getBaseUrl(req)) };
}

/**
 * Synchronous login preserved for direct callers & existing synchronous tests.
 */
export function loginUser(
  input: { username: string; password: string },
  req: IncomingMessage,
): { token: string; user: AuthUser } {
  const db = getDb();
  const username = input.username.trim().toLowerCase();
  const ip = getClientIp(req);
  const ua = String(req.headers['user-agent'] || '').slice(0, 240);
  const ts = nowCnStr();

  const row = db.prepare('SELECT * FROM users WHERE username = ?').get(username) as
    | Record<string, unknown>
    | undefined;

  if (!row || !verifyPassword(input.password, String(row.password_hash || ''))) {
    db.prepare(
      'INSERT INTO login_logs(user_id, username, success, reason, ip, user_agent, created_at) VALUES (?, ?, 0, ?, ?, ?, ?)',
    ).run(row ? String(row.id) : null, username, '用户名或密码错误', ip, ua, ts);
    throw new HttpError(401, '用户名或密码错误');
  }

  return finalizeLoginSuccess(row, username, ip, ua, ts, req);
}

/**
 * Async HTTP login with non-blocking scrypt verification & sliding-window brute-force protection.
 */
export async function loginUserAsync(
  input: { username: string; password: string },
  req: IncomingMessage,
): Promise<{ token: string; user: AuthUser }> {
  const db = getDb();
  const username = input.username.trim().toLowerCase();
  const ip = getClientIp(req);
  const ua = String(req.headers['user-agent'] || '').slice(0, 240);
  const ts = nowCnStr();

  assertLoginNotRateLimited(ip, username);

  const row = db.prepare('SELECT * FROM users WHERE username = ?').get(username) as
    | Record<string, unknown>
    | undefined;

  const valid = row ? await verifyPasswordAsync(input.password, String(row.password_hash || '')) : false;
  if (!row || !valid) {
    recordLoginFailure(ip, username);
    db.prepare(
      'INSERT INTO login_logs(user_id, username, success, reason, ip, user_agent, created_at) VALUES (?, ?, 0, ?, ?, ?, ?)',
    ).run(row ? String(row.id) : null, username, '用户名或密码错误', ip, ua, ts);
    throw new HttpError(401, '用户名或密码错误');
  }

  return finalizeLoginSuccess(row, username, ip, ua, ts, req);
}

export function logoutSession(token: string): void {
  const db = getDb();
  db.prepare('DELETE FROM user_sessions WHERE token = ?').run(token);
}

/**
 * Resolve authenticated user from `Authorization: Bearer <token>` header (or optional query token for media tags).
 */
export function authenticateRequest(req: IncomingMessage, fallbackToken?: string): { token: string; user: AuthUser } | null {
  const authHeader = req.headers.authorization || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  const token = (match ? match[1] : fallbackToken || '').trim();
  if (!token) return null;

  const db = getDb();
  const row = db
    .prepare(
      `SELECT u.* FROM user_sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token = ? AND s.expires_at >= ? AND u.status = 'active'`,
    )
    .get(token, nowCnStr()) as Record<string, unknown> | undefined;

  if (!row) return null;
  return { token, user: mapAuthUser(row, getBaseUrl(req)) };
}

export function rotateIngestToken(userId: string, req: IncomingMessage): AuthUser {
  const db = getDb();
  const newToken = generateToken('mal_', 20);
  runInSavepoint(db, 'rotate_ingest_token', () => {
    db.prepare('UPDATE users SET ingest_token = ? WHERE id = ?').run(newToken, userId);
    db.prepare(
      "UPDATE user_ingest_devices SET ingest_token = ?, status = 'active' WHERE user_id = ? AND machine_code = 'default-machine'",
    ).run(newToken, userId);
  });
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as Record<string, unknown>;
  return mapAuthUser(row, getBaseUrl(req));
}

export function changeOwnPassword(
  userId: string,
  oldPassword: string,
  newPassword: string,
  keepSessionToken?: string,
): void {
  const db = getDb();
  if (newPassword.length < 6) throw new HttpError(400, '新密码长度至少为 6 位');
  const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(userId) as
    | { password_hash: string }
    | undefined;
  if (!row || !verifyPassword(oldPassword, row.password_hash)) {
    throw new HttpError(400, '原密码不正确');
  }
  const nextHash = hashPassword(newPassword);
  runInSavepoint(db, 'change_password', () => {
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(nextHash, userId);
    if (keepSessionToken) {
      db.prepare('DELETE FROM user_sessions WHERE user_id = ? AND token != ?').run(userId, keepSessionToken);
    } else {
      db.prepare('DELETE FROM user_sessions WHERE user_id = ?').run(userId);
    }
  });
}

/**
 * Enforce explicit sharing access control:
 * A user may only view their own records OR records explicitly shared with them via `user_shares`.
 */
export function resolveAuthorizedOwnerId(currentUserId: string, requestedOwnerId?: string | null): string {
  const target = (requestedOwnerId || '').trim();
  if (!target || target === currentUserId) return currentUserId;

  const db = getDb();
  const shared = db
    .prepare(
      `SELECT 1 as ok FROM user_shares s
       JOIN users u ON u.id = s.owner_user_id
       WHERE s.owner_user_id = ? AND s.viewer_user_id = ? AND u.status = 'active'`,
    )
    .get(target, currentUserId) as { ok?: number } | undefined;

  if (!shared?.ok) {
    throw new HttpError(403, '无权查看该用户的 AI 使用记录（对方尚未向你开启分享）');
  }
  return target;
}

export function recordUsage(userId: string, moduleName: string, endpoint: string): void {
  try {
    const db = getDb();
    db.prepare('INSERT INTO usage_logs(user_id, module, endpoint, created_at) VALUES (?, ?, ?, ?)').run(
      userId,
      moduleName,
      endpoint,
      nowCnStr(),
    );
  } catch (err) {
    console.warn(`[auth] recordUsage failed (${moduleName} ${endpoint}):`, err);
  }
}
