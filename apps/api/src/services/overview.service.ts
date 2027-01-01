import type { OverviewResponse, ProjectMeta, SyncRunRecord, UserRole, WeekMeta } from '@my-ai-life/shared';
import { getDb } from '../db/sqlite.ts';
import { listViewableOwners } from './share.service.ts';

export function getOverview(viewerUserId: string, ownerUserId: string, viewerRole?: UserRole): OverviewResponse {
  const db = getDb();
  const isSelf = viewerUserId === ownerUserId;
  const resolvedRole: UserRole =
    viewerRole ??
    (((db.prepare('SELECT role FROM users WHERE id = ?').get(viewerUserId) as { role?: string } | undefined)?.role ===
    'admin'
      ? 'admin'
      : 'member') as UserRole);
  const isAdmin = resolvedRole === 'admin';

  const ownerRow = db.prepare('SELECT id, username, display_name FROM users WHERE id = ?').get(ownerUserId) as
    | { id: string; username: string; display_name: string }
    | undefined;
  const viewableUsers = listViewableOwners(viewerUserId);

  const metaRows = db.prepare('SELECT key, value FROM app_meta').all() as { key: string; value: string }[];
  const meta = Object.fromEntries(metaRows.map((r) => [r.key, r.value]));

  const projRows = db
    .prepare('SELECT id, label, local_path FROM projects WHERE owner_user_id = ? ORDER BY sort_order ASC, id ASC')
    .all(ownerUserId) as { id: string; label: string; local_path: string }[];

  const turnByRepo = new Map<string, { total: number; major: number }>();
  for (const r of db
    .prepare(
      `SELECT repo, COUNT(*) as total, SUM(CASE WHEN importance = 'major' THEN 1 ELSE 0 END) as major
       FROM timeline_turns WHERE owner_user_id = ? GROUP BY repo`,
    )
    .all(ownerUserId) as { repo: string; total: number; major: number }[]) {
    turnByRepo.set(r.repo, { total: Number(r.total) || 0, major: Number(r.major) || 0 });
  }

  const orcaByRepo = new Map<string, number>();
  for (const r of db
    .prepare('SELECT repo, COUNT(*) as cnt FROM orca_dispatches WHERE owner_user_id = ? GROUP BY repo')
    .all(ownerUserId) as { repo: string; cnt: number }[]) {
    orcaByRepo.set(r.repo, Number(r.cnt) || 0);
  }

  const wechatByRepo = new Map<string, number>();
  for (const r of db
    .prepare('SELECT repo, COUNT(*) as cnt FROM wechat_milestones WHERE owner_user_id = ? GROUP BY repo')
    .all(ownerUserId) as { repo: string; cnt: number }[]) {
    wechatByRepo.set(r.repo, Number(r.cnt) || 0);
  }

  const promptsByRepo = new Map<string, number>();
  for (const r of db
    .prepare("SELECT repo, COUNT(*) as cnt FROM prompt_cases WHERE owner_user_id = ? AND COALESCE(status, 'active') = 'active' GROUP BY repo")
    .all(ownerUserId) as { repo: string; cnt: number }[]) {
    promptsByRepo.set(r.repo, Number(r.cnt) || 0);
  }

  // Personal favorites belong strictly to viewerUserId!
  const favByRepo = new Map<string, number>();
  for (const r of db
    .prepare('SELECT repo, COUNT(*) as cnt FROM prompt_favorites WHERE user_id = ? GROUP BY repo')
    .all(viewerUserId) as { repo: string; cnt: number }[]) {
    favByRepo.set(r.repo, Number(r.cnt) || 0);
  }

  const repos: ProjectMeta[] = projRows.map((p) => {
    const tr = turnByRepo.get(p.id) || { total: 0, major: 0 };
    return {
      id: p.id,
      label: p.label,
      localPath: p.local_path,
      humanTurns: tr.total,
      majorTurns: tr.major,
      orcaDispatches: orcaByRepo.get(p.id) || 0,
      wechatMilestones: wechatByRepo.get(p.id) || 0,
      promptCases: promptsByRepo.get(p.id) || 0,
      favoriteCount: favByRepo.get(p.id) || 0,
    };
  });

  const weekRows = db
    .prepare('SELECT iso_week, monday, sunday, sealed FROM weeks WHERE owner_user_id = ? ORDER BY iso_week DESC')
    .all(ownerUserId) as { iso_week: string; monday: string; sunday: string; sealed: number }[];

  const turnByWeek = new Map<string, { total: number; major: number; repos: Set<string> }>();
  for (const r of db
    .prepare(
      `SELECT iso_week, repo, COUNT(*) as total, SUM(CASE WHEN importance = 'major' THEN 1 ELSE 0 END) as major
       FROM timeline_turns WHERE owner_user_id = ? GROUP BY iso_week, repo`,
    )
    .all(ownerUserId) as { iso_week: string; repo: string; total: number; major: number }[]) {
    const cur = turnByWeek.get(r.iso_week) || { total: 0, major: 0, repos: new Set<string>() };
    cur.total += Number(r.total) || 0;
    cur.major += Number(r.major) || 0;
    cur.repos.add(r.repo);
    turnByWeek.set(r.iso_week, cur);
  }

  const orcaByWeek = new Map<string, number>();
  for (const r of db
    .prepare('SELECT iso_week, COUNT(*) as cnt FROM orca_dispatches WHERE owner_user_id = ? GROUP BY iso_week')
    .all(ownerUserId) as { iso_week: string; cnt: number }[]) {
    orcaByWeek.set(r.iso_week, Number(r.cnt) || 0);
  }

  const wechatByWeek = new Map<string, { cnt: number; repos: Set<string> }>();
  for (const r of db
    .prepare('SELECT iso_week, repo, COUNT(*) as cnt FROM wechat_milestones WHERE owner_user_id = ? GROUP BY iso_week, repo')
    .all(ownerUserId) as { iso_week: string; repo: string; cnt: number }[]) {
    const cur = wechatByWeek.get(r.iso_week) || { cnt: 0, repos: new Set<string>() };
    cur.cnt += Number(r.cnt) || 0;
    cur.repos.add(r.repo);
    wechatByWeek.set(r.iso_week, cur);
  }

  const weeks: WeekMeta[] = weekRows.map((w) => {
    const tw = turnByWeek.get(w.iso_week) || { total: 0, major: 0, repos: new Set<string>() };
    const ww = wechatByWeek.get(w.iso_week) || { cnt: 0, repos: new Set<string>() };
    const repoSet = new Set<string>([...tw.repos, ...ww.repos]);
    return {
      isoWeek: w.iso_week,
      monday: w.monday,
      sunday: w.sunday,
      sealed: Boolean(w.sealed),
      humanTurns: tw.total,
      majorTurns: tw.major,
      orcaDispatches: orcaByWeek.get(w.iso_week) || 0,
      wechatMilestones: ww.cnt,
      repos: [...repoSet].sort(),
    };
  });

  const favTotal =
    Number((db.prepare('SELECT COUNT(*) as c FROM prompt_favorites WHERE user_id = ?').get(viewerUserId) as { c: number }).c) || 0;
  const promptTotal =
    Number(
      (
        db
          .prepare("SELECT COUNT(*) as c FROM prompt_cases WHERE owner_user_id = ? AND COALESCE(status, 'active') = 'active'")
          .get(ownerUserId) as { c: number }
      ).c,
    ) || 0;
  const draftPromptTotal = isSelf
    ? Number(
        (
          db
            .prepare("SELECT COUNT(*) as c FROM prompt_cases WHERE owner_user_id = ? AND status = 'draft'")
            .get(ownerUserId) as { c: number }
        ).c,
      ) || 0
    : 0;
  const canceledPromptTotal = isSelf
    ? Number(
        (
          db
            .prepare("SELECT COUNT(*) as c FROM prompt_cases WHERE owner_user_id = ? AND status = 'canceled'")
            .get(ownerUserId) as { c: number }
        ).c,
      ) || 0
    : 0;
  const teamHallTotal =
    Number(
      (
        db
          .prepare("SELECT COUNT(*) as c FROM prompt_cases WHERE COALESCE(status, 'active') = 'active' AND hall_status = 'approved'")
          .get() as { c: number }
      ).c,
    ) || 0;
  const pendingHallTotal = isAdmin
    ? Number(
        (
          db
            .prepare("SELECT COUNT(*) as c FROM prompt_cases WHERE COALESCE(status, 'active') = 'active' AND hall_status = 'pending'")
            .get() as { c: number }
        ).c,
      ) || 0
    : 0;
  const pendingUsersTotal = isAdmin
    ? Number((db.prepare("SELECT COUNT(*) as c FROM users WHERE status = 'pending'").get() as { c: number }).c) || 0
    : 0;
  const wechatTotal =
    Number((db.prepare('SELECT COUNT(*) as c FROM wechat_milestones WHERE owner_user_id = ?').get(ownerUserId) as { c: number }).c) || 0;
  const orcaTotal =
    Number((db.prepare('SELECT COUNT(*) as c FROM orca_dispatches WHERE owner_user_id = ?').get(ownerUserId) as { c: number }).c) || 0;
  const turnsTotal =
    Number((db.prepare('SELECT COUNT(*) as c FROM timeline_turns WHERE owner_user_id = ?').get(ownerUserId) as { c: number }).c) || 0;
  const majorTotal =
    Number(
      (
        db
          .prepare("SELECT COUNT(*) as c FROM timeline_turns WHERE owner_user_id = ? AND importance = 'major'")
          .get(ownerUserId) as { c: number }
      ).c,
    ) || 0;

  const lastUpload = db
    .prepare("SELECT created_at FROM upload_logs WHERE user_id = ? AND status = 'completed' ORDER BY id DESC LIMIT 1")
    .get(ownerUserId) as { created_at?: string } | undefined;

  const recentSyncRuns: SyncRunRecord[] = isSelf
    ? (
        db
          .prepare('SELECT * FROM sync_runs WHERE owner_user_id = ? ORDER BY id DESC LIMIT 6')
          .all(ownerUserId) as Record<string, unknown>[]
      ).map<SyncRunRecord>((r) => ({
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
      }))
    : [];

  const rangeRow = db
    .prepare('SELECT MIN(substr(time,1,10)) as dmin, MAX(substr(time,1,10)) as dmax FROM timeline_turns WHERE owner_user_id = ?')
    .get(ownerUserId) as { dmin?: string; dmax?: string } | undefined;

  return {
    ownerUser: {
      id: ownerUserId,
      username: ownerRow?.username || ownerUserId,
      displayName: ownerRow?.display_name || ownerUserId,
      isSelf: viewerUserId === ownerUserId,
    },
    viewableUsers,
    window: rangeRow?.dmin && rangeRow?.dmax ? `${rangeRow.dmin} ~ ${rangeRow.dmax}` : meta.window || '暂无数据',
    lastSyncAt: lastUpload?.created_at || meta.last_sync_at || '',
    activeWeek: weeks[0]?.isoWeek ?? '',
    defaultWeek: weeks[0]?.isoWeek ?? '',
    stats: {
      repos: repos.length,
      weeks: weeks.length,
      sealedWeeks: weeks.filter((w) => w.sealed).length,
      humanTurns: turnsTotal,
      majorTurns: majorTotal,
      orcaDispatches: orcaTotal,
      wechatMilestones: wechatTotal,
      promptCases: promptTotal,
      draftPromptCases: draftPromptTotal,
      canceledPromptCases: canceledPromptTotal,
      teamHallCount: teamHallTotal,
      pendingHallCount: pendingHallTotal,
      pendingUsersCount: pendingUsersTotal,
      favoriteCount: favTotal,
    },
    repos,
    weeks,
    recentSyncRuns,
  };
}
