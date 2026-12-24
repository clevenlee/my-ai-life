import { spawn } from 'node:child_process';
import path from 'node:path';
import type { SyncRunRecord } from '@my-ai-life/shared';
import { DB_PATH, DEFAULT_ADMIN_ID, ROOT_DIR, getDb } from '../db/sqlite.ts';

interface SyncLiveState {
  running: boolean;
  mode: string;
  startedAt: string;
  lastResult: Record<string, unknown> | null;
}

const state: SyncLiveState = {
  running: false,
  mode: 'incremental',
  startedAt: '',
  lastResult: null,
};

export function getSyncStatus(): { live: SyncLiveState; history: SyncRunRecord[] } {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT id, mode, status, started_at, finished_at, duration_sec,
              added_turns, updated_turns, added_orca, sealed_weeks_skipped, message
       FROM sync_runs ORDER BY id DESC LIMIT 12`,
    )
    .all() as Record<string, unknown>[];

  const history: SyncRunRecord[] = rows.map((r) => ({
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
  }));

  return { live: { ...state }, history };
}

export function triggerSync(options?: { rebuild?: boolean }): Promise<Record<string, unknown>> {
  if (state.running) {
    return Promise.resolve({
      status: 'running',
      message: '已有更新任务正在执行，请稍候...',
    });
  }

  const rebuild = Boolean(options?.rebuild);
  state.running = true;
  state.mode = rebuild ? 'rebuild' : 'incremental';
  state.startedAt = new Date().toISOString();

  const scriptPath = path.join(ROOT_DIR, 'scripts', 'sync-to-sqlite.py');
  const args = [scriptPath, '--db', DB_PATH, '--owner-id', DEFAULT_ADMIN_ID, '--record-run'];
  if (rebuild) args.push('--rebuild');

  return new Promise((resolve) => {
    const child = spawn('python3', args, { cwd: ROOT_DIR, env: process.env });
    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (d) => {
      stdout += d.toString();
    });
    child.stderr.on('data', (d) => {
      stderr += d.toString();
    });

    child.on('close', (code) => {
      state.running = false;
      const marker = '__SYNC_RESULT_JSON__:';
      const idx = stdout.lastIndexOf(marker);
      let parsed: Record<string, unknown> = {
        status: code === 0 ? 'completed' : 'failed',
        message: code === 0 ? '同步完成' : stderr.trim() || stdout.trim() || `同步退出码 ${code}`,
      };
      if (idx !== -1) {
        const line = stdout.slice(idx + marker.length).trim().split('\n')[0];
        try {
          parsed = JSON.parse(line) as Record<string, unknown>;
        } catch {
          // keep fallback
        }
      }
      state.lastResult = parsed;
      resolve(parsed);
    });

    child.on('error', (err) => {
      state.running = false;
      const res = { status: 'failed', message: `无法启动同步脚本：${err.message}` };
      state.lastResult = res;
      resolve(res);
    });
  });
}
