import crypto from 'node:crypto';
import {
  PROMPT_SCENARIO_TAGS,
  type HallOfFameStatus,
  type PromptAttachment,
  type PromptCaseItem,
  type PromptCaseStatus,
  type PromptCorrection,
  type PromptFavoriteItem,
} from '@my-ai-life/shared';
import { getDb, nowCnStr, parseJsonSafe } from '../db/sqlite.ts';

const VALID_SCENARIO_TAG_SET = new Set<string>(PROMPT_SCENARIO_TAGS);

function normalizeScenarioTags(tags?: string[], fallbackTag?: string): string[] {
  const raw = Array.isArray(tags) ? tags : [];
  const valid = raw.map((t) => String(t).trim()).filter((t) => VALID_SCENARIO_TAG_SET.has(t));
  if (valid.length) return [...new Set(valid)];
  if (fallbackTag && VALID_SCENARIO_TAG_SET.has(fallbackTag.trim())) {
    return [fallbackTag.trim()];
  }
  return [];
}

function mapPromptCaseRow(
  r: Record<string, unknown>,
  favMap: Map<string, string>,
  options?: { stripAnchor?: boolean },
): PromptCaseItem {
  const id = String(r.id);
  const parsedTags = parseJsonSafe<string[]>(r.tags_json, []);
  const legacyTag = String(r.tag || '').trim();
  const tags = parsedTags.length ? parsedTags : legacyTag ? [legacyTag] : [];

  return {
    id,
    ownerUserId: String(r.owner_user_id || ''),
    ownerUsername: r.owner_username ? String(r.owner_username) : undefined,
    ownerDisplayName: r.owner_display_name ? String(r.owner_display_name) : undefined,
    curatedBatch: String(r.curated_batch || ''),
    locked: Boolean(r.locked),
    tag: tags[0] || legacyTag || '',
    tags,
    repo: String(r.repo || 'general'),
    isoWeek: String(r.iso_week || ''),
    anchorId: options?.stripAnchor ? '' : String(r.anchor_id || ''),
    time: String(r.time || ''),
    title: String(r.title || ''),
    summary: String(r.summary || ''),
    highlights: parseJsonSafe<string[]>(r.highlights_json, []),
    originalPrompt: String(r.original_prompt || ''),
    corrections: parseJsonSafe<PromptCorrection[]>(r.corrections_json, []),
    outcome: String(r.outcome || ''),
    improvedPrompt: String(r.improved_prompt || ''),
    attachments: parseJsonSafe<PromptAttachment[]>(r.attachments_json, []),
    status: (r.status === 'canceled' ? 'canceled' : 'active') as PromptCaseStatus,
    canceledAt: r.canceled_at ? String(r.canceled_at) : null,
    hallStatus: (['none', 'pending', 'approved', 'rejected'].includes(String(r.hall_status || ''))
      ? String(r.hall_status)
      : 'none') as HallOfFameStatus,
    hallStars: Number(r.hall_stars || 0),
    hallReviewNote: String(r.hall_review_note || ''),
    hallSubmittedAt: r.hall_submitted_at ? String(r.hall_submitted_at) : null,
    hallReviewedAt: r.hall_reviewed_at ? String(r.hall_reviewed_at) : null,
    hallReviewedBy: r.hall_reviewed_by ? String(r.hall_reviewed_by) : null,
    favoriteId: favMap.get(id) || null,
  };
}

function getViewerPromptFavMap(viewerUserId: string): Map<string, string> {
  const db = getDb();
  const favMap = new Map<string, string>();
  for (const r of db
    .prepare(
      "SELECT id, source_id FROM prompt_favorites WHERE user_id = ? AND source_type = 'prompt_case' AND source_id IS NOT NULL",
    )
    .all(viewerUserId) as { id: string; source_id: string }[]) {
    favMap.set(r.source_id, r.id);
  }
  return favMap;
}

