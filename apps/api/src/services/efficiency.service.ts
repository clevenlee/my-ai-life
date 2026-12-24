import { getDb, parseJsonSafe } from '../db/sqlite.ts';

export function getEfficiencyData(ownerUserId: string): Record<string, unknown> {
  const db = getDb();
  const rows = db
    .prepare('SELECT section_key, payload_json, updated_at FROM efficiency_snapshots WHERE owner_user_id = ?')
    .all(ownerUserId) as { section_key: string; payload_json: string; updated_at: string }[];

  const result: Record<string, unknown> = {
    updatedAt: rows[0]?.updated_at || '',
  };
  for (const r of rows) {
    result[r.section_key] = parseJsonSafe<Record<string, unknown>>(r.payload_json, {});
  }
  return result;
}
