import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { URL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
const VALID_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

// Top-level isolation defaults so no test in this file can ever pollute REPO_ROOT/data/
const SUITE_TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-sec-suite-'));
const DEFAULT_SUITE_CRED_FILE = path.join(SUITE_TMP_ROOT, '.admin-initial-password.txt');
const DEFAULT_SUITE_UPLOADS_DIR = path.join(SUITE_TMP_ROOT, 'uploads');
process.env.MY_AI_LIFE_CRED_FILE = DEFAULT_SUITE_CRED_FILE;
process.env.MY_AI_LIFE_UPLOADS_DIR = DEFAULT_SUITE_UPLOADS_DIR;

test.after(() => {
  fs.rmSync(SUITE_TMP_ROOT, { recursive: true, force: true });
});

// Construct synthetic secret fixtures dynamically to avoid triggering secret scanners
function makeSyntheticOpenAiKey(suffix = 'AbCdEfGhIjKlMnOpQrStUvWxYz123456') {
  return `${'sk'}-${'proj'}-${suffix}`;
}
function makeSyntheticAwsKey() {
  return `${'AK'}${'IA'}IOSFODNN7EXAMPLE`;
}

async function apiRequest(baseUrl, pathname, { method = 'GET', token = '', headers = {}, body } = {}) {
  const reqHeaders = { Accept: 'application/json', ...headers };
  if (token) reqHeaders.Authorization = `Bearer ${token}`;
  let payload;
  if (typeof body === 'string') {
    payload = body;
  } else if (body !== undefined) {
    reqHeaders['Content-Type'] = reqHeaders['Content-Type'] || 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: reqHeaders,
    body: payload,
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = null;
  }
  return { status: res.status, headers: res.headers, data, rawText: text };
}

async function startTestServer(handleApiRequest) {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const handled = await handleApiRequest(req, res, url);
    if (!handled) {
      res.writeHead(404);
      res.end('Not Found');
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return { server, port, baseUrl: `http://127.0.0.1:${port}` };
}

test('1. QS-04 & GC-05: Test data directory isolation & dynamic sqlite config migration', async () => {
  const tmpDirA = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-sec-iso-a-'));
  const tmpDirB = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-sec-iso-b-'));
  const repoDataDir = path.join(REPO_ROOT, 'data');
  const repoCredFile = path.join(repoDataDir, '.admin-initial-password.txt');
  const repoUploadsDir = path.join(repoDataDir, 'uploads');

  const hadCredBefore = fs.existsSync(repoCredFile);
  const uploadsBefore = new Set(fs.existsSync(repoUploadsDir) ? fs.readdirSync(repoUploadsDir) : []);

  const prevEnv = {
    MY_AI_LIFE_DB: process.env.MY_AI_LIFE_DB,
    DEFAULT_ADMIN_ID: process.env.DEFAULT_ADMIN_ID,
    DEFAULT_ADMIN_USERNAME: process.env.DEFAULT_ADMIN_USERNAME,
    ADMIN_INITIAL_PASSWORD: process.env.ADMIN_INITIAL_PASSWORD,
    MY_AI_LIFE_CRED_FILE: process.env.MY_AI_LIFE_CRED_FILE,
    MY_AI_LIFE_UPLOADS_DIR: process.env.MY_AI_LIFE_UPLOADS_DIR,
  };

  try {
    // First DB init with admin A
    process.env.MY_AI_LIFE_DB = path.join(tmpDirA, 'db-a.sqlite');
    process.env.DEFAULT_ADMIN_ID = 'usr_dyn_admin_a';
    process.env.DEFAULT_ADMIN_USERNAME = 'admin';
    process.env.ADMIN_INITIAL_PASSWORD = 'InitPass#A2026';
    delete process.env.MY_AI_LIFE_CRED_FILE;
    delete process.env.MY_AI_LIFE_UPLOADS_DIR;

    const sqliteMod = await import('../src/db/sqlite.ts');
    const { saveUploadedAttachment } = await import('../src/services/attachment.service.ts');

    // GC-05: unused DEFAULT_ADMIN_USERNAME export must be removed
    assert.equal('DEFAULT_ADMIN_USERNAME' in sqliteMod, false, 'Unused DEFAULT_ADMIN_USERNAME export should be removed');

    sqliteMod.resetDbForTests();
    sqliteMod.getDb();

    // Admin cred file must be written inside tmpDirA, NOT repo data/
    assert.equal(fs.existsSync(path.join(tmpDirA, '.admin-initial-password.txt')), true);
    if (!hadCredBefore) {
      assert.equal(fs.existsSync(repoCredFile), false, 'Repo data/.admin-initial-password.txt must not be polluted');
    }

    // Attachment upload must go into tmpDirA/uploads, NOT repo data/uploads/
    const att = saveUploadedAttachment('usr_dyn_admin_a', {
      fileName: 'iso.png',
      mimeType: 'image/png',
      dataBase64: VALID_PNG_B64,
    });
    assert.equal(fs.existsSync(path.join(tmpDirA, 'uploads', `${att.id}.png`)), true);
    const uploadsAfter = new Set(fs.existsSync(repoUploadsDir) ? fs.readdirSync(repoUploadsDir) : []);
    for (const f of uploadsAfter) {
      assert.ok(uploadsBefore.has(f), `Repo data/uploads polluted with test file: ${f}`);
    }

    // Switch DB & DEFAULT_ADMIN_ID within the SAME process on a legacy v1 schema DB
    sqliteMod.resetDbForTests();
    const dbBPath = path.join(tmpDirB, 'legacy-b.sqlite');
    const rawDb = new DatabaseSync(dbBPath);
    rawDb.exec(`
      CREATE TABLE projects (
        id TEXT PRIMARY KEY,
        label TEXT NOT NULL,
        local_path TEXT NOT NULL DEFAULT '',
        sort_order INTEGER NOT NULL DEFAULT 100
      );
      INSERT INTO projects(id, label) VALUES ('legacy-repo', 'Legacy Repo');
    `);
    rawDb.close();

    process.env.MY_AI_LIFE_DB = dbBPath;
    process.env.DEFAULT_ADMIN_ID = 'usr_dyn_admin_b';
    const dbB = sqliteMod.getDb();
    const migrated = dbB.prepare("SELECT owner_user_id FROM projects WHERE id = 'legacy-repo'").get();
    assert.equal(
      migrated?.owner_user_id,
      'usr_dyn_admin_b',
      'migrateSchema must dynamically use current DEFAULT_ADMIN_ID rather than stale module-load constant',
    );

    // Invalid DEFAULT_ADMIN_ID must be rejected
    sqliteMod.resetDbForTests();
    process.env.MY_AI_LIFE_DB = path.join(tmpDirB, 'bad-admin.sqlite');
    process.env.DEFAULT_ADMIN_ID = "bad'; DROP TABLE users;--";
    assert.throws(() => sqliteMod.getDb(), /DEFAULT_ADMIN_ID|非法|格式/);

    sqliteMod.resetDbForTests();
  } finally {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(tmpDirA, { recursive: true, force: true });
    fs.rmSync(tmpDirB, { recursive: true, force: true });
  }
});

test('2. QS-01 & QS-02: Attachment ownership, IDOR defense, stored XSS defense & normal sharing/hall compatibility', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-sec-att-'));
  let srv = null;

  try {
    process.env.MY_AI_LIFE_DB = path.join(tmpDir, 'att.sqlite');
    process.env.DEFAULT_ADMIN_ID = 'usr_att_admin';
    process.env.DEFAULT_ADMIN_USERNAME = 'admin';
    process.env.ADMIN_INITIAL_PASSWORD = 'AttAdmin#2026';

    const { getDb, resetDbForTests } = await import('../src/db/sqlite.ts');
    const { handleApiRequest } = await import('../src/routes/api.router.ts');
    const { registerUser, loginUser } = await import('../src/services/auth.service.ts');
    const { setUserStatus } = await import('../src/services/admin.service.ts');
    const { updateMyShares } = await import('../src/services/share.service.ts');
    const { applyPromptCaseToHall, reviewPromptCaseHall } = await import('../src/services/prompts.service.ts');

    resetDbForTests();
    getDb();
    srv = await startTestServer(handleApiRequest);
    const fakeReq = { headers: { host: `127.0.0.1:${srv.port}` }, socket: { remoteAddress: '127.0.0.1' } };

    const admin = loginUser({ username: 'admin', password: 'AttAdmin#2026' }, fakeReq);
    const regAlice = registerUser({ username: 'alice_att', displayName: 'Alice', password: 'Password123' });
    const regBob = registerUser({ username: 'bob_att', displayName: 'Bob', password: 'Password123' });
    const regCharlie = registerUser({ username: 'charlie_att', displayName: 'Charlie', password: 'Password123' });
    setUserStatus(regAlice.id, 'active');
    setUserStatus(regBob.id, 'active');
    setUserStatus(regCharlie.id, 'active');

    const alice = loginUser({ username: 'alice_att', password: 'Password123' }, fakeReq);
    const bob = loginUser({ username: 'bob_att', password: 'Password123' }, fakeReq);
    const charlie = loginUser({ username: 'charlie_att', password: 'Password123' }, fakeReq);

    // 2a. Valid PNG upload -> recognized via magic bytes as image/png
    const pngUp = await apiRequest(srv.baseUrl, '/api/attachments', {
      method: 'POST',
      token: alice.token,
      body: { fileName: 'diagram.png', mimeType: 'image/png', dataBase64: VALID_PNG_B64 },
    });
    assert.equal(pngUp.status, 201);
    const attAlice = pngUp.data.attachment;
    assert.equal(attAlice.isImage, true);
    assert.equal(attAlice.mimeType, 'image/png');

    // 2b. XSS payload disguised as .png and image/svg+xml MUST be downgraded to non-image safe download!
    const htmlPayloadB64 = Buffer.from('<html><body><script>alert(1)</script></body></html>').toString('base64');
    const fakePngUp = await apiRequest(srv.baseUrl, '/api/attachments', {
      method: 'POST',
      token: alice.token,
      body: { fileName: 'evil.png', mimeType: 'image/png', dataBase64: htmlPayloadB64 },
    });
    assert.equal(fakePngUp.status, 201);
    assert.equal(fakePngUp.data.attachment.isImage, false, 'HTML disguised as PNG must not be marked isImage=true');
    assert.notEqual(fakePngUp.data.attachment.mimeType, 'text/html');
    assert.notEqual(fakePngUp.data.attachment.mimeType, 'image/png');

    const svgB64 = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>').toString('base64');
    const svgUp = await apiRequest(srv.baseUrl, '/api/attachments', {
      method: 'POST',
      token: alice.token,
      body: { fileName: 'xss.svg', mimeType: 'image/svg+xml', dataBase64: svgB64 },
    });
    assert.equal(svgUp.status, 201);
    assert.equal(svgUp.data.attachment.isImage, false, 'SVG must not be served inline as image');
    assert.equal(svgUp.data.attachment.mimeType, 'application/octet-stream');

    // Download disguised HTML as owner: must have attachment disposition, nosniff, and sandbox CSP!
    const dlFake = await apiRequest(srv.baseUrl, `/api/attachments/${fakePngUp.data.attachment.id}?token=${alice.token}`);
    assert.equal(dlFake.status, 200);
    assert.ok(dlFake.headers.get('content-disposition')?.startsWith('attachment'), 'Disguised HTML must force attachment disposition');
    assert.equal(dlFake.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(dlFake.headers.get('content-security-policy'), "default-src 'none'; sandbox");

    // 2c. IDOR: Bob cannot download Alice's private attachment (header OR ?token=)
    const bobIdorHeader = await apiRequest(srv.baseUrl, `/api/attachments/${attAlice.id}`, { token: bob.token });
    assert.equal(bobIdorHeader.status, 403, 'Bob must get 403 accessing Alice private attachment');
    const bobIdorQuery = await apiRequest(srv.baseUrl, `/api/attachments/${attAlice.id}?token=${bob.token}`);
    assert.equal(bobIdorQuery.status, 403, 'Bob must get 403 accessing Alice private attachment via ?token=');

    // 2d. Prompt attachment spoofing: Bob cannot bind Alice's attachment ID or fake external URL
    const bobSpoof = await apiRequest(srv.baseUrl, '/api/prompts', {
      method: 'POST',
      token: bob.token,
      body: {
        title: 'Spoof attempt',
        originalPrompt: 'Test prompt',
        attachments: [
          { ...attAlice },
          { id: 'att_fake_external', name: 'x.png', mimeType: 'image/png', size: 10, isImage: true, url: 'https://evil.example/x.png', uploadedAt: '' },
        ],
      },
    });
    assert.equal(bobSpoof.status, 200);
    assert.equal(bobSpoof.data.attachments.length, 0, 'Foreign & fake attachments must be stripped server-side');

    // 2e. Alice attaches her own PNG with tampered URL -> server rebuilds canonical /api/attachments/:id URL
    const aliceCaseRes = await apiRequest(srv.baseUrl, '/api/prompts', {
      method: 'POST',
      token: alice.token,
      body: {
        title: 'Alice Valid Case',
        originalPrompt: 'Original prompt text',
        attachments: [{ ...attAlice, url: 'https://evil.example/override', name: 'tampered.html' }],
      },
    });
    assert.equal(aliceCaseRes.status, 200);
    const aliceCase = aliceCaseRes.data;
    assert.equal(aliceCase.attachments.length, 1);
    assert.equal(aliceCase.attachments[0].url, `/api/attachments/${attAlice.id}`);
    assert.equal(aliceCase.attachments[0].name, 'diagram.png');

    // Updating without attachments field OR with attachments: null preserves existing attachments; explicit [] clears them
    const aliceUpdateKeep = await apiRequest(srv.baseUrl, `/api/prompts/${aliceCase.id}`, {
      method: 'PUT',
      token: alice.token,
      body: { title: 'Alice Valid Case v2', originalPrompt: 'Original prompt text' },
    });
    assert.equal(aliceUpdateKeep.status, 200);
    assert.equal(aliceUpdateKeep.data.attachments.length, 1, 'Omitting attachments on PUT must preserve existing attachments');

    const aliceUpdateNull = await apiRequest(srv.baseUrl, `/api/prompts/${aliceCase.id}`, {
      method: 'PUT',
      token: alice.token,
      body: { title: 'Alice Valid Case v3', originalPrompt: 'Original prompt text', attachments: null },
    });
    assert.equal(aliceUpdateNull.status, 200);
    assert.equal(aliceUpdateNull.data.attachments.length, 1, 'attachments: null on PUT must preserve existing attachments');

    // Legacy pre-existing attachment (not in prompt_attachments table, safe relative /api/attachments/<id> URL) is preserved on edit
    const dbAtt = getDb();
    const legacyAtt = {
      id: 'att_legacy_seed_01',
      name: 'legacy-diagram.png',
      mimeType: 'image/png',
      size: 123,
      isImage: true,
      url: '/api/attachments/att_legacy_seed_01',
      uploadedAt: '2026-10-01 00:00:00',
    };
    dbAtt
      .prepare('UPDATE prompt_cases SET attachments_json = ? WHERE id = ?')
      .run(JSON.stringify([attAlice, legacyAtt]), aliceCase.id);
    const aliceEditWithLegacy = await apiRequest(srv.baseUrl, `/api/prompts/${aliceCase.id}`, {
      method: 'PUT',
      token: alice.token,
      body: {
        title: 'Alice Valid Case v4',
        originalPrompt: 'Original prompt text',
        attachments: [
          attAlice,
          { ...legacyAtt, url: 'https://evil.example/tamper' },
          { id: 'att_brand_new_spoof', name: 'bad.png', mimeType: 'image/png', size: 1, isImage: true, url: 'https://evil.example/bad.png', uploadedAt: '' },
        ],
      },
    });
    assert.equal(aliceEditWithLegacy.status, 200);
    assert.equal(aliceEditWithLegacy.data.attachments.length, 2, 'Existing safe legacy attachment must be preserved while new spoof is dropped');
    assert.equal(
      aliceEditWithLegacy.data.attachments[1].url,
      '/api/attachments/att_legacy_seed_01',
      'Preserved legacy attachment must keep original stored safe relative URL, never client-tampered URL',
    );
    // Restore single attAlice before Hall of Fame checks
    dbAtt.prepare('UPDATE prompt_cases SET attachments_json = ? WHERE id = ?').run(JSON.stringify([attAlice]), aliceCase.id);

    // 2f. Business compatibility: Share Alice -> Bob unlocks Bob's access to case attachment; Charlie still blocked
    updateMyShares(alice.user.id, [bob.user.id]);
    const bobSharedDl = await apiRequest(srv.baseUrl, `/api/attachments/${attAlice.id}?token=${bob.token}`);
    assert.equal(bobSharedDl.status, 200, 'Shared viewer Bob should be able to view Alice active case attachment via ?token=');
    assert.equal(bobSharedDl.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(bobSharedDl.headers.get('content-security-policy'), "default-src 'none'; sandbox");

    const charlieBeforeHall = await apiRequest(srv.baseUrl, `/api/attachments/${attAlice.id}`, { token: charlie.token });
    assert.equal(charlieBeforeHall.status, 403, 'Unshared Charlie must still get 403');

    // Apply to Hall of Fame -> Admin can inspect pending attachment; Charlie still 403
    applyPromptCaseToHall(alice.user.id, aliceCase.id);
    const adminPendingDl = await apiRequest(srv.baseUrl, `/api/attachments/${attAlice.id}`, { token: admin.token });
    assert.equal(adminPendingDl.status, 200, 'Admin must be able to review pending hall case attachment');
    const charliePendingDl = await apiRequest(srv.baseUrl, `/api/attachments/${attAlice.id}`, { token: charlie.token });
    assert.equal(charliePendingDl.status, 403);

    // Reject Hall application -> Admin must STILL be able to preview rejected hall case attachment for re-review; Charlie 403!
    reviewPromptCaseHall('Admin', aliceCase.id, { action: 'reject', reviewNote: '请补充验收指标' });
    const adminRejectedDl = await apiRequest(srv.baseUrl, `/api/attachments/${attAlice.id}`, { token: admin.token });
    assert.equal(adminRejectedDl.status, 200, 'Admin must be able to preview rejected hall case attachment');
    const charlieRejectedDl = await apiRequest(srv.baseUrl, `/api/attachments/${attAlice.id}`, { token: charlie.token });
    assert.equal(charlieRejectedDl.status, 403, 'Non-admin Charlie must NOT view rejected hall case attachment');

    // Approve to Team Hall -> Charlie can now view the approved Hall attachment!
    reviewPromptCaseHall('Admin', aliceCase.id, { action: 'approve', stars: 5 });
    const charlieHallDl = await apiRequest(srv.baseUrl, `/api/attachments/${attAlice.id}?token=${charlie.token}`);
    assert.equal(charlieHallDl.status, 200, 'Approved Team Hall attachment must be viewable by all authenticated users');

    // Explicitly clearing attachments via []
    const aliceClear = await apiRequest(srv.baseUrl, `/api/prompts/${aliceCase.id}`, {
      method: 'PUT',
      token: alice.token,
      body: { title: 'Alice Cleared', originalPrompt: 'Original prompt text', attachments: [] },
    });
    assert.equal(aliceClear.status, 200);
    assert.equal(aliceClear.data.attachments.length, 0, 'Explicit attachments: [] must clear attachments');

    // Base64 pre-decode size guard: > 10MB base64 rejected
    const { saveUploadedAttachment } = await import('../src/services/attachment.service.ts');
    const oversizedB64 = 'A'.repeat(Math.ceil((10 * 1024 * 1024 * 4) / 3) + 64);
    assert.throws(
      () => saveUploadedAttachment(alice.user.id, { fileName: 'huge.bin', dataBase64: oversizedB64 }),
      /超过|10MB/,
    );

    resetDbForTests();
  } finally {
    if (srv) await new Promise((resolve) => srv.server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('3. QS-05 & QS-06: Tiered body limits (1MB/16MB/64MB), pre-body ingest token auth, status codes & safe streams', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-sec-http-'));
  let srv = null;

  try {
    process.env.MY_AI_LIFE_DB = path.join(tmpDir, 'http.sqlite');
    process.env.DEFAULT_ADMIN_ID = 'usr_http_admin';
    process.env.DEFAULT_ADMIN_USERNAME = 'admin';
    process.env.ADMIN_INITIAL_PASSWORD = 'HttpAdmin#2026';

    const { getDb, resetDbForTests } = await import('../src/db/sqlite.ts');
    const { handleApiRequest } = await import('../src/routes/api.router.ts');
    const { loginUser } = await import('../src/services/auth.service.ts');

    resetDbForTests();
    const db = getDb();
    srv = await startTestServer(handleApiRequest);
    const fakeReq = { headers: { host: `127.0.0.1:${srv.port}` }, socket: { remoteAddress: '127.0.0.1' } };
    const admin = loginUser({ username: 'admin', password: 'HttpAdmin#2026' }, fakeReq);

    // 3a. >1MB JSON to standard endpoint returns 413
    const over1Mb = JSON.stringify({ username: 'admin', password: 'x'.repeat(1.1 * 1024 * 1024) });
    const res413 = await apiRequest(srv.baseUrl, '/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: over1Mb,
    });
    assert.equal(res413.status, 413, `Expected 413 for >1MB login payload, got ${res413.status}`);

    // 3b. Malformed JSON & non-string scalar fields return 400 (NEVER 500!)
    const badJson = await apiRequest(srv.baseUrl, '/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{invalid-json',
    });
    assert.equal(badJson.status, 400);

    const arrayJson = await apiRequest(srv.baseUrl, '/api/prompts', {
      method: 'POST',
      token: admin.token,
      headers: { 'Content-Type': 'application/json' },
      body: '["not-an-object"]',
    });
    assert.equal(arrayJson.status, 400, 'Non-object JSON root must return 400');

    const nonStrPrompt = await apiRequest(srv.baseUrl, '/api/prompts', {
      method: 'POST',
      token: admin.token,
      body: { title: 12345, originalPrompt: 'valid prompt' },
    });
    assert.equal(nonStrPrompt.status, 400, 'Non-string title must return 400 instead of 500 TypeError');

    const nonStrDevice = await apiRequest(srv.baseUrl, '/api/devices', {
      method: 'POST',
      token: admin.token,
      body: { machineCode: 999 },
    });
    assert.equal(nonStrDevice.status, 400, 'Non-string machineCode must return 400 instead of 500');

    const nonStrTag = await apiRequest(srv.baseUrl, '/api/admin/prompt-tags', {
      method: 'POST',
      token: admin.token,
      body: { name: { nested: true } },
    });
    assert.equal(nonStrTag.status, 400, 'Non-string tag name must return 400 instead of 500');

    // 3c. Malformed percent-encoding URI returns 400
    const badUri = await apiRequest(srv.baseUrl, '/api/attachments/%E0%A4%A', { token: admin.token });
    assert.equal(badUri.status, 400);

    // 3d. /api/ingest/push with invalid token rejected with 401 BEFORE reading large body (zero side effects)
    const uploadCountBefore = Number(db.prepare('SELECT COUNT(*) as c FROM upload_logs').get().c);
    const badIngest = await apiRequest(srv.baseUrl, '/api/ingest/push?token=mal_invalid_token_xxx', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sourceHost: 'evil', pad: 'x'.repeat(1.5 * 1024 * 1024) }),
    });
    assert.equal(badIngest.status, 401);
    const uploadCountAfter = Number(db.prepare('SELECT COUNT(*) as c FROM upload_logs').get().c);
    assert.equal(uploadCountAfter, uploadCountBefore, 'Invalid ingest token must not create DB side effects');

    // 3e. /api/ingest/push with valid token accepts >1MB payload (up to 64MB)
    const validBigIngest = await apiRequest(
      srv.baseUrl,
      `/api/ingest/push?token=${encodeURIComponent(admin.user.ingestToken)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourceHost: 'bench-host',
          turns: [],
          extraPadding: 'p'.repeat(1.2 * 1024 * 1024),
        }),
      },
    );
    assert.equal(validBigIngest.status, 200);

    // 3f. Safe streaming of /api/agent/download works
    const agentDl = await apiRequest(srv.baseUrl, '/api/agent/download');
    assert.equal(agentDl.status, 200);
    assert.ok(agentDl.rawText.includes('REDACTION_RULES_VERSION'));

    resetDbForTests();
  } finally {
    if (srv) await new Promise((resolve) => srv.server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('4. QS-07, QS-08 & QS-09: Async login + rate limit, session invalidation, proxy headers, last-admin guard, token sync & safe upload purge', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-sec-auth-'));
  let srv = null;
  const prevTrustProxy = process.env.TRUST_PROXY;

  try {
    process.env.MY_AI_LIFE_DB = path.join(tmpDir, 'auth.sqlite');
    process.env.DEFAULT_ADMIN_ID = 'usr_auth_admin';
    process.env.DEFAULT_ADMIN_USERNAME = 'admin';
    process.env.ADMIN_INITIAL_PASSWORD = 'AuthAdmin#2026';
    delete process.env.TRUST_PROXY;

    const { getDb, resetDbForTests } = await import('../src/db/sqlite.ts');
    const { handleApiRequest } = await import('../src/routes/api.router.ts');
    const { verifyPasswordAsync, hashPassword } = await import('../src/utils/crypto.ts');
    const { registerUser, loginUser, rotateIngestToken, getBaseUrl } = await import('../src/services/auth.service.ts');
    const { rotateDeviceToken, listUserDevices, deleteUserDevice } = await import('../src/services/device.service.ts');
    const { getIngestWatermark } = await import('../src/services/ingest.service.ts');
    const { setUserStatus, setUserRole, purgeUserData } = await import('../src/services/admin.service.ts');

    resetDbForTests();
    const db = getDb();
    srv = await startTestServer(handleApiRequest);
    const fakeReq = { headers: { host: `127.0.0.1:${srv.port}` }, socket: { remoteAddress: '127.0.0.1' } };

    // 4a. Async password verification works & handles malformed hashes cleanly
    const h = hashPassword('MySecret#123');
    assert.equal(await verifyPasswordAsync('MySecret#123', h), true);
    assert.equal(await verifyPasswordAsync('WrongPass', h), false);
    assert.equal(await verifyPasswordAsync('MySecret#123', 'not-a-valid-hash'), false);

    // Provision Alice
    const admin = loginUser({ username: 'admin', password: 'AuthAdmin#2026' }, fakeReq);
    const regAlice = registerUser({ username: 'alice_sec', displayName: 'Alice', password: 'Password123' });
    setUserStatus(regAlice.id, 'active');

    // Insert an expired session to verify login cleans expired sessions
    db.prepare(
      "INSERT INTO user_sessions(token, user_id, ip, user_agent, created_at, expires_at) VALUES ('sess_expired_old', ?, '127.0.0.1', 'old', '2020-01-01 00:00:00', '2020-01-02 00:00:00')",
    ).run(regAlice.id);

    // 4b. HTTP async login works & cleans expired sessions
    const s1 = await apiRequest(srv.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'alice_sec', password: 'Password123' },
    });
    assert.equal(s1.status, 200);
    const s2 = await apiRequest(srv.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'alice_sec', password: 'Password123' },
    });
    assert.equal(s2.status, 200);
    const expiredStillThere = db.prepare("SELECT token FROM user_sessions WHERE token = 'sess_expired_old'").get();
    assert.equal(expiredStillThere, undefined, 'Expired sessions must be cleaned up on login');

    // 4c. Changing password keeps current session (s1) but revokes other sessions (s2)!
    const chPw = await apiRequest(srv.baseUrl, '/api/auth/password', {
      method: 'POST',
      token: s1.data.token,
      body: { oldPassword: 'Password123', newPassword: 'NewPassword456' },
    });
    assert.equal(chPw.status, 200);
    const s1Me = await apiRequest(srv.baseUrl, '/api/auth/me', { token: s1.data.token });
    assert.equal(s1Me.status, 200, 'Current session should stay active after password change');
    const s2Me = await apiRequest(srv.baseUrl, '/api/auth/me', { token: s2.data.token });
    assert.equal(s2Me.status, 401, 'Other sessions MUST be revoked after password change');

    // 4d. Brute-force login rate limit: 12 failures -> 13th returns 429
    for (let i = 0; i < 12; i += 1) {
      const failRes = await apiRequest(srv.baseUrl, '/api/auth/login', {
        method: 'POST',
        body: { username: 'alice_sec', password: `WrongPass_${i}` },
      });
      assert.equal(failRes.status, 401);
    }
    const blockedRes = await apiRequest(srv.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'alice_sec', password: 'NewPassword456' },
    });
    assert.equal(blockedRes.status, 429, 'Expected 429 Too Many Requests after 12 consecutive failures');

    // 4e. getBaseUrl proxy header injection protection
    const spoofReq = {
      headers: {
        host: '127.0.0.1:4190',
        'x-forwarded-host': 'evil.attacker.com',
        'x-forwarded-proto': 'https',
        'x-forwarded-prefix': '//evil.com/steal',
      },
      socket: { remoteAddress: '127.0.0.1' },
    };
    assert.equal(
      getBaseUrl(spoofReq),
      'http://127.0.0.1:4190',
      'Without TRUST_PROXY=1, forwarded headers MUST be ignored',
    );
    process.env.TRUST_PROXY = '1';
    assert.equal(
      getBaseUrl({
        headers: {
          host: '127.0.0.1:4190',
          'x-forwarded-host': 'portal.internal.local',
          'x-forwarded-proto': 'https',
          'x-forwarded-prefix': '/ai-life',
        },
        socket: { remoteAddress: '127.0.0.1' },
      }),
      'https://portal.internal.local/ai-life',
    );
    // Even with TRUST_PROXY=1, malicious host/prefix MUST be rejected
    assert.equal(
      getBaseUrl({
        headers: {
          host: '127.0.0.1:4190',
          'x-forwarded-host': 'evil.com/bad@user',
          'x-forwarded-proto': 'javascript',
          'x-forwarded-prefix': '//evil.com',
        },
        socket: { remoteAddress: '127.0.0.1' },
      }),
      'http://127.0.0.1:4190',
    );
    delete process.env.TRUST_PROXY;

    // 4f. Admin setUserStatus / setUserRole: 404 on unknown user & last-admin lockout guard
    const missingStatus = await apiRequest(srv.baseUrl, '/api/admin/users/usr_nonexistent/status', {
      method: 'POST',
      token: admin.token,
      body: { status: 'disabled' },
    });
    assert.equal(missingStatus.status, 404);
    const missingRole = await apiRequest(srv.baseUrl, '/api/admin/users/usr_nonexistent/role', {
      method: 'POST',
      token: admin.token,
      body: { role: 'member' },
    });
    assert.equal(missingRole.status, 404);

    // Promote Alice to admin, disable original check by testing a non-default sole admin scenario:
    // Temporarily point DEFAULT_ADMIN_ID to a non-existent id to verify general last-active-admin guard!
    process.env.DEFAULT_ADMIN_ID = 'usr_other_id';
    assert.throws(() => setUserStatus(admin.user.id, 'disabled'), /最后|至少.*管理员/);
    assert.throws(() => setUserRole(admin.user.id, 'member'), /最后|至少.*管理员/);
    // Once Alice is promoted to admin, demoting one of the two succeeds, then demoting the remaining one fails!
    setUserRole(regAlice.id, 'admin');
    setUserRole(regAlice.id, 'member');
    assert.throws(() => setUserRole(admin.user.id, 'member'), /最后|至少.*管理员/);
    process.env.DEFAULT_ADMIN_ID = 'usr_auth_admin';

    // 4g. Token rotation dual-track sync between users.ingest_token and default-machine device
    const rotatedUser = rotateIngestToken(regAlice.id, fakeReq);
    const aliceDevices1 = listUserDevices(regAlice.id, srv.baseUrl);
    const defDev1 = aliceDevices1.find((d) => d.machineCode === 'default-machine');
    assert.equal(defDev1?.ingestToken, rotatedUser.ingestToken, 'rotateIngestToken must sync default-machine token');

    const rotatedDev = rotateDeviceToken(regAlice.id, defDev1.id, srv.baseUrl);
    const userRowAfter = db.prepare('SELECT ingest_token FROM users WHERE id = ?').get(regAlice.id);
    assert.equal(
      userRowAfter.ingest_token,
      rotatedDev.ingestToken,
      'rotateDeviceToken on default-machine must sync users.ingest_token',
    );

    // P1-04: Deleting default-machine MUST rotate users.ingest_token so deleted token CANNOT resurrect via legacy fallback!
    const deletedOldToken = rotatedDev.ingestToken;
    assert.equal(deleteUserDevice(regAlice.id, defDev1.id), true);
    const userRowAfterDelete = db.prepare('SELECT ingest_token FROM users WHERE id = ?').get(regAlice.id);
    assert.notEqual(
      userRowAfterDelete.ingest_token,
      deletedOldToken,
      'Deleting default-machine must rotate users.ingest_token',
    );
    assert.throws(
      () => getIngestWatermark(deletedOldToken),
      /Token|无效/,
      'Deleted default-machine token must NOT be accepted via legacy fallback',
    );

    // 4h. QS-09: purgeUserData(mode='upload') MUST NOT trigger legacy wildcard fallback or wipe efficiency snapshots!
    db.prepare(
      `INSERT INTO timeline_turns(
        id, owner_user_id, upload_log_id, session_id, repo, agent, mode, iso_week, time, end_time,
        outline_text, title, prompt, output
      ) VALUES (?, ?, NULL, 's1', 'demo', 'codex', 'direct', '2026-W50', '2026-12-10 10:00:00', '2026-12-10 10:01:00', 'old', 'old', 'old', 'old')`,
    ).run(`${regAlice.id}:default-machine:legacy_turn_1`, regAlice.id);
    db.prepare(
      `INSERT INTO timeline_turns(
        id, owner_user_id, upload_log_id, session_id, repo, agent, mode, iso_week, time, end_time,
        outline_text, title, prompt, output
      ) VALUES (?, ?, NULL, 's2', 'demo', 'codex', 'direct', '2026-W50', '2026-12-10 11:00:00', '2026-12-10 11:01:00', 'other', 'other', 'other', 'other')`,
    ).run(`${regAlice.id}:default-machine_2:turn_other`, regAlice.id);
    db.prepare(
      `INSERT INTO efficiency_snapshots(owner_user_id, section_key, payload_json, updated_at)
       VALUES (?, 'codex_direct_vs_subagent', '{"direct":{"session_count":1}}', '2026-12-10 12:00:00')`,
    ).run(regAlice.id);
    const logIns = db
      .prepare(
        `INSERT INTO upload_logs(user_id, machine_code, source_host, mode, status, added_turns, message, created_at)
         VALUES (?, 'default-machine', 'mac', 'incremental', 'completed', 5, 'legacy batch', '2026-12-10 12:00:00')`,
      )
      .run(regAlice.id);

    const purgeRes = purgeUserData(regAlice.id, { mode: 'upload', uploadLogId: Number(logIns.lastInsertRowid) });
    assert.equal(purgeRes.deletedTurns, 0, 'Upload purge with 0 tagged rows must NOT wildcard-delete untagged historical rows');
    const remainingTurns = Number(db.prepare('SELECT COUNT(*) as c FROM timeline_turns WHERE owner_user_id = ?').get(regAlice.id).c);
    assert.equal(remainingTurns, 2, 'Historical untagged turns must remain intact');
    const remainingEff = Number(db.prepare('SELECT COUNT(*) as c FROM efficiency_snapshots WHERE owner_user_id = ?').get(regAlice.id).c);
    assert.equal(remainingEff, 1, 'Efficiency snapshots must NOT be wiped by empty-tag upload purge');

    resetDbForTests();
  } finally {
    if (prevTrustProxy === undefined) delete process.env.TRUST_PROXY;
    else process.env.TRUST_PROXY = prevTrustProxy;
    if (srv) await new Promise((resolve) => srv.server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('5. QS-10 ~ QS-13: Ingest integrity, Overview scoping, Efficiency math, Arena/Insights/Prompts/Privacy hardening', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-sec-biz-'));

  try {
    process.env.MY_AI_LIFE_DB = path.join(tmpDir, 'biz.sqlite');
    process.env.DEFAULT_ADMIN_ID = 'usr_biz_admin';
    process.env.DEFAULT_ADMIN_USERNAME = 'admin';
    process.env.ADMIN_INITIAL_PASSWORD = 'BizAdmin#2026';

    const { getDb, resetDbForTests } = await import('../src/db/sqlite.ts');
    const { registerUser, loginUser } = await import('../src/services/auth.service.ts');
    const { setUserStatus } = await import('../src/services/admin.service.ts');
    const { updateMyShares } = await import('../src/services/share.service.ts');
    const { pushIncrementalIngest, MachineMismatchError } = await import('../src/services/ingest.service.ts');
    const { getOverview } = await import('../src/services/overview.service.ts');
    const { getEfficiencyData, mergeDeviceEfficiencySnapshots } = await import('../src/services/efficiency.service.ts');
    const { upsertArenaReports, getArenaLeaderboard, resolvePeriodDateRange } = await import('../src/services/arena.service.ts');
    const { getInsightsEvidencePack, submitInsightsReport, listInsightCards, updateInsightCardStatus } = await import('../src/services/insights.service.ts');
    const { createOrUpdatePromptCase, cancelPromptCase, applyPromptCaseToHall, reviewPromptCaseHall } = await import('../src/services/prompts.service.ts');
    const { sanitizeDatabaseSecrets } = await import('../src/utils/privacy.ts');

    resetDbForTests();
    const db = getDb();
    const fakeReq = { headers: { host: '127.0.0.1:4190' }, socket: { remoteAddress: '127.0.0.1' } };

    const admin = loginUser({ username: 'admin', password: 'BizAdmin#2026' }, fakeReq);
    const regAlice = registerUser({ username: 'alice_biz', displayName: 'Alice', password: 'Password123' });
    const regPending = registerUser({ username: 'pending_user', displayName: 'Pending', password: 'Password123' });
    setUserStatus(regAlice.id, 'active');
    const alice = loginUser({ username: 'alice_biz', password: 'Password123' }, fakeReq);

    // -----------------------------------------------------------------------
    // 5a. Ingest integrity: empty repo, cross-source dedup accuracy, parent_turn_id remap, legacy fingerprint check
    // -----------------------------------------------------------------------
    const sharedPrefix = 'A'.repeat(320);
    const push1 = pushIncrementalIngest(alice.user.ingestToken, {
      sourceHost: 'alice-mbp',
      machineFingerprint: 'FP_ALICE_1',
      mode: 'incremental',
      weeks: [{ iso_week: '2026-W51', monday: '2026-12-14', sunday: '2026-12-20', sealed: false }],
      turns: [
        {
          id: 't_empty_repo',
          session_id: 's_empty',
          repo: '   ',
          agent: 'codex',
          mode: 'direct',
          iso_week: '2026-W51',
          time: '2026-12-15 10:00:00',
          end_time: '2026-12-15 10:03:36',
          duration: '3分钟',
          duration_sec: 216,
          importance: 'major',
          is_raw_prompt_nav: false,
          outline_text: 'Empty repo turn',
          title: 'Empty repo turn',
          prompt: 'Handle empty repository field cleanly',
          output: 'Done',
          prompt_chars: 37,
          output_chars: 4,
          tool_calls: 2,
          work_type: '功能实现',
        },
        {
          id: 't_repo_a',
          session_id: 's_a',
          repo: 'repo-a',
          agent: 'codex',
          mode: 'direct',
          iso_week: '2026-W51',
          time: '2026-12-15 11:00:00',
          end_time: '2026-12-15 11:03:36',
          duration: '3分钟',
          duration_sec: 216,
          importance: 'major',
          is_raw_prompt_nav: false,
          outline_text: 'Long prompt A',
          title: 'Long prompt A',
          prompt: `${sharedPrefix} TAIL_A_UNIQUE`,
          output: 'Out A',
          prompt_chars: 335,
          output_chars: 5,
          tool_calls: 1,
          work_type: '功能实现',
        },
        {
          id: 't_short_1',
          session_id: 's_short_1',
          repo: 'repo-a',
          agent: 'antigravity',
          mode: 'direct',
          iso_week: '2026-W51',
          time: '2026-12-15 12:00:00',
          end_time: '2026-12-15 12:03:36',
          duration: '3分钟',
          duration_sec: 216,
          importance: 'minor',
          is_raw_prompt_nav: false,
          outline_text: '继续',
          title: '继续',
          prompt: '继续',
          output: 'ok1',
          prompt_chars: 2,
          output_chars: 3,
          tool_calls: 0,
          work_type: '功能实现',
        },
      ],
    });
    assert.equal(push1.addedTurns, 3);
    // No empty project row should exist
    const emptyProj = db.prepare("SELECT id FROM projects WHERE owner_user_id = ? AND trim(id) = ''").get(alice.user.id);
    assert.equal(emptyProj, undefined, 'Empty repo must not create blank project row');
    const unknownProj = db.prepare("SELECT id FROM projects WHERE owner_user_id = ? AND id = 'unknown'").get(alice.user.id);
    assert.ok(unknownProj, 'Empty repo should normalize to unknown');

    // Second push: test cross-repo, >300-char tail diff, short prompt (<8 chars), AND valid cross-source dedup + orca remap
    const push2 = pushIncrementalIngest(alice.user.ingestToken, {
      sourceHost: 'alice-mbp',
      machineFingerprint: 'FP_ALICE_1',
      mode: 'incremental',
      turns: [
        // Different repo, same minute, exact same prompt -> MUST NOT merge!
        {
          id: 't_repo_b',
          session_id: 's_b',
          repo: 'repo-b',
          agent: 'codex',
          mode: 'direct',
          iso_week: '2026-W51',
          time: '2026-12-15 11:00:10',
          end_time: '2026-12-15 11:01:00',
          duration: '1分钟',
          duration_sec: 60,
          importance: 'minor',
          is_raw_prompt_nav: false,
          outline_text: 'Long prompt B',
          title: 'Long prompt B',
          prompt: `${sharedPrefix} TAIL_A_UNIQUE`,
          output: 'Out B',
          prompt_chars: 335,
          output_chars: 5,
          tool_calls: 1,
          work_type: '功能实现',
        },
        // Same repo, same minute, same first 320 chars but different tail -> MUST NOT merge!
        {
          id: 't_repo_a_diff_tail',
          session_id: 's_a2',
          repo: 'repo-a',
          agent: 'codex',
          mode: 'direct',
          iso_week: '2026-W51',
          time: '2026-12-15 11:00:20',
          end_time: '2026-12-15 11:01:00',
          duration: '1分钟',
          duration_sec: 60,
          importance: 'minor',
          is_raw_prompt_nav: false,
          outline_text: 'Long prompt A2',
          title: 'Long prompt A2',
          prompt: `${sharedPrefix} TAIL_B_DIFFERENT`,
          output: 'Out A2',
          prompt_chars: 338,
          output_chars: 6,
          tool_calls: 1,
          work_type: '功能实现',
        },
        // Short prompt (<8 chars) in different session same minute -> MUST NOT merge!
        {
          id: 't_short_2',
          session_id: 's_short_2',
          repo: 'repo-a',
          agent: 'antigravity',
          mode: 'direct',
          iso_week: '2026-W51',
          time: '2026-12-15 12:00:15',
          end_time: '2026-12-15 12:01:00',
          duration: '1分钟',
          duration_sec: 60,
          importance: 'minor',
          is_raw_prompt_nav: false,
          outline_text: '继续',
          title: '继续',
          prompt: '继续',
          output: 'ok2',
          prompt_chars: 2,
          output_chars: 3,
          tool_calls: 0,
          work_type: '功能实现',
        },
        // True cross-source duplicate (same repo, same minute +12s, same full prompt >=8 chars) -> MUST merge!
        {
          id: 't_repo_a_dup_fallback',
          session_id: 'av-fallback-session',
          repo: 'repo-a',
          agent: 'codex',
          mode: 'single',
          iso_week: '2026-W51',
          time: '2026-12-15 11:00:12',
          end_time: '2026-12-15 11:03:36',
          duration: '3分钟',
          duration_sec: 216,
          importance: 'major',
          is_raw_prompt_nav: false,
          outline_text: 'Long prompt A',
          title: 'Long prompt A',
          prompt: `${sharedPrefix} TAIL_A_UNIQUE`,
          output: 'Out A updated',
          prompt_chars: 335,
          output_chars: 13,
          tool_calls: 2,
          work_type: '功能实现',
        },
      ],
      orca_dispatches: [
        {
          id: 'orca_remap_1',
          parent_turn_id: 't_repo_a_dup_fallback',
          repo: 'repo-a',
          run_id: 'run_remap_1',
          iso_week: '2026-W51',
          time: '2026-12-15 11:01:00',
          end_time: '2026-12-15 11:02:00',
          duration: '1分钟',
          duration_min: 1,
          title: `Check secret ${makeSyntheticOpenAiKey('OrcaTitleLeak9999999999999999999')}`,
          status: 'completed',
          assignee_handle: 'antigravity',
          prompt: 'do check',
          output: 'done',
          prompt_chars: 8,
          output_chars: 4,
          verdict: 'codex_direct',
          verdict_label: '建议直修',
          reason: 'short',
        },
      ],
    });
    assert.equal(push2.addedTurns, 3, 'Cross-repo, diff-tail, and short-prompt turns must all be added as distinct turns');
    assert.equal(push2.updatedTurns, 1, 'True cross-source duplicate must merge and update');

    const orcaRow = db.prepare('SELECT parent_turn_id FROM orca_dispatches WHERE owner_user_id = ?').get(alice.user.id);
    assert.equal(
      orcaRow.parent_turn_id,
      `${alice.user.id}:default-machine:t_repo_a`,
      'Orca dispatch parent_turn_id must remap to the deduplicated resolved turn ID',
    );

    // Legacy fallback fingerprint check: simulate user_ingest_devices having different token while legacy users.ingest_token is used
    const defDevId = `dev_${alice.user.id.replace(/^usr_/, '')}_def`;
    db.prepare('UPDATE user_ingest_devices SET ingest_token = ? WHERE id = ?').run('mal_rotated_dev_only_legacy_test', defDevId);
    assert.throws(
      () =>
        pushIncrementalIngest(alice.user.ingestToken, {
          sourceHost: 'intruder-mac',
          machineFingerprint: 'FP_INTRUDER_999',
          turns: [],
        }),
      (err) => err instanceof MachineMismatchError && err.statusCode === 409,
      'Legacy token fallback must re-SELECT bound_fingerprint and reject wrong machine',
    );
    // Restore token sync
    db.prepare('UPDATE user_ingest_devices SET ingest_token = ? WHERE id = ?').run(alice.user.ingestToken, defDevId);

    // -----------------------------------------------------------------------
    // 5b. Overview scoping (QS-11)
    // -----------------------------------------------------------------------
    const adminCase = createOrUpdatePromptCase(admin.user.id, {
      title: 'Admin pending hall case',
      originalPrompt: 'Pending hall prompt',
    });
    applyPromptCaseToHall(admin.user.id, adminCase.id);
    const adminCanceled = createOrUpdatePromptCase(admin.user.id, {
      title: 'Admin canceled private case',
      originalPrompt: 'Canceled prompt',
    });
    cancelPromptCase(admin.user.id, adminCanceled.id);
    db.prepare(
      "INSERT INTO sync_runs(owner_user_id, mode, status, started_at, message) VALUES (?, 'incremental', 'completed', '2026-12-15 10:00:00', 'ok')",
    ).run(admin.user.id);
    updateMyShares(admin.user.id, [alice.user.id]);

    const adminOv = getOverview(admin.user.id, admin.user.id, 'admin');
    assert.ok(adminOv.stats.pendingHallCount >= 1);
    assert.ok(adminOv.stats.pendingUsersCount >= 1);
    assert.equal(adminOv.stats.canceledPromptCases, 1);
    assert.ok(adminOv.recentSyncRuns.length >= 1);

    // Member viewing own overview: pendingHallCount & pendingUsersCount MUST be 0!
    const aliceOwnOv = getOverview(alice.user.id, alice.user.id, 'member');
    assert.equal(aliceOwnOv.stats.pendingHallCount, 0);
    assert.equal(aliceOwnOv.stats.pendingUsersCount, 0);

    // Member viewing shared Admin overview: pending counts, canceledPromptCases, and recentSyncRuns MUST be hidden!
    const aliceViewAdminOv = getOverview(alice.user.id, admin.user.id, 'member');
    assert.equal(aliceViewAdminOv.stats.pendingHallCount, 0);
    assert.equal(aliceViewAdminOv.stats.pendingUsersCount, 0);
    assert.equal(aliceViewAdminOv.stats.canceledPromptCases, 0);
    assert.equal(aliceViewAdminOv.recentSyncRuns.length, 0);

    // -----------------------------------------------------------------------
    // 5c. Efficiency math & determinism (QS-12)
    // -----------------------------------------------------------------------
    db.prepare(
      `INSERT INTO device_efficiency_snapshots(owner_user_id, device_id, section_key, payload_json, updated_at)
       VALUES (?, 'dev_a', 'codex_direct_vs_subagent', ?, '2026-12-15 10:00:00')`,
    ).run(
      alice.user.id,
      JSON.stringify({
        direct: { session_count: 1, user_turns: 2, total_tokens_m: 0.002, parent_tokens_m: 0.002, child_tokens_m: 0, cache_hit_pct: 90 },
        subagent: { session_count: 0, user_turns: 0, total_tokens_m: 0, parent_tokens_m: 0, child_tokens_m: 0, cache_hit_pct: 0 },
      }),
    );
    db.prepare(
      `INSERT INTO device_efficiency_snapshots(owner_user_id, device_id, section_key, payload_json, updated_at)
       VALUES (?, 'dev_b', 'codex_direct_vs_subagent', ?, '2026-12-15 11:00:00')`,
    ).run(
      alice.user.id,
      JSON.stringify({
        direct: { session_count: 0, user_turns: 0, total_tokens_m: 0, parent_tokens_m: 0, child_tokens_m: 0, cache_hit_pct: 0 },
        subagent: { session_count: 0, user_turns: 0, total_tokens_m: 0, parent_tokens_m: 0, child_tokens_m: 0, cache_hit_pct: 0 },
      }),
    );
    db.prepare(
      `INSERT INTO device_efficiency_snapshots(owner_user_id, device_id, section_key, payload_json, updated_at)
       VALUES (?, 'dev_a', 'orca_cross_harness', ?, '2026-12-15 10:00:00')`,
    ).run(
      alice.user.id,
      JSON.stringify({
        runs: [],
        dispatches: [{ id: 'd1', repo: '', time: '2026-12-15 10:00:00', duration_min: 12, verdict: 'agy_fit' }],
      }),
    );
    db.prepare(
      `INSERT INTO device_efficiency_snapshots(owner_user_id, device_id, section_key, payload_json, updated_at)
       VALUES (?, 'dev_b', 'orca_cross_harness', ?, '2026-12-15 12:00:00')`,
    ).run(
      alice.user.id,
      JSON.stringify({
        runs: [],
        dispatches: [{ id: 'd2', repo: 'repo-a', time: '2026-12-15 11:00:00', duration_min: 18, verdict: 'optimize' }],
      }),
    );
    mergeDeviceEfficiencySnapshots(alice.user.id);
    // Manually set distinct updated_at on efficiency_snapshots to test max updatedAt determinism
    db.prepare("UPDATE efficiency_snapshots SET updated_at = '2026-12-15 09:00:00' WHERE owner_user_id = ? AND section_key = 'codex_direct_vs_subagent'").run(alice.user.id);
    db.prepare("UPDATE efficiency_snapshots SET updated_at = '2026-12-15 18:30:00' WHERE owner_user_id = ? AND section_key = 'orca_cross_harness'").run(alice.user.id);

    const eff = getEfficiencyData(alice.user.id);
    assert.equal(eff.codex_direct_vs_subagent.direct.cache_hit_pct, 90, '0-token device must not skew cache_hit_pct');
    const orcaFallbackGroup = eff.orca_cross_harness.by_repo.find((x) => x.repo === 'orca');
    assert.equal(orcaFallbackGroup?.dispatches, 1, 'Empty repo in orca_cross_harness must map to orca group with count 1');
    assert.equal(eff.updatedAt, '2026-12-15 18:30:00', 'getEfficiencyData must return max updated_at deterministically');

    // total_hours raw-seconds rounding check (alice has turns: 216+216+60+60=552s codex + 216+60=276s antigravity = 828s = 0.23h -> 0.2h; vs r1(552/3600)=0.2 + r1(276/3600)=0.1 = 0.3!)
    assert.equal(
      eff.multi_harness_summary.total_hours,
      0.2,
      'total_hours must sum raw seconds before single r1 rounding (828s = 0.23h -> 0.2, not 0.2+0.1=0.3)',
    );

    // -----------------------------------------------------------------------
    // 5d. Arena, Insights, Prompts & Privacy (QS-13)
    // -----------------------------------------------------------------------
    assert.throws(() => resolvePeriodDateRange('week', '2025-W53'), /无效/);
    assert.throws(() => resolvePeriodDateRange('week', '2026-W00'), /无效/);
    assert.throws(() => resolvePeriodDateRange('week', '2026-W99'), /无效/);
    const [w53Start, w53End] = resolvePeriodDateRange('week', '2026-W53');
    assert.equal(w53Start, '2026-12-28');
    assert.equal(w53End, '2027-01-03');

    // Arena finite number validation
    assert.throws(
      () =>
        upsertArenaReports({
          reports: [
            {
              periodType: 'month',
              periodKey: '2026-12',
              userId: alice.user.id,
              sourceHash: 'hash1',
              bonusScore: Number.NaN,
              totalScore: 8,
            },
          ],
        }),
      /数字|有效/,
    );
    assert.throws(
      () =>
        upsertArenaReports({
          reports: [
            {
              periodType: 'month',
              periodKey: '2026-12',
              userId: alice.user.id,
              sourceHash: 'hash1',
              dimensions: [{ key: 'clarity', label: '清晰度', score: Number.POSITIVE_INFINITY, weight: 1 }],
              totalScore: 8,
            },
          ],
        }),
      /数字|有效/,
    );

    // Arena redaction + co-winners starsOfMonth preservation
    const synthKey = makeSyntheticOpenAiKey('ArenaSecretLeak123456789012345678');
    const synthAws = makeSyntheticAwsKey();
    upsertArenaReports({
      reports: [
        {
          periodType: 'month',
          periodKey: '2026-12',
          userId: alice.user.id,
          sourceHash: 'hash_alice',
          dimensions: [{ key: 'clarity', label: '清晰度', score: 9.2, weight: 1, note: `Note with ${synthAws}` }],
          bonusScore: 0.2,
          totalScore: 9.2,
          tier: 'S',
          isStarOfMonth: true,
          publicHighlight: `Public highlight with ${synthKey}`,
          privateCoaching: `Private coaching with ${synthAws}`,
        },
        {
          periodType: 'month',
          periodKey: '2026-12',
          userId: admin.user.id,
          sourceHash: 'hash_admin',
          dimensions: [{ key: 'clarity', label: '清晰度', score: 9.1, weight: 1 }],
          bonusScore: 0,
          totalScore: 9.1,
          tier: 'S',
          isStarOfMonth: true,
          publicHighlight: 'Co-winner highlight',
          privateCoaching: 'Co-winner coaching',
        },
      ],
      periodSummary: {
        periodType: 'month',
        periodKey: '2026-12',
        summaryMarkdown: `Summary leaked ${synthKey}`,
      },
    });
    const lb = getArenaLeaderboard({ periodType: 'month', periodKey: '2026-12' });
    assert.equal(lb.starsOfMonth.length, 2, 'Same-month co-winners starsOfMonth must BOTH be preserved');
    assert.ok(!JSON.stringify(lb).includes(synthKey), 'Arena publicHighlight & summaryMarkdown must be redacted');
    assert.ok(!JSON.stringify(lb).includes(synthAws), 'Arena dimensions[].note must be redacted');

    // Prompts: draft cannot apply to hall; review stars rejects NaN
    const draftCase = createOrUpdatePromptCase(alice.user.id, {
      title: 'Draft prompt',
      originalPrompt: 'Draft content',
      status: 'draft',
    });
    assert.throws(() => applyPromptCaseToHall(alice.user.id, draftCase.id), /草稿|正式|active/);
    assert.throws(
      () => reviewPromptCaseHall('Admin', adminCase.id, { action: 'approve', stars: Number.NaN }),
      /星级|有效数字/,
    );

    // Insights evidence pack redacts title & orca title
    // Inject raw secret directly into DB to verify evidence pack defense-in-depth redaction
    const rawKey2 = makeSyntheticOpenAiKey('EvidenceTitleSecret12345678901234');
    db.prepare('UPDATE timeline_turns SET title = ? WHERE owner_user_id = ? AND repo = ?').run(
      `Title with ${rawKey2}`,
      alice.user.id,
      'repo-a',
    );
    db.prepare('UPDATE orca_dispatches SET title = ? WHERE owner_user_id = ?').run(
      `Orca with ${rawKey2}`,
      alice.user.id,
    );
    const evPack = getInsightsEvidencePack({
      requesterId: alice.user.id,
      requesterRole: 'member',
      periodType: 'week',
      periodKey: '2026-W51',
    });
    assert.ok(!JSON.stringify(evPack).includes(rawKey2), 'Evidence pack must redact turn titles and orca titles');

    // Insights submit: preserve adopted/dismissed when blank-title cards sent; atomic rollback on arena failure
    submitInsightsReport({
      requesterId: alice.user.id,
      requesterRole: 'member',
      payload: {
        periodType: 'week',
        periodKey: '2026-W51',
        sourceHash: 'client_custom_hash_1',
        cards: [{ category: 'workflow', severity: 'medium', title: 'Keep Me Adopted', summary: 'good' }],
      },
    });
    const cardsBefore = listInsightCards({ requesterId: alice.user.id, requesterRole: 'member' }).items;
    assert.equal(cardsBefore.length, 1);
    assert.equal(cardsBefore[0].sourceHash, 'client_custom_hash_1', 'Client-submitted sourceHash must keep priority');
    updateInsightCardStatus(alice.user.id, cardsBefore[0].id, 'adopted');

    // Submitting blank-title cards must NOT wipe existing adopted card!
    const blankRes = submitInsightsReport({
      requesterId: alice.user.id,
      requesterRole: 'member',
      payload: {
        periodType: 'week',
        periodKey: '2026-W51',
        cards: [{ title: '   ', summary: 'blank' }],
      },
    });
    assert.equal(blankRes.upsertedCards, 0);
    const cardsAfterBlank = listInsightCards({ requesterId: alice.user.id, requesterRole: 'member' }).items;
    assert.equal(cardsAfterBlank.length, 1);
    assert.equal(cardsAfterBlank[0].status, 'adopted', 'Blank-title cards array must NOT delete existing adopted cards');

    // Atomic transaction rollback: if admin submitInsightsReport fails in arenaReport, cards & drafts must also roll back!
    const draftCountBefore = Number(
      db.prepare("SELECT COUNT(*) as c FROM prompt_cases WHERE owner_user_id = ? AND status = 'draft'").get(alice.user.id).c,
    );
    assert.throws(() =>
      submitInsightsReport({
        requesterId: admin.user.id,
        requesterRole: 'admin',
        payload: {
          userId: alice.user.id,
          periodType: 'week',
          periodKey: '2026-W51',
          cards: [{ title: 'Should Rollback Card', summary: 'rollback' }],
          draftPromptCases: [{ title: 'Should Rollback Draft', originalPrompt: 'rollback draft prompt' }],
          arenaReport: { bonusScore: Number.NaN, totalScore: 8 },
        },
      }),
    );
    const cardsAfterRollback = listInsightCards({ requesterId: alice.user.id, requesterRole: 'member' }).items;
    assert.equal(cardsAfterRollback[0].title, 'Keep Me Adopted', 'Failed arenaReport must roll back insight card changes');
    const draftCountAfter = Number(
      db.prepare("SELECT COUNT(*) as c FROM prompt_cases WHERE owner_user_id = ? AND status = 'draft'").get(alice.user.id).c,
    );
    assert.equal(draftCountAfter, draftCountBefore, 'Failed arenaReport must roll back draft prompt creation');

    // Privacy sanitizeDatabaseSecrets covers ai_insight_cards, ai_arena_reports, ai_arena_period_summaries & JSON columns safely!
    const rawKey3 = makeSyntheticOpenAiKey('DbBackfillSecret98765432109876543');
    db.prepare('UPDATE ai_insight_cards SET summary = ?, actions_json = ? WHERE owner_user_id = ?').run(
      `Leaked in card ${rawKey3}`,
      JSON.stringify([`Action with "${rawKey3}" inside quotes`]),
      alice.user.id,
    );
    db.prepare('UPDATE ai_arena_reports SET private_coaching = ?, dimensions_json = ? WHERE user_id = ?').run(
      `Leaked coaching ${rawKey3}`,
      JSON.stringify([{ key: 'k', label: 'L', score: 8, weight: 1, note: `Dim note ${rawKey3}` }]),
      alice.user.id,
    );
    db.prepare('UPDATE ai_arena_period_summaries SET summary_markdown = ? WHERE period_type = ? AND period_key = ?').run(
      `Summary backfill ${rawKey3}`,
      'month',
      '2026-12',
    );
    // Corrupted JSON in corrections_json must stay intact without crashing sanitizeDatabaseSecrets
    db.prepare('UPDATE prompt_cases SET corrections_json = ? WHERE id = ?').run('{broken-json-keep-me', adminCase.id);
    // P2-04: Cookie redaction must be strictly idempotent across repeated sanitizeDatabaseSecrets calls
    db.prepare('UPDATE timeline_turns SET prompt = ? WHERE owner_user_id = ? AND repo = ?').run(
      'Request headers:\nCookie: session_id=superSecretCookieVal999; theme=dark\nSet-Cookie: auth_tok=anotherSecret888',
      alice.user.id,
      'repo-b',
    );

    const sanReport = sanitizeDatabaseSecrets(db);
    assert.ok(sanReport.byTable.ai_insight_cards?.updatedRows >= 1, 'sanitizeDatabaseSecrets must scrub ai_insight_cards');
    assert.ok(sanReport.byTable.ai_arena_reports?.updatedRows >= 1, 'sanitizeDatabaseSecrets must scrub ai_arena_reports');
    assert.ok(
      sanReport.byTable.ai_arena_period_summaries?.updatedRows >= 1,
      'sanitizeDatabaseSecrets must scrub ai_arena_period_summaries (composite PK)',
    );
    const scrubbedCard = db.prepare('SELECT summary, actions_json FROM ai_insight_cards WHERE owner_user_id = ?').get(alice.user.id);
    assert.ok(!String(scrubbedCard.summary).includes(rawKey3));
    const parsedActions = JSON.parse(String(scrubbedCard.actions_json));
    assert.equal(Array.isArray(parsedActions), true, 'JSON column must remain valid JSON after leaf redaction');
    assert.ok(!parsedActions[0].includes(rawKey3));

    const scrubbedArena = db.prepare('SELECT private_coaching, dimensions_json FROM ai_arena_reports WHERE user_id = ?').get(alice.user.id);
    assert.ok(!String(scrubbedArena.private_coaching).includes(rawKey3));
    assert.ok(!JSON.parse(String(scrubbedArena.dimensions_json))[0].note.includes(rawKey3));

    const scrubbedSummary = db
      .prepare("SELECT summary_markdown FROM ai_arena_period_summaries WHERE period_type = 'month' AND period_key = '2026-12'")
      .get();
    assert.ok(!String(scrubbedSummary.summary_markdown).includes(rawKey3));

    const corruptedRow = db.prepare('SELECT corrections_json FROM prompt_cases WHERE id = ?').get(adminCase.id);
    assert.equal(corruptedRow.corrections_json, '{broken-json-keep-me', 'Corrupted JSON must be preserved as-is');

    const cookieTurn = db
      .prepare("SELECT prompt FROM timeline_turns WHERE owner_user_id = ? AND repo = 'repo-b'")
      .get(alice.user.id);
    assert.ok(!String(cookieTurn.prompt).includes('superSecretCookieVal999'));
    assert.ok(!String(cookieTurn.prompt).includes('anotherSecret888'));
    assert.ok(String(cookieTurn.prompt).includes('[REDACTED:COOKIE]'));

    // Second pass MUST be strictly idempotent (including Cookie: [REDACTED:COOKIE] rows!)
    const sanReport2 = sanitizeDatabaseSecrets(db);
    assert.equal(sanReport2.updatedRows, 0, 'Second sanitizeDatabaseSecrets pass must have updatedRows === 0');
    assert.equal(sanReport2.redactedHits, 0, 'Second sanitizeDatabaseSecrets pass must have redactedHits === 0');

    resetDbForTests();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