export function listPromptCases(
  viewerUserId: string,
  ownerUserId: string,
  status: PromptCaseStatus = 'active',
): PromptCaseItem[] {
  const db = getDb();
  const favMap = getViewerPromptFavMap(viewerUserId);

  // Only owner can view their own canceled list
  const effectiveStatus: PromptCaseStatus = status === 'canceled' && viewerUserId === ownerUserId ? 'canceled' : 'active';

  const rows = db
    .prepare(
      `SELECT p.*, u.username as owner_username, u.display_name as owner_display_name
       FROM prompt_cases p
       LEFT JOIN users u ON u.id = p.owner_user_id
       WHERE p.owner_user_id = ? AND COALESCE(p.status, 'active') = ?
       ORDER BY CASE WHEN ? = 'canceled' THEN p.canceled_at END DESC, p.sort_order ASC, p.id DESC`,
    )
    .all(ownerUserId, effectiveStatus, effectiveStatus) as Record<string, unknown>[];

  return rows.map((r) => mapPromptCaseRow(r, favMap));
}

/**
 * Team Hall of Fame: visible to ALL authenticated users!
 * Preserves author info & star rating, explicitly STRIPS `anchorId` so viewers cannot jump into private dev timelines.
 */
export function listTeamHallPromptCases(viewerUserId: string): PromptCaseItem[] {
  const db = getDb();
  const favMap = getViewerPromptFavMap(viewerUserId);

  const rows = db
    .prepare(
      `SELECT p.*, u.username as owner_username, u.display_name as owner_display_name
       FROM prompt_cases p
       LEFT JOIN users u ON u.id = p.owner_user_id
       WHERE COALESCE(p.status, 'active') = 'active' AND p.hall_status = 'approved'
       ORDER BY p.hall_stars DESC, p.hall_reviewed_at DESC, p.id DESC`,
    )
    .all() as Record<string, unknown>[];

  return rows.map((r) => mapPromptCaseRow(r, favMap, { stripAnchor: true }));
}

export function listHallApplicationsForAdmin(): PromptCaseItem[] {
  const db = getDb();
  const emptyFav = new Map<string, string>();
  const rows = db
    .prepare(
      `SELECT p.*, u.username as owner_username, u.display_name as owner_display_name
       FROM prompt_cases p
       LEFT JOIN users u ON u.id = p.owner_user_id
       WHERE COALESCE(p.status, 'active') = 'active'
         AND p.hall_status IN ('pending', 'approved', 'rejected')
       ORDER BY CASE p.hall_status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END,
                p.hall_submitted_at DESC, p.hall_reviewed_at DESC`,
    )
    .all() as Record<string, unknown>[];
  return rows.map((r) => mapPromptCaseRow(r, emptyFav, { stripAnchor: true }));
}

/**
 * Create or update a prompt case (from dev timeline, favorites, machine-extracted edit, or fully manual).
 * IMPORTANT: `improvedPrompt` is allowed to be empty and is NEVER auto-copied from `originalPrompt`.
 */
