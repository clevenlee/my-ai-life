import crypto from 'node:crypto';
import type {
  ArenaCoachingReport,
  ArenaDimensionScore,
  ArenaLeaderboardEntry,
  ArenaLeaderboardResponse,
  ArenaMyCoachingResponse,
  ArenaOffHoursTurn,
  ArenaPendingItem,
  ArenaPendingResponse,
  ArenaPeriodSummary,
  ArenaPeriodType,
  ArenaReportsSubmitResponse,
  ArenaSourceDigestResponse,
  ArenaSourceDigestTurn,
  ArenaTier,
  ArenaUserSourceDigest,
  UserRole,
} from '@my-ai-life/shared';
import { getDb, HttpError, nowCnStr, parseJsonSafe, runInSavepoint } from '../db/sqlite.ts';
import { redactSensitiveText } from '../utils/privacy.ts';

const VALID_PERIOD_TYPES: ArenaPeriodType[] = ['day', 'week', 'month'];
const VALID_TIERS: ArenaTier[] = ['S', 'A', 'B', 'C'];

export function normalizePeriodType(raw?: string | null): ArenaPeriodType {
  const val = String(raw || 'day').trim().toLowerCase();
  if (VALID_PERIOD_TYPES.includes(val as ArenaPeriodType)) {
    return val as ArenaPeriodType;
  }
  throw new HttpError(400, '无效的 period_type（仅支持 day / week / month）');
}

