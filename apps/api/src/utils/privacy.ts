import type { DatabaseSync } from 'node:sqlite';
import {
  REDACTION_RULES_VERSION,
  redactSensitiveText,
  type RedactionResult,
} from '../../../../packages/sync-agent/sync-agent.mjs';

export { REDACTION_RULES_VERSION, redactSensitiveText, type RedactionResult };

export interface DatabaseSanitizeReport {
  rulesVersion: string;
  scannedRows: number;
  updatedRows: number;
  redactedHits: number;
  byTable: Record<string, { updatedRows: number; redactedHits: number }>;
}

/**
 * Scan and sanitize all stored conversational & prompt tables in SQLite in-place.
 * Idempotent: running a second time yields updatedRows = 0 and redactedHits = 0.
 */
export function sanitizeDatabaseSecrets(db: DatabaseSync): DatabaseSanitizeReport {
  const byTable: Record<string, { updatedRows: number; redactedHits: number }> = {};
  let scannedRows = 0;
  let updatedRows = 0;
  let redactedHits = 0;

  const scrubTable = (
    table: string,
    pkCol: string,
    textCols: string[],
    charCountPairs: [string, string][] = [],
  ) => {
    const existingCols = new Set(
      (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name),
    );
    const activeCols = textCols.filter((c) => existingCols.has(c));
    if (!existingCols.has(pkCol) || !activeCols.length) return;

    const hasRedactedCountCol = existingCols.has('redacted_count');
    const selectCols = [pkCol, ...activeCols, ...(hasRedactedCountCol ? ['redacted_count'] : [])];
    const rows = db.prepare(`SELECT ${selectCols.join(', ')} FROM ${table}`).all() as Record<string, unknown>[];

    let tblUpdated = 0;
    let tblHits = 0;

    const extraCharCols = charCountPairs.filter(([src, lenCol]) => activeCols.includes(src) && existingCols.has(lenCol));
    const setClauses = [
      ...activeCols.map((c) => `${c} = ?`),
      ...extraCharCols.map(([, lenCol]) => `${lenCol} = ?`),
      ...(hasRedactedCountCol ? ['redacted_count = COALESCE(redacted_count, 0) + ?'] : []),
    ];
    const updStmt = db.prepare(`UPDATE ${table} SET ${setClauses.join(', ')} WHERE ${pkCol} = ?`);

    db.exec('BEGIN TRANSACTION;');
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
          const res = redactSensitiveText(orig);
          nextVals[col] = res.text;
          if (res.count > 0 || res.text !== orig) {
            rowHits += res.count;
            changed = true;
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
          binds.push(row[pkCol] as string | number);
          updStmt.run(...binds);
          tblUpdated += 1;
          tblHits += rowHits;
        }
      }
      db.exec('COMMIT;');
    } catch (err) {
      db.exec('ROLLBACK;');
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
  scrubTable('prompt_cases', 'id', ['title', 'summary', 'original_prompt', 'corrections_json', 'outcome', 'improved_prompt']);
  scrubTable('prompt_favorites', 'id', ['title', 'prompt_text', 'improved_text', 'note']);

  return {
    rulesVersion: REDACTION_RULES_VERSION,
    scannedRows,
    updatedRows,
    redactedHits,
    byTable,
  };
}
