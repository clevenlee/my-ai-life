import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { AuthUser, UserRole, UserStatus } from '@my-ai-life/shared';
import { getAppConfig } from '../config/env.ts';
import { getDb, nowCnStr } from '../db/sqlite.ts';
import { generateToken, hashPassword, verifyPassword } from '../utils/crypto.ts';

const SESSION_DAYS = 14;

export function getClientIp(req: IncomingMessage): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) return fwd.split(',')[0].trim();
  return req.socket.remoteAddress || '';
}

export function getBaseUrl(req: IncomingMessage): string {
  const cfg = getAppConfig();
  if (cfg.publicBaseUrl) return cfg.publicBaseUrl;

  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '127.0.0.1:4190').split(',')[0].trim();
  const protoHeader = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  const proto = protoHeader === 'https' ? 'https' : 'http';

  const rawPrefix = String(
    req.headers['x-forwarded-prefix'] || req.headers['x-script-name'] || cfg.basePath || '',
  )
    .split(',')[0]
    .trim();
  const prefix = rawPrefix && rawPrefix !== '/' ? `/${rawPrefix.replace(/^\/+|\/+$/g, '')}` : '';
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
    throw new Error('用户名须为 3-32 位小写字母、数字、下划线或点号');
  }
  if (password.length < 6) {
    throw new Error('密码长度至少为 6 位');
  }

  const dup = db.prepare('SELECT id FROM users WHERE username = ?').get(username) as { id: string } | undefined;
  if (dup) {
    throw new Error('该用户名已被注册');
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

/**
 * Authenticate a user, enforce admin-approval (`status === 'active'`), and log the login attempt.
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
    throw new Error('用户名或密码错误');
  }

  const status = String(row.status || 'pending');
  if (status === 'pending') {
    db.prepare(
      'INSERT INTO login_logs(user_id, username, success, reason, ip, user_agent, created_at) VALUES (?, ?, 0, ?, ?, ?, ?)',
    ).run(String(row.id), username, '账号待管理员审核', ip, ua, ts);
    throw new Error('账号正在等待管理员审核通过，请联系管理员确认后再登录');
  }
  if (status !== 'active') {
    db.prepare(
      'INSERT INTO login_logs(user_id, username, success, reason, ip, user_agent, created_at) VALUES (?, ?, 0, ?, ?, ?, ?)',
    ).run(String(row.id), username, '账号已禁用', ip, ua, ts);
    throw new Error('账号已被管理员禁用');
  }

  const token = generateToken('sess_', 24);
  const expDate = new Date(Date.now() + (SESSION_DAYS * 86400 + 8 * 3600) * 1000)
    .toISOString()
    .slice(0, 19)
    .replace('T', ' ');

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
  db.prepare('UPDATE users SET ingest_token = ? WHERE id = ?').run(newToken, userId);
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as Record<string, unknown>;
  return mapAuthUser(row, getBaseUrl(req));
}

export function changeOwnPassword(userId: string, oldPassword: string, newPassword: string): void {
  const db = getDb();
  if (newPassword.length < 6) throw new Error('新密码长度至少为 6 位');
  const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(userId) as
    | { password_hash: string }
    | undefined;
  if (!row || !verifyPassword(oldPassword, row.password_hash)) {
    throw new Error('原密码不正确');
  }
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(newPassword), userId);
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
    throw new Error('无权查看该用户的 AI 使用记录（对方尚未向你开启分享）');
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
  } catch {
    // non-fatal telemetry
  }
}