function monthEnd(ym: string): string {
  const [y, m] = ym.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${ym}-${String(last).padStart(2, '0')}`;
}

function isoWeekRange(isoWeek: string): [string, string] {
  const m = isoWeek.match(/^(\d{4})-W(\d{2})$/);
  if (!m) throw new HttpError(400, `无效的周标识: ${isoWeek}（应为 YYYY-Www）`);
  const year = Number(m[1]);
  const week = Number(m[2]);
  if (week < 1 || week > 53) {
    throw new HttpError(400, `无效的周标识: ${isoWeek}（周数须在 01~53 之间）`);
  }
  // Jan 4 is always in ISO week 1
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const jan4Dow = (jan4.getUTCDay() + 6) % 7; // Mon=0 .. Sun=6
  const week1Mon = new Date(jan4.getTime() - jan4Dow * 86400_000);
  const mon = new Date(week1Mon.getTime() + (week - 1) * 7 * 86400_000);
  const thu = new Date(mon.getTime() + 3 * 86400_000);
  if (thu.getUTCFullYear() !== year) {
    throw new HttpError(400, `无效的周标识: ${isoWeek}（${year} 年不存在第 ${String(week).padStart(2, '0')} 周）`);
  }
  const sun = new Date(mon.getTime() + 6 * 86400_000);
  return [mon.toISOString().slice(0, 10), sun.toISOString().slice(0, 10)];
}

export function resolvePeriodDateRange(periodType: ArenaPeriodType, periodKey: string): [string, string] {
  const key = String(periodKey || '').trim();
  if (periodType === 'day') {
    const dm = key.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!dm) {
      throw new HttpError(400, `无效的日标识: ${key}（应为 YYYY-MM-DD）`);
    }
    const y = Number(dm[1]);
    const mo = Number(dm[2]);
    const d = Number(dm[3]);
    const dt = new Date(Date.UTC(y, mo - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() + 1 !== mo || dt.getUTCDate() !== d) {
      throw new HttpError(400, `无效的日期: ${key}`);
    }
    return [key, key];
  }
  if (periodType === 'week') {
    return isoWeekRange(key);
  }
  const mm = key.match(/^(\d{4})-(\d{2})$/);
  if (!mm || Number(mm[2]) < 1 || Number(mm[2]) > 12) {
    throw new HttpError(400, `无效的月标识: ${key}（应为 YYYY-MM）`);
  }
  return [`${key}-01`, monthEnd(key)];
}

function daysAgoCnDate(days: number): string {
  const cnMs = Date.now() + 8 * 3600_000 - Math.max(0, days) * 86400_000;
  return new Date(cnMs).toISOString().slice(0, 10);
}

function dayOfWeekFromCnDate(dateStr: string): number {
  const [y, m, d] = dateStr.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0=Sun .. 6=Sat
}

function isOffHours(cnTimeStr: string): boolean {
  const datePart = cnTimeStr.slice(0, 10);
  const timePart = cnTimeStr.slice(11, 16); // HH:MM
  const dow = dayOfWeekFromCnDate(datePart);
  if (dow === 0 || dow === 6) return true;
  if (timePart < '09:00' || timePart > '18:30') return true;
  return false;
}

function deriveTier(totalScore: number): ArenaTier {
  if (totalScore >= 9.0) return 'S';
  if (totalScore >= 7.0) return 'A';
  if (totalScore >= 5.0) return 'B';
  return 'C';
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function clipText(text: string, maxLen: number): string {
  const oneLine = String(text || '').replace(/\s+/g, ' ').trim();
  if (oneLine.length <= maxLen) return oneLine;
  return `${oneLine.slice(0, maxLen)}…`;
}

function parseDimensions(
  raw: unknown,
  options?: { strict?: boolean; redact?: boolean },
): ArenaDimensionScore[] {
  const arr = typeof raw === 'string' ? parseJsonSafe<unknown[]>(raw, []) : Array.isArray(raw) ? raw : [];
  const out: ArenaDimensionScore[] = [];
  for (const item of arr) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const key = String(rec.key || '').trim();
    if (!key) continue;

    const rawScore = rec.score === undefined || rec.score === null || rec.score === '' ? 0 : Number(rec.score);
    const rawWeight = rec.weight === undefined || rec.weight === null || rec.weight === '' ? 0 : Number(rec.weight);
    if (options?.strict && (!Number.isFinite(rawScore) || !Number.isFinite(rawWeight))) {
      throw new HttpError(400, `维度「${key}」的分数和权重必须为有效数字`);
    }
    const safeScore = Number.isFinite(rawScore) ? round1(rawScore) : 0;
    const safeWeight = Number.isFinite(rawWeight) ? rawWeight : 0;
    const rawNote = rec.note ? String(rec.note) : '';
    const note = rawNote ? (options?.redact ? redactSensitiveText(rawNote).text : rawNote) : '';

    out.push({
      key,
      label: String(rec.label || key),
      score: safeScore,
      weight: safeWeight,
      ...(rec.isBonus || rec.is_bonus ? { isBonus: true } : {}),
      ...(note ? { note } : {}),
    });
  }
  return out;
}

/**
 * Compute deterministic SHA-256 source hash for a user's activity in [startTs, endTs].
 */
export function computeUserPeriodSourceHash(
  userId: string,
  startTs: string,
  endTs: string,
): { sourceHash: string; turnCount: number } {
  const db = getDb();

  const turns = db
    .prepare(
      `SELECT id, time, end_time, repo, agent, mode, importance, duration_sec,
              prompt_chars, output_chars, tool_calls, work_type, title
       FROM timeline_turns
       WHERE owner_user_id = ? AND time >= ? AND time <= ?
       ORDER BY id ASC`,
    )
    .all(userId, startTs, endTs) as Record<string, unknown>[];

  const orcas = db
    .prepare(
      `SELECT id, time, end_time, repo, status, duration_min, verdict
       FROM orca_dispatches
       WHERE owner_user_id = ? AND time >= ? AND time <= ?
       ORDER BY id ASC`,
    )
    .all(userId, startTs, endTs) as Record<string, unknown>[];

  const prompts = db
    .prepare(
      `SELECT id, time, repo, title, hall_status, hall_stars
       FROM prompt_cases
       WHERE owner_user_id = ? AND status = 'active' AND time >= ? AND time <= ?
       ORDER BY id ASC`,
    )
    .all(userId, startTs, endTs) as Record<string, unknown>[];

  const hash = crypto
    .createHash('sha256')
    .update(JSON.stringify({ turns, orcas, prompts }))
    .digest('hex')
    .slice(0, 24);

  return { sourceHash: hash, turnCount: turns.length };
}

/**
 * Admin-only: list (period_key, user_id) pairs that need AI Arena analysis.
 * Strictly skips users with 0 turns in a period, and returns ONLY missing / changed-hash / changed-rule / forced items.
 */
export function getArenaPending(params: {
  periodType?: string;
  lookbackDays?: number;
  ruleVersion?: string;
  periodKey?: string;
  force?: boolean;
}): ArenaPendingResponse {
  const db = getDb();
  const periodType = normalizePeriodType(params.periodType || 'day');
  const lookbackDays = Math.min(365, Math.max(1, Number(params.lookbackDays || 7)));
  const ruleVersion = String(params.ruleVersion || 'v1.0').trim() || 'v1.0';
  const force = Boolean(params.force);

  const cutoffDate = daysAgoCnDate(lookbackDays);
  const cutoffTs = `${cutoffDate} 00:00:00`;

  let candidateRows: { period_key: string; user_id: string; username: string; display_name: string }[] = [];

  if (params.periodKey && params.periodKey.trim()) {
    const [sd, ed] = resolvePeriodDateRange(periodType, params.periodKey.trim());
    candidateRows = db
      .prepare(
        `SELECT ? AS period_key, u.id AS user_id, u.username, u.display_name
         FROM timeline_turns t
         JOIN users u ON u.id = t.owner_user_id
         WHERE u.status = 'active' AND t.time >= ? AND t.time <= ?
         GROUP BY u.id
         HAVING COUNT(t.id) > 0
         ORDER BY u.username ASC`,
      )
      .all(params.periodKey.trim(), `${sd} 00:00:00`, `${ed} 23:59:59`) as typeof candidateRows;
  } else {
    const periodExpr =
      periodType === 'day'
        ? 'substr(t.time, 1, 10)'
        : periodType === 'week'
          ? 't.iso_week'
          : 'substr(t.time, 1, 7)';

    candidateRows = db
      .prepare(
        `SELECT ${periodExpr} AS period_key, u.id AS user_id, u.username, u.display_name
         FROM timeline_turns t
         JOIN users u ON u.id = t.owner_user_id
         WHERE u.status = 'active' AND t.time >= ?
         GROUP BY ${periodExpr}, u.id
         HAVING COUNT(t.id) > 0
         ORDER BY period_key DESC, u.username ASC`,
      )
      .all(cutoffTs) as typeof candidateRows;
  }

  const existingStmt = db.prepare(
    `SELECT rule_version, source_hash
     FROM ai_arena_reports
     WHERE period_type = ? AND period_key = ? AND user_id = ?`,
  );

  const items: ArenaPendingItem[] = [];
  for (const row of candidateRows) {
    if (!row.period_key) continue;
    let sd: string;
    let ed: string;
    try {
      [sd, ed] = resolvePeriodDateRange(periodType, row.period_key);
    } catch {
      continue;
    }

    const { sourceHash, turnCount } = computeUserPeriodSourceHash(
      row.user_id,
      `${sd} 00:00:00`,
      `${ed} 23:59:59`,
    );
    if (turnCount <= 0) continue;

    const existing = existingStmt.get(periodType, row.period_key, row.user_id) as
      | { rule_version: string; source_hash: string }
      | undefined;

    let reason: ArenaPendingItem['reason'] | null = null;
    if (!existing) {
      reason = 'missing';
    } else if (existing.source_hash !== sourceHash) {
      reason = 'source_changed';
    } else if (existing.rule_version !== ruleVersion) {
      reason = 'rule_version_changed';
    } else if (force) {
      reason = 'forced';
    }

    if (reason) {
      items.push({
        periodType,
        periodKey: row.period_key,
        userId: row.user_id,
        username: row.username,
        displayName: row.display_name || row.username,
        turnCount,
        sourceHash,
        reason,
        existingRuleVersion: existing?.rule_version ?? null,
        existingSourceHash: existing?.source_hash ?? null,
      });
    }
  }

  return {
    periodType,
    lookbackDays,
    ruleVersion,
    force,
    items,
  };
}

/**
 * Admin-only: structured per-user digest for external AI evaluation.
 */
export function getArenaSourceDigest(params: {
  periodType: string;
  periodKey: string;
  userId?: string;
}): ArenaSourceDigestResponse {
  const db = getDb();
  const periodType = normalizePeriodType(params.periodType);
  const periodKey = String(params.periodKey || '').trim();
  const [startDate, endDate] = resolvePeriodDateRange(periodType, periodKey);
  const startTs = `${startDate} 00:00:00`;
  const endTs = `${endDate} 23:59:59`;

  const targetUserId = (params.userId || '').trim();
  let userRows: { id: string; username: string; display_name: string }[] = [];

  if (targetUserId) {
    const u = db
      .prepare('SELECT id, username, display_name FROM users WHERE id = ?')
      .get(targetUserId) as { id: string; username: string; display_name: string } | undefined;
    if (u) userRows = [u];
  } else {
    userRows = db
      .prepare(
        `SELECT DISTINCT u.id, u.username, u.display_name
         FROM timeline_turns t
         JOIN users u ON u.id = t.owner_user_id
         WHERE u.status = 'active' AND t.time >= ? AND t.time <= ?
         ORDER BY u.username ASC`,
      )
      .all(startTs, endTs) as typeof userRows;
  }

  const users: ArenaUserSourceDigest[] = [];

  for (const u of userRows) {
    const { sourceHash, turnCount } = computeUserPeriodSourceHash(u.id, startTs, endTs);
    if (!targetUserId && turnCount <= 0) continue;

    const turns = db
      .prepare(
        `SELECT id, repo, agent, mode, time, end_time, duration_sec, importance,
                title, outline_text, prompt, output, prompt_chars, output_chars, tool_calls, work_type
         FROM timeline_turns
         WHERE owner_user_id = ? AND time >= ? AND time <= ?
         ORDER BY time ASC`,
      )
      .all(u.id, startTs, endTs) as Record<string, unknown>[];

    const orcaCountRow = db
      .prepare(
        'SELECT COUNT(*) as c FROM orca_dispatches WHERE owner_user_id = ? AND time >= ? AND time <= ?',
      )
      .get(u.id, startTs, endTs) as { c: number };
    const orcaDispatchCount = Number(orcaCountRow?.c || 0);

    const promptCaseRow = db
      .prepare(
        "SELECT COUNT(*) as c FROM prompt_cases WHERE owner_user_id = ? AND status = 'active' AND time >= ? AND time <= ?",
      )
      .get(u.id, startTs, endTs) as { c: number };
    const promptCaseCount = Number(promptCaseRow?.c || 0);

    const projMap = new Map<string, { repo: string; turns: number; majorTurns: number; activeSec: number }>();
    const wtMap = new Map<string, number>();
    const agentMap = new Map<string, number>();
    const modeMap = new Map<string, number>();
    const offHoursTurns: ArenaOffHoursTurn[] = [];

    let totalActiveSec = 0;
    let majorTurnCount = 0;
    let totalToolCalls = 0;
    let totalPromptChars = 0;
    let totalOutputChars = 0;

    for (const t of turns) {
      const repo = String(t.repo || 'unknown');
      const dur = Math.min(Number(t.duration_sec || 0), 7200);
      const isMajor = t.importance === 'major';
      totalActiveSec += dur;
      if (isMajor) majorTurnCount += 1;
      totalToolCalls += Number(t.tool_calls || 0);
      totalPromptChars += Number(t.prompt_chars || 0);
      totalOutputChars += Number(t.output_chars || 0);

      const p = projMap.get(repo) || { repo, turns: 0, majorTurns: 0, activeSec: 0 };
      p.turns += 1;
      if (isMajor) p.majorTurns += 1;
      p.activeSec += dur;
      projMap.set(repo, p);

      const wt = String(t.work_type || '功能实现');
      wtMap.set(wt, (wtMap.get(wt) || 0) + 1);

      const ag = String(t.agent || 'codex');
      agentMap.set(ag, (agentMap.get(ag) || 0) + 1);

      const md = String(t.mode || 'direct');
      modeMap.set(md, (modeMap.get(md) || 0) + 1);

      const tTime = String(t.time || '');
      if (tTime.length >= 16 && isOffHours(tTime)) {
        offHoursTurns.push({
          id: String(t.id),
          time: tTime,
          endTime: String(t.end_time || tTime),
          dayOfWeek: dayOfWeekFromCnDate(tTime),
          repo,
          title: clipText(String(t.title || t.outline_text || ''), 80),
          durationSec: Number(t.duration_sec || 0),
        });
      }
    }

    const majorSorted = [...turns]
      .sort((a, b) => {
        const am = a.importance === 'major' ? 1 : 0;
        const bm = b.importance === 'major' ? 1 : 0;
        if (bm !== am) return bm - am;
        return Number(b.duration_sec || 0) - Number(a.duration_sec || 0);
      })
      .slice(0, 30);

    const majorTurns: ArenaSourceDigestTurn[] = majorSorted.map((t) => ({
      id: String(t.id),
      time: String(t.time || ''),
      endTime: String(t.end_time || t.time || ''),
      repo: String(t.repo || 'unknown'),
      agent: String(t.agent || 'codex'),
      mode: String(t.mode || 'direct'),
      durationSec: Number(t.duration_sec || 0),
      toolCalls: Number(t.tool_calls || 0),
      workType: String(t.work_type || '功能实现'),
      title: clipText(String(t.title || ''), 100),
      promptSummary: clipText(String(t.outline_text || t.prompt || ''), 220),
      outcomeSummary: clipText(String(t.output || ''), 260),
    }));

    const projects = [...projMap.values()]
      .sort((a, b) => b.turns - a.turns)
      .map((p) => ({
        repo: p.repo,
        turns: p.turns,
        majorTurns: p.majorTurns,
        activeMin: round1(p.activeSec / 60),
      }));

    const workTypes = [...wtMap.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([name, count]) => ({
        name,
        count,
        pct: Math.round((count / Math.max(1, turns.length)) * 100),
      }));

    users.push({
      userId: u.id,
      username: u.username,
      displayName: u.display_name || u.username,
      turnCount,
      sourceHash,
      projects,
      workTypes,
      majorTurns,
      offHoursTurns,
      orcaDispatchCount,
      efficiencySummary: {
        totalActiveMin: round1(totalActiveSec / 60),
        avgTurnSec: turns.length ? Math.round(totalActiveSec / turns.length) : 0,
        majorTurnCount,
        totalToolCalls,
        totalPromptChars,
        totalOutputChars,
        agentBreakdown: [...agentMap.entries()]
          .sort((a, b) => b[1] - a[1])
          .map(([agent, c]) => ({ agent, turns: c })),
        modeBreakdown: [...modeMap.entries()]
          .sort((a, b) => b[1] - a[1])
          .map(([mode, c]) => ({ mode, turns: c })),
      },
      promptCaseCount,
    });
  }

  return {
    periodType,
    periodKey,
    startDate,
    endDate,
    users,
  };
}

/**
 * Admin-only: idempotently upsert AI Arena reports and optional period summary.
 */
export function upsertArenaReports(input: {
  reports?: Record<string, unknown>[];
  periodSummary?: Record<string, unknown> | null;
}): ArenaReportsSubmitResponse {
  const db = getDb();
  const ts = nowCnStr();
  const reports = Array.isArray(input.reports) ? input.reports : [];
  const summary = input.periodSummary && typeof input.periodSummary === 'object' ? input.periodSummary : null;

  if (!reports.length && !summary) {
    throw new HttpError(400, '请至少提交一条评估报告或周期总结');
  }

  const upsertReport = db.prepare(
    `INSERT INTO ai_arena_reports(
      id, period_type, period_key, user_id, rule_version, source_hash,
      dimensions_json, bonus_score, total_score, tier, is_star_of_month,
      public_highlight, private_coaching, analyzed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(period_type, period_key, user_id) DO UPDATE SET
      rule_version = excluded.rule_version,
      source_hash = excluded.source_hash,
      dimensions_json = excluded.dimensions_json,
      bonus_score = excluded.bonus_score,
      total_score = excluded.total_score,
      tier = excluded.tier,
      is_star_of_month = excluded.is_star_of_month,
      public_highlight = excluded.public_highlight,
      private_coaching = excluded.private_coaching,
      analyzed_at = excluded.analyzed_at`,
  );

  const upsertSummary = db.prepare(
    `INSERT INTO ai_arena_period_summaries(
      period_type, period_key, rule_version, summary_markdown, analyzed_at
    ) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(period_type, period_key) DO UPDATE SET
      rule_version = excluded.rule_version,
      summary_markdown = excluded.summary_markdown,
      analyzed_at = excluded.analyzed_at`,
  );

  let upsertedReports = 0;
  let summaryUpdated = false;

  runInSavepoint(db, 'upsert_arena_reports', () => {
    for (const raw of reports) {
      const periodType = normalizePeriodType(String(raw.periodType ?? raw.period_type ?? ''));
      const periodKey = String(raw.periodKey ?? raw.period_key ?? '').trim();
      const userId = String(raw.userId ?? raw.user_id ?? '').trim();
      const ruleVersion = String(raw.ruleVersion ?? raw.rule_version ?? 'v1.0').trim() || 'v1.0';
      const sourceHash = String(raw.sourceHash ?? raw.source_hash ?? '').trim();

      if (!periodKey || !userId || !sourceHash) {
        throw new HttpError(400, '每条报告必须包含 periodKey、userId 与 sourceHash');
      }
      resolvePeriodDateRange(periodType, periodKey);

      const dimensions = parseDimensions(raw.dimensions ?? raw.dimensions_json, { strict: true, redact: true });
      const rawBonusVal = raw.bonusScore ?? raw.bonus_score;
      const rawBonusNum = rawBonusVal === undefined || rawBonusVal === null || rawBonusVal === '' ? 0 : Number(rawBonusVal);
      if (!Number.isFinite(rawBonusNum)) {
        throw new HttpError(400, 'bonusScore 必须为有效数字');
      }
      const bonusScore = round1(rawBonusNum);

      const rawTotalVal = raw.totalScore ?? raw.total_score;
      const rawTotalNum = rawTotalVal === undefined || rawTotalVal === null || rawTotalVal === '' ? 0 : Number(rawTotalVal);
      if (!Number.isFinite(rawTotalNum)) {
        throw new HttpError(400, 'totalScore 必须为有效数字');
      }
      const totalScore = round1(Math.min(10, Math.max(0, rawTotalNum)));
      const rawTier = String(raw.tier || '').trim().toUpperCase();
      const tier: ArenaTier = VALID_TIERS.includes(rawTier as ArenaTier)
        ? (rawTier as ArenaTier)
        : deriveTier(totalScore);
      const isStar = raw.isStarOfMonth ?? raw.is_star_of_month ? 1 : 0;
      const publicHighlight = redactSensitiveText(String(raw.publicHighlight ?? raw.public_highlight ?? '').trim()).text;
      const privateCoaching = redactSensitiveText(String(raw.privateCoaching ?? raw.private_coaching ?? '').trim()).text;
      const analyzedAt = String(raw.analyzedAt ?? raw.analyzed_at ?? ts).trim() || ts;
      const id =
        String(raw.id || '').trim() ||
        `arena_${crypto
          .createHash('sha1')
          .update(`${periodType}:${periodKey}:${userId}`)
          .digest('hex')
          .slice(0, 16)}`;

      upsertReport.run(
        id,
        periodType,
        periodKey,
        userId,
        ruleVersion,
        sourceHash,
        JSON.stringify(dimensions),
        bonusScore,
        totalScore,
        tier,
        isStar,
        publicHighlight,
        privateCoaching,
        analyzedAt,
      );
      upsertedReports += 1;
    }

    if (summary) {
      const sType = normalizePeriodType(String(summary.periodType ?? summary.period_type ?? ''));
      const sKey = String(summary.periodKey ?? summary.period_key ?? '').trim();
      const sRule = String(summary.ruleVersion ?? summary.rule_version ?? 'v1.0').trim() || 'v1.0';
      const sMd = redactSensitiveText(String(summary.summaryMarkdown ?? summary.summary_markdown ?? '').trim()).text;
      const sAt = String(summary.analyzedAt ?? summary.analyzed_at ?? ts).trim() || ts;
      if (!sKey) throw new HttpError(400, 'periodSummary 必须包含 periodKey');
      resolvePeriodDateRange(sType, sKey);
      upsertSummary.run(sType, sKey, sRule, sMd, sAt);
      summaryUpdated = true;
    }
  });

  return { ok: true, upsertedReports, summaryUpdated };
}

function mapLeaderboardEntry(r: Record<string, unknown>): ArenaLeaderboardEntry {
  const totalScore = round1(Number(r.total_score || 0));
  const rawTier = String(r.tier || '').toUpperCase();
  const tier: ArenaTier = VALID_TIERS.includes(rawTier as ArenaTier)
    ? (rawTier as ArenaTier)
    : deriveTier(totalScore);
  // IMPORTANT: private_coaching is intentionally NEVER mapped or returned in leaderboard entries!
  return {
    id: String(r.id),
    periodType: String(r.period_type) as ArenaPeriodType,
    periodKey: String(r.period_key),
    userId: String(r.user_id),
    username: String(r.username || r.user_id),
    displayName: String(r.display_name || r.username || r.user_id),
    ruleVersion: String(r.rule_version || ''),
    dimensions: parseDimensions(r.dimensions_json),
    bonusScore: round1(Number(r.bonus_score || 0)),
    totalScore,
    tier,
    isStarOfMonth: Boolean(r.is_star_of_month),
    publicHighlight: String(r.public_highlight || ''),
    analyzedAt: String(r.analyzed_at || ''),
  };
}

/**
 * Authenticated (all users): public tiered leaderboard without private_coaching.
 */
export function getArenaLeaderboard(params: {
  periodType?: string;
  periodKey?: string;
}): ArenaLeaderboardResponse {
  const db = getDb();
  const periodType = normalizePeriodType(params.periodType || 'week');

  const availablePeriods = (
    db
      .prepare(
        `SELECT period_key, COUNT(*) as cnt
         FROM ai_arena_reports
         WHERE period_type = ?
         GROUP BY period_key
         ORDER BY period_key DESC`,
      )
      .all(periodType) as { period_key: string; cnt: number }[]
  ).map((r) => ({ periodKey: r.period_key, count: Number(r.cnt || 0) }));

  const periodKey = (params.periodKey || '').trim() || availablePeriods[0]?.periodKey || '';

  const tiers: Record<ArenaTier, ArenaLeaderboardEntry[]> = {
    S: [],
    A: [],
    B: [],
    C: [],
  };
  let periodSummary: ArenaPeriodSummary | null = null;
  let starsOfMonth: ArenaLeaderboardEntry[] = [];

  if (periodKey) {
    const sumRow = db
      .prepare(
        `SELECT period_type, period_key, rule_version, summary_markdown, analyzed_at
         FROM ai_arena_period_summaries
         WHERE period_type = ? AND period_key = ?`,
      )
      .get(periodType, periodKey) as Record<string, unknown> | undefined;

    if (sumRow) {
      periodSummary = {
        periodType: String(sumRow.period_type) as ArenaPeriodType,
        periodKey: String(sumRow.period_key),
        ruleVersion: String(sumRow.rule_version || ''),
        summaryMarkdown: String(sumRow.summary_markdown || ''),
        analyzedAt: String(sumRow.analyzed_at || ''),
      };
    }

    const rows = db
      .prepare(
        `SELECT r.id, r.period_type, r.period_key, r.user_id, r.rule_version,
                r.dimensions_json, r.bonus_score, r.total_score, r.tier,
                r.is_star_of_month, r.public_highlight, r.analyzed_at,
                u.username, u.display_name
         FROM ai_arena_reports r
         LEFT JOIN users u ON u.id = r.user_id
         WHERE r.period_type = ? AND r.period_key = ?
         ORDER BY r.total_score DESC, r.analyzed_at DESC`,
      )
      .all(periodType, periodKey) as Record<string, unknown>[];

    for (const row of rows) {
      const entry = mapLeaderboardEntry(row);
      tiers[entry.tier].push(entry);
      if (entry.isStarOfMonth) {
        starsOfMonth.push(entry);
      }
    }

    // Ensure strict descending totalScore order within each tier
    for (const t of VALID_TIERS) {
      tiers[t].sort((a, b) => b.totalScore - a.totalScore);
    }
  }

  // If viewing day/week and no stars flagged on this specific period, surface latest month's Star of the Month
  if (!starsOfMonth.length && periodType !== 'month') {
    const latestStarMonth = db
      .prepare(
        `SELECT period_key FROM ai_arena_reports
         WHERE period_type = 'month' AND is_star_of_month = 1
         ORDER BY period_key DESC LIMIT 1`,
      )
      .get() as { period_key?: string } | undefined;

    if (latestStarMonth?.period_key) {
      const starRows = db
        .prepare(
          `SELECT r.id, r.period_type, r.period_key, r.user_id, r.rule_version,
                  r.dimensions_json, r.bonus_score, r.total_score, r.tier,
                  r.is_star_of_month, r.public_highlight, r.analyzed_at,
                  u.username, u.display_name
           FROM ai_arena_reports r
           LEFT JOIN users u ON u.id = r.user_id
           WHERE r.period_type = 'month' AND r.period_key = ? AND r.is_star_of_month = 1
           ORDER BY r.total_score DESC`,
        )
        .all(latestStarMonth.period_key) as Record<string, unknown>[];
      starsOfMonth = starRows.map(mapLeaderboardEntry);
    }
  }

  return {
    periodType,
    periodKey,
    availablePeriods,
    periodSummary,
    starsOfMonth,
    tiers,
  };
}

/**
 * Self or admin only: return private AI coaching reports for a user.
 */
export function getMyArenaCoaching(params: {
  requesterId: string;
  requesterRole: UserRole;
  ownerUserId?: string;
  periodType?: string;
  periodKey?: string;
}): ArenaMyCoachingResponse {
  const targetUserId = (params.ownerUserId || '').trim() || params.requesterId;
  if (targetUserId !== params.requesterId && params.requesterRole !== 'admin') {
    throw new HttpError(403, '无权查看他人的 AI 教练私密点评');
  }

  const db = getDb();
  const clauses = ['user_id = ?'];
  const binds: (string | number)[] = [targetUserId];

  if (params.periodType && params.periodType.trim()) {
    clauses.push('period_type = ?');
    binds.push(normalizePeriodType(params.periodType));
  }
  if (params.periodKey && params.periodKey.trim()) {
    clauses.push('period_key = ?');
    binds.push(params.periodKey.trim());
  }

  const rows = db
    .prepare(
      `SELECT id, period_type, period_key, user_id, rule_version, source_hash,
              dimensions_json, bonus_score, total_score, tier, is_star_of_month,
              public_highlight, private_coaching, analyzed_at
       FROM ai_arena_reports
       WHERE ${clauses.join(' AND ')}
       ORDER BY period_key DESC, analyzed_at DESC
       LIMIT 30`,
    )
    .all(...binds) as Record<string, unknown>[];

  const items: ArenaCoachingReport[] = rows.map((r) => {
    const totalScore = round1(Number(r.total_score || 0));
    const rawTier = String(r.tier || '').toUpperCase();
    return {
      id: String(r.id),
      periodType: String(r.period_type) as ArenaPeriodType,
      periodKey: String(r.period_key),
      userId: String(r.user_id),
      ruleVersion: String(r.rule_version || ''),
      sourceHash: String(r.source_hash || ''),
      dimensions: parseDimensions(r.dimensions_json),
      bonusScore: round1(Number(r.bonus_score || 0)),
      totalScore,
      tier: VALID_TIERS.includes(rawTier as ArenaTier) ? (rawTier as ArenaTier) : deriveTier(totalScore),
      isStarOfMonth: Boolean(r.is_star_of_month),
      publicHighlight: String(r.public_highlight || ''),
      privateCoaching: String(r.private_coaching || ''),
      analyzedAt: String(r.analyzed_at || ''),
    };
  });

  return { userId: targetUserId, items };
}
