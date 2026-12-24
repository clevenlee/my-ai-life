import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-ai-life-test-'));
process.env.MY_AI_LIFE_DB = path.join(tmpDir, 'test.sqlite');
process.env.DEFAULT_ADMIN_ID = 'usr_test_admin';
process.env.DEFAULT_ADMIN_USERNAME = 'admin';
process.env.DEFAULT_ADMIN_DISPLAY_NAME = 'Admin';
process.env.ADMIN_INITIAL_PASSWORD = 'TestAdmin#2026';

const { getDb, resetDbForTests } = await import('../src/db/sqlite.ts');
const { registerUser, loginUser, resolveAuthorizedOwnerId, recordUsage } = await import('../src/services/auth.service.ts');
const { getAdminDashboard, setUserStatus } = await import('../src/services/admin.service.ts');
const { listSharePeers, updateMyShares } = await import('../src/services/share.service.ts');
const { createOrUpdateFavorite, createOrUpdatePromptCase, deletePromptCase, listFavorites, listPromptCases } = await import('../src/services/prompts.service.ts');
const { getIngestWatermark, MachineMismatchError, pushIncrementalIngest } = await import('../src/services/ingest.service.ts');
const { createUserDevice, unbindDeviceFingerprint } = await import('../src/services/device.service.ts');
const { getOverview } = await import('../src/services/overview.service.ts');

const fakeReq = {
  headers: { host: '127.0.0.1:4190', 'user-agent': 'node-test' },
  socket: { remoteAddress: '127.0.0.1' },
};

