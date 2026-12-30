import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SyncRunRecord } from '@my-ai-life/shared';
import { DEFAULT_ADMIN_ID, ROOT_DIR, getDb, nowCnStr } from '../db/sqlite.ts';
import { redactSensitiveText } from '../utils/privacy.ts';
import { pushIncrementalIngest, type IngestPushPayload } from './ingest.service.ts';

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

function ensureSeedDataForAdmin(): void {
  const db = getDb();
  const ownerId = DEFAULT_ADMIN_ID;
  const ts = nowCnStr();

  const seedPromptsPath = path.join(ROOT_DIR, 'data', 'seeds', 'curated-prompts.json');
  if (fs.existsSync(seedPromptsPath)) {
    try {
      const cases = JSON.parse(fs.readFileSync(seedPromptsPath, 'utf8')) as Record<string, unknown>[];
      const stmt = db.prepare(
        `INSERT OR IGNORE INTO prompt_cases(
          id, owner_user_id, curated_batch, locked, tag, repo, iso_week, anchor_id, time,
          title, summary, highlights_json, original_prompt, corrections_json,
          outcome, improved_prompt, sort_order
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      cases.forEach((c, idx) => {
        stmt.run(
          String(c.id),
          ownerId,
          String(c.curated_batch || 'seed'),
          c.locked === false ? 0 : 1,
          String(c.tag || '实战案例'),
          String(c.repo || 'general'),
          String(c.iso_week || '2026-W51'),
          String(c.anchor_id || ''),
          String(c.time || ''),
          redactSensitiveText(String(c.title || '')).text,
          redactSensitiveText(String(c.summary || '')).text,
          JSON.stringify(c.highlights || []),
          redactSensitiveText(String(c.original_prompt || '')).text,
          redactSensitiveText(JSON.stringify(c.corrections || [])).text,
          redactSensitiveText(String(c.outcome || '')).text,
          redactSensitiveText(String(c.improved_prompt || '')).text,
          idx + 1,
        );
      });
    } catch {
      // ignore malformed seed file
    }
  }

  const seedWechatPath = path.join(ROOT_DIR, 'data', 'seeds', 'wechat-milestones.json');
  if (fs.existsSync(seedWechatPath)) {
    try {
      const wlist = JSON.parse(fs.readFileSync(seedWechatPath, 'utf8')) as Record<string, unknown>[];
      const stmt = db.prepare(
        `INSERT OR IGNORE INTO wechat_milestones(
          id, owner_user_id, iso_week, repo, time, end_time, nav_summary, title, prompt, output, attachments_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const w of wlist) {
        stmt.run(
          String(w.id),
          ownerId,
          String(w.iso_week || ''),
          String(w.repo || 'general'),
          String(w.time || ''),
          String(w.end_time || w.time || ''),
          redactSensitiveText(String(w.nav_summary || w.title || '')).text,
          redactSensitiveText(String(w.title || '')).text,
          redactSensitiveText(String(w.prompt || '')).text,
          redactSensitiveText(String(w.output || '')).text,
          JSON.stringify(w.attachments || []),
          ts,
        );
      }
    } catch {
      // ignore malformed seed file
    }
  }
}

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

/**
 * Unified Node.js local telemetry sync using `packages/sync-agent/sync-agent.mjs`
 * (zero Python dependency, 100% shared multi-harness parser & privacy redaction engine).
 */
export function triggerSync(options?: { rebuild?: boolean }): Promise<Record<string, unknown>> {
  if (state.running) {
    return Promise.resolve({
      status: 'running',
      message: '已有更新任务正在执行，请稍候...',
    });
  }

  const rebuild = Boolean(options?.rebuild);
  const t0 = Date.now();
  const startedCn = nowCnStr();
  state.running = true;
  state.mode = rebuild ? 'rebuild' : 'incremental';
  state.startedAt = new Date().toISOString();

  const db = getDb();
  ensureSeedDataForAdmin();

  const runRow = db
    .prepare(
      "INSERT INTO sync_runs(owner_user_id, mode, status, started_at, message) VALUES (?, ?, 'running', ?, '正在通过统一 Node 采集内核直采本机数据...')",
    )
    .run(DEFAULT_ADMIN_ID, state.mode, startedCn);
  const runId = Number(runRow.lastInsertRowid);

  const tmpDumpFile = path.join(os.tmpdir(), `mal-local-sync-${process.pid}-${Date.now()}.json`);
  const agentScript = path.join(ROOT_DIR, 'packages', 'sync-agent', 'sync-agent.mjs');
  const args = [
    agentScript,
    '--dry-run',
    '--yes',
    '--since',
    '2026-10-01',
    '--dump-json',
    tmpDumpFile,
  ];
  if (rebuild) args.push('--rebuild');
  else args.push('--force'); // scan local files cleanly; pushIncrementalIngest enforces DB watermarks & sealed weeks!

  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd: ROOT_DIR, env: process.env });
    let stderr = '';
    child.stderr.on('data', (d) => {
      stderr += d.toString();
    });

    child.on('close', (code) => {
      state.running = false;
      const finishedCn = nowCnStr();
      const durSec = Math.round(((Date.now() - t0) / 1000) * 100) / 100;

      try {
        if (code !== 0 || !fs.existsSync(tmpDumpFile)) {
          throw new Error(stderr.trim() || `采集进程退出码 ${code}`);
        }
        const payload = JSON.parse(fs.readFileSync(tmpDumpFile, 'utf8')) as IngestPushPayload;
        payload.mode = rebuild ? 'rebuild' : 'incremental';
        // Avoid machine fingerprint mismatch if admin also uses another physical laptop on default-machine
        delete payload.machineFingerprint;

        const adminRow = db
          .prepare('SELECT ingest_token FROM users WHERE id = ?')
          .get(DEFAULT_ADMIN_ID) as { ingest_token?: string } | undefined;
        if (!adminRow?.ingest_token) {
          throw new Error('未找到默认管理员账号的 Ingest Token');
        }

        const ingestRes = pushIncrementalIngest(adminRow.ingest_token, payload);
        const addedTurns = Number(ingestRes.addedTurns || 0);
        const updatedTurns = Number(ingestRes.updatedTurns || 0);
        const addedOrca = Number(ingestRes.addedOrca || 0);
        const sealedSkipped = Number(ingestRes.sealedWeeksSkipped || 0);
        const msg = `同步成功（统一 Node 原生直采 + 隐私脱敏）：新增 ${addedTurns} 轮对话、更新 ${updatedTurns} 轮、新增 ${addedOrca} 次 Orca，跳过 ${sealedSkipped} 个已封存周（${durSec}s）`;

        db.prepare(
          `UPDATE sync_runs
           SET status = 'completed', finished_at = ?, duration_sec = ?,
               added_turns = ?, updated_turns = ?, added_orca = ?, sealed_weeks_skipped = ?, message = ?
           WHERE id = ?`,
        ).run(finishedCn, durSec, addedTurns, updatedTurns, addedOrca, sealedSkipped, msg, runId);

        for (const [k, v] of [
          ['last_sync_at', finishedCn],
          ['window', `2026-10-01 ~ ${finishedCn.slice(0, 10)}`],
        ] as const) {
          db.prepare(
            `INSERT INTO app_meta(key, value, updated_at) VALUES (?, ?, ?)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
          ).run(k, v, finishedCn);
        }

        const resObj = {
          status: 'completed',
          mode: state.mode,
          finishedAt: finishedCn,
          durationSec: durSec,
          addedTurns,
          updatedTurns,
          addedOrca,
          sealedWeeksSkipped: sealedSkipped,
          message: msg,
        };
        state.lastResult = resObj;
        resolve(resObj);
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        db.prepare("UPDATE sync_runs SET status = 'failed', finished_at = ?, duration_sec = ?, message = ? WHERE id = ?").run(
          finishedCn,
          durSec,
          errMsg,
          runId,
        );
        const failObj = { status: 'failed', message: errMsg };
        state.lastResult = failObj;
        resolve(failObj);
      } finally {
        try {
          if (fs.existsSync(tmpDumpFile)) fs.unlinkSync(tmpDumpFile);
        } catch {
          // ignore
        }
      }
    });

    child.on('error', (err) => {
      state.running = false;
      const errMsg = `无法启动 Node 采集内核：${err.message}`;
      db.prepare("UPDATE sync_runs SET status = 'failed', finished_at = ?, message = ? WHERE id = ?").run(
        nowCnStr(),
        errMsg,
        runId,
      );
      const res = { status: 'failed', message: errMsg };
      state.lastResult = res;
      resolve(res);
    });
  });
}
