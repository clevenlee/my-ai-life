import crypto from 'node:crypto';
import type { PromptCaseItem, PromptCorrection, PromptFavoriteItem } from '@my-ai-life/shared';
import { getDb, nowCnStr, parseJsonSafe } from '../db/sqlite.ts';

export function listPromptCases(viewerUserId: string, ownerUserId: string): PromptCaseItem[] {
  const db = getDb();
  const favMap = new Map<string, string>();
  for (const r of db
    .prepare(
      "SELECT id, source_id FROM prompt_favorites WHERE user_id = ? AND source_type = 'prompt_case' AND source_id IS NOT NULL",
    )
    .all(viewerUserId) as { id: string; source_id: string }[]) {
    favMap.set(r.source_id, r.id);
  }

  const rows = db
    .prepare(
      `SELECT id, curated_batch, locked, tag, repo, iso_week, anchor_id, time,
              title, summary, highlights_json, original_prompt, corrections_json,
              outcome, improved_prompt
       FROM prompt_cases
       WHERE owner_user_id = ?
       ORDER BY sort_order ASC, id ASC`,
    )
    .all(ownerUserId) as Record<string, unknown>[];

  return rows.map((r) => {
    const id = String(r.id);
    return {
      id,
      curatedBatch: String(r.curated_batch || ''),
      locked: Boolean(r.locked),
      tag: String(r.tag || ''),
      repo: String(r.repo || ''),
      isoWeek: String(r.iso_week || ''),
      anchorId: String(r.anchor_id || ''),
      time: String(r.time || ''),
      title: String(r.title || ''),
      summary: String(r.summary || ''),
      highlights: parseJsonSafe<string[]>(r.highlights_json, []),
      originalPrompt: String(r.original_prompt || ''),
      corrections: parseJsonSafe<PromptCorrection[]>(r.corrections_json, []),
      outcome: String(r.outcome || ''),
      improvedPrompt: String(r.improved_prompt || ''),
      favoriteId: favMap.get(id) || null,
    };
  });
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