export function createOrUpdatePromptCase(
  ownerUserId: string,
  input: {
    id?: string;
    tag?: string;
    tags?: string[];
    repo?: string;
    isoWeek?: string;
    anchorId?: string;
    time?: string;
    title: string;
    summary?: string;
    highlights?: string[];
    originalPrompt: string;
    corrections?: PromptCorrection[];
    outcome?: string;
    improvedPrompt?: string;
    attachments?: PromptAttachment[];
    curatedBatch?: string;
  },
): PromptCaseItem {
  const db = getDb();
  const ts = nowCnStr();
  const anchorId = (input.anchorId || '').trim();

  let existing: Record<string, unknown> | undefined;
  if (input.id) {
    existing = db.prepare('SELECT * FROM prompt_cases WHERE id = ? AND owner_user_id = ?').get(input.id, ownerUserId) as
      | Record<string, unknown>
      | undefined;
  } else if (anchorId) {
    existing = db
      .prepare('SELECT * FROM prompt_cases WHERE owner_user_id = ? AND anchor_id = ?')
      .get(ownerUserId, anchorId) as Record<string, unknown> | undefined;
  }

  const normalizedTags = normalizeScenarioTags(input.tags, input.tag);
  const primaryTag = normalizedTags[0] || (input.tag || '').trim() || (existing ? String(existing.tag || '') : '') || '功能开发';
  const tagsToStore = normalizedTags.length
    ? normalizedTags
    : existing
      ? parseJsonSafe<string[]>(existing.tags_json, [])
      : [];

  const summary = (input.summary ?? '').trim() || input.title.trim();
  const highlights = (input.highlights || []).map((s) => s.trim()).filter(Boolean);
  const corrections = (input.corrections || []).filter((c) => c.text?.trim());
  // NEVER auto-copy originalPrompt when improvedPrompt is left blank!
  const improved = (input.improvedPrompt ?? '').trim();
  const attachments = Array.isArray(input.attachments) ? input.attachments : null;

  if (existing) {
    const eid = String(existing.id);
    const nextAttachmentsJson = attachments !== null ? JSON.stringify(attachments) : String(existing.attachments_json || '[]');
    db.prepare(
      `UPDATE prompt_cases
       SET tag = ?, tags_json = ?, repo = ?, iso_week = ?, anchor_id = ?, time = ?, title = ?, summary = ?,
           highlights_json = ?, original_prompt = ?, corrections_json = ?, outcome = ?, improved_prompt = ?,
           attachments_json = ?, status = 'active', canceled_at = NULL
       WHERE id = ? AND owner_user_id = ?`,
    ).run(
      primaryTag,
      JSON.stringify(tagsToStore),
      (input.repo || String(existing.repo || 'general')).trim(),
      (input.isoWeek ?? String(existing.iso_week || '')).trim(),
      anchorId || String(existing.anchor_id || ''),
      (input.time || String(existing.time || ts.slice(0, 16))).trim(),
      input.title.trim(),
      summary,
      JSON.stringify(highlights),
      input.originalPrompt,
      JSON.stringify(corrections),
      (input.outcome ?? String(existing.outcome || '')).trim(),
      improved,
      nextAttachmentsJson,
      eid,
      ownerUserId,
    );
    return listPromptCases(ownerUserId, ownerUserId, 'active').find((c) => c.id === eid)!;
  }

  const id = input.id?.trim() || `case_${crypto.randomBytes(6).toString('hex')}`;
  const minSortRow = db
    .prepare('SELECT MIN(sort_order) as m FROM prompt_cases WHERE owner_user_id = ?')
    .get(ownerUserId) as { m?: number } | undefined;
  const sortOrder = minSortRow?.m != null ? Number(minSortRow.m) - 1 : 0;

  db.prepare(
    `INSERT INTO prompt_cases(
      id, owner_user_id, curated_batch, locked, tag, tags_json, repo, iso_week, anchor_id, time,
      title, summary, highlights_json, original_prompt, corrections_json,
      outcome, improved_prompt, attachments_json, status, hall_status, hall_stars, sort_order
    ) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 'none', 0, ?)`,
  ).run(
    id,
    ownerUserId,
    input.curatedBatch || (anchorId ? 'user-curated' : 'manual'),
    primaryTag,
    JSON.stringify(tagsToStore),
    (input.repo || 'general').trim(),
    (input.isoWeek || '').trim(),
    anchorId,
    (input.time || ts.slice(0, 16)).trim(),
    input.title.trim(),
    summary,
    JSON.stringify(highlights),
    input.originalPrompt,
    JSON.stringify(corrections),
    (input.outcome || '').trim(),
    improved,
    JSON.stringify(attachments || []),
    sortOrder,
  );

  return listPromptCases(ownerUserId, ownerUserId, 'active').find((c) => c.id === id)!;
}

/**
 * Soft-cancel a prompt case: moves it to "已取消的优秀提示词" list (recoverable or purgeable).
 */
export function cancelPromptCase(ownerUserId: string, id: string): boolean {
  const db = getDb();
  const ts = nowCnStr();
  const res = db
    .prepare(
      `UPDATE prompt_cases
       SET status = 'canceled',
           canceled_at = ?,
           hall_status = CASE WHEN hall_status = 'pending' THEN 'none' ELSE hall_status END
       WHERE id = ? AND owner_user_id = ?`,
    )
    .run(ts, id, ownerUserId);
  return Number(res.changes) > 0;
}

/**
 * Restore a canceled prompt case back to active list.
 */
export function restorePromptCase(ownerUserId: string, id: string): boolean {
  const db = getDb();
  const res = db
    .prepare("UPDATE prompt_cases SET status = 'active', canceled_at = NULL WHERE id = ? AND owner_user_id = ?")
    .run(id, ownerUserId);
  return Number(res.changes) > 0;
}

/**
 * Permanently purge a prompt case from the database.
 */
export function deletePromptCase(ownerUserId: string, id: string): boolean {
  const db = getDb();
  const res = db.prepare('DELETE FROM prompt_cases WHERE id = ? AND owner_user_id = ?').run(id, ownerUserId);
  return Number(res.changes) > 0;
}

/**
 * Submit an active prompt case for Team Hall of Fame review.
 */
