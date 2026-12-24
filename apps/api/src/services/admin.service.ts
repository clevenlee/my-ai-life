import type {
  AdminDashboardResponse,
  AdminPurgeDataResult,
  AdminUserDataSummary,
  AdminUserItem,
  AdminUserUploadBatch,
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

/**
 * Inspect a single user's data inventory & upload batches for admin data management.
 */
export function getAdminUserDataSummary(userId: string): AdminUserDataSummary {
  const db = getDb();
  const u = db
    .prepare('SELECT id, username, display_name, role, status FROM users WHERE id = ?')
    .get(userId) as Record<string, unknown> | undefined;
  if (!u) throw new Error('找不到该用户');

  const countOf = (sql: string, ...args: (string | number)[]) =>
    Number((db.prepare(sql).get(...args) as { c?: number } | undefined)?.c || 0);

  const rangeRow = db
    .prepare('SELECT MIN(substr(time, 1, 10)) as dmin, MAX(substr(time, 1, 10)) as dmax FROM timeline_turns WHERE owner_user_id = ?')
    .get(userId) as { dmin?: string; dmax?: string } | undefined;

  const uploadRows = db
    .prepare(
      `SELECT up.*,
              (SELECT COUNT(*) FROM timeline_turns t WHERE t.owner_user_id = up.user_id AND t.upload_log_id = up.id) as rem_turns,
              (SELECT COUNT(*) FROM orca_dispatches o WHERE o.owner_user_id = up.user_id AND o.upload_log_id = up.id) as rem_orca
       FROM upload_logs up
       WHERE up.user_id = ?
       ORDER BY up.id DESC
       LIMIT 30`,
    )
    .all(userId) as Record<string, unknown>[];

  const uploads: AdminUserUploadBatch[] = uploadRows.map((r) => ({
    id: Number(r.id),
    machineCode: String(r.machine_code || ''),
    sourceHost: String(r.source_host || ''),
    mode: String(r.mode || 'incremental'),
    status: String(r.status || 'completed'),
    addedTurns: Number(r.added_turns || 0),
    updatedTurns: Number(r.updated_turns || 0),
    addedOrca: Number(r.added_orca || 0),
    batchTurnsRemaining: Number(r.rem_turns || 0),
    batchOrcaRemaining: Number(r.rem_orca || 0),
    message: String(r.message || ''),
    createdAt: String(r.created_at || ''),
  }));

  return {
    user: {
      id: String(u.id),
      username: String(u.username),
      displayName: String(u.display_name || u.username),
      role: (u.role === 'admin' ? 'admin' : 'member') as UserRole,
      status: (u.status as UserStatus) || 'active',
    },
    stats: {
      turns: countOf('SELECT COUNT(*) as c FROM timeline_turns WHERE owner_user_id = ?', userId),
      orcaDispatches: countOf('SELECT COUNT(*) as c FROM orca_dispatches WHERE owner_user_id = ?', userId),
      wechatMilestones: countOf('SELECT COUNT(*) as c FROM wechat_milestones WHERE owner_user_id = ?', userId),
      projects: countOf('SELECT COUNT(*) as c FROM projects WHERE owner_user_id = ?', userId),
      weeks: countOf('SELECT COUNT(*) as c FROM weeks WHERE owner_user_id = ?', userId),
      promptCases: countOf('SELECT COUNT(*) as c FROM prompt_cases WHERE owner_user_id = ?', userId),
      favorites: countOf('SELECT COUNT(*) as c FROM prompt_favorites WHERE user_id = ?', userId),
      minDate: rangeRow?.dmin || '',
      maxDate: rangeRow?.dmax || '',
    },
    uploads,
  };
}

/**
 * Clean up orphaned weeks, projects, and sealed week locks after partial data deletion
 * so the user's dashboard stays accurate and deleted ranges can be cleanly re-uploaded.
 */
function pruneOrphanedUserMetadata(userId: string): void {
  const db = getDb();
  // Remove weeks that no longer have any turns, orca dispatches, or wechat milestones
  db.prepare(
    `DELETE FROM weeks
     WHERE owner_user_id = ?
       AND iso_week NOT IN (
         SELECT DISTINCT iso_week FROM timeline_turns WHERE owner_user_id = ?
         UNION
         SELECT DISTINCT iso_week FROM orca_dispatches WHERE owner_user_id = ?
         UNION
         SELECT DISTINCT iso_week FROM wechat_milestones WHERE owner_user_id = ?
       )`,
  ).run(userId, userId, userId, userId);

  // Unlock device_sealed_weeks for removed weeks so re-upload works smoothly
  db.prepare(
    `DELETE FROM device_sealed_weeks
     WHERE device_id IN (SELECT id FROM user_ingest_devices WHERE user_id = ?)
       AND iso_week NOT IN (SELECT iso_week FROM weeks WHERE owner_user_id = ?)`,
  ).run(userId, userId);

  // Remove projects that no longer have any turns, orca dispatches, wechat milestones, or prompt cases
  db.prepare(
    `DELETE FROM projects
     WHERE owner_user_id = ?
       AND id NOT IN (
         SELECT DISTINCT repo FROM timeline_turns WHERE owner_user_id = ?
         UNION
         SELECT DISTINCT repo FROM orca_dispatches WHERE owner_user_id = ?
         UNION
         SELECT DISTINCT repo FROM wechat_milestones WHERE owner_user_id = ?
         UNION
         SELECT DISTINCT repo FROM prompt_cases WHERE owner_user_id = ?
       )`,
  ).run(userId, userId, userId, userId, userId);
}

/**
 * Admin single-user data purge:
 * - mode = 'all': clear all synced records (optionally including prompt_cases & favorites)
 * - mode = 'range': clear records within [startDate, endDate]
 * - mode = 'upload': clear records belonging to a specific upload_log_id batch
 */
export function purgeUserData(
  userId: string,
  input: {
    mode: 'all' | 'range' | 'upload';
    startDate?: string;
    endDate?: string;
    uploadLogId?: number;
    includePrompts?: boolean;
  },
): AdminPurgeDataResult {
  const db = getDb();
  const u = db.prepare('SELECT id, username, display_name FROM users WHERE id = ?').get(userId) as
    | { id: string; username: string; display_name: string }
    | undefined;
  if (!u) throw new Error('找不到该用户');

  let deletedTurns = 0;
  let deletedOrca = 0;
  let deletedWechat = 0;
  let deletedPrompts = 0;
  let deletedFavorites = 0;

  db.exec('BEGIN TRANSACTION;');
  try {
    if (input.mode === 'all') {
      deletedTurns = Number(db.prepare('DELETE FROM timeline_turns WHERE owner_user_id = ?').run(userId).changes);
      deletedOrca = Number(db.prepare('DELETE FROM orca_dispatches WHERE owner_user_id = ?').run(userId).changes);
      deletedWechat = Number(db.prepare('DELETE FROM wechat_milestones WHERE owner_user_id = ?').run(userId).changes);
      db.prepare('DELETE FROM weeks WHERE owner_user_id = ?').run(userId);
      db.prepare('DELETE FROM projects WHERE owner_user_id = ?').run(userId);
      db.prepare('DELETE FROM session_watermarks WHERE owner_user_id = ?').run(userId);
      db.prepare(
        'DELETE FROM device_sealed_weeks WHERE device_id IN (SELECT id FROM user_ingest_devices WHERE user_id = ?)',
      ).run(userId);
      db.prepare('DELETE FROM efficiency_snapshots WHERE owner_user_id = ?').run(userId);
      db.prepare('DELETE FROM device_efficiency_snapshots WHERE owner_user_id = ?').run(userId);
      db.prepare("UPDATE upload_logs SET status = 'purged' WHERE user_id = ? AND status = 'completed'").run(userId);

      if (input.includePrompts) {
        deletedPrompts = Number(db.prepare('DELETE FROM prompt_cases WHERE owner_user_id = ?').run(userId).changes);
        deletedFavorites = Number(db.prepare('DELETE FROM prompt_favorites WHERE user_id = ?').run(userId).changes);
      }
    } else if (input.mode === 'range') {
      const start = (input.startDate || '').trim();
      const end = (input.endDate || '').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end) || start > end) {
        throw new Error('请提供有效的起止日期（YYYY-MM-DD，且开始日期不晚于结束日期）');
      }
      const startTs = `${start} 00:00:00`;
      const endTs = `${end} 23:59:59`;

      // Collect affected iso_weeks before deletion so we can unlock their sealed flags
      const affectedWeeks = (
        db
          .prepare(
            `SELECT DISTINCT iso_week FROM timeline_turns WHERE owner_user_id = ? AND time >= ? AND time <= ?
             UNION
             SELECT DISTINCT iso_week FROM orca_dispatches WHERE owner_user_id = ? AND time >= ? AND time <= ?`,
          )
          .all(userId, startTs, endTs, userId, startTs, endTs) as { iso_week: string }[]
      ).map((r) => r.iso_week);

      deletedTurns = Number(
        db
          .prepare('DELETE FROM timeline_turns WHERE owner_user_id = ? AND time >= ? AND time <= ?')
          .run(userId, startTs, endTs).changes,
      );
      deletedOrca = Number(
        db
          .prepare('DELETE FROM orca_dispatches WHERE owner_user_id = ? AND time >= ? AND time <= ?')
          .run(userId, startTs, endTs).changes,
      );
      deletedWechat = Number(
        db
          .prepare('DELETE FROM wechat_milestones WHERE owner_user_id = ? AND time >= ? AND time <= ?')
          .run(userId, startTs, endTs).changes,
      );
      // Clear overlapping session_watermarks so user can re-upload that date range if needed
      db.prepare(
        'DELETE FROM session_watermarks WHERE owner_user_id = ? AND (ended_cn >= ? AND started_cn <= ?)',
      ).run(userId, startTs, endTs);

      for (const wk of affectedWeeks) {
        db.prepare(
          'DELETE FROM device_sealed_weeks WHERE iso_week = ? AND device_id IN (SELECT id FROM user_ingest_devices WHERE user_id = ?)',
        ).run(wk, userId);
      }
      pruneOrphanedUserMetadata(userId);
    } else if (input.mode === 'upload') {
      const logId = Number(input.uploadLogId || 0);
      if (!Number.isInteger(logId) || logId <= 0) {
        throw new Error('请指定有效的上传批次 ID');
      }
      const logRow = db
        .prepare('SELECT id, device_id, machine_code, added_turns, message FROM upload_logs WHERE id = ? AND user_id = ?')
        .get(logId, userId) as
        | { id: number; device_id?: string; machine_code?: string; added_turns?: number; message?: string }
        | undefined;
      if (!logRow) throw new Error('找不到该用户的指定上传记录');

      const taggedTurnCount = Number(
        (
          db
            .prepare('SELECT COUNT(*) as c FROM timeline_turns WHERE owner_user_id = ? AND upload_log_id = ?')
            .get(userId, logId) as { c?: number }
        ).c || 0,
      );
      const taggedOrcaCount = Number(
        (
          db
            .prepare('SELECT COUNT(*) as c FROM orca_dispatches WHERE owner_user_id = ? AND upload_log_id = ?')
            .get(userId, logId) as { c?: number }
        ).c || 0,
      );

      // Legacy fallback: uploads created before `upload_log_id` tracking have `upload_log_id IS NULL`.
      // Match them by `<userId>:<machineCode>:%` when no tagged rows exist for this upload batch.
      const useLegacyFallback = taggedTurnCount === 0 && taggedOrcaCount === 0 && Number(logRow.added_turns || 0) > 0;
      const legacyPrefix = `${userId}:${logRow.machine_code || 'default-machine'}:%`;

      const affectedWeeks = (
        useLegacyFallback
          ? db
              .prepare(
                `SELECT DISTINCT iso_week FROM timeline_turns WHERE owner_user_id = ? AND upload_log_id IS NULL AND id LIKE ?
                 UNION
                 SELECT DISTINCT iso_week FROM orca_dispatches WHERE owner_user_id = ? AND upload_log_id IS NULL AND id LIKE ?`,
              )
              .all(userId, legacyPrefix, userId, legacyPrefix)
          : db
              .prepare(
                `SELECT DISTINCT iso_week FROM timeline_turns WHERE owner_user_id = ? AND upload_log_id = ?
                 UNION
                 SELECT DISTINCT iso_week FROM orca_dispatches WHERE owner_user_id = ? AND upload_log_id = ?`,
              )
              .all(userId, logId, userId, logId)
      ).map((r) => String((r as { iso_week: string }).iso_week));

      const affectedSessions = (
        useLegacyFallback
          ? db
              .prepare(
                'SELECT DISTINCT session_id FROM timeline_turns WHERE owner_user_id = ? AND upload_log_id IS NULL AND id LIKE ?',
              )
              .all(userId, legacyPrefix)
          : db
              .prepare('SELECT DISTINCT session_id FROM timeline_turns WHERE owner_user_id = ? AND upload_log_id = ?')
              .all(userId, logId)
      ).map((r) => String((r as { session_id: string }).session_id));

      if (useLegacyFallback) {
        deletedTurns = Number(
          db
            .prepare('DELETE FROM timeline_turns WHERE owner_user_id = ? AND upload_log_id IS NULL AND id LIKE ?')
            .run(userId, legacyPrefix).changes,
        );
        deletedOrca = Number(
          db
            .prepare('DELETE FROM orca_dispatches WHERE owner_user_id = ? AND upload_log_id IS NULL AND id LIKE ?')
            .run(userId, legacyPrefix).changes,
        );
        db.prepare('DELETE FROM efficiency_snapshots WHERE owner_user_id = ?').run(userId);
        db.prepare('DELETE FROM device_efficiency_snapshots WHERE owner_user_id = ?').run(userId);
      } else {
        deletedTurns = Number(
          db.prepare('DELETE FROM timeline_turns WHERE owner_user_id = ? AND upload_log_id = ?').run(userId, logId)
            .changes,
        );
        deletedOrca = Number(
          db.prepare('DELETE FROM orca_dispatches WHERE owner_user_id = ? AND upload_log_id = ?').run(userId, logId)
            .changes,
        );
      }

      for (const sid of affectedSessions) {
        // session_id in timeline_turns may have `<machineCode>:` prefix; clear matching watermarks
        const rawSid = sid.includes(':') ? sid.slice(sid.indexOf(':') + 1) : sid;
        db.prepare('DELETE FROM session_watermarks WHERE owner_user_id = ? AND (session_id = ? OR session_id = ?)').run(
          userId,
          sid,
          rawSid,
        );
      }
      for (const wk of affectedWeeks) {
        db.prepare(
          'DELETE FROM device_sealed_weeks WHERE iso_week = ? AND device_id IN (SELECT id FROM user_ingest_devices WHERE user_id = ?)',
        ).run(wk, userId);
      }

      const prevMsg = String(logRow.message || '');
      const nextMsg = prevMsg.includes('[已清空]') ? prevMsg : `${prevMsg} [已清空]`;
      db.prepare("UPDATE upload_logs SET status = 'purged', message = ? WHERE id = ?").run(nextMsg, logId);
      pruneOrphanedUserMetadata(userId);
    } else {
      throw new Error('不支持的清理模式');
    }

    db.exec('COMMIT;');
  } catch (e) {
    db.exec('ROLLBACK;');
    throw e;
  }

  const label = u.display_name || u.username;
  const modeLabel =
    input.mode === 'all'
      ? '全部同步数据'
      : input.mode === 'range'
        ? `${input.startDate} ~ ${input.endDate} 时间段数据`
        : `上传批次 #${input.uploadLogId} 数据`;
  const extra =
    deletedPrompts || deletedFavorites ? `，优秀提示词 ${deletedPrompts} 条、个人收藏 ${deletedFavorites} 条` : '';
  return {
    ok: true,
    mode: input.mode,
    deletedTurns,
    deletedOrca,
    deletedWechat,
    deletedPrompts,
    deletedFavorites,
    message: `✅ 已清空「${label}」的${modeLabel}：删除对话 ${deletedTurns} 轮、Orca ${deletedOrca} 条、微信节点 ${deletedWechat} 条${extra}`,
  };
}
