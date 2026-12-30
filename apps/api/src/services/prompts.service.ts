import crypto from 'node:crypto';
import {
  type HallOfFameStatus,
  type PromptAttachment,
  type PromptCaseItem,
  type PromptCaseStatus,
  type PromptCorrection,
  type PromptFavoriteItem,
  type PromptTagGroup,
  type PromptTagItem,
} from '@my-ai-life/shared';
import { getDb, HttpError, nowCnStr, parseJsonSafe, runInSavepoint } from '../db/sqlite.ts';
import { redactSensitiveText } from '../utils/privacy.ts';

export function listPromptTags(includeDisabled = true): PromptTagItem[] {
  const db = getDb();
  const sql = includeDisabled
    ? 'SELECT * FROM prompt_tags ORDER BY CASE group_type WHEN \'scenario\' THEN 0 ELSE 1 END, sort_order ASC, id ASC'
    : "SELECT * FROM prompt_tags WHERE enabled = 1 ORDER BY CASE group_type WHEN 'scenario' THEN 0 ELSE 1 END, sort_order ASC, id ASC";
  const rows = db.prepare(sql).all() as Record<string, unknown>[];
  return rows.map((r) => ({
    id: String(r.id),
    name: String(r.name),
    groupType: (r.group_type === 'harness' ? 'harness' : 'scenario') as PromptTagGroup,
    enabled: Boolean(r.enabled),
    sortOrder: Number(r.sort_order || 100),
    createdAt: String(r.created_at || ''),
    updatedAt: String(r.updated_at || ''),
  }));
}

export function createPromptTag(input: { name: string; groupType?: PromptTagGroup }): PromptTagItem {
  const db = getDb();
  const name = input.name.trim();
  if (!name || name.length > 32) throw new HttpError(400, '标签名称需为 1~32 个字符');
  const dup = db.prepare('SELECT id FROM prompt_tags WHERE name = ?').get(name) as { id?: string } | undefined;
  if (dup?.id) throw new HttpError(400, `标签「${name}」已存在`);

  const groupType: PromptTagGroup = input.groupType === 'harness' ? 'harness' : 'scenario';
  const maxSortRow = db
    .prepare('SELECT MAX(sort_order) as m FROM prompt_tags WHERE group_type = ?')
    .get(groupType) as { m?: number } | undefined;
  const sortOrder = maxSortRow?.m != null ? Number(maxSortRow.m) + 1 : groupType === 'harness' ? 120 : 20;
  const id = `tag_${crypto.randomBytes(5).toString('hex')}`;
  const ts = nowCnStr();

  db.prepare(
    `INSERT INTO prompt_tags(id, name, group_type, enabled, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, 1, ?, ?, ?)`,
  ).run(id, name, groupType, sortOrder, ts, ts);

  return listPromptTags(true).find((t) => t.id === id)!;
}

/**
 * Edit a prompt tag's name, groupType, or enabled flag.
 * Tags can NEVER be deleted (only disabled) to preserve historical prompt references.
 */