test('Full multi-user auth, admin approval, sharing isolation, personal favorites, and incremental ingest', () => {
  getDb();

  // 1. Admin login works
  const adminLogin = loginUser({ username: 'admin', password: 'TestAdmin#2026' }, fakeReq);
  assert.equal(adminLogin.user.role, 'admin');
  assert.ok(adminLogin.user.ingestUrl.includes('/api/ingest/push?token='));

  // 2. Register new colleague -> pending -> login MUST be blocked
  const reg = registerUser({ username: 'alice', displayName: 'Alice', password: 'Password123' });
  assert.equal(reg.status, 'pending');
  assert.throws(() => loginUser({ username: 'alice', password: 'Password123' }, fakeReq), /等待管理员审核/);

  // 3. Admin approves Alice -> Alice can log in
  setUserStatus(reg.id, 'active');
  const aliceLogin = loginUser({ username: 'alice', password: 'Password123' }, fakeReq);
  assert.equal(aliceLogin.user.status, 'active');
  assert.equal(aliceLogin.user.role, 'member');

  // 4. Sharing isolation: before admin shares, Alice CANNOT view admin's records
  assert.throws(() => resolveAuthorizedOwnerId(aliceLogin.user.id, adminLogin.user.id), /无权查看/);

  // Admin shares with Alice -> now Alice CAN view admin's records
  updateMyShares(adminLogin.user.id, [aliceLogin.user.id]);
  assert.equal(resolveAuthorizedOwnerId(aliceLogin.user.id, adminLogin.user.id), adminLogin.user.id);
  const peers = listSharePeers(aliceLogin.user.id);
  assert.equal(peers.find((p) => p.id === adminLogin.user.id)?.sharedWithMe, true);

  // 5. Personal-level favorites isolation
  createOrUpdateFavorite(adminLogin.user.id, {
    sourceType: 'custom',
    title: 'Admin Secret Prompt',
    promptText: 'Secret 1',
  });
  createOrUpdateFavorite(aliceLogin.user.id, {
    sourceType: 'custom',
    title: 'Alice Own Prompt',
    promptText: 'Alice 1',
  });
  assert.equal(listFavorites(adminLogin.user.id).length, 1);
  assert.equal(listFavorites(aliceLogin.user.id).length, 1);
  assert.equal(listFavorites(aliceLogin.user.id)[0].title, 'Alice Own Prompt');

  // 5b. User self-curation of Prompt Cases + ownership isolation + delete/undo
  const createdCase = createOrUpdatePromptCase(adminLogin.user.id, {
    repo: 'demo-app',
    tag: '实战精选',
    title: 'Admin 精选分享提示词',
    originalPrompt: '请按分层架构审查代码',
    improvedPrompt: '请按分层架构审查代码并输出清单',
  });
  assert.equal(listPromptCases(aliceLogin.user.id, adminLogin.user.id).length, 1);
  // Alice CANNOT delete Admin's prompt case
  assert.equal(deletePromptCase(aliceLogin.user.id, createdCase.id), false);
  // Admin CAN delete and undo (re-create with same id)
  assert.equal(deletePromptCase(adminLogin.user.id, createdCase.id), true);
  assert.equal(listPromptCases(adminLogin.user.id, adminLogin.user.id).length, 0);
  createOrUpdatePromptCase(adminLogin.user.id, {
    id: createdCase.id,
    curatedBatch: 'user-curated',
    repo: 'demo-app',
    tag: '实战精选',
    title: 'Admin 精选分享提示词',
    originalPrompt: '请按分层架构审查代码',
    improvedPrompt: '请按分层架构审查代码并输出清单',
  });
  assert.equal(listPromptCases(adminLogin.user.id, adminLogin.user.id).length, 1);

  // 6. Remote Node.js Agent Incremental Ingest for Alice
  const wm1 = getIngestWatermark(aliceLogin.user.ingestToken);
  assert.equal(wm1.user.username, 'alice');
  assert.equal(wm1.sealedWeeks.length, 0);

  const push1 = pushIncrementalIngest(aliceLogin.user.ingestToken, {
    sourceHost: 'alice-macbook',
    mode: 'incremental',
    projects: [{ id: 'demo-app', label: 'demo-app', local_path: '/Users/alice/demo-app' }],
    weeks: [{ iso_week: '2026-W50', monday: '2026-12-07', sunday: '2026-12-13', sealed: true }],
    turns: [
      {
        id: 'cod:11111111:t0',
        session_id: 'sess-alice-1',
        repo: 'demo-app',
        agent: 'codex',
        mode: 'direct',
        iso_week: '2026-W50',
        time: '2026-12-10 10:00:00',
        end_time: '2026-12-10 10:05:00',
        duration: '5分钟',
        duration_sec: 300,
        importance: 'major',
        is_raw_prompt_nav: true,
        outline_text: '初始化 demo-app 项目',
        title: '初始化 demo-app 项目',
        prompt: '初始化 demo-app 项目',
        output: '已完成初始化',
        prompt_chars: 14,
        output_chars: 6,
        tool_calls: 3,
        work_type: '功能实现',
      },
    ],
  });
  assert.equal(push1.addedTurns, 1);

  // Second incremental push for sealed week W50 MUST skip it!
  const push2 = pushIncrementalIngest(aliceLogin.user.ingestToken, {
    sourceHost: 'alice-macbook',
    mode: 'incremental',
    turns: [
      {
        id: 'cod:11111111:t0',
        session_id: 'sess-alice-1',
        repo: 'demo-app',
        agent: 'codex',
        mode: 'direct',
        iso_week: '2026-W50',
        time: '2026-12-10 10:00:00',
        end_time: '2026-12-10 10:05:00',
        duration: '5分钟',
        duration_sec: 300,
        importance: 'major',
        is_raw_prompt_nav: true,
        outline_text: '初始化 demo-app 项目',
        title: '初始化 demo-app 项目',
        prompt: '初始化 demo-app 项目',
        output: '已完成初始化',
        prompt_chars: 14,
        output_chars: 6,
        tool_calls: 3,
        work_type: '功能实现',
      },
    ],
  });
  assert.equal(push2.addedTurns, 0);
  assert.equal(push2.sealedWeeksSkipped, 1);

  // 6b. Multi-machine credentials + Wrong-Machine Fingerprint Detection!
  const devOffice = createUserDevice(aliceLogin.user.id, { machineCode: 'office-mac', label: '公司电脑' }, 'http://127.0.0.1:4190');
  const devHome = createUserDevice(aliceLogin.user.id, { machineCode: 'home-imac', label: '家里电脑' }, 'http://127.0.0.1:4190');
  assert.notEqual(devOffice.ingestToken, devHome.ingestToken);
  assert.ok(devOffice.ingestUrl.includes('machine=office-mac'));
  assert.ok(devHome.ingestUrl.includes('machine=home-imac'));

  // First call binds office-mac to fingerprint FP_OFFICE
  const wmOffice = getIngestWatermark(devOffice.ingestToken, {
    machineParam: 'office-mac',
    machineFingerprint: 'FP_OFFICE_111',
    sourceHost: 'Alice-Office-MBP',
    platform: 'darwin/arm64',
    osUser: 'alice',
  });
  assert.equal(wmOffice.device.machineCode, 'office-mac');

  // Accidentally running office-mac URL on home machine (FP_HOME_222) MUST throw MachineMismatchError (409)!
  assert.throws(
    () =>
      getIngestWatermark(devOffice.ingestToken, {
        machineParam: 'office-mac',
        machineFingerprint: 'FP_HOME_222',
        sourceHost: 'Alice-Home-iMac',
        platform: 'darwin/arm64',
        osUser: 'alice',
      }),
    (err) => err instanceof MachineMismatchError && err.statusCode === 409 && err.message.includes('检测到机器用错'),
  );

  // Unbinding fingerprint allows binding to a replacement machine cleanly
  unbindDeviceFingerprint(aliceLogin.user.id, devOffice.id, 'http://127.0.0.1:4190');
  const wmRebound = getIngestWatermark(devOffice.ingestToken, {
    machineParam: 'office-mac',
    machineFingerprint: 'FP_NEW_MAC_333',
    sourceHost: 'Alice-New-MBP',
    platform: 'darwin/arm64',
    osUser: 'alice',
  });
  assert.equal(wmRebound.device.boundHostname, 'Alice-New-MBP');

  // 7. Admin dashboard reflects logins, uploads, and usage counts
  recordUsage(aliceLogin.user.id, 'timeline', '/api/timeline');
  const aliceOv = getOverview(aliceLogin.user.id, aliceLogin.user.id);
  assert.equal(aliceOv.stats.humanTurns, 1);

  const dash = getAdminDashboard();
  assert.equal(dash.summary.totalUsers, 2);
  assert.equal(dash.summary.activeUsers, 2);
  assert.ok(dash.summary.totalLogins >= 2);
  assert.equal(dash.summary.totalUploads, 2);
  assert.ok(dash.summary.totalUsageCalls >= 1);

  resetDbForTests();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});
