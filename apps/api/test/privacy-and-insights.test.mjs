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

test('1. Comprehensive Privacy, Secret & PII Redaction Engine coverage + zero false-positive & idempotency', async () => {
  const { redactSensitiveText } = await import('../src/utils/privacy.ts');

  // Construct synthetic secret fixtures dynamically so GitHub Push Protection does not flag test source files
  const tokOpenAi = `${'sk'}-${'proj'}-AbCdEfGhIjKlMnOpQrStUvWxYz123456`;
  const tokAnthropic = `${'sk'}-${'ant'}-api03-1234567890abcdefABCDEF`;
  const tokGemini = `${'AI'}${'za'}SyD-9876543210abcdefghijklmnopqrstuvw`;
  const tokAws = `${'AK'}${'IA'}IOSFODNN7EXAMPLE`;
  const tokAliyun = `${'LT'}${'AI'}5t9aBcDeFgHiJkLmNoPq`;
  const tokTencent = `${'AK'}${'ID'}1234567890abcdefghijklmnopqrstuv`;
  const tokGithub = `${'gh'}${'p'}_1234567890abcdefghijklmnopqrstuvwxyz`;
  const tokFeishu = 'abcdef1234567890abcdef1234567890';
  const tokMal = `${'mal'}_9f8e7d6c5b4a3210fedcba`;
  const tokJwt = `${'eyJ'}hbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.${'eyJ'}zdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U`;

  const rawSample = [
    `-----BEGIN ${'OPENSSH PRIVATE KEY'}-----\nb3BlbnNzaC1rZXktdjEAAAAABG5vbmU=\n-----END ${'OPENSSH PRIVATE KEY'}-----`,
    'DATABASE_URL=postgresql://app_user:Sup3rS3cret!db@192.168.10.25:5432/prod',
    `OPENAI_API_KEY=${tokOpenAi}`,
    `ANTHROPIC_KEY=${tokAnthropic}`,
    `GEMINI_KEY=${tokGemini}`,
    `AWS_AK=${tokAws}`,
    `ALIYUN_AK=${tokAliyun}`,
    `TENCENT_AK=${tokTencent}`,
    `GITHUB_PAT=${tokGithub}`,
    `FEISHU=https://open.feishu.cn/open-apis/bot/v2/hook/${tokFeishu}`,
    'DINGTALK=https://oapi.dingtalk.com/robot/send?access_token=1234567890abcdef1234567890abcdef',
    'WECOM=https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=693a91f6-7xxx-4bc4-97a0-0ec2sifa5aaa',
    `MAL_TOKEN=${tokMal}`,
    `JWT=${tokJwt}`,
    'Authorization: Bearer my_live_bearer_secret_token_999',
    'curl -u admin:MyCurlPass#88 https://api.internal/v1',
    'mysql -h 47.106.88.99:3306 -uroot -pMySqlRootPass123',
    'ssh root@120.79.11.22',
    'fallback=${ADMIN_PASSWORD:-DefaultPass#2026}',
    '中文口令：管理员密码：Admin@888999，手机号 13812345678，身份证 11010119900307234X，邮箱 zhangsan.dev@corp-internal.cn',
    '银行卡 4532015112830366',
    // Safe technical constructs that MUST NOT be corrupted:
    'Safe code: const x = { password: body.password, input_tokens: 4096 }; icon@2x.png http://127.0.0.1:4190 user@example.com',
  ].join('\n');

  const first = redactSensitiveText(rawSample);
  assert.ok(first.count >= 20, `Expected >=20 redactions, got ${first.count}`);

  // Must NOT contain any of the plaintext secrets/PII
  const forbiddenLeaks = [
    'b3BlbnNzaC1rZXktdjE',
    'Sup3rS3cret!db',
    '192.168.10.25',
    tokOpenAi,
    tokAnthropic,
    tokGemini,
    tokAws,
    tokAliyun,
    tokTencent,
    tokGithub,
    tokFeishu,
    tokMal,
    'dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
    'my_live_bearer_secret_token_999',
    'MyCurlPass#88',
    'MySqlRootPass123',
    '47.106.88.99',
    '120.79.11.22',
    'DefaultPass#2026',
    'Admin@888999',
    '13812345678',
    '11010119900307234X',
    'zhangsan.dev@corp-internal.cn',
    '4532015112830366',
  ];
  for (const secret of forbiddenLeaks) {
    assert.ok(!first.text.includes(secret), `Secret leaked in output: ${secret}\nOutput:\n${first.text}`);
  }

  // Must preserve safe code constructs
  assert.ok(first.text.includes('password: body.password'), 'Variable reference body.password must stay intact');
  assert.ok(first.text.includes('input_tokens: 4096'), 'Token telemetry field must stay intact');
  assert.ok(first.text.includes('icon@2x.png'), 'Retina asset filename must stay intact');
  assert.ok(first.text.includes('127.0.0.1:4190'), 'Localhost URL must stay intact');
  assert.ok(first.text.includes('user@example.com'), 'Placeholder example.com email must stay intact');

  // Strictly idempotent on second pass
  const second = redactSensitiveText(first.text);
  assert.equal(second.text, first.text, 'Second redaction pass must produce identical text');
  assert.equal(second.count, 0, 'Second redaction pass must report 0 new hits');
});