export function applyPromptCaseToHall(ownerUserId: string, id: string): PromptCaseItem {
  const db = getDb();
  const row = db
    .prepare('SELECT id, status, hall_status FROM prompt_cases WHERE id = ? AND owner_user_id = ?')
    .get(id, ownerUserId) as { id: string; status: string; hall_status: string } | undefined;
  if (!row) throw new Error('无权操作或找不到该优秀提示词');
  if (row.status === 'canceled') throw new Error('已取消的提示词不能申请上榜，请先恢复');
  if (row.hall_status === 'approved') throw new Error('该提示词已在团队黄金榜中');

  const ts = nowCnStr();
  db.prepare(
    `UPDATE prompt_cases
     SET hall_status = 'pending', hall_submitted_at = ?, hall_review_note = ''
     WHERE id = ? AND owner_user_id = ?`,
  ).run(ts, id, ownerUserId);

  return listPromptCases(ownerUserId, ownerUserId, 'active').find((c) => c.id === id)!;
}

/**
 * Admin review of a Team Hall of Fame submission: approve with 1-5 stars, reject, or remove from hall.
 */
export function reviewPromptCaseHall(
  adminDisplayName: string,
  id: string,
  input: { action: 'approve' | 'reject' | 'remove'; stars?: number; reviewNote?: string },
): PromptCaseItem {
  const db = getDb();
  const row = db.prepare('SELECT id FROM prompt_cases WHERE id = ?').get(id) as { id: string } | undefined;
  if (!row) throw new Error('找不到该优秀提示词');

  const ts = nowCnStr();
  const note = (input.reviewNote || '').trim();

  if (input.action === 'approve') {
    const stars = Math.min(5, Math.max(1, Math.round(Number(input.stars || 5))));
    db.prepare(
      `UPDATE prompt_cases
       SET hall_status = 'approved', hall_stars = ?, hall_review_note = ?,
           hall_reviewed_at = ?, hall_reviewed_by = ?
       WHERE id = ?`,
    ).run(stars, note, ts, adminDisplayName, id);
  } else if (input.action === 'reject') {
    db.prepare(
      `UPDATE prompt_cases
       SET hall_status = 'rejected', hall_stars = 0, hall_review_note = ?,
           hall_reviewed_at = ?, hall_reviewed_by = ?
       WHERE id = ?`,
    ).run(note, ts, adminDisplayName, id);
  } else {
    db.prepare(
      `UPDATE prompt_cases
       SET hall_status = 'none', hall_stars = 0, hall_review_note = ?,
           hall_reviewed_at = ?, hall_reviewed_by = ?
       WHERE id = ?`,
    ).run(note, ts, adminDisplayName, id);
  }

  const updated = db
    .prepare(
      `SELECT p.*, u.username as owner_username, u.display_name as owner_display_name
       FROM prompt_cases p LEFT JOIN users u ON u.id = p.owner_user_id
       WHERE p.id = ?`,
    )
    .get(id) as Record<string, unknown>;
  return mapPromptCaseRow(updated, new Map(), { stripAnchor: true });
}

function mapFavRow(r: Record<string, unknown>): PromptFavoriteItem {
  return {
    id: String(r.id),
    userId: String(r.user_id || ''),
    sourceOwnerId: r.source_owner_id ? String(r.source_owner_id) : null,
    sourceOwnerName: r.source_owner_name ? String(r.source_owner_name) : null,
    sourceType: (r.source_type as PromptFavoriteItem['sourceType']) || 'custom',
    sourceId: r.source_id ? String(r.source_id) : null,
    repo: String(r.repo || 'general'),
    isoWeek: r.iso_week ? String(r.iso_week) : null,
    category: String(r.category || '常用模板'),
    tags: parseJsonSafe<string[]>(r.tags_json, []),
    title: String(r.title || ''),
    promptText: String(r.prompt_text || ''),
    improvedText: String(r.improved_text || ''),
    note: String(r.note || ''),
    createdAt: String(r.created_at || ''),
    updatedAt: String(r.updated_at || ''),
  };
}

/**
 * List personal-level favorites strictly belonging to `userId`.
 */
