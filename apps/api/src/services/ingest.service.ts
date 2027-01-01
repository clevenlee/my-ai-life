import crypto from 'node:crypto';
import { getDb, HttpError, nowCnStr } from '../db/sqlite.ts';
import type { UserRole } from '@my-ai-life/shared';
import { redactSensitiveText } from '../utils/privacy.ts';
import { mergeDeviceEfficiencySnapshots } from './efficiency.service.ts';

export class MachineMismatchError extends Error {
  public readonly code = 'MACHINE_MISMATCH';
  public readonly statusCode = 409;
  public readonly details: Record<string, unknown>;

  constructor(message: string, details: Record<string, unknown>) {
    super(message);
    this.details = details;
  }
}

export interface MachineIdentity {
  machineParam?: string;
  machineFingerprint?: string;
  sourceHost?: string;
  platform?: string;
  osUser?: string;
}

export interface IngestTurnInput {
  id: string;
  session_id: string;
  repo: string;
  agent: string;
  mode: string;
  iso_week: string;
  time: string;
  end_time: string;
  duration: string;
  duration_sec: number;
  importance: 'major' | 'minor';
  is_raw_prompt_nav: boolean;
  outline_text: string;
  title: string;
  prompt: string;
  output: string;
  prompt_chars: number;
  output_chars: number;
  tool_calls: number;
  work_type: string;
  turn_index?: number;
  is_correction?: number | boolean;
  redacted_count?: number;
}

export interface IngestOrcaInput {
  id: string;
  parent_turn_id: string | null;
  repo: string;
  run_id: string;
  iso_week: string;
  time: string;
  end_time: string;
  duration: string;
  duration_min: number;
  title: string;
  status: string;
  assignee_handle: string;
  prompt: string;
  output: string;
  prompt_chars: number;
  output_chars: number;
  verdict: string;
  verdict_label: string;
  reason: string;
}

export interface IngestPushPayload {
  sourceHost?: string;
  machineFingerprint?: string;
  platform?: string;
  osUser?: string;
  mode?: 'incremental' | 'rebuild';
  projects?: { id: string; label?: string; local_path?: string }[];
  weeks?: { iso_week: string; monday: string; sunday: string; sealed?: boolean }[];
  turns?: IngestTurnInput[];
  orca_dispatches?: IngestOrcaInput[];
  session_watermarks?: Record<
    string,
    {
      repo: string;
      agent: string;
      mode: string;
      child_count?: number;
      started_cn?: string;
      ended_cn?: string;
      message_count?: number;
      extracted_turns?: number;
      native_mtime?: number;
    }
  >;
  efficiency?: Record<string, unknown>;
}

interface ResolvedDeviceAuth {
  userId: string;
  username: string;
  displayName: string;
  role: UserRole;
  deviceId: string;
  machineCode: string;
  boundFingerprint: string | null;
  boundHostname: string | null;
  boundPlatform: string | null;
  boundOsUser: string | null;
}

/**
 * Read-only token validation with zero DB writes (used before reading large 64MB request bodies).
 */
export function validateIngestTokenReadOnly(token: string): void {
  const clean = (token || '').trim();
  if (!clean) throw new HttpError(401, '缺少授权 Token');
  const db = getDb();

  const devRow = db
    .prepare(
      `SELECT 1 as ok
       FROM user_ingest_devices d
       JOIN users u ON u.id = d.user_id
       WHERE d.ingest_token = ? AND d.status = 'active' AND u.status = 'active'`,
    )
    .get(clean) as { ok?: number } | undefined;
  if (devRow?.ok) return;

  const userRow = db
    .prepare("SELECT 1 as ok FROM users WHERE ingest_token = ? AND status = 'active'")
    .get(clean) as { ok?: number } | undefined;
  if (userRow?.ok) return;

  throw new HttpError(401, '授权 Token 无效、已重置或账号未激活');
}

function buildCrossSourceKey(agent: string, repo: string, time: string, prompt: string): string | null {
  const normPrompt = String(prompt || '').trim();
  if (normPrompt.length < 8) return null;
  const promptHash = crypto.createHash('sha256').update(normPrompt).digest('hex');
  const normAgent = String(agent || 'codex').trim().toLowerCase();
  const normRepo = (String(repo || 'unknown').trim() || 'unknown').toLowerCase();
  const minuteBucket = String(time || '').slice(0, 16);
  return `${normAgent}\0${normRepo}\0${minuteBucket}\0${promptHash}`;
}

