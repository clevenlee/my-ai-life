import type { DatabaseSync } from 'node:sqlite';
import {
  REDACTION_RULES_VERSION,
  redactSensitiveText as rawRedactSensitiveText,
  type RedactionResult,
} from '../../../../packages/sync-agent/sync-agent.mjs';

export { REDACTION_RULES_VERSION, type RedactionResult };

const ALREADY_REDACTED_COOKIE_RE = /(?:Set-)?Cookie\s*:\s*\[REDACTED:COOKIE\]/gi;

/**
 * Idempotent wrapper around sync-agent's `redactSensitiveText`.
 * Preserves already-redacted `Cookie: [REDACTED:COOKIE]` placeholders verbatim so repeated scans
 * never collapse whitespace or double-count redacted hits.
 */
export function redactSensitiveText(input: string): RedactionResult {
  if (typeof input !== 'string' || !input) {
    return rawRedactSensitiveText(input);
  }
  if (!input.includes('[REDACTED:COOKIE]')) {
    return rawRedactSensitiveText(input);
  }
  const preserved: string[] = [];
  const masked = input.replace(ALREADY_REDACTED_COOKIE_RE, (match) => {
    const idx = preserved.length;
    preserved.push(match);
    return `\u0000MAL_REDACTED_COOKIE_${idx}\u0000`;
  });
  if (preserved.length === 0) {
    return rawRedactSensitiveText(input);
  }
  const res = rawRedactSensitiveText(masked);
  const restored = res.text.replace(/\u0000MAL_REDACTED_COOKIE_(\d+)\u0000/g, (_m, idxStr) => {
    return preserved[Number(idxStr)] ?? '';
  });
  return {
    ...res,
    text: restored,
  };
}

export const DB_SANITIZE_SCHEMA_VERSION = `${REDACTION_RULES_VERSION}+tables-v2`;

export interface DatabaseSanitizeReport {
  rulesVersion: string;
  scannedRows: number;
  updatedRows: number;
  redactedHits: number;
  byTable: Record<string, { updatedRows: number; redactedHits: number }>;
}

/**
 * Recursively redact all string leaves in a JSON value without breaking JSON structure.
 * If the input is corrupted JSON, preserve it verbatim so we never corrupt stored rows.
 */
function redactJsonStringLeaves(raw: string): { text: string; count: number; changed: boolean } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { text: raw, count: 0, changed: false };
  }

  let hits = 0;
  let changed = false;

  const walk = (node: unknown): unknown => {
    if (typeof node === 'string') {
      if (!node) return node;
      const res = redactSensitiveText(node);
      if (res.count > 0 || res.text !== node) {
        hits += res.count;
        changed = true;
      }
      return res.text;
    }
    if (Array.isArray(node)) {
      return node.map((item) => walk(item));
    }
    if (node && typeof node === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        out[k] = walk(v);
      }
      return out;
    }
    return node;
  };

  const next = walk(parsed);
  if (!changed) {
    return { text: raw, count: 0, changed: false };
  }
  return { text: JSON.stringify(next), count: hits, changed: true };
}

/**
 * Scan and sanitize all stored conversational, prompt, insight & arena tables in SQLite in-place.
 * Idempotent: running a second time yields updatedRows = 0 and redactedHits = 0.
 */
