import crypto from 'node:crypto';
import type { UserIngestDevice } from '@my-ai-life/shared';
import { getDb, HttpError, nowCnStr, runInSavepoint } from '../db/sqlite.ts';
import { generateToken } from '../utils/crypto.ts';

function mapDevice(row: Record<string, unknown>, baseUrl: string): UserIngestDevice {
  const token = String(row.ingest_token || '');
  const machineCode = String(row.machine_code || '');
  return {
    id: String(row.id),
    userId: String(row.user_id),
    machineCode,
    label: String(row.label || ''),
    ingestToken: token,
    ingestUrl: `${baseUrl}/api/ingest/push?token=${encodeURIComponent(token)}&machine=${encodeURIComponent(machineCode)}`,
    boundFingerprint: row.bound_fingerprint ? String(row.bound_fingerprint) : null,
    boundHostname: row.bound_hostname ? String(row.bound_hostname) : null,
    boundPlatform: row.bound_platform ? String(row.bound_platform) : null,
    boundOsUser: row.bound_os_user ? String(row.bound_os_user) : null,
    status: row.status === 'revoked' ? 'revoked' : 'active',
    uploadCount: Number(row.upload_count || 0),
    lastUploadAt: row.last_upload_at ? String(row.last_upload_at) : null,
    createdAt: String(row.created_at || ''),
  };
}

export function listUserDevices(userId: string, baseUrl: string): UserIngestDevice[] {
  const db = getDb();
  let rows = db
    .prepare('SELECT * FROM user_ingest_devices WHERE user_id = ? ORDER BY created_at ASC')
    .all(userId) as Record<string, unknown>[];

  // Self-heal: guarantee every active user always has at least one default upload device
  if (rows.length === 0) {
    const u = db
      .prepare('SELECT id, ingest_token, created_at FROM users WHERE id = ?')
      .get(userId) as { id: string; ingest_token?: string; created_at?: string } | undefined;
    if (u) {
      const token = u.ingest_token || generateToken('mal_', 20);
      const devId = `dev_${u.id.replace(/^usr_/, '')}_def`;
      db.prepare(
        `INSERT OR IGNORE INTO user_ingest_devices(
          id, user_id, machine_code, label, ingest_token, status, created_at
        ) VALUES (?, ?, 'default-machine', '默认主设备', ?, 'active', ?)`,
      ).run(devId, u.id, token, u.created_at || nowCnStr());
      rows = db
        .prepare('SELECT * FROM user_ingest_devices WHERE user_id = ? ORDER BY created_at ASC')
        .all(userId) as Record<string, unknown>[];
    }
  }

  return rows.map((r) => mapDevice(r, baseUrl));
}

export function createUserDevice(
  userId: string,
  input: { machineCode: string; label?: string },
  baseUrl: string,
): UserIngestDevice {
  const db = getDb();
  const machineCode = input.machineCode.trim().toLowerCase();
  if (!/^[a-z0-9_.-]{2,32}$/.test(machineCode)) {
    throw new HttpError(400, '机器识别码须为 2-32 位小写字母、数字、短横线、下划线或点号（如 office-mac）');
  }

  const dup = db
    .prepare('SELECT id FROM user_ingest_devices WHERE user_id = ? AND machine_code = ?')
    .get(userId, machineCode) as { id?: string } | undefined;
  if (dup?.id) {
    throw new HttpError(400, `机器识别码「${machineCode}」已存在，请换一个名称`);
  }

  const id = `dev_${crypto.randomBytes(6).toString('hex')}`;
  const token = generateToken('mal_', 20);
  const ts = nowCnStr();

  db.prepare(
    `INSERT INTO user_ingest_devices(
      id, user_id, machine_code, label, ingest_token, status, created_at
    ) VALUES (?, ?, ?, ?, ?, 'active', ?)`,
  ).run(id, userId, machineCode, (input.label || machineCode).trim(), token, ts);

  const row = db.prepare('SELECT * FROM user_ingest_devices WHERE id = ?').get(id) as Record<string, unknown>;
  return mapDevice(row, baseUrl);
}

export function rotateDeviceToken(userId: string, deviceId: string, baseUrl: string): UserIngestDevice {
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM user_ingest_devices WHERE id = ? AND user_id = ?')
    .get(deviceId, userId) as Record<string, unknown> | undefined;
  if (!existing) throw new HttpError(404, '未找到该设备上传码');

  const newToken = generateToken('mal_', 20);
  runInSavepoint(db, 'rotate_device_token', () => {
    db.prepare("UPDATE user_ingest_devices SET ingest_token = ?, status = 'active' WHERE id = ? AND user_id = ?").run(
      newToken,
      deviceId,
      userId,
    );
    if (String(existing.machine_code || '') === 'default-machine') {
      db.prepare('UPDATE users SET ingest_token = ? WHERE id = ?').run(newToken, userId);
    }
  });
  const row = db.prepare('SELECT * FROM user_ingest_devices WHERE id = ?').get(deviceId) as Record<string, unknown>;
  return mapDevice(row, baseUrl);
}

export function unbindDeviceFingerprint(userId: string, deviceId: string, baseUrl: string): UserIngestDevice {
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM user_ingest_devices WHERE id = ? AND user_id = ?')
    .get(deviceId, userId) as Record<string, unknown> | undefined;
  if (!existing) throw new HttpError(404, '未找到该设备上传码');

  db.prepare(
    `UPDATE user_ingest_devices
     SET bound_fingerprint = NULL, bound_hostname = NULL, bound_platform = NULL, bound_os_user = NULL
     WHERE id = ? AND user_id = ?`,
  ).run(deviceId, userId);

  const row = db.prepare('SELECT * FROM user_ingest_devices WHERE id = ?').get(deviceId) as Record<string, unknown>;
  return mapDevice(row, baseUrl);
}

export function deleteUserDevice(userId: string, deviceId: string): boolean {
  const db = getDb();
  return runInSavepoint(db, 'delete_user_device', () => {
    const existing = db
      .prepare('SELECT id, machine_code, ingest_token FROM user_ingest_devices WHERE id = ? AND user_id = ?')
      .get(deviceId, userId) as { id: string; machine_code: string; ingest_token: string } | undefined;
    if (!existing) return false;

    const res = db.prepare('DELETE FROM user_ingest_devices WHERE id = ? AND user_id = ?').run(deviceId, userId);
    if (Number(res.changes) <= 0) return false;

    const userRow = db
      .prepare('SELECT ingest_token FROM users WHERE id = ?')
      .get(userId) as { ingest_token?: string } | undefined;
    if (
      String(existing.machine_code || '') === 'default-machine' ||
      (userRow?.ingest_token && userRow.ingest_token === existing.ingest_token)
    ) {
      const rotatedToken = generateToken('mal_', 20);
      db.prepare('UPDATE users SET ingest_token = ? WHERE id = ?').run(rotatedToken, userId);
    }
    return true;
  });
}