export function resolveUserByIngestToken(token: string): {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
} {
  const auth = resolveDeviceByToken(token);
  return {
    id: auth.userId,
    username: auth.username,
    displayName: auth.displayName,
    role: auth.role,
  };
}

function resolveDeviceByToken(token: string): ResolvedDeviceAuth {
  const clean = (token || '').trim();
  if (!clean) throw new HttpError(401, '缺少授权 Token');
  const db = getDb();

  // 1. Primary lookup in multi-machine `user_ingest_devices`
  const devRow = db
    .prepare(
      `SELECT d.id as device_id, d.machine_code, d.bound_fingerprint, d.bound_hostname,
              d.bound_platform, d.bound_os_user, u.id as user_id, u.username, u.display_name, u.role
       FROM user_ingest_devices d
       JOIN users u ON u.id = d.user_id
       WHERE d.ingest_token = ? AND d.status = 'active' AND u.status = 'active'`,
    )
    .get(clean) as Record<string, unknown> | undefined;

  if (devRow) {
    return {
      userId: String(devRow.user_id),
      username: String(devRow.username),
      displayName: String(devRow.display_name || devRow.username),
      role: (devRow.role === 'admin' ? 'admin' : 'member') as UserRole,
      deviceId: String(devRow.device_id),
      machineCode: String(devRow.machine_code),
      boundFingerprint: devRow.bound_fingerprint ? String(devRow.bound_fingerprint) : null,
      boundHostname: devRow.bound_hostname ? String(devRow.bound_hostname) : null,
      boundPlatform: devRow.bound_platform ? String(devRow.bound_platform) : null,
      boundOsUser: devRow.bound_os_user ? String(devRow.bound_os_user) : null,
    };
  }

  // 2. Fallback to legacy single `users.ingest_token`
  const userRow = db
    .prepare("SELECT id, username, display_name, role FROM users WHERE ingest_token = ? AND status = 'active'")
    .get(clean) as { id: string; username: string; display_name: string; role: string } | undefined;

  if (!userRow) {
    throw new HttpError(401, '授权 Token 无效、已重置或账号未激活');
  }

  const defDevId = `dev_${userRow.id.replace(/^usr_/, '')}_def`;
  db.prepare(
    `INSERT OR IGNORE INTO user_ingest_devices(
      id, user_id, machine_code, label, ingest_token, status, created_at
    ) VALUES (?, ?, 'default-machine', '默认主设备', ?, 'active', ?)`,
  ).run(defDevId, userRow.id, clean, nowCnStr());

  // Always re-SELECT the default device row so an existing bound_fingerprint is NEVER bypassed
  const existingDef = db
    .prepare(
      `SELECT id, machine_code, bound_fingerprint, bound_hostname, bound_platform, bound_os_user
       FROM user_ingest_devices
       WHERE id = ? OR (user_id = ? AND machine_code = 'default-machine')
       LIMIT 1`,
    )
    .get(defDevId, userRow.id) as Record<string, unknown> | undefined;

  return {
    userId: userRow.id,
    username: userRow.username,
    displayName: userRow.display_name || userRow.username,
    role: (userRow.role === 'admin' ? 'admin' : 'member') as UserRole,
    deviceId: existingDef ? String(existingDef.id) : defDevId,
    machineCode: existingDef ? String(existingDef.machine_code || 'default-machine') : 'default-machine',
    boundFingerprint: existingDef?.bound_fingerprint ? String(existingDef.bound_fingerprint) : null,
    boundHostname: existingDef?.bound_hostname ? String(existingDef.bound_hostname) : null,
    boundPlatform: existingDef?.bound_platform ? String(existingDef.bound_platform) : null,
    boundOsUser: existingDef?.bound_os_user ? String(existingDef.bound_os_user) : null,
  };
}

/**
 * Verify hardware fingerprint binding to detect and block wrong-machine upload mistakes!
 */
