import crypto from 'node:crypto';
import type {
  AiInsightCardItem,
  ArenaPendingItem,
  ArenaPendingResponse,
  FrictionChainItem,
  InsightCardStatus,
  InsightCategory,
  InsightSeverity,
  InsightsEvidencePackResponse,
  OneShotWinItem,
  UserRole,
} from '@my-ai-life/shared';
import { getDb, HttpError, nowCnStr, parseJsonSafe, runInSavepoint } from '../db/sqlite.ts';
import { redactSensitiveText } from '../utils/privacy.ts';
import {
  computeUserPeriodSourceHash,
  normalizePeriodType,
  resolvePeriodDateRange,
  upsertArenaReports,
} from './arena.service.ts';
import { createOrUpdatePromptCase } from './prompts.service.ts';

const VALID_CATEGORIES: InsightCategory[] = ['prompt_rewrite', 'workflow', 'skill_rule', 'security'];
const VALID_SEVERITIES: InsightSeverity[] = ['high', 'medium', 'praise'];
const VALID_CARD_STATUSES: InsightCardStatus[] = ['open', 'adopted', 'dismissed'];

const CORRECTION_TEXT_RE =
  /(?:^(?:不对|错了|不是这个意思|不是这样|别改|不要改|回退|还原|撤销|重新|重来|还是报错|还是不行|没生效|没有生效|漏了|改坏了|挂了|失败了|为什么没|怎么还是|wrong|no,\s|not what i|revert|undo|still failing|still broken)|你改错了|理解错了|不要动|回退刚才|依然报错|并没有解决|没有修好)/i;

function daysAgoCnDate(days: number): string {
  const cnMs = Date.now() + 8 * 3600_000 - Math.max(0, days) * 86400_000;
  return new Date(cnMs).toISOString().slice(0, 10);
}

function mapInsightCardRow(r: Record<string, unknown>): AiInsightCardItem {
  const cat = String(r.category || 'prompt_rewrite') as InsightCategory;
  const sev = String(r.severity || 'medium') as InsightSeverity;
  const st = String(r.status || 'open') as InsightCardStatus;
  return {
    id: String(r.id),
    ownerUserId: String(r.owner_user_id),
    periodType: String(r.period_type || 'week') as AiInsightCardItem['periodType'],
    periodKey: String(r.period_key || ''),
    ruleVersion: String(r.rule_version || 'v1.0'),
    sourceHash: String(r.source_hash || ''),
    category: VALID_CATEGORIES.includes(cat) ? cat : 'prompt_rewrite',
    severity: VALID_SEVERITIES.includes(sev) ? sev : 'medium',
    title: String(r.title || ''),
    summary: String(r.summary || ''),
    repo: String(r.repo || 'general'),
    anchorTurnId: String(r.anchor_turn_id || ''),
    originalPrompt: String(r.original_prompt || ''),
    suggestedPrompt: String(r.suggested_prompt || ''),
    ruleSnippet: String(r.rule_snippet || ''),
    actions: parseJsonSafe<string[]>(r.actions_json, []),
    status: VALID_CARD_STATUSES.includes(st) ? st : 'open',
    createdAt: String(r.created_at || ''),
    updatedAt: String(r.updated_at || ''),
  };
}

/**
 * List pending `(periodKey, userId)` pairs needing external-Agent coaching analysis.
 * - `scope = 'self'`: accessible to ANY authenticated user (returns only their own periods).
 * - `scope = 'team'`: admin-only (returns all active users with activity in the lookback window).
 */
