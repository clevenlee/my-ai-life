import type { SharePeer, UserRole } from '@my-ai-life/shared';
import { getDb, nowCnStr } from '../db/sqlite.ts';

/**
 * List all active colleagues (excluding self) with bidirectional sharing flags.
 */
export function listSharePeers(currentUserId: string): SharePeer[] {
  const db = getDb();
  const users = db
    .prepare(
      `SELECT u.id, u.username, u.display_name, u.role,
              (SELECT COUNT(*) FROM timeline_turns t WHERE t.owner_user_id = u.id) as turn_count
       FROM users u
       WHERE u.status = 'active' AND u.id != ?
       ORDER BY u.role ASC, u.display_name ASC`,
    )
    .all(currentUserId) as Record<string, unknown>[];

  const sharedByMe = new Set(
    (
      db.prepare('SELECT viewer_user_id FROM user_shares WHERE owner_user_id = ?').all(currentUserId) as {
        viewer_user_id: string;
      }[]
    ).map((r) => r.viewer_user_id),
  );

  const sharedWithMe = new Set(
    (
      db.prepare('SELECT owner_user_id FROM user_shares WHERE viewer_user_id = ?').all(currentUserId) as {
        owner_user_id: string;
      }[]
    ).map((r) => r.owner_user_id),
  );

  return users.map((u) => {
    const id = String(u.id);
    return {
      id,
      username: String(u.username),
      displayName: String(u.display_name || u.username),
      role: (u.role === 'admin' ? 'admin' : 'member') as UserRole,
      sharedByMe: sharedByMe.has(id),
      sharedWithMe: sharedWithMe.has(id),
      turnCount: Number(u.turn_count || 0),
    };
  });
}

/**
 * Replace the current user's explicit share recipient list inside a transaction.
 */
export function updateMyShares(ownerUserId: string, viewerUserIds: string[]): SharePeer[] {
  const db = getDb();
  const validTargets = new Set(
    (
      db.prepare("SELECT id FROM users WHERE status = 'active' AND id != ?").all(ownerUserId) as { id: string }[]
    ).map((r) => r.id),
  );
  const filtered = [...new Set(viewerUserIds)].filter((id) => validTargets.has(id));
  const ts = nowCnStr();

  db.exec('BEGIN TRANSACTION;');
  try {
    db.prepare('DELETE FROM user_shares WHERE owner_user_id = ?').run(ownerUserId);
    const ins = db.prepare(
      'INSERT INTO user_shares(owner_user_id, viewer_user_id, created_at) VALUES (?, ?, ?)',
    );
    for (const vid of filtered) {
      ins.run(ownerUserId, vid, ts);
    }
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  return listSharePeers(ownerUserId);
}

/**
 * List all owners that `currentUserId` is authorized to view (always includes self first).
 */
export function listViewableOwners(currentUserId: string): {
  id: string;
  username: string;
  displayName: string;
  isSelf: boolean;
  turnCount: number;
}[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT u.id, u.username, u.display_name,
              (SELECT COUNT(*) FROM timeline_turns t WHERE t.owner_user_id = u.id) as turn_count
       FROM users u
       WHERE u.status = 'active'
         AND (u.id = ? OR u.id IN (SELECT owner_user_id FROM user_shares WHERE viewer_user_id = ?))
       ORDER BY CASE WHEN u.id = ? THEN 0 ELSE 1 END, turn_count DESC, u.display_name ASC`,
    )
    .all(currentUserId, currentUserId, currentUserId) as Record<string, unknown>[];

  return rows.map((r) => ({
    id: String(r.id),
    username: String(r.username),
    displayName: String(r.display_name || r.username),
    isSelf: String(r.id) === currentUserId,
    turnCount: Number(r.turn_count || 0),
  }));
}
