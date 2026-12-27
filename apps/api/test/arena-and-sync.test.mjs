import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { URL } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
const LIVE_DB_PATH = path.join(REPO_ROOT, 'data', 'my-ai-life.sqlite');
const SYNC_AGENT_PATH = path.join(REPO_ROOT, 'packages', 'sync-agent', 'sync-agent.mjs');

function todayCnDate() {
  return new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
}

function isoWeekOf(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const wd = (dt.getUTCDay() + 6) % 7;
  const mon = new Date(dt.getTime() - wd * 86400_000);
  const thursday = new Date(mon.getTime() + 3 * 86400_000);
  const yearStart = new Date(Date.UTC(thursday.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((thursday.getTime() - yearStart.getTime()) / 86400_000 + 1) / 7);
  return `${thursday.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

async function apiJson(baseUrl, pathname, { method = 'GET', token = '', body } = {}) {
  const headers = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : {};
  return { status: res.status, data, rawText: text };
}

test('1. Backward-compatible schema migration on a temporary copy of existing SQLite', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-migrate-test-'));
  try {
    const tmpDb = path.join(tmpDir, 'copy.sqlite');
    if (fs.existsSync(LIVE_DB_PATH)) {
      fs.copyFileSync(LIVE_DB_PATH, tmpDb);
    }

    process.env.MY_AI_LIFE_DB = tmpDb;
    const { getDb, resetDbForTests } = await import('../src/db/sqlite.ts');
    resetDbForTests();
    const db = getDb();

    const tables = new Set(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map((r) => String(r.name)),
    );
    assert.ok(tables.has('ai_arena_reports'), 'ai_arena_reports table should be created');
    assert.ok(tables.has('ai_arena_period_summaries'), 'ai_arena_period_summaries table should be created');
    assert.ok(tables.has('users'), 'existing users table must be preserved');
    assert.ok(tables.has('timeline_turns'), 'existing timeline_turns table must be preserved');

    resetDbForTests();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('2 & 3. sync-agent --cwd-prefix filtering, idempotency, late uploads, and full AI Arena lifecycle', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-arena-sync-test-'));
  const tmpDb = path.join(tmpDir, 'arena-test.sqlite');
  let server = null;

  try {
    process.env.MY_AI_LIFE_DB = tmpDb;
    process.env.DEFAULT_ADMIN_ID = 'usr_arena_admin';
    process.env.DEFAULT_ADMIN_USERNAME = 'admin';
    process.env.DEFAULT_ADMIN_DISPLAY_NAME = 'Admin';
    process.env.ADMIN_INITIAL_PASSWORD = 'ArenaAdmin#2026';

    const { getDb, resetDbForTests } = await import('../src/db/sqlite.ts');
    const { handleApiRequest } = await import('../src/routes/api.router.ts');
    const { registerUser, loginUser } = await import('../src/services/auth.service.ts');
    const { setUserStatus } = await import('../src/services/admin.service.ts');
    const { pushIncrementalIngest } = await import('../src/services/ingest.service.ts');

    resetDbForTests();
    const db = getDb();

    // Start ephemeral HTTP server
    server = http.createServer(async (req, res) => {
      const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
      const handled = await handleApiRequest(req, res, url);
      if (!handled) {
        res.writeHead(404);
        res.end('Not Found');
      }
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const baseUrl = `http://127.0.0.1:${port}`;

    const fakeReq = {
      headers: { host: `127.0.0.1:${port}`, 'user-agent': 'arena-test' },
      socket: { remoteAddress: '127.0.0.1' },
    };

    // Provision admin, alice, bob, charlie (charlie has 0 turns)
    const adminAuth = loginUser({ username: 'admin', password: 'ArenaAdmin#2026' }, fakeReq);
    const regAlice = registerUser({ username: 'alice', displayName: 'Alice', password: 'Password123' });
    const regBob = registerUser({ username: 'bob', displayName: 'Bob', password: 'Password123' });
    const regCharlie = registerUser({ username: 'charlie', displayName: 'Charlie', password: 'Password123' });
    setUserStatus(regAlice.id, 'active');
    setUserStatus(regBob.id, 'active');
    setUserStatus(regCharlie.id, 'active');

    const aliceAuth = loginUser({ username: 'alice', password: 'Password123' }, fakeReq);
    const bobAuth = loginUser({ username: 'bob', password: 'Password123' }, fakeReq);

    // -----------------------------------------------------------------------
    // Part A: Test sync-agent.mjs --cwd-prefix filtering & idempotency
    // -----------------------------------------------------------------------
    const today = todayCnDate();
    const todayWeek = isoWeekOf(today);
    const fakeCodexHome = path.join(tmpDir, 'codex_home');
    const codexSessionsDir = path.join(fakeCodexHome, 'sessions', '2026');
    fs.mkdirSync(codexSessionsDir, { recursive: true });

    const wsAlpha = path.join(tmpDir, 'workspaces', 'alpha-org', 'alpha-app');
    const wsBeta = path.join(tmpDir, 'workspaces', 'beta-org', 'beta-app');
    const prefixAlpha = path.join(tmpDir, 'workspaces', 'alpha-org');

    const alphaSessionFile = path.join(codexSessionsDir, 'rollout-11111111-1111-1111-1111-111111111111.jsonl');
    const betaSessionFile = path.join(codexSessionsDir, 'rollout-22222222-2222-2222-2222-222222222222.jsonl');

    // Note: UTC timestamps 02:00Z = 10:00 CN, 14:15Z = 22:15 CN (off-hours!)
    fs.writeFileSync(
      alphaSessionFile,
      [
        JSON.stringify({ type: 'session_meta', timestamp: `${today}T02:00:00Z`, payload: { id: '11111111-1111-1111-1111-111111111111', cwd: wsAlpha } }),
        JSON.stringify({ type: 'event_msg', timestamp: `${today}T02:01:00Z`, payload: { type: 'user_message', message: 'Design the clean modular API service with strict schema validation and automated unit tests.' } }),
        JSON.stringify({ type: 'event_msg', timestamp: `${today}T02:15:00Z`, payload: { type: 'agent_message', message: 'Implemented the service and verified all test assertions.' } }),
        JSON.stringify({ type: 'event_msg', timestamp: `${today}T14:15:00Z`, payload: { type: 'user_message', message: 'Late evening hotfix for edge case handling in pagination.' } }),
        JSON.stringify({ type: 'event_msg', timestamp: `${today}T14:25:00Z`, payload: { type: 'agent_message', message: 'Patched pagination edge case.' } }),
      ].join('\n'),
    );

    fs.writeFileSync(
      betaSessionFile,
      [
        JSON.stringify({ type: 'session_meta', timestamp: `${today}T03:00:00Z`, payload: { id: '22222222-2222-2222-2222-222222222222', cwd: wsBeta } }),
        JSON.stringify({ type: 'event_msg', timestamp: `${today}T03:01:00Z`, payload: { type: 'user_message', message: 'This beta workspace session must be excluded by --cwd-prefix.' } }),
        JSON.stringify({ type: 'event_msg', timestamp: `${today}T03:05:00Z`, payload: { type: 'agent_message', message: 'Excluded response.' } }),
      ].join('\n'),
    );

    const runSyncAgent = async (extraArgs = []) => {
      const { stdout } = await execFileAsync(
        process.execPath,
        [
          SYNC_AGENT_PATH,
          '--url',
          `${baseUrl}/api/ingest/push?token=${aliceAuth.user.ingestToken}`,
          '--cwd-prefix',
          prefixAlpha,
          '--agents',
          'codex',
          '--since',
          today,
          '--until',
          today,
          '--yes',
          ...extraArgs,
        ],
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            CODEX_HOME: fakeCodexHome,
            HOME: tmpDir,
          },
        },
      );
      return stdout;
    };

    // First run: should upload ONLY alpha-app turns (2 turns), excluding beta-app!
    const out1 = await runSyncAgent();
    assert.ok(out1.includes('新增 2 轮对话'), `Expected 2 added turns, got: ${out1}`);

    const aliceTurnsAfterRun1 = db
      .prepare('SELECT id, repo, time FROM timeline_turns WHERE owner_user_id = ?')
      .all(aliceAuth.user.id);
    assert.equal(aliceTurnsAfterRun1.length, 2);
    assert.ok(aliceTurnsAfterRun1.every((t) => t.repo === 'alpha-app'), 'Only alpha-app should be ingested');

    // Second run (repeated): MUST be strictly idempotent (0 new turns, still 2 rows total)
    const out2 = await runSyncAgent();
    assert.ok(out2.includes('新增 0 轮对话'), `Expected 0 added turns on repeat, got: ${out2}`);
    const aliceTurnsAfterRun2 = db
      .prepare('SELECT id FROM timeline_turns WHERE owner_user_id = ?')
      .all(aliceAuth.user.id);
    assert.equal(aliceTurnsAfterRun2.length, 2, 'Repeat upload must not duplicate timeline_turns');

    // Ingest 1 turn + 1 Orca dispatch for Bob on the same day
    pushIncrementalIngest(bobAuth.user.ingestToken, {
      sourceHost: 'bob-laptop',
      machineFingerprint: 'fp-bob-001',
      turns: [
        {
          id: 'cod:bob01:t0',
          session_id: 'codex:bob-sess-1',
          repo: 'alpha-app',
          agent: 'codex',
          mode: 'direct',
          iso_week: todayWeek,
          time: `${today} 11:00:00`,
          end_time: `${today} 11:12:00`,
          duration: '12分钟',
          duration_sec: 720,
          importance: 'major',
          is_raw_prompt_nav: false,
          outline_text: 'Refactor worker retry loop',
          title: 'Refactor worker retry loop',
          prompt: 'Refactor worker retry loop with exponential backoff and unit tests.',
          output: 'Refactored retry loop and added tests.',
          prompt_chars: 64,
          output_chars: 38,
          tool_calls: 8,
          work_type: '架构优化',
        },
      ],
      orca_dispatches: [
        {
          id: 'orca:bob-disp-1',
          parent_turn_id: 'cod:bob01:t0',
          repo: 'alpha-app',
          run_id: 'run_bob_1',
          iso_week: todayWeek,
          time: `${today} 11:05:00`,
          end_time: `${today} 11:10:00`,
          duration: '5分钟',
          duration_min: 5,
          title: 'Add retry unit tests',
          status: 'completed',
          assignee_handle: 'antigravity',
          prompt: 'Add tests',
          output: 'Done',
          prompt_chars: 9,
          output_chars: 4,
          verdict: 'agy_fit',
          verdict_label: '适合派给 Agy',
          reason: 'Independent test task',
        },
      ],
    });

    // Repeat identical Bob Orca dispatch -> verify zero duplicates
    const dupRes = pushIncrementalIngest(bobAuth.user.ingestToken, {
      sourceHost: 'bob-laptop',
      machineFingerprint: 'fp-bob-001',
      orca_dispatches: [
        {
          id: 'orca:bob-disp-1-alt',
          parent_turn_id: 'cod:bob01:t0',
          repo: 'alpha-app',
          run_id: 'run_bob_1',
          iso_week: todayWeek,
          time: `${today} 11:05:00`,
          end_time: `${today} 11:10:00`,
          duration: '5分钟',
          duration_min: 5,
          title: 'Add retry unit tests',
          status: 'completed',
          assignee_handle: 'antigravity',
          prompt: 'Add tests',
          output: 'Done',
          prompt_chars: 9,
          output_chars: 4,
          verdict: 'agy_fit',
          verdict_label: '适合派给 Agy',
          reason: 'Independent test task',
        },
      ],
    });
    assert.equal(dupRes.addedOrca, 0, 'Duplicate Orca dispatch must not be re-added');

    // -----------------------------------------------------------------------
    // Part B: Full AI Arena HTTP Lifecycle
    // -----------------------------------------------------------------------

    // Non-admin must receive 403 on admin arena routes
    const unauthPending = await apiJson(baseUrl, '/api/arena/pending?period_type=day&lookback_days=7', {
      token: aliceAuth.token,
    });
    assert.equal(unauthPending.status, 403);

    // 1. GET /api/arena/pending -> Alice and Bob missing; Charlie (0 turns) skipped!
    const pending1 = await apiJson(
      baseUrl,
      '/api/arena/pending?period_type=day&lookback_days=7&rule_version=v1.0',
      { token: adminAuth.token },
    );
    assert.equal(pending1.status, 200);
    const pendingUserIds1 = pending1.data.items.filter((i) => i.periodKey === today).map((i) => i.userId);
    assert.ok(pendingUserIds1.includes(aliceAuth.user.id), 'Alice must be pending');
    assert.ok(pendingUserIds1.includes(bobAuth.user.id), 'Bob must be pending');
    assert.ok(!pendingUserIds1.includes(regCharlie.id), 'Charlie (0 turns) must be skipped');

    // 2. GET /api/arena/source-digest -> inspect structured digest & offHoursTurns
    const digestRes = await apiJson(
      baseUrl,
      `/api/arena/source-digest?period_type=day&period_key=${today}`,
      { token: adminAuth.token },
    );
    assert.equal(digestRes.status, 200);
    const aliceDigest = digestRes.data.users.find((u) => u.userId === aliceAuth.user.id);
    const bobDigest = digestRes.data.users.find((u) => u.userId === bobAuth.user.id);
    assert.ok(aliceDigest, 'Alice digest must exist');
    assert.equal(aliceDigest.turnCount, 2);
    assert.ok(
      aliceDigest.offHoursTurns.some((t) => t.time.endsWith('22:15:00')),
      'Alice 22:15 turn must be flagged in offHoursTurns',
    );
    assert.ok(bobDigest, 'Bob digest must exist');
    assert.equal(bobDigest.orcaDispatchCount, 1);

    // 3. POST /api/arena/reports -> submit reports + periodSummary
    const submitRes = await apiJson(baseUrl, '/api/arena/reports', {
      method: 'POST',
      token: adminAuth.token,
      body: {
        reports: [
          {
            periodType: 'day',
            periodKey: today,
            userId: aliceAuth.user.id,
            ruleVersion: 'v1.0',
            sourceHash: aliceDigest.sourceHash,
            dimensions: [
              { key: 'clarity', label: '指令清晰度', score: 9.5, weight: 0.5, note: '目标明确、验收标准完整' },
              { key: 'leverage', label: 'AI 杠杆率', score: 9.3, weight: 0.5, note: '端到端闭环高产出' },
              { key: 'offhours_bonus', label: '攻坚加分', score: 0.3, weight: 0, isBonus: true, note: '晚间快速修复线上边界' },
            ],
            bonusScore: 0.3,
            totalScore: 9.4,
            tier: 'S',
            isStarOfMonth: true,
            publicHighlight: '需求拆解与测试闭环表现卓越。',
            privateCoaching: 'ALICE_SECRET_COACHING_DO_NOT_LEAK',
          },
          {
            periodType: 'day',
            periodKey: today,
            userId: bobAuth.user.id,
            ruleVersion: 'v1.0',
            sourceHash: bobDigest.sourceHash,
            dimensions: [
              { key: 'clarity', label: '指令清晰度', score: 8.0, weight: 0.5, note: '重构边界清晰' },
              { key: 'leverage', label: 'AI 杠杆率', score: 7.6, weight: 0.5, note: '善用跨工具派单' },
            ],
            bonusScore: 0,
            totalScore: 7.8,
            tier: 'A',
            isStarOfMonth: false,
            publicHighlight: '重试机制重构稳健。',
            privateCoaching: 'BOB_SECRET_COACHING_DO_NOT_LEAK',
          },
        ],
        periodSummary: {
          periodType: 'day',
          periodKey: today,
          ruleVersion: 'v1.0',
          summaryMarkdown: '## 今日综述\n整体 AI 协同效率稳步提升。',
        },
      },
    });
    assert.equal(submitRes.status, 200);
    assert.equal(submitRes.data.upsertedReports, 2);
    assert.equal(submitRes.data.summaryUpdated, true);

    // 4. GET /api/arena/pending -> MUST return 0 pending items (zero duplicate re-analysis!)
    const pending2 = await apiJson(
      baseUrl,
      '/api/arena/pending?period_type=day&lookback_days=7&rule_version=v1.0',
      { token: adminAuth.token },
    );
    assert.equal(pending2.status, 200);
    assert.equal(pending2.data.items.length, 0, 'Pending queue must be empty after reports are submitted');

    // 5. Add a late turn for Bob -> ONLY Bob is flagged as source_changed!
    pushIncrementalIngest(bobAuth.user.ingestToken, {
      sourceHost: 'bob-laptop',
      machineFingerprint: 'fp-bob-001',
      turns: [
        {
          id: 'cod:bob01:t1',
          session_id: 'codex:bob-sess-1',
          repo: 'alpha-app',
          agent: 'codex',
          mode: 'direct',
          iso_week: todayWeek,
          time: `${today} 16:30:00`,
          end_time: `${today} 16:40:00`,
          duration: '10分钟',
          duration_sec: 600,
          importance: 'major',
          is_raw_prompt_nav: false,
          outline_text: 'Late uploaded turn for Bob',
          title: 'Late uploaded turn for Bob',
          prompt: 'Add metrics instrumentation to the retry worker.',
          output: 'Added metrics.',
          prompt_chars: 48,
          output_chars: 14,
          tool_calls: 5,
          work_type: '性能优化',
        },
      ],
    });

    const pending3 = await apiJson(
      baseUrl,
      '/api/arena/pending?period_type=day&lookback_days=7&rule_version=v1.0',
      { token: adminAuth.token },
    );
    assert.equal(pending3.status, 200);
    assert.equal(pending3.data.items.length, 1, 'Only Bob should be re-flagged after late upload');
    assert.equal(pending3.data.items[0].userId, bobAuth.user.id);
    assert.equal(pending3.data.items[0].reason, 'source_changed');

    // 6. GET /api/arena/leaderboard -> verify private_coaching is OMITTED, tiers & sorting exact!
    const lbRes = await apiJson(
      baseUrl,
      `/api/arena/leaderboard?period_type=day&period_key=${today}`,
      { token: aliceAuth.token },
    );
    assert.equal(lbRes.status, 200);
    assert.ok(!lbRes.rawText.includes('ALICE_SECRET_COACHING_DO_NOT_LEAK'), 'Leaderboard must NOT leak Alice private coaching');
    assert.ok(!lbRes.rawText.includes('BOB_SECRET_COACHING_DO_NOT_LEAK'), 'Leaderboard must NOT leak Bob private coaching');
    assert.ok(!lbRes.rawText.includes('privateCoaching'), 'Leaderboard must NOT include privateCoaching field');
    assert.ok(!lbRes.rawText.includes('private_coaching'), 'Leaderboard must NOT include private_coaching field');
    assert.equal(lbRes.data.tiers.S.length, 1);
    assert.equal(lbRes.data.tiers.S[0].userId, aliceAuth.user.id);
    assert.equal(lbRes.data.tiers.A.length, 1);
    assert.equal(lbRes.data.tiers.A[0].userId, bobAuth.user.id);
    assert.equal(lbRes.data.starsOfMonth.length, 1);
    assert.equal(lbRes.data.starsOfMonth[0].userId, aliceAuth.user.id);
    assert.ok(lbRes.data.periodSummary?.summaryMarkdown.includes('今日综述'));

    // 7. GET /api/arena/my-coaching -> self OK, other user 403, admin OK
    const aliceOwn = await apiJson(
      baseUrl,
      `/api/arena/my-coaching?owner_user_id=${aliceAuth.user.id}&period_type=day&period_key=${today}`,
      { token: aliceAuth.token },
    );
    assert.equal(aliceOwn.status, 200);
    assert.equal(aliceOwn.data.items.length, 1);
    assert.equal(aliceOwn.data.items[0].privateCoaching, 'ALICE_SECRET_COACHING_DO_NOT_LEAK');
    assert.equal(aliceOwn.data.items[0].dimensions.length, 3);

    const aliceReadsBob = await apiJson(
      baseUrl,
      `/api/arena/my-coaching?owner_user_id=${bobAuth.user.id}`,
      { token: aliceAuth.token },
    );
    assert.equal(aliceReadsBob.status, 403, 'Non-admin must get 403 when reading another user coaching');

    const adminReadsBob = await apiJson(
      baseUrl,
      `/api/arena/my-coaching?owner_user_id=${bobAuth.user.id}`,
      { token: adminAuth.token },
    );
    assert.equal(adminReadsBob.status, 200);
    assert.equal(adminReadsBob.data.items[0].privateCoaching, 'BOB_SECRET_COACHING_DO_NOT_LEAK');

    resetDbForTests();
  } finally {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