function verifyOrBindMachine(auth: ResolvedDeviceAuth, meta: MachineIdentity): void {
  const db = getDb();
  const ts = nowCnStr();

  // Check explicit `?machine=` URL mismatch if provided
  if (meta.machineParam && meta.machineParam.trim().toLowerCase() !== auth.machineCode.toLowerCase()) {
    const msg = `⚠️ 上报地址中的机器识别码「${meta.machineParam}」与该 Token 所属设备「${auth.machineCode}」不一致，请核对上传地址！`;
    db.prepare(
      `INSERT INTO upload_logs(
        user_id, device_id, machine_code, source_host, mode, status, message, created_at
      ) VALUES (?, ?, ?, ?, 'incremental', 'blocked_mismatch', ?, ?)`,
    ).run(auth.userId, auth.deviceId, auth.machineCode, meta.sourceHost || '', msg, ts);
    throw new MachineMismatchError(msg, {
      expectedMachineCode: auth.machineCode,
      receivedMachineCode: meta.machineParam,
    });
  }

  const fp = (meta.machineFingerprint || '').trim();
  if (!fp) return;

  if (!auth.boundFingerprint) {
    // Conditional first-time binding to prevent concurrent TOCTOU overwrite
    const bindRes = db
      .prepare(
        `UPDATE user_ingest_devices
         SET bound_fingerprint = ?, bound_hostname = ?, bound_platform = ?, bound_os_user = ?
         WHERE id = ? AND (bound_fingerprint IS NULL OR bound_fingerprint = '')`,
      )
      .run(fp, meta.sourceHost || '', meta.platform || '', meta.osUser || '', auth.deviceId);
    if (Number(bindRes.changes) > 0) {
      auth.boundFingerprint = fp;
      auth.boundHostname = meta.sourceHost || '';
      auth.boundPlatform = meta.platform || '';
      auth.boundOsUser = meta.osUser || '';
      return;
    }
    // Re-read in case another request concurrently bound this device
    const latest = db
      .prepare('SELECT bound_fingerprint, bound_hostname, bound_platform, bound_os_user FROM user_ingest_devices WHERE id = ?')
      .get(auth.deviceId) as Record<string, unknown> | undefined;
    auth.boundFingerprint = latest?.bound_fingerprint ? String(latest.bound_fingerprint) : null;
    auth.boundHostname = latest?.bound_hostname ? String(latest.bound_hostname) : null;
    auth.boundPlatform = latest?.bound_platform ? String(latest.bound_platform) : null;
    auth.boundOsUser = latest?.bound_os_user ? String(latest.bound_os_user) : null;
    if (!auth.boundFingerprint || auth.boundFingerprint === fp) {
      return;
    }
  }

  if (auth.boundFingerprint !== fp) {
    const boundDesc = `${auth.boundHostname || '未知主机'} (${auth.boundPlatform || '未知系统'})`;
    const actualDesc = `${meta.sourceHost || '未知主机'} (${meta.platform || '未知系统'})`;
    const msg = `⚠️ 检测到机器用错！当前上传码「${auth.machineCode}」已绑定到机器「${boundDesc}」，但本次运行来自另一台机器「${actualDesc}」。为防止多机水位线串台，已自动拦截！请登录网页端「📤 上传数据」为本机新建专属上传码，或先解绑原机器。`;

    db.prepare(
      `INSERT INTO upload_logs(
        user_id, device_id, machine_code, source_host, mode, status, message, created_at
      ) VALUES (?, ?, ?, ?, 'incremental', 'blocked_mismatch', ?, ?)`,
    ).run(auth.userId, auth.deviceId, auth.machineCode, meta.sourceHost || '', msg, ts);

    throw new MachineMismatchError(msg, {
      machineCode: auth.machineCode,
      boundHostname: auth.boundHostname,
      boundPlatform: auth.boundPlatform,
      incomingHostname: meta.sourceHost || '',
      incomingPlatform: meta.platform || '',
    });
  }
}

/**
 * Return this specific device's sealed weeks & session watermarks (checks machine fingerprint FIRST!).
 */
