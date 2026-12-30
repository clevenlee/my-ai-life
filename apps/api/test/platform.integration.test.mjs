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
const { getAdminDashboard, getAdminUserDataSummary, purgeUserData, setUserStatus } = await import('../src/services/admin.service.ts');
const { listSharePeers, updateMyShares } = await import('../src/services/share.service.ts');
const {
  applyPromptCaseToHall,
  cancelPromptCase,
  createOrUpdateFavorite,
  createOrUpdatePromptCase,
  createPromptTag,
  deletePromptCase,
  listFavorites,
  listPromptCases,
  listPromptTags,
  listTeamHallPromptCases,
  restorePromptCase,
  reviewPromptCaseHall,
  updatePromptTag,
} = await import('../src/services/prompts.service.ts');
const { getAttachmentFile, saveUploadedAttachment } = await import('../src/services/attachment.service.ts');
const { getIngestWatermark, MachineMismatchError, pushIncrementalIngest } = await import('../src/services/ingest.service.ts');
const { createUserDevice, unbindDeviceFingerprint } = await import('../src/services/device.service.ts');
const { getOverview } = await import('../src/services/overview.service.ts');
const { getEfficiencyData } = await import('../src/services/efficiency.service.ts');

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

  // 5b. Managed prompt tags (create, rename propagation, disable; harness tags including Cursor & Trae pre-seeded)
  const initialTags = listPromptTags(true);
  assert.ok(initialTags.some((t) => t.name === 'Codex' && t.groupType === 'harness'));
  assert.ok(initialTags.some((t) => t.name === 'Orca' && t.groupType === 'harness'));
  assert.ok(initialTags.some((t) => t.name === 'Cursor' && t.groupType === 'harness'));
  assert.ok(initialTags.some((t) => t.name === 'Trae' && t.groupType === 'harness'));
  const customTag = createPromptTag({ name: '需求评审', groupType: 'scenario' });
  assert.equal(customTag.enabled, true);

  // User self-curation + empty improvedPrompt + fixed multi-select tags + soft-cancel/restore/purge + Team Hall of Fame
  const att = saveUploadedAttachment(adminLogin.user.id, {
    fileName: 'diagram.png',
    mimeType: 'image/png',
    dataBase64: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  });
  assert.equal(att.isImage, true);
  assert.ok(getAttachmentFile(att.id)?.filePath);

  const createdCase = createOrUpdatePromptCase(adminLogin.user.id, {
    repo: 'demo-app',
    tags: ['架构设计和优化', 'Orca', '需求评审'],
    anchorId: 'cod:secret-turn-1',
    isoWeek: '2026-W51',
    title: 'Admin 精选分享提示词',
    originalPrompt: '## 分层架构审查\n请按分层架构审查代码',
    // Explicitly empty improvedPrompt MUST stay empty (never auto-copy originalPrompt!)
    improvedPrompt: '',
    attachments: [att],
  });
  assert.equal(createdCase.improvedPrompt, '');
  assert.deepEqual(createdCase.tags, ['架构设计和优化', 'Orca', '需求评审']);
  // Rename tag -> propagates to existing prompt_cases; disable tag -> hides from enabled-only list
  updatePromptTag(customTag.id, { name: '需求与方案评审', enabled: false });
  assert.equal(listPromptTags(false).some((t) => t.id === customTag.id), false);
  const afterRename = listPromptCases(adminLogin.user.id, adminLogin.user.id, 'active').find((c) => c.id === createdCase.id);
  assert.ok(afterRename?.tags.includes('需求与方案评审'));
  assert.equal(createdCase.attachments.length, 1);
  assert.equal(listPromptCases(aliceLogin.user.id, adminLogin.user.id).length, 1);

  // Alice CANNOT cancel/delete Admin's prompt case
  assert.equal(cancelPromptCase(aliceLogin.user.id, createdCase.id), false);
  assert.equal(deletePromptCase(aliceLogin.user.id, createdCase.id), false);

  // Soft-cancel -> moves to canceled list -> restore -> back in active list
  assert.equal(cancelPromptCase(adminLogin.user.id, createdCase.id), true);
  assert.equal(listPromptCases(adminLogin.user.id, adminLogin.user.id, 'active').length, 0);
  assert.equal(listPromptCases(adminLogin.user.id, adminLogin.user.id, 'canceled').length, 1);
  assert.equal(restorePromptCase(adminLogin.user.id, createdCase.id), true);
  assert.equal(listPromptCases(adminLogin.user.id, adminLogin.user.id, 'active').length, 1);

  // Fully manual prompt (no source/anchorId) + Apply to Team Hall of Fame -> Admin approves with 5 stars
  const manualCase = createOrUpdatePromptCase(aliceLogin.user.id, {
    repo: 'general',
    tags: ['PPT 制作', '方案编写'],
    title: '纯手动编写的 PPT 大纲提示词',
    originalPrompt: '请生成一份 10 页高管汇报 PPT 大纲',
    improvedPrompt: '',
  });
  assert.equal(manualCase.anchorId, '');
  assert.equal(manualCase.improvedPrompt, '');

  const applied = applyPromptCaseToHall(adminLogin.user.id, createdCase.id);
  assert.equal(applied.hallStatus, 'pending');
  const reviewed = reviewPromptCaseHall('Admin', createdCase.id, {
    action: 'approve',
    stars: 5,
    reviewNote: '非常实用的架构审查模板',
  });
  assert.equal(reviewed.hallStatus, 'approved');
  assert.equal(reviewed.hallStars, 5);

  // Team Hall of Fame is visible to ALL users, keeps author info, and STRIPS anchorId!
  const hallList = listTeamHallPromptCases(aliceLogin.user.id);
  assert.equal(hallList.length, 1);
  assert.equal(hallList[0].ownerDisplayName, 'Admin');
  assert.equal(hallList[0].hallStars, 5);
  assert.equal(hallList[0].anchorId, '');

  // Permanent purge from canceled list works
  assert.equal(cancelPromptCase(aliceLogin.user.id, manualCase.id), true);
  assert.equal(deletePromptCase(aliceLogin.user.id, manualCase.id), true);
  assert.equal(listPromptCases(aliceLogin.user.id, aliceLogin.user.id, 'canceled').length, 0);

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

  // 6a. Cross-source server-side dedup (e.g. same turn arriving from AgentsView fallback with a different id & session_id)
  const pushCrossDup = pushIncrementalIngest(aliceLogin.user.ingestToken, {
    sourceHost: 'alice-macbook',
    mode: 'rebuild',
    turns: [
      {
        id: 'cod:99999999:t0',
        session_id: 'av-fallback-sess-999',
        repo: 'demo-app',
        agent: 'codex',
        mode: 'single',
        iso_week: '2026-W50',
        time: '2026-12-10 10:00:12',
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
  assert.equal(pushCrossDup.addedTurns, 0);
  assert.equal(pushCrossDup.updatedTurns, 1);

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

  // 6c. Multi-device efficiency merge (Machine A + Machine B merge cleanly without overwriting!) + Orca Bot + Multi-Harness
  pushIncrementalIngest(
    devOffice.ingestToken,
    {
      sourceHost: 'Alice-New-MBP',
      machineFingerprint: 'FP_NEW_MAC_333',
      mode: 'incremental',
      efficiency: {
        codex_direct_vs_subagent: {
          direct: { session_count: 2, user_turns: 10, total_msgs: 40, parent_msgs: 40, child_msgs: 0, parent_active_min: 20, child_active_min: 0, total_active_min: 20, total_tokens_m: 1.5, parent_tokens_m: 1.5, child_tokens_m: 0 },
          subagent: { session_count: 1, user_turns: 5, total_children: 3, parent_msgs: 20, child_msgs: 60, total_msgs: 80, parent_active_min: 10, child_active_min: 30, total_active_min: 40, total_tokens_m: 2.0, parent_tokens_m: 1.2, child_tokens_m: 0.8 },
          by_repo: [{ repo: 'demo-app', direct_sessions: 2, subagent_sessions: 1, subagent_children: 3, direct_turns: 10, subagent_turns: 5, direct_tokens_m: 1.5, subagent_tokens_m: 2.0 }],
        },
        orca_bot_orchestration: {
          requests: [{ id: 'bot-1', time: '2026-12-21 16:00:00', from_bot: 'BotA', to_bot: 'BotB', purpose: 'question', depth: 1, source: 'lark', outcome: 'answered', duration_sec: 30, request_preview: '审阅方案' }],
        },
      },
    },
    'office-mac',
  );
  pushIncrementalIngest(
    devHome.ingestToken,
    {
      sourceHost: 'Alice-Home-iMac',
      machineFingerprint: 'FP_HOME_999',
      mode: 'incremental',
      efficiency: {
        codex_direct_vs_subagent: {
          direct: { session_count: 3, user_turns: 15, total_msgs: 60, parent_msgs: 60, child_msgs: 0, parent_active_min: 30, child_active_min: 0, total_active_min: 30, total_tokens_m: 2.5, parent_tokens_m: 2.5, child_tokens_m: 0 },
          subagent: { session_count: 0, user_turns: 0, total_children: 0, parent_msgs: 0, child_msgs: 0, total_msgs: 0, parent_active_min: 0, child_active_min: 0, total_active_min: 0, total_tokens_m: 0, parent_tokens_m: 0, child_tokens_m: 0 },
          by_repo: [{ repo: 'demo-app', direct_sessions: 3, subagent_sessions: 0, subagent_children: 0, direct_turns: 15, subagent_turns: 0, direct_tokens_m: 2.5, subagent_tokens_m: 0 }],
        },
        orca_bot_orchestration: {
          requests: [{ id: 'bot-2', time: '2026-12-22 10:00:00', from_bot: 'BotA', to_bot: 'BotB', purpose: 'question', depth: 2, source: 'lark', outcome: 'answered', duration_sec: 50, request_preview: '复核架构' }],
        },
      },
    },
    'home-imac',
  );
  const mergedEff = getEfficiencyData(aliceLogin.user.id);
  assert.equal(mergedEff.codex_direct_vs_subagent.direct.session_count, 5);
  assert.equal(mergedEff.codex_direct_vs_subagent.direct.user_turns, 25);
  assert.equal(mergedEff.orca_bot_orchestration.total_requests, 2);
  assert.equal(mergedEff.orca_bot_orchestration.avg_duration_sec, 40);
  assert.equal(mergedEff.multi_harness_summary.merged_devices, 2);
  assert.ok(mergedEff.multi_harness_summary.total_turns >= 1);

  // 7. Admin dashboard reflects logins, uploads, and usage counts
  recordUsage(aliceLogin.user.id, 'timeline', '/api/timeline');
  const aliceOv = getOverview(aliceLogin.user.id, aliceLogin.user.id);
  assert.equal(aliceOv.stats.humanTurns, 1);

  const dash = getAdminDashboard();
  assert.equal(dash.summary.totalUsers, 2);
  assert.equal(dash.summary.activeUsers, 2);
  assert.ok(dash.summary.totalLogins >= 2);
  assert.equal(dash.summary.totalUploads, 5);
  assert.ok(dash.summary.totalUsageCalls >= 1);

  // 8. Admin Single-User Data Management: purge by upload batch, by date range, and all
  const batchPush = pushIncrementalIngest(
    devOffice.ingestToken,
    {
      sourceHost: 'Alice-New-MBP',
      machineFingerprint: 'FP_NEW_MAC_333',
      mode: 'incremental',
      weeks: [{ iso_week: '2026-W51', monday: '2026-12-14', sunday: '2026-12-20', sealed: false }],
      turns: [
        {
          id: 'cod:22222222:t0',
          session_id: 'sess-alice-2',
          repo: 'demo-app',
          agent: 'codex',
          mode: 'direct',
          iso_week: '2026-W51',
          time: '2026-12-18 09:00:00',
          end_time: '2026-12-18 09:02:00',
          duration: '2分钟',
          duration_sec: 120,
          importance: 'major',
          is_raw_prompt_nav: true,
          outline_text: '批次测试记录',
          title: '批次测试记录',
          prompt: '批次测试记录',
          output: 'OK',
          prompt_chars: 6,
          output_chars: 2,
          tool_calls: 1,
          work_type: '功能实现',
        },
      ],
    },
    'office-mac',
  );
  const sumBefore = getAdminUserDataSummary(aliceLogin.user.id);
  assert.equal(sumBefore.stats.turns, 2);
  const batchRow = sumBefore.uploads.find((x) => x.id === batchPush.uploadLogId);
  assert.equal(batchRow?.batchTurnsRemaining, 1);

  // 8a. Purge specific upload batch -> removes ONLY that batch's turn!
  const pUpload = purgeUserData(aliceLogin.user.id, { mode: 'upload', uploadLogId: Number(batchPush.uploadLogId) });
  assert.equal(pUpload.deletedTurns, 1);
  assert.equal(getAdminUserDataSummary(aliceLogin.user.id).stats.turns, 1);

  // 8b. Purge by date range (2026-12-09 ~ 2026-12-11) -> removes the remaining 2026-12-10 turn!
  const pRange = purgeUserData(aliceLogin.user.id, { mode: 'range', startDate: '2026-12-09', endDate: '2026-12-11' });
  assert.equal(pRange.deletedTurns, 1);
  assert.equal(getAdminUserDataSummary(aliceLogin.user.id).stats.turns, 0);

  // 8c. Purge ALL (default preserves favorites; with includePrompts clears favorites too)
  assert.equal(listFavorites(aliceLogin.user.id).length, 1);
  purgeUserData(aliceLogin.user.id, { mode: 'all', includePrompts: false });
  assert.equal(listFavorites(aliceLogin.user.id).length, 1);
  const pAllWithPrompts = purgeUserData(aliceLogin.user.id, { mode: 'all', includePrompts: true });
  assert.equal(pAllWithPrompts.deletedFavorites, 1);
  assert.equal(listFavorites(aliceLogin.user.id).length, 0);

  resetDbForTests();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});