export function getInsightsPending(params: {
  requesterId: string;
  requesterRole: UserRole;
  scope?: string;
  periodType?: string;
  lookbackDays?: number;
  ruleVersion?: string;
  periodKey?: string;
  force?: boolean;
}): ArenaPendingResponse {
  const scope = params.scope === 'team' ? 'team' : 'self';
  if (scope === 'team' && params.requesterRole !== 'admin') {
    const err = new Error('仅管理员可查询全员批量待评估队列（个人自评请使用 scope=self）');
    (err as Error & { statusCode?: number }).statusCode = 403;
    throw err;
  }

  const db = getDb();
  const periodType = normalizePeriodType(params.periodType || 'week');
  const lookbackDays = Math.min(365, Math.max(1, Number(params.lookbackDays || 14)));
  const ruleVersion = String(params.ruleVersion || 'v1.0').trim() || 'v1.0';
  const force = Boolean(params.force);

  const cutoffDate = daysAgoCnDate(lookbackDays);
  const cutoffTs = `${cutoffDate} 00:00:00`;
  const userFilterSql = scope === 'self' ? 'AND u.id = ?' : '';
  const userBinds = scope === 'self' ? [params.requesterId] : [];

  let candidateRows: { period_key: string; user_id: string; username: string; display_name: string }[] = [];

  if (params.periodKey && params.periodKey.trim()) {
    const [sd, ed] = resolvePeriodDateRange(periodType, params.periodKey.trim());
    candidateRows = db
      .prepare(
        `SELECT ? AS period_key, u.id AS user_id, u.username, u.display_name
         FROM timeline_turns t
         JOIN users u ON u.id = t.owner_user_id
         WHERE u.status = 'active' ${userFilterSql} AND t.time >= ? AND t.time <= ?
         GROUP BY u.id
         HAVING COUNT(t.id) > 0
         ORDER BY u.username ASC`,
      )
      .all(params.periodKey.trim(), ...userBinds, `${sd} 00:00:00`, `${ed} 23:59:59`) as typeof candidateRows;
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
         WHERE u.status = 'active' ${userFilterSql} AND t.time >= ?
         GROUP BY ${periodExpr}, u.id
         HAVING COUNT(t.id) > 0
         ORDER BY period_key DESC, u.username ASC`,
      )
      .all(...userBinds, cutoffTs) as typeof candidateRows;
  }

  const latestCardStmt = db.prepare(
    `SELECT rule_version, source_hash
     FROM ai_insight_cards
     WHERE owner_user_id = ? AND period_type = ? AND period_key = ?
     ORDER BY updated_at DESC LIMIT 1`,
  );
  const latestArenaStmt = db.prepare(
    `SELECT rule_version, source_hash
     FROM ai_arena_reports
     WHERE user_id = ? AND period_type = ? AND period_key = ?`,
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

    const cardMeta = latestCardStmt.get(row.user_id, periodType, row.period_key) as
      | { rule_version: string; source_hash: string }
      | undefined;
    const arenaMeta = latestArenaStmt.get(row.user_id, periodType, row.period_key) as
      | { rule_version: string; source_hash: string }
      | undefined;
    const existing = cardMeta || (scope === 'team' ? arenaMeta : undefined);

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
 * Build an untruncated, high-signal Evidence Pack for a specific user & period:
 * - Multi-turn friction/correction chains (with full original prompt + correction sequence)
 * - High-leverage 1-shot benchmark turns (candidates for auto-curating prompt cases)
 * - Routing anomalies (over-dispatched short Orca tasks & bloated single-thread sessions)
 * - Recurring constraint lines across sessions (candidates for AGENTS.md / SKILL.md rules)
 */
export function getInsightsEvidencePack(params: {
  requesterId: string;
  requesterRole: UserRole;
  targetUserId?: string;
  periodType?: string;
  periodKey: string;
}): InsightsEvidencePackResponse {
  const targetId = (params.targetUserId || '').trim() || params.requesterId;
  if (targetId !== params.requesterId && params.requesterRole !== 'admin') {
    const err = new Error('无权拉取其他成员的原始会话诊断证据包');
    (err as Error & { statusCode?: number }).statusCode = 403;
    throw err;
  }

  const db = getDb();
  const periodType = normalizePeriodType(params.periodType || 'week');
  const periodKey = String(params.periodKey || '').trim();
  const [startDate, endDate] = resolvePeriodDateRange(periodType, periodKey);
  const startTs = `${startDate} 00:00:00`;
  const endTs = `${endDate} 23:59:59`;

  const userRow = db
    .prepare('SELECT id, username, display_name FROM users WHERE id = ?')
    .get(targetId) as { id: string; username: string; display_name: string } | undefined;
  if (!userRow) {
    throw new HttpError(404, `找不到用户: ${targetId}`);
  }

  const { sourceHash } = computeUserPeriodSourceHash(targetId, startTs, endTs);

  const turns = db
    .prepare(
      `SELECT id, session_id, repo, agent, mode, iso_week, time, end_time, duration_sec,
              importance, title, outline_text, prompt, output, tool_calls, work_type,
              turn_index, is_correction, redacted_count
       FROM timeline_turns
       WHERE owner_user_id = ? AND time >= ? AND time <= ?
       ORDER BY session_id ASC, time ASC`,
    )
    .all(targetId, startTs, endTs) as Record<string, unknown>[];

  const orcas = db
    .prepare(
      `SELECT id, repo, time, duration_min, title, status, verdict
       FROM orca_dispatches
       WHERE owner_user_id = ? AND time >= ? AND time <= ?
       ORDER BY time ASC`,
    )
    .all(targetId, startTs, endTs) as {
    id: string;
    repo: string;
    time: string;
    duration_min: number;
    title: string;
    status: string;
    verdict: string;
  }[];

  // Group turns by session_id to reconstruct true multi-turn conversations & correction chains
  const bySession = new Map<string, Record<string, unknown>[]>();
  const wtMap = new Map<string, number>();
  const agentMap = new Map<string, number>();
  let totalSec = 0;
  let majorTurns = 0;
  let correctionTurns = 0;
  let redactedSecretsCount = 0;

  for (const t of turns) {
    const sid = String(t.session_id || t.id);
    const arr = bySession.get(sid) || [];
    arr.push(t);
    bySession.set(sid, arr);

    totalSec += Math.min(Number(t.duration_sec || 0), 7200);
    if (t.importance === 'major') majorTurns += 1;
    redactedSecretsCount += Number(t.redacted_count || 0);

    const wt = String(t.work_type || '功能实现');
    wtMap.set(wt, (wtMap.get(wt) || 0) + 1);
    const ag = String(t.agent || 'codex');
    agentMap.set(ag, (agentMap.get(ag) || 0) + 1);
  }

  const frictionChains: FrictionChainItem[] = [];
  const oneShotCandidates: OneShotWinItem[] = [];
  const routingAnomalies: InsightsEvidencePackResponse['routingAnomalies'] = [];
  let bloatedSessions = 0;

  for (const [sid, sTurns] of bySession.entries()) {
    sTurns.sort((a, b) => String(a.time).localeCompare(String(b.time)));
    if (sTurns.length >= 22) {
      bloatedSessions += 1;
      const first = sTurns[0];
      if (String(first.mode || 'direct') === 'direct' || String(first.mode || '') === 'single') {
        const safeFirstTitle = redactSensitiveText(String(first.title || '').slice(0, 60)).text;
        routingAnomalies.push({
          kind: 'bloated_single_session',
          repo: String(first.repo || 'general'),
          refId: String(first.id),
          time: String(first.time || ''),
          detail: `单会话连续进行 ${sTurns.length} 轮未切分新会话或拆分子 Agent，易造成上下文膨胀与注意力退化（首轮：${safeFirstTitle}）`,
        });
      }
    }

    // Mark correction flags dynamically (combines stored `is_correction` + live regex/interval check for older rows)
    const flags = sTurns.map((t, idx) => {
      if (idx === 0) return false;
      if (Number(t.is_correction || 0) === 1) return true;
      const prompt = String(t.prompt || '').trim();
      return CORRECTION_TEXT_RE.test(prompt);
    });

    for (const f of flags) {
      if (f) correctionTurns += 1;
    }

    // Extract contiguous friction windows: [triggerTurn (i-1), correctionTurn_i, ...subsequent corrections]
    let i = 1;
    while (i < sTurns.length) {
      if (!flags[i]) {
        i += 1;
        continue;
      }
      const startIdx = Math.max(0, i - 1);
      let endIdx = i;
      while (endIdx + 1 < sTurns.length && (flags[endIdx + 1] || endIdx - startIdx < 3)) {
        if (!flags[endIdx + 1] && endIdx >= i + 1) break;
        endIdx += 1;
      }
      const slice = sTurns.slice(startIdx, Math.min(sTurns.length, endIdx + 1));
      const corrCnt = slice.filter((_, k) => flags[startIdx + k]).length;
      const durSum = slice.reduce((a, x) => a + Number(x.duration_sec || 0), 0);
      const anchor = slice[0];

      frictionChains.push({
        sessionId: sid,
        repo: String(anchor.repo || 'general'),
        agent: String(anchor.agent || 'codex'),
        mode: String(anchor.mode || 'direct'),
        anchorTurnId: String(anchor.id),
        correctionCount: corrCnt,
        totalDurationSec: durSum,
        turns: slice.map((st, k) => ({
          id: String(st.id),
          time: String(st.time || ''),
          turnIndex: startIdx + k,
          isCorrection: Boolean(flags[startIdx + k]),
          durationSec: Number(st.duration_sec || 0),
          toolCalls: Number(st.tool_calls || 0),
          prompt: redactSensitiveText(String(st.prompt || '').slice(0, 3000)).text,
          outputPreview: redactSensitiveText(String(st.output || '').slice(0, 900)).text,
        })),
      });

      i = endIdx + 1;
    }

    // Identify 1-shot high-leverage wins (major turn with rich execution & NO correction right after)
    sTurns.forEach((t, idx) => {
      const nextIsCorr = idx + 1 < sTurns.length && flags[idx + 1];
      const promptLen = String(t.prompt || '').length;
      const tools = Number(t.tool_calls || 0);
      const dur = Number(t.duration_sec || 0);
      if (!flags[idx] && !nextIsCorr && promptLen >= 40 && (tools >= 6 || dur >= 300 || t.importance === 'major')) {
        oneShotCandidates.push({
          id: String(t.id),
          sessionId: sid,
          repo: String(t.repo || 'general'),
          agent: String(t.agent || 'codex'),
          mode: String(t.mode || 'direct'),
          isoWeek: String(t.iso_week || ''),
          time: String(t.time || ''),
          durationSec: dur,
          toolCalls: tools,
          workType: String(t.work_type || '功能实现'),
          title: redactSensitiveText(String(t.title || '')).text,
          prompt: redactSensitiveText(String(t.prompt || '').slice(0, 3200)).text,
          outcomePreview: redactSensitiveText(String(t.output || '').slice(0, 1200)).text,
        });
      }
    });
  }

  for (const o of orcas) {
    if (o.verdict === 'codex_direct' || Number(o.duration_min || 0) <= 18) {
      const safeOrcaTitle = redactSensitiveText(String(o.title || '')).text;
      routingAnomalies.push({
        kind: 'orca_too_short',
        repo: o.repo,
        refId: o.id,
        time: o.time,
        detail: `跨 Harness 派单「${safeOrcaTitle}」仅耗时 ${o.duration_min} 分钟，建议主 Agent 直接修改以节省派单上下文同步开销`,
      });
    }
  }

  // Detect recurring constraint lines/sentences across distinct sessions for AGENTS.md / SKILL.md synthesis
  const sentenceSessions = new Map<string, { repo: string; sample: string; sessions: Set<string> }>();
  for (const t of turns) {
    const sid = String(t.session_id || t.id);
    const repo = String(t.repo || 'general');
    const lines = String(t.prompt || '')
      .split(/[\r\n。；;！!，,]+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 6 && s.length <= 140);
    for (const ln of lines) {
      if (!/(?:不要|禁止|必须|务必|遵循|统一|记得|运行|测试|校验|规范|只改|不允许|never|always|must|do not|don't)/i.test(ln)) {
        continue;
      }
      const cleanedKey = ln
        .toLowerCase()
        .replace(/^(?:完成后|修改后|最后|并且|同时|请)/, '')
        .replace(/(?:校验通过|通过)$/, '')
        .replace(/\s+/g, '');
      if (cleanedKey.length < 5) continue;
      const normKey = `${repo}::${cleanedKey}`;
      const entry = sentenceSessions.get(normKey) || { repo, sample: redactSensitiveText(ln).text, sessions: new Set() };
      entry.sessions.add(sid);
      sentenceSessions.set(normKey, entry);
    }
  }

  const repeatedPromptPatterns = [...sentenceSessions.values()]
    .filter((e) => e.sessions.size >= 2)
    .sort((a, b) => b.sessions.size - a.sessions.size)
    .slice(0, 8)
    .map((e) => ({
      repo: e.repo,
      sample: e.sample,
      occurrences: e.sessions.size,
    }));

  frictionChains.sort((a, b) => b.correctionCount * 1000 + b.totalDurationSec - (a.correctionCount * 1000 + a.totalDurationSec));
  oneShotCandidates.sort((a, b) => b.toolCalls * 60 + b.durationSec - (a.toolCalls * 60 + a.durationSec));

  const workTypes = [...wtMap.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([name, count]) => ({
      name,
      count,
      pct: Math.round((count / Math.max(1, turns.length)) * 100),
    }));

  return {
    periodType,
    periodKey,
    startDate,
    endDate,
    sourceHash,
    user: {
      id: userRow.id,
      username: userRow.username,
      displayName: userRow.display_name || userRow.username,
    },
    metrics: {
      totalTurns: turns.length,
      sessionCount: bySession.size,
      majorTurns,
      correctionTurns,
      correctionRatePct: turns.length ? Math.round((correctionTurns / turns.length) * 1000) / 10 : 0,
      bloatedSessions,
      orcaDispatches: orcas.length,
      activeHours: Math.round((totalSec / 3600) * 10) / 10,
      redactedSecretsCount,
      workTypes,
      agents: [...agentMap.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([agent, c]) => ({ agent, turns: c })),
    },
    frictionChains: frictionChains.slice(0, 8),
    oneShotWins: oneShotCandidates.slice(0, 6),
    routingAnomalies: routingAnomalies.slice(0, 10),
    repeatedPromptPatterns,
  };
}

/**
 * Submit structured external-Agent coaching cards, auto-curated draft prompt cases,
 * and (when called by admin) optional AI Native Arena report & period summary.
 */
export function submitInsightsReport(params: {
  requesterId: string;
  requesterRole: UserRole;
  payload: Record<string, unknown>;
}): {
  ok: boolean;
  userId: string;
  periodType: string;
  periodKey: string;
  upsertedCards: number;
  createdDrafts: number;
  arenaUpdated: boolean;
} {
  const raw = params.payload || {};
  const periodType = normalizePeriodType(String(raw.periodType ?? raw.period_type ?? 'week'));
  const periodKey = String(raw.periodKey ?? raw.period_key ?? '').trim();
  if (!periodKey) throw new HttpError(400, '请提供 periodKey');
  const [startDate, endDate] = resolvePeriodDateRange(periodType, periodKey);

  const targetUserId = String(raw.userId ?? raw.user_id ?? params.requesterId).trim() || params.requesterId;
  if (targetUserId !== params.requesterId && params.requesterRole !== 'admin') {
    const err = new Error('普通成员仅可向本人空间回写 AI 教练分析报告');
    (err as Error & { statusCode?: number }).statusCode = 403;
    throw err;
  }

  const ruleVersion = String(raw.ruleVersion ?? raw.rule_version ?? 'v1.0').trim() || 'v1.0';
  const computedHash = computeUserPeriodSourceHash(
    targetUserId,
    `${startDate} 00:00:00`,
    `${endDate} 23:59:59`,
  ).sourceHash;
  const sourceHash = String(raw.sourceHash ?? raw.source_hash ?? computedHash).trim() || computedHash;

  const cardsInput = Array.isArray(raw.cards) ? (raw.cards as Record<string, unknown>[]) : [];
  const draftsInput = Array.isArray(raw.draftPromptCases)
    ? (raw.draftPromptCases as Record<string, unknown>[])
    : [];
  const arenaReport =
    raw.arenaReport && typeof raw.arenaReport === 'object'
      ? (raw.arenaReport as Record<string, unknown>)
      : null;
  const periodSummary =
    raw.periodSummary && typeof raw.periodSummary === 'object'
      ? (raw.periodSummary as Record<string, unknown>)
      : null;

  const db = getDb();
  const ts = nowCnStr();

  // Preserve status of previously adopted/dismissed cards in this period
  const prevStatusBySig = new Map<string, InsightCardStatus>();
  for (const prev of db
    .prepare(
      'SELECT anchor_turn_id, title, status FROM ai_insight_cards WHERE owner_user_id = ? AND period_type = ? AND period_key = ?',
    )
    .all(targetUserId, periodType, periodKey) as { anchor_turn_id: string; title: string; status: string }[]) {
    if (prev.status === 'adopted' || prev.status === 'dismissed') {
      prevStatusBySig.set(`${prev.anchor_turn_id}::${prev.title}`, prev.status);
    }
  }

  // Pre-validate & sanitize non-empty title cards BEFORE touching DB so blank-title payloads never wipe adopted/dismissed cards
  const preparedCards = cardsInput
    .map((c, idx) => {
      const rawCat = String(c.category || 'prompt_rewrite') as InsightCategory;
      const category: InsightCategory = VALID_CATEGORIES.includes(rawCat) ? rawCat : 'prompt_rewrite';
      const rawSev = String(c.severity || 'medium') as InsightSeverity;
      const severity: InsightSeverity = VALID_SEVERITIES.includes(rawSev) ? rawSev : 'medium';
      const title = redactSensitiveText(String(c.title || '').trim()).text;
      if (!title) return null;
      const summary = redactSensitiveText(String(c.summary || '').trim()).text;
      const repo = String(c.repo || 'general').trim() || 'general';
      const anchorTurnId = String(c.anchorTurnId ?? c.anchor_turn_id ?? '').trim();
      const originalPrompt = redactSensitiveText(String(c.originalPrompt ?? c.original_prompt ?? '')).text;
      const suggestedPrompt = redactSensitiveText(String(c.suggestedPrompt ?? c.suggested_prompt ?? '')).text;
      const ruleSnippet = redactSensitiveText(String(c.ruleSnippet ?? c.rule_snippet ?? '')).text;
      const actions = Array.isArray(c.actions)
        ? c.actions.map((a) => redactSensitiveText(String(a || '').trim()).text).filter(Boolean)
        : [];
      const preservedStatus = prevStatusBySig.get(`${anchorTurnId}::${title}`) || 'open';
      const id = `ins_${crypto
        .createHash('sha1')
        .update(`${targetUserId}:${periodType}:${periodKey}:${idx}:${anchorTurnId}:${title}`)
        .digest('hex')
        .slice(0, 16)}`;
      return {
        id,
        category,
        severity,
        title,
        summary,
        repo,
        anchorTurnId,
        originalPrompt,
        suggestedPrompt,
        ruleSnippet,
        actions,
        preservedStatus,
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  let upsertedCards = 0;
  let createdDrafts = 0;
  let arenaUpdated = false;

  // Execute cards, draft prompt cases, and admin Arena updates atomically in one unified transaction
  runInSavepoint(db, 'submit_insights_report', () => {
    if (preparedCards.length > 0) {
      db.prepare('DELETE FROM ai_insight_cards WHERE owner_user_id = ? AND period_type = ? AND period_key = ?').run(
        targetUserId,
        periodType,
        periodKey,
      );

      const insCard = db.prepare(
        `INSERT INTO ai_insight_cards(
          id, owner_user_id, period_type, period_key, rule_version, source_hash,
          category, severity, title, summary, repo, anchor_turn_id,
          original_prompt, suggested_prompt, rule_snippet, actions_json, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );

      for (const card of preparedCards) {
        insCard.run(
          card.id,
          targetUserId,
          periodType,
          periodKey,
          ruleVersion,
          sourceHash,
          card.category,
          card.severity,
          card.title,
          card.summary,
          card.repo,
          card.anchorTurnId,
          card.originalPrompt,
          card.suggestedPrompt,
          card.ruleSnippet,
          JSON.stringify(card.actions),
          card.preservedStatus,
          ts,
          ts,
        );
        upsertedCards += 1;
      }
    }

    // Insert auto-curated Draft Prompt Cases (never overwriting already-active locked cases)
    for (const d of draftsInput) {
      const title = String(d.title || '').trim();
      const originalPrompt = String(d.originalPrompt ?? d.original_prompt ?? '').trim();
      if (!title || !originalPrompt) continue;
      const anchorId = String(d.anchorId ?? d.anchor_id ?? '').trim();
      if (anchorId) {
        const existingActive = db
          .prepare("SELECT id FROM prompt_cases WHERE owner_user_id = ? AND anchor_id = ? AND status = 'active'")
          .get(targetUserId, anchorId);
        if (existingActive) continue;
      }
      createOrUpdatePromptCase(targetUserId, {
        tag: d.tag ? String(d.tag) : undefined,
        tags: Array.isArray(d.tags) ? d.tags.map(String) : undefined,
        repo: d.repo ? String(d.repo) : 'general',
        isoWeek: d.isoWeek ? String(d.isoWeek) : periodType === 'week' ? periodKey : '',
        anchorId,
        time: d.time ? String(d.time) : ts.slice(0, 16),
        title,
        summary: d.summary ? String(d.summary) : title,
        highlights: Array.isArray(d.highlights) ? d.highlights.map(String) : [],
        originalPrompt,
        corrections: Array.isArray(d.corrections)
          ? (d.corrections as { time: string; text: string }[])
          : [],
        outcome: d.outcome ? String(d.outcome) : '',
        improvedPrompt: d.improvedPrompt ? String(d.improvedPrompt) : '',
        curatedBatch: 'ai-coach-draft',
        status: 'draft',
      });
      createdDrafts += 1;
    }

    // Optional Arena report & period summary update: strictly restricted to admin callers
    if ((arenaReport || periodSummary) && params.requesterRole === 'admin') {
      const reportsPayload = arenaReport
        ? [
            {
              ...arenaReport,
              periodType,
              periodKey,
              userId: targetUserId,
              ruleVersion,
              sourceHash,
            },
          ]
        : [];
      const sumPayload = periodSummary
        ? {
            ...periodSummary,
            periodType,
            periodKey,
            ruleVersion,
          }
        : null;
      upsertArenaReports({ reports: reportsPayload, periodSummary: sumPayload });
      arenaUpdated = true;
    }
  });

  return {
    ok: true,
    userId: targetUserId,
    periodType,
    periodKey,
    upsertedCards,
    createdDrafts,
    arenaUpdated,
  };
}

