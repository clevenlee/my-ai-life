import type {
  AdminDashboardResponse,
  AdminUserItem,
  LoginLogItem,
  SyncRunRecord,
  UploadLogItem,
  UserRole,
  UserStatus,
} from '@my-ai-life/shared';
import { DEFAULT_ADMIN_ID, getDb, nowCnStr } from '../db/sqlite.ts';
import { generateReadablePassword, hashPassword } from '../utils/crypto.ts';
import { listHallApplicationsForAdmin } from './prompts.service.ts';

export function getAdminDashboard(): AdminDashboardResponse {
  const db = getDb();

  const userRows = db
    .prepare(
      `SELECT u.id, u.username, u.display_name, u.role, u.status, u.created_at, u.approved_at, u.last_login_at,
              (SELECT COUNT(*) FROM login_logs l WHERE l.user_id = u.id AND l.success = 1) as login_count,
              (SELECT COUNT(*) FROM upload_logs up WHERE up.user_id = u.id AND up.status = 'completed') as upload_count,
              (SELECT COUNT(*) FROM usage_logs ug WHERE ug.user_id = u.id) as usage_count,
              (SELECT COUNT(*) FROM timeline_turns t WHERE t.owner_user_id = u.id) as turn_count,
              (SELECT COUNT(*) FROM prompt_favorites f WHERE f.user_id = u.id) as fav_count
       FROM users u
       ORDER BY CASE u.status WHEN 'pending' THEN 0 WHEN 'active' THEN 1 ELSE 2 END, u.created_at DESC`,
    )
    .all() as Record<string, unknown>[];

  const users: AdminUserItem[] = userRows.map((r) => ({
    id: String(r.id),
    username: String(r.username),
    displayName: String(r.display_name || r.username),
    role: (r.role === 'admin' ? 'admin' : 'member') as UserRole,
    status: (r.status as UserStatus) || 'pending',
    createdAt: String(r.created_at || ''),
    approvedAt: r.approved_at ? String(r.approved_at) : null,
    lastLoginAt: r.last_login_at ? String(r.last_login_at) : null,
    loginCount: Number(r.login_count || 0),
    uploadCount: Number(r.upload_count || 0),
    usageCount: Number(r.usage_count || 0),
    turnCount: Number(r.turn_count || 0),
    favoriteCount: Number(r.fav_count || 0),
  }));

  const loginLogs: LoginLogItem[] = (
    db
      .prepare('SELECT * FROM login_logs ORDER BY id DESC LIMIT 40')
      .all() as Record<string, unknown>[]
  ).map((r) => ({
    id: Number(r.id),
    userId: r.user_id ? String(r.user_id) : null,
    username: String(r.username || ''),
    success: Boolean(r.success),
    reason: String(r.reason || ''),
    ip: String(r.ip || ''),
    userAgent: String(r.user_agent || ''),
    createdAt: String(r.created_at || ''),
  }));

  const uploadLogs: UploadLogItem[] = (
    db
      .prepare(
        `SELECT up.*, u.username, u.display_name
         FROM upload_logs up
         LEFT JOIN users u ON u.id = up.user_id
         ORDER BY up.id DESC LIMIT 40`,
      )
      .all() as Record<string, unknown>[]
  ).map((r) => ({
    id: Number(r.id),
    userId: String(r.user_id || ''),
    username: String(r.username || r.user_id || ''),
    displayName: String(r.display_name || r.username || ''),
    machineCode: String(r.machine_code || ''),
    sourceHost: String(r.source_host || ''),
    mode: String(r.mode || 'incremental'),
    status: String(r.status || 'completed'),
    addedTurns: Number(r.added_turns || 0),
    updatedTurns: Number(r.updated_turns || 0),
    addedOrca: Number(r.added_orca || 0),
    sealedWeeksSkipped: Number(r.sealed_weeks_skipped || 0),
    durationSec: Number(r.duration_sec || 0),
    message: String(r.message || ''),
    createdAt: String(r.created_at || ''),
  }));

  const recentSyncRuns: SyncRunRecord[] = (
    db.prepare('SELECT * FROM sync_runs ORDER BY id DESC LIMIT 12').all() as Record<string, unknown>[]
  ).map((r) => ({
    id: Number(r.id),
    mode: String(r.mode || 'incremental'),
    status: (r.status as SyncRunRecord['status']) || 'completed',
    startedAt: String(r.started_at || ''),
    finishedAt: r.finished_at ? String(r.finished_at) : null,
    durationSec: r.duration_sec != null ? Number(r.duration_sec) : null,
    addedTurns: Number(r.added_turns || 0),
    updatedTurns: Number(r.updated_turns || 0),
    addedOrca: Number(r.added_orca || 0),
    sealedWeeksSkipped: Number(r.sealed_weeks_skipped || 0),
    message: String(r.message || ''),
  }));

  const usageByModule = (
    db
      .prepare('SELECT module, COUNT(*) as cnt FROM usage_logs GROUP BY module ORDER BY cnt DESC')
      .all() as { module: string; cnt: number }[]
  ).map((r) => ({ module: r.module, count: Number(r.cnt || 0) }));

  const totalLogins = Number((db.prepare('SELECT COUNT(*) as c FROM login_logs WHERE success = 1').get() as { c: number }).c) || 0;
  const totalUploads = Number((db.prepare("SELECT COUNT(*) as c FROM upload_logs WHERE status = 'completed'").get() as { c: number }).c) || 0;
  const totalUsageCalls = Number((db.prepare('SELECT COUNT(*) as c FROM usage_logs').get() as { c: number }).c) || 0;
  const totalTurns = Number((db.prepare('SELECT COUNT(*) as c FROM timeline_turns').get() as { c: number }).c) || 0;
  const totalFavorites = Number((db.prepare('SELECT COUNT(*) as c FROM prompt_favorites').get() as { c: number }).c) || 0;
  const hallApplications = listHallApplicationsForAdmin();
  const pendingHallCount = hallApplications.filter((x) => x.hallStatus === 'pending').length;
  const approvedHallCount = hallApplications.filter((x) => x.hallStatus === 'approved').length;

  return {
    summary: {
      totalUsers: users.length,
      activeUsers: users.filter((u) => u.status === 'active').length,
      pendingUsers: users.filter((u) => u.status === 'pending').length,
      totalLogins,
      totalUploads,
      totalUsageCalls,
      totalTurns,
      totalFavorites,
      pendingHallCount,
      approvedHallCount,
    },
    users,
    hallApplications,
    loginLogs,
    uploadLogs,
    recentSyncRuns,
    usageByModule,
  };
}

export function setUserStatus(userId: string, status: UserStatus): void {
  if (userId === DEFAULT_ADMIN_ID && status !== 'active') {
    throw new Error('不能禁用默认管理员账号');
  }
  const db = getDb();
  const ts = nowCnStr();
  if (status === 'active') {
    db.prepare('UPDATE users SET status = ?, approved_at = COALESCE(approved_at, ?) WHERE id = ?').run(
      status,
      ts,
      userId,
    );
  } else {
    db.prepare('UPDATE users SET status = ? WHERE id = ?').run(status, userId);
    db.prepare('DELETE FROM user_sessions WHERE user_id = ?').run(userId);
  }
}

export function setUserRole(userId: string, role: UserRole): void {
  if (userId === DEFAULT_ADMIN_ID && role !== 'admin') {
    throw new Error('不能取消默认管理员权限');
  }
  const db = getDb();
  db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, userId);
}

export function resetUserPassword(userId: string): string {
  const db = getDb();
  const newPassword = generateReadablePassword();
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(newPassword), userId);
  db.prepare('DELETE FROM user_sessions WHERE user_id = ?').run(userId);
  return newPassword;
}