export function updatePromptTag(
  id: string,
  input: { name?: string; groupType?: PromptTagGroup; enabled?: boolean },
): PromptTagItem {
  const db = getDb();
  const existing = db.prepare('SELECT * FROM prompt_tags WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  if (!existing) throw new HttpError(404, '找不到该标签');

  const oldName = String(existing.name);
  const nextName = input.name !== undefined ? input.name.trim() : oldName;
  if (!nextName || nextName.length > 32) throw new HttpError(400, '标签名称需为 1~32 个字符');
  if (nextName !== oldName) {
    const dup = db.prepare('SELECT id FROM prompt_tags WHERE name = ? AND id != ?').get(nextName, id) as
      | { id?: string }
      | undefined;
    if (dup?.id) throw new HttpError(400, `标签「${nextName}」已存在`);
  }

  const nextGroup: PromptTagGroup =
    input.groupType === 'harness' || input.groupType === 'scenario'
      ? input.groupType
      : existing.group_type === 'harness'
        ? 'harness'
        : 'scenario';
  const nextEnabled = input.enabled !== undefined ? (input.enabled ? 1 : 0) : Number(existing.enabled ?? 1);
  const ts = nowCnStr();

  runInSavepoint(db, 'update_prompt_tag', () => {
    db.prepare('UPDATE prompt_tags SET name = ?, group_type = ?, enabled = ?, updated_at = ? WHERE id = ?').run(
      nextName,
      nextGroup,
      nextEnabled,
      ts,
      id,
    );

    // Propagate rename to existing prompt_cases so historical references stay consistent
    if (nextName !== oldName) {
      const cases = db.prepare('SELECT id, tag, tags_json FROM prompt_cases').all() as {
        id: string;
        tag: string;
        tags_json: string;
      }[];
      const upd = db.prepare('UPDATE prompt_cases SET tag = ?, tags_json = ? WHERE id = ?');
      for (const c of cases) {
        const arr = parseJsonSafe<string[]>(c.tags_json, []);
        let changed = false;
        const nextArr = arr.map((t) => {
          if (t === oldName) {
            changed = true;
            return nextName;
          }
          return t;
        });
        const nextPrimary = c.tag === oldName ? nextName : c.tag;
        if (changed || nextPrimary !== c.tag) {
          upd.run(nextPrimary, JSON.stringify([...new Set(nextArr)]), c.id);
        }
      }
    }
  });

  return listPromptTags(true).find((t) => t.id === id)!;
}

function normalizePromptTags(tags?: string[], fallbackTag?: string): string[] {
  const validSet = new Set(listPromptTags(true).map((t) => t.name));
  const raw = Array.isArray(tags) ? tags : [];
  const valid = raw.map((t) => String(t).trim()).filter((t) => validSet.has(t));
  if (valid.length) return [...new Set(valid)];
  if (fallbackTag && validSet.has(fallbackTag.trim())) {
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
    status: (r.status === 'canceled' ? 'canceled' : r.status === 'draft' ? 'draft' : 'active') as PromptCaseStatus,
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

  // Only owner can view their own canceled or draft list
  const effectiveStatus: PromptCaseStatus =
    (status === 'canceled' || status === 'draft') && viewerUserId === ownerUserId ? status : 'active';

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

const SAFE_RELATIVE_ATT_URL_RE = /^\/api\/attachments\/[a-zA-Z0-9_-]{1,128}$/;

/**
 * Verify ownership of every client-supplied attachment ID and reconstruct metadata strictly from SQLite.
 * Prevents foreign attachment IDOR binding and spoofed external URLs, while preserving already-stored
 * legacy attachments (with safe internal `/api/attachments/<id>` URLs) when editing existing cases.
 */
function resolveOwnedPromptAttachments(
  ownerUserId: string,
  rawAttachments: PromptAttachment[],
  existingAttachmentsJson?: string,
): PromptAttachment[] {
  const orderedIds: string[] = [];
  const seen = new Set<string>();
  for (const item of rawAttachments) {
    const id = item && typeof item.id === 'string' ? item.id.trim() : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    orderedIds.push(id);
  }
  if (!orderedIds.length) return [];

  const existingLegacyById = new Map<string, PromptAttachment>();
  if (existingAttachmentsJson) {
    for (const prev of parseJsonSafe<PromptAttachment[]>(existingAttachmentsJson, [])) {
      if (
        prev &&
        typeof prev.id === 'string' &&
        prev.id.trim() &&
        typeof prev.url === 'string' &&
        SAFE_RELATIVE_ATT_URL_RE.test(prev.url.trim())
      ) {
        existingLegacyById.set(prev.id.trim(), prev);
      }
    }
  }

  const db = getDb();
  const placeholders = orderedIds.map(() => '?').join(', ');
  const rows = db
    .prepare(
      `SELECT id, file_name, mime_type, size_bytes, is_image, created_at
       FROM prompt_attachments
       WHERE owner_user_id = ? AND id IN (${placeholders})`,
    )
    .all(ownerUserId, ...orderedIds) as {
    id: string;
    file_name: string;
    mime_type: string;
    size_bytes: number;
    is_image: number;
    created_at: string;
  }[];

  const byId = new Map(rows.map((r) => [r.id, r]));
  const verified: PromptAttachment[] = [];
  for (const id of orderedIds) {
    const row = byId.get(id);
    if (row) {
      verified.push({
        id: row.id,
        name: row.file_name,
        mimeType: row.mime_type || 'application/octet-stream',
        size: Number(row.size_bytes || 0),
        isImage: Boolean(row.is_image),
        url: `/api/attachments/${row.id}`,
        uploadedAt: String(row.created_at || ''),
      });
      continue;
    }
    const legacy = existingLegacyById.get(id);
    if (legacy) {
      verified.push(legacy);
    }
  }
  return verified;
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
    status?: 'active' | 'draft';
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

  const normalizedTags = normalizePromptTags(input.tags, input.tag);
  const primaryTag = normalizedTags[0] || (input.tag || '').trim() || (existing ? String(existing.tag || '') : '') || '功能开发';
  const tagsToStore = normalizedTags.length
    ? normalizedTags
    : existing
      ? parseJsonSafe<string[]>(existing.tags_json, [])
      : [];

  const safeTitle = redactSensitiveText(input.title.trim()).text;
  const summary = redactSensitiveText((input.summary ?? '').trim() || safeTitle).text;
  const highlights = (input.highlights || []).map((s) => redactSensitiveText(s.trim()).text).filter(Boolean);
  const corrections = (input.corrections || [])
    .filter((c) => c.text?.trim())
    .map((c) => ({ time: c.time, text: redactSensitiveText(c.text.trim()).text }));
  const safeOriginal = redactSensitiveText(input.originalPrompt).text;
  const safeOutcome = redactSensitiveText((input.outcome ?? (existing ? String(existing.outcome || '') : '')).trim()).text;
  // NEVER auto-copy originalPrompt when improvedPrompt is left blank!
  const improved = redactSensitiveText((input.improvedPrompt ?? '').trim()).text;
  // Only update attachments when an explicit Array is provided (undefined or null preserves existing attachments)
  const verifiedAttachments = Array.isArray(input.attachments)
    ? resolveOwnedPromptAttachments(
        ownerUserId,
        input.attachments,
        existing ? String(existing.attachments_json || '[]') : undefined,
      )
    : null;
  const targetStatus: 'active' | 'draft' = input.status === 'draft' ? 'draft' : 'active';

  if (existing) {
    const eid = String(existing.id);
    // Never downgrade an already-active case back to draft during automated agent submission
    const nextStatus: 'active' | 'draft' =
      targetStatus === 'draft' && existing.status === 'active' ? 'active' : targetStatus;
    const nextAttachmentsJson =
      verifiedAttachments !== null ? JSON.stringify(verifiedAttachments) : String(existing.attachments_json || '[]');
    db.prepare(
      `UPDATE prompt_cases
       SET tag = ?, tags_json = ?, repo = ?, iso_week = ?, anchor_id = ?, time = ?, title = ?, summary = ?,
           highlights_json = ?, original_prompt = ?, corrections_json = ?, outcome = ?, improved_prompt = ?,
           attachments_json = ?, status = ?, canceled_at = NULL
       WHERE id = ? AND owner_user_id = ?`,
    ).run(
      primaryTag,
      JSON.stringify(tagsToStore),
      (input.repo || String(existing.repo || 'general')).trim(),
      (input.isoWeek ?? String(existing.iso_week || '')).trim(),
      anchorId || String(existing.anchor_id || ''),
      (input.time || String(existing.time || ts.slice(0, 16))).trim(),
      safeTitle,
      summary,
      JSON.stringify(highlights),
      safeOriginal,
      JSON.stringify(corrections),
      safeOutcome,
      improved,
      nextAttachmentsJson,
      nextStatus,
      eid,
      ownerUserId,
    );
    return listPromptCases(ownerUserId, ownerUserId, nextStatus).find((c) => c.id === eid)!;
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
    ) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'none', 0, ?)`,
  ).run(
    id,
    ownerUserId,
    input.curatedBatch || (targetStatus === 'draft' ? 'ai-coach-draft' : anchorId ? 'user-curated' : 'manual'),
    primaryTag,
    JSON.stringify(tagsToStore),
    (input.repo || 'general').trim(),
    (input.isoWeek || '').trim(),
    anchorId,
    (input.time || ts.slice(0, 16)).trim(),
    safeTitle,
    summary,
    JSON.stringify(highlights),
    safeOriginal,
    JSON.stringify(corrections),
    safeOutcome,
    improved,
    JSON.stringify(verifiedAttachments || []),
    targetStatus,
    sortOrder,
  );

  return listPromptCases(ownerUserId, ownerUserId, targetStatus).find((c) => c.id === id)!;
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
  if (!row) throw new HttpError(403, '无权操作或找不到该优秀提示词');
  if (row.status === 'canceled') throw new HttpError(400, '已取消的提示词不能申请上榜，请先恢复');
  if (row.status !== 'active') throw new HttpError(400, '草稿状态的提示词不能直接申请上榜，请先发布为正式提示词');
  if (row.hall_status === 'approved') throw new HttpError(400, '该提示词已在团队黄金榜中');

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
  if (!row) throw new HttpError(404, '找不到该优秀提示词');

  const ts = nowCnStr();
  const note = (input.reviewNote || '').trim();

  if (input.action === 'approve') {
    let stars = 5;
    if (input.stars !== undefined && input.stars !== null) {
      const parsed = Number(input.stars);
      if (!Number.isFinite(parsed)) {
        throw new HttpError(400, '评分星级必须为有效数字');
      }
      stars = Math.min(5, Math.max(1, Math.round(parsed)));
    }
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
    if (!existing) throw new HttpError(403, '无权修改或找不到该收藏记录');
  } else if (sourceId) {
    existing = db
      .prepare('SELECT * FROM prompt_favorites WHERE user_id = ? AND source_type = ? AND source_id = ?')
      .get(userId, sourceType, sourceId) as Record<string, unknown> | undefined;
  }

  const tagsJson = JSON.stringify((input.tags || []).map((t) => t.trim()).filter(Boolean));
  const safeTitle = redactSensitiveText(input.title.trim()).text;
  const safePromptText = redactSensitiveText(input.promptText).text;
  const safeImprovedText =
    input.improvedText !== undefined ? redactSensitiveText(input.improvedText).text : undefined;
  const safeNote = input.note !== undefined ? redactSensitiveText(input.note).text : undefined;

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
      safeTitle,
      safePromptText,
      safeImprovedText ?? String(existing.improved_text || ''),
      safeNote ?? String(existing.note || ''),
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
    safeTitle,
    safePromptText,
    safeImprovedText || '',
    safeNote || '',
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