/**
 * List structured AI Insight Cards for a user (strictly private to owner or admin!).
 */
export function listInsightCards(params: {
  requesterId: string;
  requesterRole: UserRole;
  ownerUserId?: string;
  periodType?: string;
  periodKey?: string;
  includeDismissed?: boolean;
}): { items: AiInsightCardItem[] } {
  const targetId = (params.ownerUserId || '').trim() || params.requesterId;
  if (targetId !== params.requesterId && params.requesterRole !== 'admin') {
    const err = new Error('无权查看其他成员的私密 AI 诊疗卡片');
    (err as Error & { statusCode?: number }).statusCode = 403;
    throw err;
  }

  const db = getDb();
  const clauses = ['owner_user_id = ?'];
  const binds: (string | number)[] = [targetId];

  if (!params.includeDismissed) {
    clauses.push("status != 'dismissed'");
  }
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
      `SELECT * FROM ai_insight_cards
       WHERE ${clauses.join(' AND ')}
       ORDER BY period_key DESC,
                CASE severity WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END ASC,
                created_at DESC
       LIMIT 60`,
    )
    .all(...binds) as Record<string, unknown>[];

  return { items: rows.map(mapInsightCardRow) };
}

export function updateInsightCardStatus(
  requesterId: string,
  cardId: string,
  status: InsightCardStatus,
): AiInsightCardItem {
  if (!VALID_CARD_STATUSES.includes(status)) {
    throw new HttpError(400, '无效的卡片状态');
  }
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM ai_insight_cards WHERE id = ? AND owner_user_id = ?')
    .get(cardId, requesterId) as Record<string, unknown> | undefined;
  if (!row) {
    throw new HttpError(403, '无权修改或找不到该诊疗卡片');
  }
  const ts = nowCnStr();
  db.prepare('UPDATE ai_insight_cards SET status = ?, updated_at = ? WHERE id = ?').run(status, ts, cardId);
  const updated = db.prepare('SELECT * FROM ai_insight_cards WHERE id = ?').get(cardId) as Record<string, unknown>;
  return mapInsightCardRow(updated);
}