export function sanitizeDatabaseSecrets(db: DatabaseSync): DatabaseSanitizeReport {
  const byTable: Record<string, { updatedRows: number; redactedHits: number }> = {};
  let scannedRows = 0;
  let updatedRows = 0;
  let redactedHits = 0;

  const scrubTable = (
    table: string,
    pkColsInput: string | string[],
    textCols: string[],
    charCountPairs: [string, string][] = [],
    jsonCols: string[] = [],
  ) => {
    const pkCols = Array.isArray(pkColsInput) ? pkColsInput : [pkColsInput];
    const existingCols = new Set(
      (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name),
    );
    if (!pkCols.every((c) => existingCols.has(c))) return;
    const activeTextCols = textCols.filter((c) => existingCols.has(c));
    const activeJsonCols = jsonCols.filter((c) => existingCols.has(c));
    const activeCols = [...activeTextCols, ...activeJsonCols];
    if (!activeCols.length) return;

    const jsonColSet = new Set(activeJsonCols);
    const hasRedactedCountCol = existingCols.has('redacted_count');
    const selectCols = [...pkCols, ...activeCols, ...(hasRedactedCountCol ? ['redacted_count'] : [])];
    const rows = db.prepare(`SELECT ${selectCols.join(', ')} FROM ${table}`).all() as Record<string, unknown>[];

    let tblUpdated = 0;
    let tblHits = 0;

    const extraCharCols = charCountPairs.filter(
      ([src, lenCol]) => activeTextCols.includes(src) && existingCols.has(lenCol),
    );
    const setClauses = [
      ...activeCols.map((c) => `${c} = ?`),
      ...extraCharCols.map(([, lenCol]) => `${lenCol} = ?`),
      ...(hasRedactedCountCol ? ['redacted_count = COALESCE(redacted_count, 0) + ?'] : []),
    ];
    const whereClause = pkCols.map((c) => `${c} = ?`).join(' AND ');
    const updStmt = db.prepare(`UPDATE ${table} SET ${setClauses.join(', ')} WHERE ${whereClause}`);

    const spName = `sp_scrub_${table.replace(/[^a-zA-Z0-9_]/g, '_')}`;
    db.exec(`SAVEPOINT ${spName};`);
    try {
      for (const row of rows) {
        scannedRows += 1;
        let rowHits = 0;
        let changed = false;
        const nextVals: Record<string, string> = {};

        for (const col of activeCols) {
          const orig = String(row[col] ?? '');
          if (!orig) {
            nextVals[col] = '';
            continue;
          }
          if (jsonColSet.has(col)) {
            const res = redactJsonStringLeaves(orig);
            nextVals[col] = res.text;
            if (res.changed) {
              rowHits += res.count;
              changed = true;
            }
          } else {
            const res = redactSensitiveText(orig);
            nextVals[col] = res.text;
            if (res.count > 0 || res.text !== orig) {
              rowHits += res.count;
              changed = true;
            }
          }
        }

        if (changed) {
          const binds: (string | number)[] = activeCols.map((c) => nextVals[c]);
          for (const [srcCol] of extraCharCols) {
            binds.push(nextVals[srcCol].length);
          }
          if (hasRedactedCountCol) {
            binds.push(rowHits);
          }
          for (const pk of pkCols) {
            binds.push(row[pk] as string | number);
          }
          updStmt.run(...binds);
          tblUpdated += 1;
          tblHits += rowHits;
        }
      }
      db.exec(`RELEASE SAVEPOINT ${spName};`);
    } catch (err) {
      try {
        db.exec(`ROLLBACK TO SAVEPOINT ${spName}; RELEASE SAVEPOINT ${spName};`);
      } catch (rbErr) {
        console.warn(`[privacy] rollback failed for ${table}:`, rbErr);
      }
      throw err;
    }

    byTable[table] = { updatedRows: tblUpdated, redactedHits: tblHits };
    updatedRows += tblUpdated;
    redactedHits += tblHits;
  };

  scrubTable(
    'timeline_turns',
    'id',
    ['title', 'outline_text', 'prompt', 'output'],
    [
      ['prompt', 'prompt_chars'],
      ['output', 'output_chars'],
    ],
  );
  scrubTable(
    'orca_dispatches',
    'id',
    ['title', 'prompt', 'output'],
    [
      ['prompt', 'prompt_chars'],
      ['output', 'output_chars'],
    ],
  );
  scrubTable('wechat_milestones', 'id', ['title', 'nav_summary', 'prompt', 'output']);
  scrubTable(
    'prompt_cases',
    'id',
    ['title', 'summary', 'original_prompt', 'outcome', 'improved_prompt'],
    [],
    ['corrections_json', 'highlights_json'],
  );
  scrubTable('prompt_favorites', 'id', ['title', 'prompt_text', 'improved_text', 'note']);
  scrubTable(
    'ai_insight_cards',
    'id',
    ['title', 'summary', 'original_prompt', 'suggested_prompt', 'rule_snippet'],
    [],
    ['actions_json'],
  );
  scrubTable(
    'ai_arena_reports',
    'id',
    ['public_highlight', 'private_coaching'],
    [],
    ['dimensions_json'],
  );
  scrubTable('ai_arena_period_summaries', ['period_type', 'period_key'], ['summary_markdown']);

  return {
    rulesVersion: REDACTION_RULES_VERSION,
    scannedRows,
    updatedRows,
    redactedHits,
    byTable,
  };
}