test('2. Client + Server secret redaction, friction chains, personal self-coach CLI & server admin batch CLI', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-insights-e2e-'));
  const tmpDb = path.join(tmpDir, 'insights.sqlite');
  let server = null;

  try {
    process.env.MY_AI_LIFE_DB = tmpDb;
    process.env.DEFAULT_ADMIN_ID = 'usr_ins_admin';
    process.env.DEFAULT_ADMIN_USERNAME = 'admin';
    process.env.DEFAULT_ADMIN_DISPLAY_NAME = 'Admin';
    process.env.ADMIN_INITIAL_PASSWORD = 'InsightsAdmin#2026';

    const { getDb, resetDbForTests } = await import('../src/db/sqlite.ts');
    const { handleApiRequest } = await import('../src/routes/api.router.ts');
    const { registerUser, loginUser } = await import('../src/services/auth.service.ts');
    const { setUserStatus } = await import('../src/services/admin.service.ts');

    resetDbForTests();
    const db = getDb();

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
      headers: { host: `127.0.0.1:${port}`, 'user-agent': 'insights-test' },
      socket: { remoteAddress: '127.0.0.1' },
    };

    const adminAuth = loginUser({ username: 'admin', password: 'InsightsAdmin#2026' }, fakeReq);
    const regAlice = registerUser({ username: 'alice', displayName: 'Alice', password: 'Password123' });
    const regBob = registerUser({ username: 'bob', displayName: 'Bob', password: 'Password123' });
    setUserStatus(regAlice.id, 'active');
    setUserStatus(regBob.id, 'active');
    const aliceAuth = loginUser({ username: 'alice', password: 'Password123' }, fakeReq);
    const bobAuth = loginUser({ username: 'bob', password: 'Password123' }, fakeReq);

    // 1. Create a Codex session for Alice with:
    //    - A leaked OpenAI key & DB password
    //    - A multi-turn correction chain ("不对，你改错了...")
    //    - A high-leverage 1-shot win turn
    const today = todayCnDate();
    const todayWeek = isoWeekOf(today);
    const fakeCodexHome = path.join(tmpDir, 'alice_codex');
    const sessDir = path.join(fakeCodexHome, 'sessions', '2026');
    fs.mkdirSync(sessDir, { recursive: true });
    const wsApp = path.join(tmpDir, 'projects', 'order-service');

    fs.writeFileSync(
      path.join(sessDir, 'rollout-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jsonl'),
      [
        JSON.stringify({ type: 'session_meta', timestamp: `${today}T01:00:00Z`, payload: { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', cwd: wsApp } }),
        JSON.stringify({
          type: 'event_msg',
          timestamp: `${today}T01:01:00Z`,
          payload: {
            type: 'user_message',
            message: `帮我修一下订单导出接口，数据库连接用 mysql://root:PlainLeakPass99@10.20.30.40:3306/orders ，Key 是 ${'sk'}-${'proj'}-SecretKeyThatMustNeverReachServer123456。务必运行单元测试。`,
          },
        }),
        JSON.stringify({ type: 'event_msg', timestamp: `${today}T01:03:00Z`, payload: { type: 'agent_message', message: '已修改共享导出组件。' } }),
        JSON.stringify({
          type: 'event_msg',
          timestamp: `${today}T01:04:00Z`,
          payload: {
            type: 'user_message',
            message: '不对，你改错了！不要动共享组件，只改 order-export.service.ts，回退刚才的修改重新来。',
          },
        }),
        JSON.stringify({ type: 'event_msg', timestamp: `${today}T01:08:00Z`, payload: { type: 'agent_message', message: '已回退共享组件并仅在 order-export.service.ts 修复。' } }),
      ].join('\n'),
    );

    fs.writeFileSync(
      path.join(sessDir, 'rollout-bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.jsonl'),
      [
        JSON.stringify({ type: 'session_meta', timestamp: `${today}T03:00:00Z`, payload: { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', cwd: wsApp } }),
        JSON.stringify({
          type: 'event_msg',
          timestamp: `${today}T03:01:00Z`,
          payload: {
            type: 'user_message',
            message: '请为 order-service 实现幂等退款状态机：仅修改 src/refund/ 目录，补齐并发锁与边界单测，完成后务必运行单元测试校验通过。',
          },
        }),
        ...Array.from({ length: 8 }, (_, idx) =>
          JSON.stringify({ type: 'response_item', timestamp: `${today}T03:0${idx + 2}:00Z`, payload: { type: 'function_call', name: 'exec_command' } }),
        ),
        JSON.stringify({ type: 'event_msg', timestamp: `${today}T03:15:00Z`, payload: { type: 'agent_message', message: '已完成幂等退款状态机并通过 14 项单元测试。' } }),
      ].join('\n'),
    );

    const aliceHome = path.join(tmpDir, 'alice_home');
    fs.mkdirSync(aliceHome, { recursive: true });
    const alicePushUrl = `${baseUrl}/api/ingest/push?token=${aliceAuth.user.ingestToken}`;

    await execFileAsync(
      process.execPath,
      [
        SYNC_AGENT_PATH,
        '--url',
        alicePushUrl,
        '--cwd-prefix',
        path.join(tmpDir, 'projects'),
        '--agents',
        'codex',
        '--since',
        today,
        '--until',
        today,
        '--yes',
      ],
      { encoding: 'utf8', env: { ...process.env, CODEX_HOME: fakeCodexHome, HOME: aliceHome } },
    );

    // Save config in aliceHome for CLI subcommands
    fs.writeFileSync(
      path.join(aliceHome, '.my-ai-life-agent.json'),
      JSON.stringify({ ingestUrl: alicePushUrl }, null, 2),
    );

    // Verify DB has ZERO leaked plaintext secrets & recorded redacted_count + is_correction!
    const storedTurns = db
      .prepare('SELECT id, prompt, is_correction, redacted_count FROM timeline_turns WHERE owner_user_id = ? ORDER BY time ASC')
      .all(aliceAuth.user.id);
    assert.equal(storedTurns.length, 3);
    const allPromptsJoined = storedTurns.map((t) => String(t.prompt)).join('\n');
    assert.ok(!allPromptsJoined.includes('PlainLeakPass99'), 'DB password must be redacted before reaching SQLite');
    assert.ok(!allPromptsJoined.includes('SecretKeyThatMustNeverReachServer123456'), 'OpenAI key must be redacted');
    assert.ok(!allPromptsJoined.includes('10.20.30.40'), 'Internal IP must be masked');
    assert.ok(Number(storedTurns[0].redacted_count) >= 3, 'First turn must record redacted_count >= 3');
    assert.equal(Number(storedTurns[1].is_correction), 1, 'Second turn must be flagged as is_correction = 1');

    // 2. Test `install-skill` CLI subcommand
    fs.mkdirSync(path.join(aliceHome, '.codex'), { recursive: true });
    const { stdout: skillOut } = await execFileAsync(
      process.execPath,
      [SYNC_AGENT_PATH, 'install-skill'],
      { encoding: 'utf8', env: { ...process.env, HOME: aliceHome } },
    );
    assert.ok(skillOut.includes('my-ai-life-coach'));
    assert.ok(fs.existsSync(path.join(aliceHome, '.codex', 'skills', 'my-ai-life-coach', 'SKILL.md')));

    // 3. Test Personal Self-Coach CLI (`insights pending --scope self` -> `insights pull` -> `insights push`)
    // Alice CANNOT run `--scope team`
    await assert.rejects(
      execFileAsync(
        process.execPath,
        [SYNC_AGENT_PATH, 'insights', 'pending', '--scope', 'team', '--period-type', 'week'],
        { encoding: 'utf8', env: { ...process.env, HOME: aliceHome } },
      ),
    );

    const { stdout: selfPendingRaw } = await execFileAsync(
      process.execPath,
      [SYNC_AGENT_PATH, 'insights', 'pending', '--scope', 'self', '--period-type', 'week'],
      { encoding: 'utf8', env: { ...process.env, HOME: aliceHome } },
    );
    const selfPending = JSON.parse(selfPendingRaw);
    assert.equal(selfPending.items.length, 1);
    assert.equal(selfPending.items[0].userId, aliceAuth.user.id);
    assert.equal(selfPending.items[0].periodKey, todayWeek);

    const evFile = path.join(tmpDir, 'alice-evidence.json');
    await execFileAsync(
      process.execPath,
      [SYNC_AGENT_PATH, 'insights', 'pull', '--period-type', 'week', '--period-key', todayWeek, '--out', evFile],
      { encoding: 'utf8', env: { ...process.env, HOME: aliceHome } },
    );
    const evPack = JSON.parse(fs.readFileSync(evFile, 'utf8'));
    assert.equal(evPack.user.id, aliceAuth.user.id);
    assert.equal(evPack.frictionChains.length, 1, 'Must extract the 2-turn friction chain');
    assert.equal(evPack.frictionChains[0].turns.length, 2);
    assert.equal(evPack.oneShotWins.length, 1, 'Must extract the 1-shot benchmark win');
    assert.ok(evPack.metrics.redactedSecretsCount >= 3);
    assert.ok(evPack.repeatedPromptPatterns.some((p) => p.sample.includes('单元测试')));

    // Submit personal coaching cards + auto-curated draft prompt case via CLI
    const reportFile = path.join(tmpDir, 'alice-report.json');
    const anchorTurnId = evPack.frictionChains[0].anchorTurnId;
    const winTurnId = evPack.oneShotWins[0].id;
    fs.writeFileSync(
      reportFile,
      JSON.stringify({
        periodType: 'week',
        periodKey: todayWeek,
        sourceHash: evPack.sourceHash,
        cards: [
          {
            category: 'prompt_rewrite',
            severity: 'high',
            title: '限定改动文件范围避免误改共享组件',
            summary: '首轮未限定仅改 order-export.service.ts，导致多花 1 轮回退。',
            repo: 'order-service',
            anchorTurnId,
            originalPrompt: evPack.frictionChains[0].turns[0].prompt,
            suggestedPrompt: '仅在 order-export.service.ts 中修复导出逻辑，禁止改动共享导出组件，完成后运行单测验证。',
            actions: ['明确文件白名单', '禁止直接粘贴数据库明文密码'],
          },
          {
            category: 'skill_rule',
            severity: 'praise',
            title: '固化单测门禁到 AGENTS.md',
            summary: '检测到跨会话重复输入单测要求',
            repo: 'order-service',
            ruleSnippet: '- 每次修改完成后必须运行单元测试校验通过。',
          },
        ],
        draftPromptCases: [
          {
            repo: 'order-service',
            isoWeek: todayWeek,
            anchorId: winTurnId,
            tags: ['功能开发', 'Codex'],
            title: '幂等状态机一次成型提示词模板',
            summary: '目录边界 + 并发锁要求 + 单测闭环一次成型',
            originalPrompt: evPack.oneShotWins[0].prompt,
            outcome: '8 次工具调用一次性通过全部 14 项测试',
            improvedPrompt: '请为 <模块> 实现幂等状态机：仅修改 <目录>，补齐并发锁与边界单测并运行验证。',
          },
        ],
      }),
    );

    const { stdout: pushOut } = await execFileAsync(
      process.execPath,
      [SYNC_AGENT_PATH, 'insights', 'push', '--file', reportFile],
      { encoding: 'utf8', env: { ...process.env, HOME: aliceHome } },
    );
    assert.ok(pushOut.includes('诊疗卡 2 张'));
    assert.ok(pushOut.includes('草稿提示词 1 条'));

    // After push, self pending queue MUST be 0!
    const { stdout: selfPendingAfter } = await execFileAsync(
      process.execPath,
      [SYNC_AGENT_PATH, 'insights', 'pending', '--scope', 'self', '--period-type', 'week'],
      { encoding: 'utf8', env: { ...process.env, HOME: aliceHome } },
    );
    assert.equal(JSON.parse(selfPendingAfter).items.length, 0);

    // Verify Web API privacy & presentation:
    // - Alice sees her 2 insight cards & inline timeline anchor & 1 draft prompt case
    // - Bob gets 403 trying to read Alice's insight cards, and sees 0 draft prompt cases
    const aliceCards = await apiJson(baseUrl, '/api/insights/cards', { token: aliceAuth.token });
    assert.equal(aliceCards.status, 200);
    assert.equal(aliceCards.data.items.length, 2);

    const bobReadsAliceCards = await apiJson(
      baseUrl,
      `/api/insights/cards?owner_user_id=${aliceAuth.user.id}`,
      { token: bobAuth.token },
    );
    assert.equal(bobReadsAliceCards.status, 403);

    const aliceTimeline = await apiJson(baseUrl, `/api/timeline?week=${todayWeek}`, { token: aliceAuth.token });
    const anchoredNode = aliceTimeline.data.nodes.find((n) => n.id === anchorTurnId);
    assert.equal(anchoredNode.insightCards.length, 1);

    const aliceDrafts = await apiJson(baseUrl, '/api/prompts?status=draft', { token: aliceAuth.token });
    assert.equal(aliceDrafts.data.items.length, 1);
    assert.equal(aliceDrafts.data.items[0].status, 'draft');

    // Alice approves the AI draft -> moves from draft to active!
    const approveRes = await apiJson(
      baseUrl,
      `/api/prompts/${encodeURIComponent(aliceDrafts.data.items[0].id)}/restore`,
      { method: 'POST', token: aliceAuth.token },
    );
    assert.equal(approveRes.status, 200);
    const aliceActiveCases = await apiJson(baseUrl, '/api/prompts?status=active', { token: aliceAuth.token });
    assert.equal(aliceActiveCases.data.items.length, 1);

    // 4. Test Server Admin Batch Mode (`--scope team` + simultaneous Arena Leaderboard update)
    const adminHome = path.join(tmpDir, 'admin_home');
    fs.mkdirSync(adminHome, { recursive: true });
    fs.writeFileSync(
      path.join(adminHome, '.my-ai-life-agent.json'),
      JSON.stringify({ ingestUrl: `${baseUrl}/api/ingest/push?token=${adminAuth.user.ingestToken}` }, null, 2),
    );

    const adminBatchFile = path.join(tmpDir, 'admin-team-batch.json');
    fs.writeFileSync(
      adminBatchFile,
      JSON.stringify({
        periodType: 'week',
        periodKey: todayWeek,
        userId: aliceAuth.user.id,
        sourceHash: evPack.sourceHash,
        arenaReport: {
          dimensions: [{ key: 'clarity', label: '指令清晰度', score: 9.1, weight: 1.0 }],
          totalScore: 9.1,
          tier: 'S',
          publicHighlight: '退款状态机一次成型，工程规范扎实。',
          privateCoaching: '注意避免在对话中粘贴数据库连接串密码。',
        },
        periodSummary: {
          summaryMarkdown: '## 本周团队 AI 研发综述\n全员高杠杆实战稳步推进。',
        },
      }),
    );

    const { stdout: adminPushOut } = await execFileAsync(
      process.execPath,
      [SYNC_AGENT_PATH, 'insights', 'push', '--file', adminBatchFile],
      { encoding: 'utf8', env: { ...process.env, HOME: adminHome } },
    );
    assert.ok(adminPushOut.includes('已同步更新擂台报告'));

    const lb = await apiJson(baseUrl, `/api/arena/leaderboard?period_type=week&period_key=${todayWeek}`, {
      token: bobAuth.token,
    });
    assert.equal(lb.data.tiers.S.length, 1);
    assert.equal(lb.data.tiers.S[0].userId, aliceAuth.user.id);

    resetDbForTests();
  } finally {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