export function getIngestWatermark(
  token: string,
  meta: MachineIdentity = {},
): {
  user: { id: string; username: string; displayName: string };
  device: { id: string; machineCode: string; boundHostname: string | null };
  sealedWeeks: string[];
  sessionWatermarks: Record<string, { messageCount: number; nativeMtime: number; endedCn: string }>;
} {
  const auth = resolveDeviceByToken(token);
  verifyOrBindMachine(auth, meta);
  const db = getDb();

  const sealedWeeks = (
    db.prepare('SELECT iso_week FROM device_sealed_weeks WHERE device_id = ?').all(auth.deviceId) as {
      iso_week: string;
    }[]
  ).map((r) => r.iso_week);

  const sessionWatermarks: Record<string, { messageCount: number; nativeMtime: number; endedCn: string }> = {};
  for (const r of db
    .prepare(
      `SELECT session_id, message_count, native_mtime, ended_cn
       FROM session_watermarks
       WHERE owner_user_id = ? AND (device_id = ? OR device_id = '')`,
    )
    .all(auth.userId, auth.deviceId) as {
    session_id: string;
    message_count: number;
    native_mtime: number;
    ended_cn: string;
  }[]) {
    sessionWatermarks[r.session_id] = {
      messageCount: Number(r.message_count || 0),
      nativeMtime: Number(r.native_mtime || 0),
      endedCn: String(r.ended_cn || ''),
    };
  }

  return {
    user: { id: auth.userId, username: auth.username, displayName: auth.displayName },
    device: { id: auth.deviceId, machineCode: auth.machineCode, boundHostname: auth.boundHostname },
    sealedWeeks,
    sessionWatermarks,
  };
}

/**
 * Incrementally ingest turns, Orca dispatches, projects, weeks, and efficiency snapshots for this user+device.
 */