export function listFavorites(
  userId: string,
  params?: { repo?: string; category?: string; q?: string },
): PromptFavoriteItem[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT f.*, u.display_name as source_owner_name
       FROM prompt_favorites f
       LEFT JOIN users u ON u.id = f.source_owner_id
       WHERE f.user_id = ?
       ORDER BY f.updated_at DESC, f.created_at DESC`,
    )
    .all(userId) as Record<string, unknown>[];
  let items = rows.map(mapFavRow);

  if (params?.repo && params.repo !== 'all') {
    items = items.filter((i) => i.repo === params.repo);
  }
  if (params?.category && params.category !== 'all') {
    items = items.filter((i) => i.category === params.category);
  }
  if (params?.q && params.q.trim()) {
    const q = params.q.trim().toLowerCase();
    items = items.filter((i) =>
      `${i.title} ${i.repo} ${i.category} ${i.tags.join(' ')} ${i.promptText} ${i.improvedText} ${i.note}`
        .toLowerCase()
        .includes(q),
    );
  }
  return items;
}

export function createOrUpdateFavorite(
  userId: string,
  input: {
    id?: string;
    sourceOwnerId?: string | null;
    sourceType?: 'timeline' | 'prompt_case' | 'custom';
    sourceId?: string | null;
    repo?: string;
    isoWeek?: string | null;
    category?: string;
    tags?: string[];
    title: string;
    promptText: string;
    improvedText?: string;
    note?: string;
  },
): PromptFavoriteItem {
  const db = getDb();
  const ts = nowCnStr();
  const sourceType = input.sourceType || 'custom';
  const sourceId = input.sourceId || null;

  let existing: Record<string, unknown> | undefined;
  if (input.id) {
    existing = db.prepare('SELECT * FROM prompt_favorites WHERE id = ? AND user_id = ?').get(input.id, userId) as
      | Record<string, unknown>
      | undefined;
    if (!existing) throw new Error('无权修改或找不到该收藏记录');
  } else if (sourceId) {
    existing = db
      .prepare('SELECT * FROM prompt_favorites WHERE user_id = ? AND source_type = ? AND source_id = ?')
      .get(userId, sourceType, sourceId) as Record<string, unknown> | undefined;
  }

  const tagsJson = JSON.stringify((input.tags || []).map((t) => t.trim()).filter(Boolean));

  if (existing) {
    const eid = String(existing.id);
    db.prepare(
      `UPDATE prompt_favorites
       SET repo = ?, iso_week = ?, category = ?, tags_json = ?, title = ?,
           prompt_text = ?, improved_text = ?, note = ?, updated_at = ?
       WHERE id = ? AND user_id = ?`,
    ).run(
      input.repo || String(existing.repo || 'general'),
      input.isoWeek ?? (existing.iso_week ? String(existing.iso_week) : null),
      (input.category || String(existing.category || '常用模板')).trim(),
      tagsJson,
      input.title.trim(),
      input.promptText,
      input.improvedText ?? String(existing.improved_text || ''),
      input.note ?? String(existing.note || ''),
      ts,
      eid,
      userId,
    );
    const updated = db
      .prepare(
        `SELECT f.*, u.display_name as source_owner_name
         FROM prompt_favorites f LEFT JOIN users u ON u.id = f.source_owner_id
         WHERE f.id = ?`,
      )
      .get(eid) as Record<string, unknown>;
    return mapFavRow(updated);
  }

  const id = `fav_${crypto.randomBytes(6).toString('hex')}`;
  db.prepare(
    `INSERT INTO prompt_favorites(
      id, user_id, source_owner_id, source_type, source_id, repo, iso_week, category, tags_json,
      title, prompt_text, improved_text, note, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    userId,
    input.sourceOwnerId || null,
    sourceType,
    sourceId,
    input.repo || 'general',
    input.isoWeek || null,
    (input.category || '常用模板').trim(),
    tagsJson,
    input.title.trim(),
    input.promptText,
    input.improvedText || '',
    input.note || '',
    ts,
    ts,
  );

  const created = db
    .prepare(
      `SELECT f.*, u.display_name as source_owner_name
       FROM prompt_favorites f LEFT JOIN users u ON u.id = f.source_owner_id
       WHERE f.id = ?`,
    )
    .get(id) as Record<string, unknown>;
  return mapFavRow(created);
}

export function deleteFavorite(userId: string, id: string): boolean {
  const db = getDb();
  const res = db.prepare('DELETE FROM prompt_favorites WHERE id = ? AND user_id = ?').run(id, userId);
  return Number(res.changes) > 0;
}
