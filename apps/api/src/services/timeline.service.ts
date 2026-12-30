import crypto from 'node:crypto';
import type { AiInsightCardItem, OrcaDispatchItem, TimelineNode } from '@my-ai-life/shared';
import { getDb, nowCnStr, parseJsonSafe } from '../db/sqlite.ts';
import { redactSensitiveText } from '../utils/privacy.ts';

function isoWeekFromDate(dateStr: string): string {
  const [y, m, d] = dateStr.slice(0, 10).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const dayNum = dt.getUTCDay() || 7;
  dt.setUTCDate(dt.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((dt.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${dt.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

export function getTimelineByWeek(params: {
  viewerUserId: string;
  ownerUserId: string;
  week?: string;
  repo?: string;
  role?: string;
  q?: string;
  onlyFavorites?: boolean;
}): { isoWeek: string; nodes: TimelineNode[] } {
  const db = getDb();
  let isoWeek = params.week || '';
  if (!isoWeek) {
    const latest = db
      .prepare('SELECT iso_week FROM weeks WHERE owner_user_id = ? ORDER BY iso_week DESC LIMIT 1')
      .get(params.ownerUserId) as { iso_week: string } | undefined;
    isoWeek = latest?.iso_week || '';
  }
  if (!isoWeek) return { isoWeek: '', nodes: [] };

  // Personal favorites of the viewer!
  const favMap = new Map<string, string>();
  for (const r of db
    .prepare(
      "SELECT id, source_id FROM prompt_favorites WHERE user_id = ? AND source_type = 'timeline' AND source_id IS NOT NULL",
    )
    .all(params.viewerUserId) as { id: string; source_id: string }[]) {
    favMap.set(r.source_id, r.id);
  }

  // Curated active prompt cases belonging to the viewed owner!
  const promptCaseMap = new Map<string, string>();
  for (const r of db
    .prepare("SELECT id, anchor_id FROM prompt_cases WHERE owner_user_id = ? AND anchor_id != '' AND COALESCE(status, 'active') = 'active'")
    .all(params.ownerUserId) as { id: string; anchor_id: string }[]) {
    promptCaseMap.set(r.anchor_id, r.id);
  }

  const orcaByParent = new Map<string, OrcaDispatchItem[]>();
  const orcaRows = db
    .prepare(
      `SELECT id, parent_turn_id, repo, run_id, time, end_time, duration, duration_min,
              title, status, assignee_handle, prompt, output, prompt_chars, output_chars,
              verdict, verdict_label, reason
       FROM orca_dispatches
       WHERE owner_user_id = ?
         AND parent_turn_id IN (SELECT id FROM timeline_turns WHERE owner_user_id = ? AND iso_week = ?)
       ORDER BY time ASC`,
    )
    .all(params.ownerUserId, params.ownerUserId, isoWeek) as Record<string, unknown>[];

  for (const r of orcaRows) {
    const pid = String(r.parent_turn_id || '');
    const list = orcaByParent.get(pid) || [];
    list.push({
      id: String(r.id),
      parentTurnId: pid || null,
      repo: String(r.repo),
      runId: String(r.run_id || ''),
      time: String(r.time || ''),
      endTime: String(r.end_time || ''),
      duration: String(r.duration || ''),
      durationMin: Number(r.duration_min || 0),
      title: String(r.title || ''),
      status: String(r.status || 'completed'),
      assigneeHandle: String(r.assignee_handle || 'antigravity'),
      prompt: String(r.prompt || ''),
      output: String(r.output || ''),
      promptChars: Number(r.prompt_chars || 0),
      outputChars: Number(r.output_chars || 0),
      verdict: String(r.verdict || ''),
      verdictLabel: String(r.verdict_label || ''),
      reason: String(r.reason || ''),
    });
    orcaByParent.set(pid, list);
  }

  const turnRows = db
    .prepare(
      `SELECT id, repo, agent, mode, iso_week, time, end_time, duration, duration_sec,
              importance, is_raw_prompt_nav, outline_text, title, prompt, output,
              prompt_chars, output_chars, tool_calls, turn_index, is_correction, redacted_count
       FROM timeline_turns
       WHERE owner_user_id = ? AND iso_week = ?
       ORDER BY time ASC`,
    )
    .all(params.ownerUserId, isoWeek) as Record<string, unknown>[];

  // Attach private AI Insight Cards anchored to timeline turns ONLY for owner self (or admin)
  const insightsByAnchor = new Map<string, AiInsightCardItem[]>();
  const viewerRoleRow = db
    .prepare('SELECT role FROM users WHERE id = ?')
    .get(params.viewerUserId) as { role?: string } | undefined;
  const canViewPrivateInsights = params.viewerUserId === params.ownerUserId || viewerRoleRow?.role === 'admin';
  if (canViewPrivateInsights) {
    const cardRows = db
      .prepare(
        `SELECT * FROM ai_insight_cards
         WHERE owner_user_id = ? AND anchor_turn_id != '' AND status != 'dismissed'
         ORDER BY created_at DESC`,
      )
      .all(params.ownerUserId) as Record<string, unknown>[];
    for (const c of cardRows) {
      const aid = String(c.anchor_turn_id);
      const arr = insightsByAnchor.get(aid) || [];
      arr.push({
        id: String(c.id),
        ownerUserId: String(c.owner_user_id),
        periodType: String(c.period_type || 'week') as AiInsightCardItem['periodType'],
        periodKey: String(c.period_key || ''),
        ruleVersion: String(c.rule_version || 'v1.0'),
        sourceHash: String(c.source_hash || ''),
        category: String(c.category || 'prompt_rewrite') as AiInsightCardItem['category'],
        severity: String(c.severity || 'medium') as AiInsightCardItem['severity'],
        title: String(c.title || ''),
        summary: String(c.summary || ''),
        repo: String(c.repo || 'general'),
        anchorTurnId: aid,
        originalPrompt: String(c.original_prompt || ''),
        suggestedPrompt: String(c.suggested_prompt || ''),
        ruleSnippet: String(c.rule_snippet || ''),
        actions: parseJsonSafe<string[]>(c.actions_json, []),
        status: String(c.status || 'open') as AiInsightCardItem['status'],
        createdAt: String(c.created_at || ''),
        updatedAt: String(c.updated_at || ''),
      });
      insightsByAnchor.set(aid, arr);
    }
  }

  const nodes: TimelineNode[] = turnRows.map((r) => {
    const id = String(r.id);
    return {
      id,
      kind: 'human_ai',
      repo: String(r.repo),
      agent: String(r.agent),
      mode: String(r.mode),
      isoWeek: String(r.iso_week),
      time: String(r.time),
      endTime: String(r.end_time),
      duration: String(r.duration || ''),
      durationSec: Number(r.duration_sec || 0),
      importance: (r.importance === 'major' ? 'major' : 'minor') as 'major' | 'minor',
      isRawPromptNav: Boolean(r.is_raw_prompt_nav),
      outlineText: String(r.outline_text || r.title || ''),
      title: String(r.title || ''),
      prompt: String(r.prompt || ''),
      output: String(r.output || ''),
      promptChars: Number(r.prompt_chars || 0),
      outputChars: Number(r.output_chars || 0),
      toolCalls: Number(r.tool_calls || 0),
      orcaChildren: orcaByParent.get(id) || [],
      favoriteId: favMap.get(id) || null,
      promptCaseId: promptCaseMap.get(id) || null,
      turnIndex: Number(r.turn_index || 0),
      isCorrection: Boolean(r.is_correction),
      redactedCount: Number(r.redacted_count || 0),
      insightCards: insightsByAnchor.get(id) || [],
    };
  });

  const wechatRows = db
    .prepare(
      `SELECT id, iso_week, repo, time, end_time, nav_summary, title, prompt, output, attachments_json
       FROM wechat_milestones
       WHERE owner_user_id = ? AND iso_week = ?
       ORDER BY time ASC`,
    )
    .all(params.ownerUserId, isoWeek) as Record<string, unknown>[];

  for (const w of wechatRows) {
    const id = String(w.id);
    const prompt = String(w.prompt || '');
    const output = String(w.output || '');
    nodes.push({
      id,
      kind: 'human_external',
      repo: String(w.repo),
      agent: 'wechat',
      mode: 'wechat',
      isoWeek: String(w.iso_week),
      time: String(w.time),
      endTime: String(w.end_time || w.time),
      duration: '',
      durationSec: 0,
      importance: 'major',
      isRawPromptNav: false,
      outlineText: String(w.nav_summary || w.title || ''),
      title: String(w.title || ''),
      prompt,
      output,
      promptChars: prompt.length,
      outputChars: output.length,
      toolCalls: 0,
      attachments: parseJsonSafe<string[]>(w.attachments_json, []),
      orcaChildren: [],
      favoriteId: favMap.get(id) || null,
      promptCaseId: null,
    });
  }

  nodes.sort((a, b) => a.time.localeCompare(b.time));

  const repoF = params.repo || 'all';
  const roleF = params.role || 'all';
  const q = (params.q || '').trim().toLowerCase();

  const filtered = nodes.filter((n) => {
    if (repoF !== 'all' && n.repo !== repoF) return false;
    if (params.onlyFavorites && !n.favoriteId) return false;
    if (roleF === 'wechat' && n.kind !== 'human_external') return false;
    if (roleF === 'codex_subagent' && !(n.agent === 'codex' && (n.mode === 'subagent' || n.mode === 'orca_coordinator'))) return false;
    if (roleF === 'codex_direct' && !(n.agent === 'codex' && n.mode === 'direct')) return false;
    if (roleF === 'antigravity' && !(n.agent === 'antigravity' || n.agent === 'antigravity-cli')) return false;
    if (roleF === 'has_orca' && n.orcaChildren.length === 0) return false;
    if (q) {
      const hay = `${n.title} ${n.outlineText} ${n.prompt} ${n.output} ${n.repo}`.toLowerCase();
      const orcaHit = n.orcaChildren.some((c) => `${c.title} ${c.prompt} ${c.output}`.toLowerCase().includes(q));
      if (!hay.includes(q) && !orcaHit) return false;
    }
    return true;
  });

  return { isoWeek, nodes: filtered };
}

export function createWechatMilestone(
  ownerUserId: string,
  input: {
    repo: string;
    time: string;
    title: string;
    navSummary?: string;
    prompt: string;
    output?: string;
    attachments?: string[];
  },
): { id: string; isoWeek: string } {
  const db = getDb();
  const timeNorm = input.time.length === 16 ? `${input.time}:00` : input.time;
  const isoWeek = isoWeekFromDate(timeNorm);
  const id = `ext:${ownerUserId}-${crypto.randomBytes(5).toString('hex')}`;
  const safeTitle = redactSensitiveText(input.title.trim()).text;
  const nav = redactSensitiveText((input.navSummary || `【人工/微信】${safeTitle}`).trim()).text;
  const safePrompt = redactSensitiveText(input.prompt.trim()).text;
  const safeOutput = redactSensitiveText((input.output || '').trim()).text;

  const [y, m, d] = timeNorm.slice(0, 10).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const wd = (dt.getUTCDay() + 6) % 7;
  const mon = new Date(dt.getTime() - wd * 86400000).toISOString().slice(0, 10);
  const sun = new Date(dt.getTime() + (6 - wd) * 86400000).toISOString().slice(0, 10);
  db.prepare('INSERT OR IGNORE INTO weeks(owner_user_id, iso_week, monday, sunday, sealed) VALUES (?, ?, ?, ?, 0)').run(
    ownerUserId,
    isoWeek,
    mon,
    sun,
  );
  db.prepare('INSERT OR IGNORE INTO projects(owner_user_id, id, label, local_path, sort_order) VALUES (?, ?, ?, ?, 50)').run(
    ownerUserId,
    input.repo || 'general',
    input.repo || 'general',
    '',
  );

  db.prepare(
    `INSERT INTO wechat_milestones(
      id, owner_user_id, iso_week, repo, time, end_time, nav_summary, title, prompt, output, attachments_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    ownerUserId,
    isoWeek,
    input.repo || 'general',
    timeNorm,
    timeNorm,
    nav,
    safeTitle,
    safePrompt,
    safeOutput,
    JSON.stringify(input.attachments || []),
    nowCnStr(),
  );
  return { id, isoWeek };
}