export function pushIncrementalIngest(
  token: string,
  payload: IngestPushPayload,
  machineParam?: string,
): Record<string, unknown> {
  const t0 = Date.now();
  const auth = resolveDeviceByToken(token);
  verifyOrBindMachine(auth, {
    machineParam,
    machineFingerprint: payload.machineFingerprint,
    sourceHost: payload.sourceHost,
    platform: payload.platform,
    osUser: payload.osUser,
  });

  const db = getDb();
  const ts = nowCnStr();
  const rebuild = payload.mode === 'rebuild';
  const sourceHost = String(payload.sourceHost || auth.boundHostname || 'unknown-host').slice(0, 120);

  // Per-device sealed weeks so Machine A never blocks Machine B!
  const sealedWeeks = rebuild
    ? new Set<string>()
    : new Set(
        (
          db.prepare('SELECT iso_week FROM device_sealed_weeks WHERE device_id = ?').all(auth.deviceId) as {
            iso_week: string;
          }[]
        ).map((r) => r.iso_week),
      );

  const existingTurnIds = new Set(
    (db.prepare('SELECT id FROM timeline_turns WHERE owner_user_id = ?').all(auth.userId) as { id: string }[]).map(
      (r) => r.id,
    ),
  );
  const incomingTurns = payload.turns || [];
  const incomingCrossBuckets = new Set<string>();
  for (const t of incomingTurns) {
    if (!t.id || !t.time) continue;
    const normAgent = String(t.agent || 'codex').trim().toLowerCase();
    const normRepo = (String(t.repo || 'unknown').trim() || 'unknown').toLowerCase();
    incomingCrossBuckets.add(`${normAgent}\0${normRepo}\0${String(t.time).slice(0, 16)}`);
  }

  const existingTurnSig = new Map<string, string>();
  const existingCrossSourceSig = new Map<string, string>();
  for (const r of db
    .prepare('SELECT id, session_id, repo, agent, time, prompt FROM timeline_turns WHERE owner_user_id = ?')
    .all(auth.userId) as { id: string; session_id: string; repo: string; agent: string; time: string; prompt: string }[]) {
    existingTurnSig.set(`${r.session_id}\0${r.time}\0${r.prompt}`, r.id);
    if (incomingCrossBuckets.size > 0) {
      const bucket = `${String(r.agent || 'codex').trim().toLowerCase()}\0${(String(r.repo || 'unknown').trim() || 'unknown').toLowerCase()}\0${String(r.time || '').slice(0, 16)}`;
      if (incomingCrossBuckets.has(bucket)) {
        const ck = buildCrossSourceKey(r.agent, r.repo, r.time, r.prompt);
        if (ck) existingCrossSourceSig.set(ck, r.id);
      }
    }
  }
  const existingOrcaIds = new Set(
    (db.prepare('SELECT id FROM orca_dispatches WHERE owner_user_id = ?').all(auth.userId) as { id: string }[]).map(
      (r) => r.id,
    ),
  );
  const existingOrcaSig = new Map<string, string>();
  for (const r of db
    .prepare('SELECT id, run_id, time, title FROM orca_dispatches WHERE owner_user_id = ?')
    .all(auth.userId) as { id: string; run_id: string; time: string; title: string }[]) {
    if (r.run_id && r.time) {
      existingOrcaSig.set(`${r.run_id}\0${r.time}\0${r.title}`, r.id);
    }
  }

  // Scope IDs by user + machineCode so two machines of the same user NEVER collide on local session IDs!
  const prefix = `${auth.userId}:${auth.machineCode}:`;
  const scopedId = (rawId: string): string => (rawId.startsWith(prefix) ? rawId : `${prefix}${rawId}`);

  let addedTurns = 0;
  let updatedTurns = 0;
  let addedOrca = 0;
  const skippedWeeks = new Set<string>();

  db.exec('BEGIN TRANSACTION;');
  try {
    // Pre-create upload_logs row to obtain batch uploadLogId for per-upload rollback/cleanup
    const logInsert = db
      .prepare(
        `INSERT INTO upload_logs(
          user_id, device_id, machine_code, source_host, mode, status, message, created_at
        ) VALUES (?, ?, ?, ?, ?, 'running', '', ?)`,
      )
      .run(auth.userId, auth.deviceId, auth.machineCode, sourceHost, rebuild ? 'rebuild' : 'incremental', ts);
    const uploadLogId = Number(logInsert.lastInsertRowid);

    const upsertProj = db.prepare(
      `INSERT INTO projects(owner_user_id, id, label, local_path, sort_order)
       VALUES (?, ?, ?, ?, 50)
       ON CONFLICT(owner_user_id, id) DO UPDATE SET
         label = COALESCE(NULLIF(excluded.label, ''), projects.label),
         local_path = COALESCE(NULLIF(excluded.local_path, ''), projects.local_path)`,
    );
    for (const p of payload.projects || []) {
      const pid = String(p.id || '').trim();
      if (!pid) continue;
      upsertProj.run(auth.userId, pid, (p.label || pid).trim() || pid, p.local_path || '');
    }

    const upsertTurn = db.prepare(
      `INSERT INTO timeline_turns(
        id, owner_user_id, upload_log_id, session_id, repo, agent, mode, iso_week, time, end_time,
        duration, duration_sec, importance, is_raw_prompt_nav, outline_text, title,
        prompt, output, prompt_chars, output_chars, tool_calls, work_type,
        turn_index, is_correction, redacted_count
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        upload_log_id = excluded.upload_log_id,
        mode = excluded.mode,
        end_time = excluded.end_time,
        duration = excluded.duration,
        duration_sec = excluded.duration_sec,
        importance = excluded.importance,
        outline_text = excluded.outline_text,
        title = excluded.title,
        prompt = excluded.prompt,
        output = excluded.output,
        prompt_chars = excluded.prompt_chars,
        output_chars = excluded.output_chars,
        tool_calls = excluded.tool_calls,
        work_type = excluded.work_type,
        turn_index = excluded.turn_index,
        is_correction = excluded.is_correction,
        redacted_count = MAX(timeline_turns.redacted_count, excluded.redacted_count)`,
    );

    const seenRepos = new Set<string>();
    const resolvedTurnIdMap = new Map<string, string>();
    for (const t of payload.turns || []) {
      if (!t.id || !t.time) continue;
      if (sealedWeeks.has(t.iso_week) && !rebuild) {
        skippedWeeks.add(t.iso_week);
        continue;
      }
      // Normalize repo consistently BEFORE seenRepos & cross-source dedup
      const repo = String(t.repo || 'unknown').trim() || 'unknown';
      const agent = String(t.agent || 'codex').trim() || 'codex';
      // Server-side defense-in-depth secret & PII redaction
      const redPrompt = redactSensitiveText(t.prompt || '');
      const redOutput = redactSensitiveText(t.output || '');
      const redTitle = redactSensitiveText(t.title || '');
      const redOutline = redactSensitiveText(t.outline_text || t.title || '');
      const safePrompt = redPrompt.text;
      const safeOutput = redOutput.text;
      const safeTitle = redTitle.text;
      const safeOutline = redOutline.text;
      const totalRedacted = Number(t.redacted_count || 0) + redPrompt.count + redOutput.count;

      const scopedSessionId = `${auth.machineCode}:${t.session_id || ''}`;
      const sigKey = `${scopedSessionId}\0${t.time}\0${safePrompt}`;
      const crossKey = buildCrossSourceKey(agent, repo, t.time, safePrompt);
      const tid = existingTurnSig.get(sigKey) || (crossKey ? existingCrossSourceSig.get(crossKey) : undefined) || scopedId(t.id);
      const isNew = !existingTurnIds.has(tid);
      resolvedTurnIdMap.set(t.id, tid);
      resolvedTurnIdMap.set(scopedId(t.id), tid);
      seenRepos.add(repo);
      upsertTurn.run(
        tid,
        auth.userId,
        uploadLogId,
        scopedSessionId,
        repo,
        agent,
        t.mode || 'direct',
        t.iso_week,
        t.time,
        t.end_time || t.time,
        t.duration || '',
        Number(t.duration_sec || 0),
        t.importance === 'major' ? 'major' : 'minor',
        t.is_raw_prompt_nav ? 1 : 0,
        safeOutline,
        safeTitle,
        safePrompt,
        safeOutput,
        safePrompt.length,
        safeOutput.length,
        Number(t.tool_calls || 0),
        t.work_type || '功能实现',
        Number(t.turn_index || 0),
        t.is_correction ? 1 : 0,
        totalRedacted,
      );
      if (isNew) {
        addedTurns += 1;
        existingTurnIds.add(tid);
        existingTurnSig.set(sigKey, tid);
        if (crossKey) existingCrossSourceSig.set(crossKey, tid);
      } else {
        updatedTurns += 1;
      }
    }

    for (const r of seenRepos) {
      upsertProj.run(auth.userId, r, r, '');
    }

    const upsertOrca = db.prepare(
      `INSERT INTO orca_dispatches(
        id, owner_user_id, upload_log_id, parent_turn_id, repo, run_id, iso_week, time, end_time,
        duration, duration_min, title, status, assignee_handle,
        prompt, output, prompt_chars, output_chars, verdict, verdict_label, reason
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        upload_log_id = excluded.upload_log_id,
        parent_turn_id = excluded.parent_turn_id,
        status = excluded.status,
        end_time = excluded.end_time,
        duration = excluded.duration,
        duration_min = excluded.duration_min,
        output = excluded.output,
        output_chars = excluded.output_chars`,
    );
    for (const c of payload.orca_dispatches || []) {
      if (!c.id || !c.time) continue;
      if (sealedWeeks.has(c.iso_week) && !rebuild) {
        skippedWeeks.add(c.iso_week);
        continue;
      }
      const orcaRepo = String(c.repo || 'unknown').trim() || 'unknown';
      const safeOrcaTitle = redactSensitiveText(c.title || '').text;
      const safeOrcaPrompt = redactSensitiveText(c.prompt || '').text;
      const safeOrcaOutput = redactSensitiveText(c.output || '').text;
      const orcaSigKey = c.run_id ? `${c.run_id}\0${c.time}\0${safeOrcaTitle}` : '';
      const cid = (orcaSigKey && existingOrcaSig.get(orcaSigKey)) || scopedId(c.id);
      const pid = c.parent_turn_id
        ? resolvedTurnIdMap.get(c.parent_turn_id) ||
          resolvedTurnIdMap.get(scopedId(c.parent_turn_id)) ||
          scopedId(c.parent_turn_id)
        : null;
      const isNew = !existingOrcaIds.has(cid);
      upsertOrca.run(
        cid,
        auth.userId,
        uploadLogId,
        pid,
        orcaRepo,
        c.run_id || '',
        c.iso_week,
        c.time,
        c.end_time || c.time,
        c.duration || '',
        Number(c.duration_min || 0),
        safeOrcaTitle,
        c.status || 'completed',
        c.assignee_handle || 'antigravity',
        safeOrcaPrompt,
        safeOrcaOutput,
        safeOrcaPrompt.length,
        safeOrcaOutput.length,
        c.verdict || 'agy_fit',
        c.verdict_label || '',
        c.reason || '',
      );
      if (isNew) {
        addedOrca += 1;
        existingOrcaIds.add(cid);
        if (orcaSigKey) existingOrcaSig.set(orcaSigKey, cid);
      }
    }

    // Update user-level visible weeks AND per-device sealed weeks
    const upsertWeek = db.prepare(
      `INSERT INTO weeks(owner_user_id, iso_week, monday, sunday, sealed, sealed_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(owner_user_id, iso_week) DO UPDATE SET
         monday = excluded.monday,
         sunday = excluded.sunday`,
    );
    const upsertDevSealed = db.prepare(
      'INSERT OR IGNORE INTO device_sealed_weeks(device_id, iso_week, sealed_at) VALUES (?, ?, ?)',
    );
    for (const w of payload.weeks || []) {
      if (!w.iso_week) continue;
      const s = w.sealed ? 1 : 0;
      upsertWeek.run(auth.userId, w.iso_week, w.monday, w.sunday, s, s ? ts : null);
      if (s) {
        upsertDevSealed.run(auth.deviceId, w.iso_week, ts);
      }
    }

    const upsertSw = db.prepare(
      `INSERT INTO session_watermarks(
        owner_user_id, session_id, device_id, repo, agent, mode, child_count, started_cn, ended_cn,
        message_count, extracted_turns, native_mtime, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(owner_user_id, session_id) DO UPDATE SET
        device_id = excluded.device_id,
        child_count = excluded.child_count,
        ended_cn = excluded.ended_cn,
        message_count = excluded.message_count,
        extracted_turns = excluded.extracted_turns,
        native_mtime = excluded.native_mtime,
        updated_at = excluded.updated_at`,
    );
    for (const [sid, sw] of Object.entries(payload.session_watermarks || {})) {
      upsertSw.run(
        auth.userId,
        sid,
        auth.deviceId,
        sw.repo || 'unknown',
        sw.agent || 'codex',
        sw.mode || 'direct',
        Number(sw.child_count || 0),
        sw.started_cn || '',
        sw.ended_cn || '',
        Number(sw.message_count || 0),
        Number(sw.extracted_turns || 0),
        Number(sw.native_mtime || 0),
        ts,
      );
    }

    const upsertDevEff = db.prepare(
      `INSERT INTO device_efficiency_snapshots(owner_user_id, device_id, section_key, payload_json, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(owner_user_id, device_id, section_key) DO UPDATE SET
         payload_json = excluded.payload_json,
         updated_at = excluded.updated_at`,
    );
    let hasEffUpdate = false;
    for (const key of [
      'codex_direct_vs_subagent',
      'antigravity_swarm',
      'orca_cross_harness',
      'orca_bot_orchestration',
    ]) {
      if (payload.efficiency && payload.efficiency[key]) {
        upsertDevEff.run(auth.userId, auth.deviceId, key, JSON.stringify(payload.efficiency[key]), ts);
        hasEffUpdate = true;
      }
    }
    if (hasEffUpdate) {
      mergeDeviceEfficiencySnapshots(auth.userId);
    }

    db.prepare(
      'UPDATE user_ingest_devices SET upload_count = upload_count + 1, last_upload_at = ? WHERE id = ?',
    ).run(ts, auth.deviceId);

    const durSec = Math.round(((Date.now() - t0) / 1000) * 100) / 100;
    const msg = `远程上传成功（${auth.displayName} · 机器 ${auth.machineCode}）：新增 ${addedTurns} 轮对话、更新 ${updatedTurns} 轮、新增 ${addedOrca} 次 Orca，跳过 ${skippedWeeks.size} 个已封存周（${durSec}s）`;

    db.prepare(
      `UPDATE upload_logs
       SET status = 'completed', added_turns = ?, updated_turns = ?, added_orca = ?,
           sealed_weeks_skipped = ?, duration_sec = ?, message = ?
       WHERE id = ?`,
    ).run(addedTurns, updatedTurns, addedOrca, skippedWeeks.size, durSec, msg, uploadLogId);

    db.exec('COMMIT;');
    return {
      status: 'completed',
      uploadLogId,
      owner: auth.username,
      machineCode: auth.machineCode,
      addedTurns,
      updatedTurns,
      addedOrca,
      sealedWeeksSkipped: skippedWeeks.size,
      durationSec: durSec,
      message: msg,
    };
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch (rbErr) {
      console.warn('[ingest] transaction rollback failed:', rbErr);
    }
    const durSec = Math.round(((Date.now() - t0) / 1000) * 100) / 100;
    const errMsg = err instanceof Error ? err.message : String(err);
    try {
      db.prepare(
        `INSERT INTO upload_logs(
          user_id, device_id, machine_code, source_host, mode, status, duration_sec, message, created_at
        ) VALUES (?, ?, ?, ?, ?, 'failed', ?, ?, ?)`,
      ).run(auth.userId, auth.deviceId, auth.machineCode, sourceHost, rebuild ? 'rebuild' : 'incremental', durSec, errMsg, ts);
    } catch (logErr) {
      console.warn('[ingest] failed to record failed upload_logs entry:', logErr);
    }
    throw err;
  }
}
