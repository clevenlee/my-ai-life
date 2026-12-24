import type { ProjectReviewRow, WorkReviewResponse } from '@my-ai-life/shared';
import { getDb, parseJsonSafe } from '../db/sqlite.ts';

function monthEnd(ym: string): string {
  const [y, m] = ym.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${ym}-${String(last).padStart(2, '0')}`;
}

function quarterRange(qKey: string): [string, string] {
  const [yStr, qStr] = qKey.split('-Q');
  const q = Number(qStr);
  const startM = (q - 1) * 3 + 1;
  const endM = startM + 2;
  const sm = `${yStr}-${String(startM).padStart(2, '0')}`;
  const em = `${yStr}-${String(endM).padStart(2, '0')}`;
  return [`${sm}-01`, monthEnd(em)];
}

function buildSuggestions(repo: string, workTypes: { name: string; count: number }[], orcaCount: number, majorTurns: number): string[] {
  const topType = workTypes[0]?.name || '功能实现';
  const suggestions = [`围绕「${topType}」成果补充自动化验收与可复用 Prompt 沉淀`];
  if (topType === '缺陷修复' && majorTurns >= 5) {
    suggestions.push('本周期缺陷修复占比较高，建议针对高频返修模块固化前置核对与回归清单');
  } else if (orcaCount >= 10) {
    suggestions.push(`本周期触发 ${orcaCount} 次跨 Harness 派单，建议对 ≤20 分钟局部改动改为 Codex 直修降本`);
  } else {
    suggestions.push('阶段完成后及时切新会话或 /compact，降低长会话主线程上下文 Token 开销');
  }
  return suggestions.slice(0, 3);
}

export function getWorkReview(params: {
  viewerUserId: string;
  ownerUserId: string;
  granularity?: string;
  period?: string;
  start?: string;
  end?: string;
}): WorkReviewResponse {
  const db = getDb();
  const gran = (['week', 'month', 'quarter', 'year', 'custom'].includes(params.granularity || '')
    ? params.granularity
    : 'week') as WorkReviewResponse['granularity'];

  const availablePeriods: WorkReviewResponse['availablePeriods'] = [];
  if (gran === 'week') {
    const wks = db
      .prepare(
        `SELECT w.iso_week, w.monday, w.sunday, COUNT(t.id) as turns
         FROM weeks w
         LEFT JOIN timeline_turns t ON t.owner_user_id = w.owner_user_id AND t.iso_week = w.iso_week
         WHERE w.owner_user_id = ?
         GROUP BY w.iso_week ORDER BY w.iso_week DESC`,
      )
      .all(params.ownerUserId) as { iso_week: string; monday: string; sunday: string; turns: number }[];
    for (const w of wks) {
      availablePeriods.push({
        key: w.iso_week,
        label: `${w.iso_week} (${w.monday.slice(5)} ~ ${w.sunday.slice(5)})`,
        startDate: w.monday,
        endDate: w.sunday,
        turns: Number(w.turns || 0),
      });
    }
  } else if (gran === 'month') {
    const ms = db
      .prepare('SELECT substr(time, 1, 7) as ym, COUNT(*) as turns FROM timeline_turns WHERE owner_user_id = ? GROUP BY ym ORDER BY ym DESC')
      .all(params.ownerUserId) as { ym: string; turns: number }[];
    for (const m of ms) {
      availablePeriods.push({
        key: m.ym,
        label: `${m.ym} 月`,
        startDate: `${m.ym}-01`,
        endDate: monthEnd(m.ym),
        turns: Number(m.turns || 0),
      });
    }
  } else if (gran === 'quarter') {
    const qs = db
      .prepare(
        `SELECT substr(time, 1, 4) || '-Q' || ((CAST(substr(time, 6, 2) AS INTEGER) - 1) / 3 + 1) as qk,
                COUNT(*) as turns
         FROM timeline_turns WHERE owner_user_id = ? GROUP BY qk ORDER BY qk DESC`,
      )
      .all(params.ownerUserId) as { qk: string; turns: number }[];
    for (const q of qs) {
      const [sd, ed] = quarterRange(q.qk);
      availablePeriods.push({ key: q.qk, label: q.qk, startDate: sd, endDate: ed, turns: Number(q.turns || 0) });
    }
  } else if (gran === 'year') {
    const ys = db
      .prepare('SELECT substr(time, 1, 4) as yk, COUNT(*) as turns FROM timeline_turns WHERE owner_user_id = ? GROUP BY yk ORDER BY yk DESC')
      .all(params.ownerUserId) as { yk: string; turns: number }[];
    for (const y of ys) {
      availablePeriods.push({
        key: y.yk,
        label: `${y.yk} 全年`,
        startDate: `${y.yk}-01-01`,
        endDate: `${y.yk}-12-31`,
        turns: Number(y.turns || 0),
      });
    }
  }

  let periodKey = params.period || availablePeriods[0]?.key || 'custom';
  let startDate = params.start || '2026-10-01';
  let endDate = params.end || '2026-12-31';

  if (gran !== 'custom') {
    const found = availablePeriods.find((p) => p.key === periodKey) || availablePeriods[0];
    if (found) {
      periodKey = found.key;
      startDate = found.startDate;
      endDate = found.endDate;
    }
  } else {
    periodKey = `${startDate} ~ ${endDate}`;
  }

  const startTs = `${startDate} 00:00:00`;
  const endTs = `${endDate} 23:59:59`;

  const projMetaRows = db
    .prepare('SELECT id, label, local_path FROM projects WHERE owner_user_id = ? ORDER BY sort_order ASC')
    .all(params.ownerUserId) as { id: string; label: string; local_path: string }[];
  const projMeta = new Map(projMetaRows.map((p) => [p.id, p]));

  const turns = db
    .prepare(
      `SELECT id, repo, agent, mode, importance, duration_sec, outline_text, title, work_type, time
       FROM timeline_turns
       WHERE owner_user_id = ? AND time >= ? AND time <= ?
       ORDER BY duration_sec DESC, time DESC`,
    )
    .all(params.ownerUserId, startTs, endTs) as Record<string, unknown>[];

  const orcas = db
    .prepare('SELECT repo, duration_min, title FROM orca_dispatches WHERE owner_user_id = ? AND time >= ? AND time <= ?')
    .all(params.ownerUserId, startTs, endTs) as { repo: string; duration_min: number; title: string }[];

  const wechats = db
    .prepare('SELECT repo, nav_summary, title FROM wechat_milestones WHERE owner_user_id = ? AND time >= ? AND time <= ? ORDER BY time ASC')
    .all(params.ownerUserId, startTs, endTs) as { repo: string; nav_summary: string; title: string }[];

  const effCodexRow = db
    .prepare("SELECT payload_json FROM efficiency_snapshots WHERE owner_user_id = ? AND section_key = 'codex_direct_vs_subagent'")
    .get(params.ownerUserId) as { payload_json: string } | undefined;
  const effCodex = parseJsonSafe<{
    by_repo?: { repo: string; direct_tokens_m: number; subagent_tokens_m: number; direct_turns: number; subagent_turns: number }[];
  }>(effCodexRow?.payload_json, {});
  const tokPerTurnByRepo = new Map<string, number>();
  for (const r of effCodex.by_repo || []) {
    const tSum = (r.direct_turns || 0) + (r.subagent_turns || 0);
    const tokSum = (r.direct_tokens_m || 0) + (r.subagent_tokens_m || 0);
    if (tSum > 0 && tokSum > 0) tokPerTurnByRepo.set(r.repo, tokSum / tSum);
  }

  const byRepo = new Map<string, Record<string, unknown>[]>();
  for (const t of turns) {
    const r = String(t.repo);
    const arr = byRepo.get(r) || [];
    arr.push(t);
    byRepo.set(r, arr);
  }
  const orcaByRepo = new Map<string, { cnt: number; min: number }>();
  for (const o of orcas) {
    const cur = orcaByRepo.get(o.repo) || { cnt: 0, min: 0 };
    cur.cnt += 1;
    cur.min += Number(o.duration_min || 0);
    orcaByRepo.set(o.repo, cur);
  }
  const wechatByRepo = new Map<string, { nav_summary: string; title: string }[]>();
  for (const w of wechats) {
    const arr = wechatByRepo.get(w.repo) || [];
    arr.push(w);
    wechatByRepo.set(w.repo, arr);
  }

  const activeRepoIds = [...new Set([...byRepo.keys(), ...wechatByRepo.keys(), ...orcaByRepo.keys()])];
  const projects: ProjectReviewRow[] = activeRepoIds.map((repo) => {
    const rTurns = byRepo.get(repo) || [];
    const rOrca = orcaByRepo.get(repo) || { cnt: 0, min: 0 };
    const rWechat = wechatByRepo.get(repo) || [];
    const meta = projMeta.get(repo) || { id: repo, label: repo, local_path: '' };

    const wtCounts = new Map<string, number>();
    const agentCounts = new Map<string, number>();
    let totalSec = 0;
    let majorCnt = 0;

    for (const t of rTurns) {
      const wt = String(t.work_type || '功能实现');
      wtCounts.set(wt, (wtCounts.get(wt) || 0) + 1);
      const ag = String(t.agent || 'codex');
      agentCounts.set(ag, (agentCounts.get(ag) || 0) + 1);
      totalSec += Math.min(Number(t.duration_sec || 0), 7200);
      if (t.importance === 'major') majorCnt += 1;
    }
    const activeHours = Math.round(((totalSec / 60 + rOrca.min) / 60) * 10) / 10;
    const workTypes = [...wtCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([name, count]) => ({
        name,
        count,
        pct: Math.round((count / Math.max(1, rTurns.length)) * 100),
      }));

    const items: string[] = [];
    const seen = new Set<string>();
    for (const w of rWechat.slice(0, 2)) {
      const s = w.nav_summary.replace(/^【微信群】/, '【业务协同】');
      if (!seen.has(s.slice(0, 20))) {
        seen.add(s.slice(0, 20));
        items.push(s);
      }
    }
    for (const t of rTurns) {
      if (items.length >= 5) break;
      if (t.importance !== 'major' && rTurns.length > 5) continue;
      const s = String(t.outline_text || t.title || '').trim();
      if (s.length < 10) continue;
      const k = s.slice(0, 18);
      if (seen.has(k)) continue;
      seen.add(k);
      items.push(s);
    }

    const estTokPerTurn = tokPerTurnByRepo.get(repo) || 1.8;
    const estimatedTokensM = Math.round(rTurns.length * estTokPerTurn * 100) / 100;

    return {
      repo,
      label: meta.label,
      localPath: meta.local_path,
      humanTurns: rTurns.length,
      majorTurns: majorCnt,
      orcaDispatches: rOrca.cnt,
      wechatMilestones: rWechat.length,
      activeHours,
      estimatedTokensM,
      workTypes: workTypes.slice(0, 4),
      mainWorkItems: items,
      nextSuggestions: buildSuggestions(repo, workTypes, rOrca.cnt, majorCnt),
      topAgents: [...agentCounts.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([agent, turnsCount]) => ({ agent, turns: turnsCount })),
    };
  });

  projects.sort((a, b) => b.humanTurns + b.orcaDispatches * 3 - (a.humanTurns + a.orcaDispatches * 3));

  const favCount =
    Number((db.prepare('SELECT COUNT(*) as c FROM prompt_favorites WHERE user_id = ?').get(params.viewerUserId) as { c: number }).c) || 0;

  return {
    granularity: gran,
    periodKey,
    startDate,
    endDate,
    availablePeriods,
    totals: {
      activeRepos: projects.length,
      humanTurns: projects.reduce((s, p) => s + p.humanTurns, 0),
      majorTurns: projects.reduce((s, p) => s + p.majorTurns, 0),
      orcaDispatches: projects.reduce((s, p) => s + p.orcaDispatches, 0),
      wechatMilestones: projects.reduce((s, p) => s + p.wechatMilestones, 0),
      activeHours: Math.round(projects.reduce((s, p) => s + p.activeHours, 0) * 10) / 10,
      favoriteCount: favCount,
    },
    projects,
  };
}
