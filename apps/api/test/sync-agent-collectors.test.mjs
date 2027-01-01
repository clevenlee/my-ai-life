import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
const SYNC_AGENT_PATH = path.join(REPO_ROOT, 'packages', 'sync-agent', 'sync-agent.mjs');

function cnDateOffset(daysAgo = 0) {
  return new Date(Date.now() + 8 * 3600_000 - daysAgo * 86400_000).toISOString().slice(0, 10);
}

function makeIsolatedEnv(tmpDir, overrides = {}) {
  const fakeHome = overrides.HOME || path.join(tmpDir, 'home');
  fs.mkdirSync(fakeHome, { recursive: true });
  return {
    ...process.env,
    HOME: fakeHome,
    CODEX_HOME: path.join(tmpDir, 'empty_codex'),
    ANTIGRAVITY_HOME: path.join(tmpDir, 'empty_agy'),
    CLAUDE_CONFIG_DIR: path.join(tmpDir, 'empty_claude'),
    WORKBUDDY_HOME: path.join(tmpDir, 'empty_wb'),
    DSH_HOME: path.join(tmpDir, 'empty_dsh'),
    DOUBAOWORK_DIR: path.join(tmpDir, 'empty_dbw'),
    CURSOR_USER_DIR: path.join(tmpDir, 'empty_cursor'),
    TRAE_USER_DIR: path.join(tmpDir, 'empty_trae'),
    ORCA_DB_PATH: path.join(tmpDir, 'empty_orca.db'),
    AGENTSVIEW_DB_PATH: path.join(tmpDir, 'empty_av.db'),
    MY_AI_LIFE_URL: '',
    MY_AI_LIFE_TOKEN: '',
    MY_AI_LIFE_CWD_PREFIX: '',
    ...overrides,
  };
}

test('1. QS-14 & P1-05: redactSensitiveText handles non-strings, truncated PEM, Chinese prose secrets & efficiency snapshot redaction', async () => {
  const { REDACTION_RULES_VERSION, redactSensitiveText } = await import(pathToFileURL(SYNC_AGENT_PATH).href);
  assert.equal(REDACTION_RULES_VERSION, 'v1.0.2', 'REDACTION_RULES_VERSION must be bumped to v1.0.2');

  // Non-string input must return empty string, never echo raw number/object
  assert.deepEqual(redactSensitiveText(123), { text: '', count: 0, categories: [] });
  assert.deepEqual(redactSensitiveText(null), { text: '', count: 0, categories: [] });
  assert.deepEqual(redactSensitiveText(undefined), { text: '', count: 0, categories: [] });

  // Chinese natural-language secrets without space before 是/为 + zero false positives on normal prose
  const cnSample = '测试账号密码是 Secret9，生产秘钥为 Secret9，口令是"Secret9"，以及规则说明：密码是必填项，密码为空，密钥为只读。';
  const cnRed = redactSensitiveText(cnSample);
  assert.ok(cnRed.count >= 3, `Expected >=3 Chinese prose redactions, got ${cnRed.count}: ${cnRed.text}`);
  assert.ok(!cnRed.text.includes('Secret9'), `Secret9 leaked in: ${cnRed.text}`);
  assert.ok(cnRed.text.includes('密码是必填项'), `Normal Chinese prose corrupted: ${cnRed.text}`);
  assert.ok(cnRed.text.includes('密码为空'), `Normal Chinese prose corrupted: ${cnRed.text}`);
  assert.ok(cnRed.text.includes('密钥为只读'), `Normal Chinese prose corrupted: ${cnRed.text}`);
  assert.equal(redactSensitiveText(cnRed.text).count, 0, 'Chinese prose redaction must be strictly idempotent');

  // Truncated PEM private key (missing END marker) constructed dynamically
  const pemBegin = `${'-----BEGIN RSA '}${'PRIVATE KEY-----'}`;
  const fakeBody = 'MIIEpAIBAAKCAQEA7V1234567890abcdefghijklmnopqrstuvwxyzABCDEF\n9876543210zyxwvutsrqponmlkjihgfedcba';
  const truncatedPem = `Here is my key:\n${pemBegin}\n${fakeBody}`;
  const r1 = redactSensitiveText(truncatedPem);
  assert.ok(r1.count >= 1, 'Truncated PEM key must be redacted');
  assert.ok(r1.categories.includes('PRIVATE_KEY'), 'Category must include PRIVATE_KEY');
  assert.ok(!r1.text.includes('MIIEpAIBAAKCAQEA'), 'Truncated PEM body must never leak');
  assert.ok(!r1.text.includes(pemBegin), 'Truncated PEM header must never leak');
  // Idempotent on second pass
  const r2 = redactSensitiveText(r1.text);
  assert.equal(r2.count, 0);
  assert.equal(r2.text, r1.text);

  // Long prompt (>6000 chars) & output (>14000 chars) + efficiency snapshots (Antigravity label & Orca objective)
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-trunc-pem-'));
  try {
    const claudeDir = path.join(tmpDir, 'claude_cfg', 'projects', 'sec-repo');
    fs.mkdirSync(claudeDir, { recursive: true });
    const today = cnDateOffset(0);
    const uuid = '11111111-aaaa-4bbb-8ccc-000000000001';
    const pemEnd = `${'-----END RSA '}${'PRIVATE KEY-----'}`;
    const longPrompt = `${'A'.repeat(5950)}\n${pemBegin}\n${fakeBody}\n${pemEnd}`;
    const longOutput = `${'B'.repeat(13950)}\n${pemBegin}\n${fakeBody}\n${pemEnd}`;
    fs.writeFileSync(
      path.join(claudeDir, `${uuid}.jsonl`),
      [
        JSON.stringify({ type: 'user', cwd: '/ws/sec-repo', timestamp: `${today}T01:00:00Z`, message: { content: longPrompt } }),
        JSON.stringify({ type: 'assistant', timestamp: `${today}T01:01:00Z`, message: { content: [{ type: 'text', text: longOutput }] } }),
      ].join('\n'),
    );

    // Antigravity session with secret in conversation_summaries.title (becomes sessions[].label)
    const agyHome = path.join(tmpDir, 'agy_home');
    const agyCid = '11111111-bbbb-4ccc-8ddd-000000000011';
    const agyTranscript = path.join(agyHome, 'brain', agyCid, '.system_generated', 'logs', 'transcript.jsonl');
    fs.mkdirSync(path.dirname(agyTranscript), { recursive: true });
    fs.writeFileSync(
      agyTranscript,
      [
        JSON.stringify({ type: 'USER_INPUT', created_at: `${today}T01:10:00Z`, content: 'Inspect Antigravity label redaction' }),
        JSON.stringify({
          type: 'PLANNER_RESPONSE',
          created_at: `${today}T01:11:00Z`,
          response: 'Done',
          input_tokens: 1000,
          output_tokens: 500,
          tool_calls: [{ name: 'swarm' }, { name: 'swarm' }, { name: 'swarm' }],
        }),
        JSON.stringify({
          type: 'PLANNER_RESPONSE',
          created_at: `${today}T01:12:00Z`,
          response: 'Done2',
          input_tokens: 1000,
          output_tokens: 500,
          tool_calls: [{ name: 'swarm' }],
        }),
        JSON.stringify({
          type: 'PLANNER_RESPONSE',
          created_at: `${today}T01:13:00Z`,
          response: 'Done3',
          input_tokens: 1000,
          output_tokens: 500,
          tool_calls: [{ name: 'swarm' }],
        }),
      ].join('\n'),
    );
    const agyDb = new DatabaseSync(path.join(agyHome, 'conversation_summaries.db'));
    agyDb.exec(`
      CREATE TABLE conversation_summaries (
        conversation_id TEXT PRIMARY KEY,
        title TEXT,
        step_count INTEGER,
        last_modified_time TEXT,
        workspace_uris TEXT,
        parent_conversation_id TEXT
      );
    `);
    const labelTok = `${'sk'}-${'proj'}-AgyLabelSecretLeak1234567890`;
    agyDb.prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?)').run(
      agyCid,
      `Debug key ${labelTok} for sec-repo`,
      4,
      `${today}T01:13:00Z`,
      JSON.stringify(['file:///ws/sec-repo']),
      null,
    );
    agyDb.close();

    // Antigravity session 2 WITHOUT conversation_summaries.db entry (fallback label from long firstPrompt with secret near char 52)
    const agyCid2 = '11111122-bbbb-4ccc-8ddd-000000000022';
    const agyTranscript2 = path.join(agyHome, 'brain', agyCid2, '.system_generated', 'logs', 'transcript.jsonl');
    fs.mkdirSync(path.dirname(agyTranscript2), { recursive: true });
    const fallbackSecret = 'SuperSecretPass998877';
    const fallbackPrompt = `排查数据库连接异常，请查看配置链接 postgres://admin:${fallbackSecret}@10.20.30.40:5432/prod 并修复超时`;
    fs.writeFileSync(
      agyTranscript2,
      [
        JSON.stringify({ type: 'USER_INPUT', created_at: `${today}T01:15:00Z`, content: fallbackPrompt }),
        JSON.stringify({
          type: 'PLANNER_RESPONSE',
          created_at: `${today}T01:16:00Z`,
          response: 'Fixed',
          input_tokens: 1000,
          output_tokens: 500,
          tool_calls: [{ name: 'swarm' }],
        }),
        JSON.stringify({
          type: 'PLANNER_RESPONSE',
          created_at: `${today}T01:17:00Z`,
          response: 'Fixed2',
          input_tokens: 1000,
          output_tokens: 500,
          tool_calls: [{ name: 'swarm' }],
        }),
        JSON.stringify({
          type: 'PLANNER_RESPONSE',
          created_at: `${today}T01:18:00Z`,
          response: 'Fixed3',
          input_tokens: 1000,
          output_tokens: 500,
          tool_calls: [{ name: 'swarm' }],
        }),
      ].join('\n'),
    );

    // Orca DB with secret in runs.objective + URL + Chinese punctuation around repo path (R3)
    const orcaDbPath = path.join(tmpDir, 'orca_sec.db');
    const odb = new DatabaseSync(orcaDbPath);
    odb.exec(`
      CREATE TABLE runs (id TEXT PRIMARY KEY, objective TEXT, created_at TEXT);
      CREATE TABLE tasks (id TEXT PRIMARY KEY, task_title TEXT, display_name TEXT, spec TEXT, status TEXT, result TEXT, created_at TEXT, completed_at TEXT, run_id TEXT);
      CREATE TABLE dispatch_contexts (id TEXT PRIMARY KEY, task_id TEXT, assignee_handle TEXT, status TEXT, dispatched_at TEXT, completed_at TEXT, progress_note TEXT);
    `);
    const objTok = `${'gh'}${'p'}_OrcaObjectiveSecretLeak1234567890`;
    odb.prepare('INSERT INTO runs VALUES (?, ?, ?)').run(
      'run_sec',
      `Deploy https://ops:UrlSecretPass88@prod.internal/hook?token=${objTok} for /ws/sec-repo，并核对日志`,
      `${today}T01:20:00Z`,
    );
    odb.prepare('INSERT INTO runs VALUES (?, ?, ?)').run(
      'run_priv_cn',
      `检查 https://ops:PrivUrlPass99@prod.internal/v1 并修复 /ws/orca-priv-cn，不要修改其他仓库`,
      `${today}T01:21:00Z`,
    );
    odb.prepare('INSERT INTO tasks VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      't_priv_cn', 'Priv CN Task', 'Priv CN', 'Fix issue', 'completed', 'Done', `${today}T01:22:00Z`, `${today}T01:40:00Z`, 'run_priv_cn',
    );
    odb.prepare('INSERT INTO dispatch_contexts VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      'dc_priv_cn', 't_priv_cn', 'antigravity', 'completed', `${today}T01:22:00Z`, `${today}T01:40:00Z`, 'ok',
    );
    odb.close();

    const dumpFile = path.join(tmpDir, 'dump.json');
    await execFileAsync(
      process.execPath,
      [
        SYNC_AGENT_PATH,
        '--dry-run',
        '--yes',
        '--agents',
        'claude,antigravity,orca',
        '--exclude-repos',
        'orca-priv-cn',
        '--since',
        today,
        '--until',
        today,
        '--dump-json',
        dumpFile,
      ],
      {
        env: makeIsolatedEnv(tmpDir, {
          CLAUDE_CONFIG_DIR: path.join(tmpDir, 'claude_cfg'),
          ANTIGRAVITY_HOME: agyHome,
          ORCA_DB_PATH: orcaDbPath,
        }),
      },
    );

    const payload = JSON.parse(fs.readFileSync(dumpFile, 'utf8'));
    const claudeTurn = payload.turns.find((t) => t.agent === 'claude');
    assert.ok(claudeTurn);
    assert.ok(!claudeTurn.prompt.includes('MIIEpAIBAAKCAQEA'), 'Prompt truncated PEM body must never leak');
    assert.ok(!claudeTurn.prompt.includes(pemBegin), 'Prompt truncated PEM header must never leak');
    assert.ok(!claudeTurn.output.includes('MIIEpAIBAAKCAQEA'), 'Output truncated PEM body must never leak');
    assert.ok(!claudeTurn.output.includes(pemBegin), 'Output truncated PEM header must never leak');
    assert.ok(claudeTurn.redacted_count >= 2, `Expected >=2 redactions, got ${claudeTurn.redacted_count}`);

    // Efficiency snapshot labels (both summary title & fallback firstPrompt R2) & objectives (R3) must be redacted
    const agySessions = payload.efficiency.antigravity_swarm.sessions;
    assert.equal(agySessions.length, 2);
    const agyWithMeta = agySessions.find((s) => s.id === agyCid.slice(0, 8));
    const agyFallback = agySessions.find((s) => s.id === agyCid2.slice(0, 8));
    assert.ok(agyWithMeta && !agyWithMeta.label.includes(labelTok), `Antigravity sessions[].label leaked secret: ${agyWithMeta?.label}`);
    assert.ok(agyFallback && !agyFallback.label.includes('SuperSecret'), `Antigravity fallback label leaked truncated secret before makeTitle: ${agyFallback?.label}`);

    // R3: Orca objective URL credentials never leak into runs or projects.local_path, and Chinese punctuation repo is excluded cleanly
    const orcaRuns = payload.efficiency.orca_cross_harness.runs;
    assert.equal(orcaRuns.length, 1, 'orca-priv-cn run with Chinese punctuation must be excluded by --exclude-repos');
    assert.equal(orcaRuns[0].repo, 'sec-repo', 'Orca run repo must normalize cleanly despite URL & Chinese punctuation');
    assert.ok(!orcaRuns[0].objective.includes(objTok), `Orca runs[].objective leaked secret: ${orcaRuns[0].objective}`);
    assert.ok(!orcaRuns[0].objective.includes('UrlSecretPass88'), `Orca runs[].objective leaked URL password: ${orcaRuns[0].objective}`);
    assert.equal(payload.orca_dispatches.length, 0, 'orca-priv-cn dispatch must be excluded by --exclude-repos');
    for (const p of payload.projects) {
      assert.ok(!String(p.local_path || '').includes('UrlSecretPass88'), `projects.local_path leaked secret: ${p.local_path}`);
      assert.ok(!String(p.local_path || '').includes(objTok), `projects.local_path leaked token: ${p.local_path}`);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('2. QS-14: --help/-h exits 0 with zero side effects, --key=value parsing, and non-TTY fails fast without hanging', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-cli-help-'));
  try {
    const fakeHome = path.join(tmpDir, 'home');
    const env = makeIsolatedEnv(tmpDir, { HOME: fakeHome });

    for (const flag of ['--help', '-h']) {
      const { stdout } = await execFileAsync(process.execPath, [SYNC_AGENT_PATH, flag], { env, timeout: 5000 });
      assert.ok(stdout.includes('--url') && stdout.includes('--since') && stdout.includes('--dry-run'), `Help output for ${flag} should list CLI flags`);
      assert.ok(!fs.existsSync(path.join(fakeHome, '.my-ai-life-agent.json')), `${flag} must not create config file`);
    }

    // Non-TTY without --url / MY_AI_LIFE_URL / saved config must fail fast instead of hanging on stdin
    let errCaught = null;
    try {
      await execFileAsync(process.execPath, [SYNC_AGENT_PATH, '--yes'], { env, timeout: 5000 });
    } catch (err) {
      errCaught = err;
    }
    assert.ok(errCaught, 'Non-TTY run without URL must exit with error');
    assert.ok(!errCaught.killed, 'Non-TTY run must exit immediately, not time out / hang');
    assert.notEqual(errCaught.code, 0);
    const combinedErr = `${errCaught.stderr || ''}\n${errCaught.stdout || ''}`;
    assert.ok(combinedErr.includes('--url') || combinedErr.includes('MY_AI_LIFE_URL'), `Error should guide user to --url / MY_AI_LIFE_URL, got: ${combinedErr}`);

    // Verify --key=value flags work
    const claudeDir = path.join(tmpDir, 'claude_cfg', 'projects', 'kv-repo');
    fs.mkdirSync(claudeDir, { recursive: true });
    const today = cnDateOffset(0);
    fs.writeFileSync(
      path.join(claudeDir, '22222222-aaaa-4bbb-8ccc-000000000002.jsonl'),
      [
        JSON.stringify({ type: 'user', cwd: '/ws/kv-repo', timestamp: `${today}T02:00:00Z`, message: { content: 'Testing equals syntax CLI args' } }),
        JSON.stringify({ type: 'assistant', timestamp: `${today}T02:01:00Z`, message: { content: [{ type: 'text', text: 'Done.' }] } }),
      ].join('\n'),
    );
    const dumpFile = path.join(tmpDir, 'kv-dump.json');
    await execFileAsync(
      process.execPath,
      [
        SYNC_AGENT_PATH,
        '--dry-run',
        '--yes',
        `--agents=claude`,
        `--since=${today}`,
        `--until=${today}`,
        `--dump-json=${dumpFile}`,
      ],
      { env: makeIsolatedEnv(tmpDir, { HOME: fakeHome, CLAUDE_CONFIG_DIR: path.join(tmpDir, 'claude_cfg') }) },
    );
    const dumped = JSON.parse(fs.readFileSync(dumpFile, 'utf8'));
    assert.equal(dumped.turns.length, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('3. QS-14: bare/subpath URL derivation, X-Ingest-Token header, POSIX 0o600 tightening, insights pending --out mkdir & 64MB guard', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-url-perm-'));
  const requests = [];
  const server = http.createServer((req, res) => {
    const u = new URL(req.url || '/', 'http://127.0.0.1');
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      requests.push({
        method: req.method,
        pathname: u.pathname,
        search: u.search,
        ingestHeader: req.headers['x-ingest-token'] || '',
        bodyLen: Buffer.concat(chunks).byteLength,
      });
      if (u.pathname.endsWith('/api/ingest/watermark')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          user: { displayName: 'Tester', username: 'tester' },
          device: { machineCode: 'm1' },
          sealedWeeks: [],
          sessionWatermarks: {},
        }));
        return;
      }
      if (u.pathname.endsWith('/api/ingest/push')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, message: 'Uploaded ok' }));
        return;
      }
      if (u.pathname.endsWith('/api/insights/pending')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, items: [{ periodKey: '2026-W52' }] }));
        return;
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: `Unexpected path ${u.pathname}` }));
    });
  });

  try {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const fakeHome = path.join(tmpDir, 'home');
    const claudeDir = path.join(tmpDir, 'claude_cfg', 'projects', 'url-repo');
    fs.mkdirSync(fakeHome, { recursive: true });
    fs.mkdirSync(claudeDir, { recursive: true });

    // Pre-create loose 0o644 config and ledger files to test POSIX 0o600 tightening on overwrite
    const cfgPath = path.join(fakeHome, '.my-ai-life-agent.json');
    const ledgerPath = path.join(fakeHome, '.my-ai-life-pushed-ledger.json');
    fs.writeFileSync(cfgPath, '{}', { mode: 0o644 });
    fs.writeFileSync(ledgerPath, '{}', { mode: 0o644 });
    if (process.platform !== 'win32') {
      fs.chmodSync(cfgPath, 0o644);
      fs.chmodSync(ledgerPath, 0o644);
    }

    const today = cnDateOffset(0);
    fs.writeFileSync(
      path.join(claudeDir, '33333333-aaaa-4bbb-8ccc-000000000003.jsonl'),
      [
        JSON.stringify({ type: 'user', cwd: '/ws/url-repo', timestamp: `${today}T03:00:00Z`, message: { content: 'Verify bare URL and token header' } }),
        JSON.stringify({ type: 'assistant', timestamp: `${today}T03:01:00Z`, message: { content: [{ type: 'text', text: 'Verified.' }] } }),
      ].join('\n'),
    );

    const env = makeIsolatedEnv(tmpDir, { HOME: fakeHome, CLAUDE_CONFIG_DIR: path.join(tmpDir, 'claude_cfg') });
    const bareTok = `${'mal'}_bare_test_token_123456`;

    // 3a. Bare base URL without /api/ingest/push
    await execFileAsync(
      process.execPath,
      [SYNC_AGENT_PATH, `--url=http://127.0.0.1:${port}?token=${bareTok}`, '--agents', 'claude', '--since', today, '--until', today, '--yes'],
      { env, timeout: 5000 },
    );

    assert.equal(requests.length, 2, 'Expected watermark + push requests');
    assert.equal(requests[0].pathname, '/api/ingest/watermark');
    assert.equal(requests[0].ingestHeader, bareTok, 'Watermark must send X-Ingest-Token header');
    assert.equal(requests[1].pathname, '/api/ingest/push');
    assert.equal(requests[1].ingestHeader, bareTok, 'Push must send X-Ingest-Token header');

    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(cfgPath).mode & 0o777, 0o600, 'Config file must be tightened to 0o600');
      assert.equal(fs.statSync(ledgerPath).mode & 0o777, 0o600, 'Pushed ledger must be tightened to 0o600');
    }

    // 3b. Subpath bare URL + insights pending --out creating nested directory
    requests.length = 0;
    const subTok = `${'mal'}_subpath_token_654321`;
    const nestedOut = path.join(tmpDir, 'nested', 'deep', 'pending.json');
    await execFileAsync(
      process.execPath,
      [SYNC_AGENT_PATH, 'insights', 'pending', '--scope=self', `--url=http://127.0.0.1:${port}/subpath/?token=${subTok}`, `--out=${nestedOut}`],
      { env, timeout: 5000 },
    );
    assert.equal(requests.length, 1);
    assert.equal(requests[0].pathname, '/subpath/api/insights/pending');
    assert.equal(requests[0].ingestHeader, subTok);
    assert.ok(fs.existsSync(nestedOut), 'insights pending --out must create missing parent directories');
    assert.equal(JSON.parse(fs.readFileSync(nestedOut, 'utf8')).items.length, 1);

    // 3c. Subpath bare URL for push + pre-upload byte limit guard
    requests.length = 0;
    let sizeErr = null;
    try {
      await execFileAsync(
        process.execPath,
        [SYNC_AGENT_PATH, `--url=http://127.0.0.1:${port}/subpath/?token=${subTok}`, '--agents', 'claude', '--since', today, '--until', today, '--force', '--yes'],
        { env: { ...env, MY_AI_LIFE_MAX_UPLOAD_BYTES: '1024' }, timeout: 5000 },
      );
    } catch (err) {
      sizeErr = err;
    }
    assert.ok(sizeErr, 'Oversized payload must fail before POST');
    assert.equal(requests.length, 1, 'Only watermark GET should run; oversized POST must be aborted locally');
    assert.equal(requests[0].pathname, '/subpath/api/ingest/watermark');
    const msg = `${sizeErr.stderr || ''}\n${sizeErr.stdout || ''}`;
    assert.ok(msg.includes('--since') && msg.includes('--until'), `Oversized error should advise narrowing --since/--until, got: ${msg}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('4. GC-17 & QS-14: DoubaoWork tolerates corrupt JSONL lines; Cursor empty shell does not swallow real session; short IDs do not collide across tools', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-collectors-dedup-'));
  try {
    const today = cnDateOffset(0);
    const tsIso = `${today}T04:00:00Z`;
    const tsMs = Date.parse(tsIso);

    // 4a. DoubaoWork JSONL with 1 corrupted line in the middle
    const dbwDir = path.join(tmpDir, 'doubaowork', 'chats');
    fs.mkdirSync(dbwDir, { recursive: true });
    fs.writeFileSync(
      path.join(dbwDir, 'chat_session_1.jsonl'),
      [
        JSON.stringify({ role: 'user', cwd: '/ws/dbw-proj', timestamp: tsIso, content: '请帮我分析豆包工作会话容错问题' }),
        '{"role":"assistant","content":"half-written-corrupt-line',
        JSON.stringify({ role: 'assistant', timestamp: `${today}T04:02:00Z`, content: '已修复逐行 JSONL 容错解析。' }),
      ].join('\n'),
    );

    // 4b. Cursor globalStorage (0-turn empty shell for realUuid + short ID "default" with 1 turn)
    //     and workspaceStorage (real 1-turn session for realUuid with %20 workspace path)
    const realUuid = '44444444-aaaa-4bbb-8ccc-000000000004';
    const cursorUser = path.join(tmpDir, 'cursor_user');
    const cursorGlobalDir = path.join(cursorUser, 'globalStorage');
    const cursorWsDir = path.join(cursorUser, 'workspaceStorage', 'ws_hash_1');
    fs.mkdirSync(cursorGlobalDir, { recursive: true });
    fs.mkdirSync(cursorWsDir, { recursive: true });
    fs.writeFileSync(path.join(cursorWsDir, 'workspace.json'), JSON.stringify({ folder: 'file:///tmp/my%20cursor%20app' }));

    const gDb = new DatabaseSync(path.join(cursorGlobalDir, 'state.vscdb'));
    gDb.exec('CREATE TABLE cursorDiskKV (key TEXT PRIMARY KEY, value TEXT)');
    // Empty 0-turn shell for realUuid
    gDb.prepare('INSERT INTO cursorDiskKV(key, value) VALUES (?, ?)').run(
      `composerData:${realUuid}`,
      JSON.stringify({ composerId: realUuid, conversation: [], createdAt: tsMs }),
    );
    // Short non-UUID ID "default" using fullConversationHeadersOnly + bubbleId rows
    gDb.prepare('INSERT INTO cursorDiskKV(key, value) VALUES (?, ?)').run(
      'composerData:default',
      JSON.stringify({
        composerId: 'default',
        fullConversationHeadersOnly: [{ bubbleId: 'b1' }, { bubbleId: 'b2' }],
        createdAt: tsMs,
      }),
    );
    gDb.prepare('INSERT INTO cursorDiskKV(key, value) VALUES (?, ?)').run(
      'bubbleId:default:b1',
      JSON.stringify({ type: 1, text: 'Cursor default short-id prompt', createdAt: tsMs }),
    );
    gDb.prepare('INSERT INTO cursorDiskKV(key, value) VALUES (?, ?)').run(
      'bubbleId:default:b2',
      JSON.stringify({ type: 2, text: 'Cursor default short-id reply', createdAt: tsMs + 60_000 }),
    );
    gDb.close();

    const wDb = new DatabaseSync(path.join(cursorWsDir, 'state.vscdb'));
    wDb.exec('CREATE TABLE cursorDiskKV (key TEXT PRIMARY KEY, value TEXT)');
    wDb.prepare('INSERT INTO cursorDiskKV(key, value) VALUES (?, ?)').run(
      `composerData:${realUuid}`,
      JSON.stringify({
        composerId: realUuid,
        fullConversationHeadersOnly: [{ bubbleId: 'u1' }, { bubbleId: 'a1' }],
        createdAt: tsMs,
      }),
    );
    wDb.prepare('INSERT INTO cursorDiskKV(key, value) VALUES (?, ?)').run(
      `bubbleId:${realUuid}:u1`,
      JSON.stringify({ type: 1, text: 'Real workspaceStorage Cursor prompt that must not be swallowed', createdAt: tsMs }),
    );
    wDb.prepare('INSERT INTO cursorDiskKV(key, value) VALUES (?, ?)').run(
      `bubbleId:${realUuid}:a1`,
      JSON.stringify({ type: 2, text: 'Real workspaceStorage Cursor answer', createdAt: tsMs + 30_000 }),
    );
    wDb.close();

    // 4c. Trae ItemTable with SAME short non-UUID ID "default"
    const traeGlobalDir = path.join(tmpDir, 'trae_user', 'globalStorage');
    fs.mkdirSync(traeGlobalDir, { recursive: true });
    const tDb = new DatabaseSync(path.join(traeGlobalDir, 'state.vscdb'));
    tDb.exec('CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value TEXT)');
    tDb.prepare('INSERT INTO ItemTable(key, value) VALUES (?, ?)').run(
      'composer.composerData',
      JSON.stringify({
        allComposers: [
          {
            composerId: 'default',
            createdAt: tsMs,
            conversation: [
              { role: 'user', text: 'Trae default short-id prompt must not collide with Cursor', timestamp: tsMs },
              { role: 'assistant', text: 'Trae default reply', timestamp: tsMs + 30_000 },
            ],
          },
        ],
      }),
    );
    tDb.close();

    const dumpFile = path.join(tmpDir, 'dedup-dump.json');
    await execFileAsync(
      process.execPath,
      [
        SYNC_AGENT_PATH,
        '--dry-run',
        '--yes',
        '--agents',
        'doubaowork,cursor,trae',
        '--since',
        today,
        '--until',
        today,
        '--dump-json',
        dumpFile,
      ],
      {
        env: makeIsolatedEnv(tmpDir, {
          DOUBAOWORK_DIR: dbwDir,
          CURSOR_USER_DIR: cursorUser,
          TRAE_USER_DIR: path.join(tmpDir, 'trae_user'),
        }),
      },
    );

    const payload = JSON.parse(fs.readFileSync(dumpFile, 'utf8'));
    const dbwTurns = payload.turns.filter((t) => t.agent === 'doubaowork');
    const curTurns = payload.turns.filter((t) => t.agent === 'cursor');
    const traTurns = payload.turns.filter((t) => t.agent === 'trae');

    assert.equal(dbwTurns.length, 1, 'DoubaoWork must survive a single bad JSONL line');
    assert.ok(dbwTurns[0].output.includes('逐行 JSONL 容错'));

    assert.equal(curTurns.length, 2, 'Cursor must extract BOTH workspaceStorage real session and globalStorage default session');
    const wsTurn = curTurns.find((t) => t.session_id === `cursor:${realUuid}`);
    assert.ok(wsTurn, 'workspaceStorage session must NOT be swallowed by globalStorage 0-turn shell');
    assert.equal(wsTurn.repo, 'my cursor app', 'file:// %20 workspace URI should decode cleanly');

    assert.equal(traTurns.length, 1, 'Trae short ID "default" must NOT be swallowed by Cursor short ID "default"');
    assert.equal(traTurns[0].session_id, 'trae:default');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('5. GC-23, QS-14 & P1-04: --until preserves lastUploadedDate & avoids premature week sealing; Orca parent window respects 4h cap', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-watermark-orca-'));
  const savedWatermarks = {};
  const sealedWeeksSet = new Set();
  const pushedTurnBatches = [];

  const server = http.createServer((req, res) => {
    const u = new URL(req.url || '/', 'http://127.0.0.1');
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      if (u.pathname === '/api/ingest/watermark') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          user: { displayName: 'WmTest', username: 'wmtest' },
          device: { machineCode: 'wm-m1' },
          sealedWeeks: [...sealedWeeksSet],
          sessionWatermarks: savedWatermarks,
        }));
        return;
      }
      if (u.pathname === '/api/ingest/push') {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        pushedTurnBatches.push(body);
        for (const w of body.weeks || []) {
          if (w?.sealed && w?.iso_week) sealedWeeksSet.add(w.iso_week);
        }
        for (const [sid, wm] of Object.entries(body.session_watermarks || {})) {
          savedWatermarks[sid] = {
            nativeMtime: Number(wm.native_mtime || 0),
            messageCount: Number(wm.message_count || 0),
          };
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, message: 'ok' }));
        return;
      }
      res.writeHead(404);
      res.end('{}');
    });
  });

  try {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const day1 = cnDateOffset(2);
    const yesterday = cnDateOffset(1);
    const today = cnDateOffset(0);
    const claudeDir = path.join(tmpDir, 'claude_cfg', 'projects', 'wm-repo');
    fs.mkdirSync(claudeDir, { recursive: true });
    const uuid = '55555555-aaaa-4bbb-8ccc-000000000005';
    fs.writeFileSync(
      path.join(claudeDir, `${uuid}.jsonl`),
      [
        JSON.stringify({ type: 'user', cwd: '/ws/wm-repo', timestamp: `${day1}T02:00:00Z`, message: { content: 'Day 1 prompt before until cutoff' } }),
        JSON.stringify({ type: 'assistant', timestamp: `${day1}T02:01:00Z`, message: { content: [{ type: 'text', text: 'Day 1 reply' }] } }),
        JSON.stringify({ type: 'user', cwd: '/ws/wm-repo', timestamp: `${yesterday}T02:00:00Z`, message: { content: 'Yesterday prompt between day1 and today' } }),
        JSON.stringify({ type: 'assistant', timestamp: `${yesterday}T02:01:00Z`, message: { content: [{ type: 'text', text: 'Yesterday reply' }] } }),
      ].join('\n'),
    );

    const fakeHome = path.join(tmpDir, 'home');
    const env = makeIsolatedEnv(tmpDir, { HOME: fakeHome, CLAUDE_CONFIG_DIR: path.join(tmpDir, 'claude_cfg') });
    const pushUrl = `http://127.0.0.1:${port}/api/ingest/push?token=${'mal'}_wm_tok_123456`;

    // Run 1: --until day1 drops yesterday's turn -> must NOT advance watermark AND must save lastUploadedDate = day1 (NOT today!)
    await execFileAsync(
      process.execPath,
      [SYNC_AGENT_PATH, '--url', pushUrl, '--agents', 'claude', '--since', day1, '--until', day1, '--yes'],
      { env },
    );
    assert.equal(pushedTurnBatches.length, 1);
    assert.equal(pushedTurnBatches[0].turns.length, 1);
    assert.ok(pushedTurnBatches[0].turns[0].prompt.includes('Day 1'));
    assert.equal(
      pushedTurnBatches[0].session_watermarks[`claude:${uuid}`],
      undefined,
      'Truncated session under --until must NOT advance session_watermarks to full native_mtime',
    );
    const savedAfterRun1 = JSON.parse(fs.readFileSync(path.join(fakeHome, '.my-ai-life-agent.json'), 'utf8'));
    assert.equal(savedAfterRun1.lastUploadedDate, day1, 'Historical --until run must save lastUploadedDate=untilDate, not today');

    // Run 2: Genuine consecutive CLI call with NO manual config edits and NO --since/--until -> must capture yesterday's turn!
    await execFileAsync(
      process.execPath,
      [SYNC_AGENT_PATH, '--agents', 'claude', '--yes'],
      { env },
    );
    assert.equal(pushedTurnBatches.length, 2, 'Second run without --until must automatically capture yesterday turn');
    assert.equal(pushedTurnBatches[1].turns.length, 1);
    assert.ok(pushedTurnBatches[1].turns[0].prompt.includes('Yesterday'), 'Yesterday turn must NOT be permanently skipped');
    assert.ok(pushedTurnBatches[1].session_watermarks[`claude:${uuid}`], 'Complete session run SHOULD now record watermark');

    // 5a-2. Historical week segmented backfill (prev Monday -> prev Tuesday) with stateful server sealedWeeks
    const todayUtc = new Date(`${today}T00:00:00Z`);
    const wd = (todayUtc.getUTCDay() + 6) % 7; // 0=Mon..6=Sun
    const prevMonDate = new Date(todayUtc.getTime() - (wd + 7) * 86400_000).toISOString().slice(0, 10);
    const prevTueDate = new Date(todayUtc.getTime() - (wd + 6) * 86400_000).toISOString().slice(0, 10);
    const histUuid = '55555556-aaaa-4bbb-8ccc-000000000099';
    fs.writeFileSync(
      path.join(claudeDir, `${histUuid}.jsonl`),
      [
        JSON.stringify({ type: 'user', cwd: '/ws/wm-repo', timestamp: `${prevMonDate}T02:00:00Z`, message: { content: 'Historical week Monday prompt' } }),
        JSON.stringify({ type: 'assistant', timestamp: `${prevMonDate}T02:01:00Z`, message: { content: [{ type: 'text', text: 'Monday reply' }] } }),
        JSON.stringify({ type: 'user', cwd: '/ws/wm-repo', timestamp: `${prevTueDate}T02:00:00Z`, message: { content: 'Historical week Tuesday prompt' } }),
        JSON.stringify({ type: 'assistant', timestamp: `${prevTueDate}T02:01:00Z`, message: { content: [{ type: 'text', text: 'Tuesday reply' }] } }),
      ].join('\n'),
    );

    // Push Monday only with --until prevMonDate -> week must NOT be marked sealed!
    await execFileAsync(
      process.execPath,
      [SYNC_AGENT_PATH, '--url', pushUrl, '--agents', 'claude', '--since', prevMonDate, '--until', prevMonDate, '--yes'],
      { env },
    );
    assert.equal(pushedTurnBatches.length, 3);
    assert.equal(pushedTurnBatches[2].turns.length, 1);
    assert.ok(pushedTurnBatches[2].turns[0].prompt.includes('Monday'));
    assert.equal(
      pushedTurnBatches[2].weeks.every((w) => w.sealed === false),
      true,
      'Partial historical week run (--until Monday) must NOT seal the entire week',
    );
    assert.equal(sealedWeeksSet.size, 0, 'Server must NOT seal historical week after partial Monday-only push');

    // Push Tuesday in the same historical week -> must succeed (not blocked by sealedWeeks)!
    await execFileAsync(
      process.execPath,
      [SYNC_AGENT_PATH, '--url', pushUrl, '--agents', 'claude', '--since', prevMonDate, '--until', prevTueDate, '--yes'],
      { env },
    );
    assert.equal(pushedTurnBatches.length, 4);
    assert.equal(pushedTurnBatches[3].turns.length, 1);
    assert.ok(pushedTurnBatches[3].turns[0].prompt.includes('Tuesday'), 'Tuesday turn in same historical week must not be blocked by premature sealing');

    // R1: Even with a full date range covering the whole historical week (prevMon ~ today) and NO CLI --exclude-repos flag,
    // if saved ~/.my-ai-life-agent.json has excludedRepos, the historical week MUST STILL have sealed === false!
    const savedCfgPath = path.join(fakeHome, '.my-ai-life-agent.json');
    const savedCfgObj = JSON.parse(fs.readFileSync(savedCfgPath, 'utf8'));
    savedCfgObj.excludedRepos = ['some-private-repo'];
    fs.writeFileSync(savedCfgPath, JSON.stringify(savedCfgObj, null, 2));
    const histDump = path.join(tmpDir, 'r1-saved-filter-dump.json');
    await execFileAsync(
      process.execPath,
      [SYNC_AGENT_PATH, '--dry-run', '--yes', '--force', '--since', prevMonDate, '--until', today, '--dump-json', histDump],
      { env },
    );
    const histPayload = JSON.parse(fs.readFileSync(histDump, 'utf8'));
    assert.ok(histPayload.weeks.length > 0, 'Expected at least 1 week in historical dump');
    const prevWeekEntry = histPayload.weeks.find((w) => w.monday === prevMonDate);
    assert.ok(prevWeekEntry, 'Expected historical previous week entry in payload.weeks');
    assert.equal(prevWeekEntry.sealed, false, 'R1: saved excludedRepos must prevent historical week from being marked sealed=true');

    // Conversely, clearing saved filters and covering the full historical week SHOULD mark sealed === true
    savedCfgObj.excludedRepos = [];
    savedCfgObj.excludedAgents = [];
    savedCfgObj.filterMode = 'exclude';
    fs.writeFileSync(savedCfgPath, JSON.stringify(savedCfgObj, null, 2));
    const fullHistDump = path.join(tmpDir, 'r1-unfiltered-full-dump.json');
    await execFileAsync(
      process.execPath,
      [SYNC_AGENT_PATH, '--dry-run', '--yes', '--force', '--since', prevMonDate, '--until', today, '--dump-json', fullHistDump],
      { env },
    );
    const fullHistPayload = JSON.parse(fs.readFileSync(fullHistDump, 'utf8'));
    const fullPrevWeekEntry = fullHistPayload.weeks.find((w) => w.monday === prevMonDate);
    assert.ok(fullPrevWeekEntry, 'Expected historical previous week entry in unfiltered dump');
    assert.equal(fullPrevWeekEntry.sealed, true, 'Full unfiltered run covering complete historical week should mark sealed=true');

    // 5b. Orca parent turn matching 4-hour window
    const codexDir = path.join(tmpDir, 'codex_home', 'sessions', '2026');
    fs.mkdirSync(codexDir, { recursive: true });
    const codexUuid = '66666666-aaaa-4bbb-8ccc-000000000006';
    fs.writeFileSync(
      path.join(codexDir, `rollout-${codexUuid}.jsonl`),
      [
        JSON.stringify({ type: 'session_meta', timestamp: `${today}T00:00:00Z`, payload: { id: codexUuid, cwd: '/ws/orca-demo' } }),
        JSON.stringify({ type: 'event_msg', timestamp: `${today}T00:00:00Z`, payload: { type: 'user_message', message: 'Coordinate Orca workers for orca-demo' } }),
        JSON.stringify({ type: 'event_msg', timestamp: `${today}T00:05:00Z`, payload: { type: 'agent_message', message: 'Dispatching task.' } }),
      ].join('\n'),
    );

    const orcaDbPath = path.join(tmpDir, 'orchestration.db');
    const odb = new DatabaseSync(orcaDbPath);
    odb.exec(`
      CREATE TABLE runs (id TEXT PRIMARY KEY, objective TEXT, created_at TEXT);
      CREATE TABLE tasks (id TEXT PRIMARY KEY, task_title TEXT, display_name TEXT, spec TEXT, status TEXT, result TEXT, created_at TEXT, completed_at TEXT, run_id TEXT);
      CREATE TABLE dispatch_contexts (id TEXT PRIMARY KEY, task_id TEXT, assignee_handle TEXT, status TEXT, dispatched_at TEXT, completed_at TEXT, progress_note TEXT);
    `);
    odb.prepare('INSERT INTO runs VALUES (?, ?, ?)').run('run1', 'Work on /ws/orca-demo', `${today}T00:00:00Z`);
    // Near dispatch: +1.5h after Codex turn (01:30Z vs 00:00Z) -> SHOULD link
    odb.prepare('INSERT INTO tasks VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      't_near', 'Near task', 'Near', 'Do work', 'completed', 'Done', `${today}T01:30:00Z`, `${today}T02:00:00Z`, 'run1',
    );
    odb.prepare('INSERT INTO dispatch_contexts VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      'dc_near', 't_near', 'antigravity', 'completed', `${today}T01:30:00Z`, `${today}T02:00:00Z`, 'ok',
    );
    // Far dispatch: +7h after Codex turn (07:00Z vs 00:00Z) -> MUST NOT link
    odb.prepare('INSERT INTO tasks VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      't_far', 'Far task', 'Far', 'Later unrelated work', 'completed', 'Done', `${today}T07:00:00Z`, `${today}T07:30:00Z`, 'run1',
    );
    odb.prepare('INSERT INTO dispatch_contexts VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      'dc_far', 't_far', 'antigravity', 'completed', `${today}T07:00:00Z`, `${today}T07:30:00Z`, 'ok',
    );
    odb.close();

    const orcaDump = path.join(tmpDir, 'orca-dump.json');
    await execFileAsync(
      process.execPath,
      [SYNC_AGENT_PATH, '--dry-run', '--yes', '--agents', 'codex,orca', '--since', today, '--until', today, '--dump-json', orcaDump],
      {
        env: makeIsolatedEnv(tmpDir, {
          CODEX_HOME: path.join(tmpDir, 'codex_home'),
          ORCA_DB_PATH: orcaDbPath,
        }),
      },
    );
    const orcaPayload = JSON.parse(fs.readFileSync(orcaDump, 'utf8'));
    const nearD = orcaPayload.orca_dispatches.find((d) => d.id === 'orca:dc_near');
    const farD = orcaPayload.orca_dispatches.find((d) => d.id === 'orca:dc_far');
    assert.ok(nearD?.parent_turn_id, 'Orca dispatch within 4h window must link to preceding Codex turn');
    assert.equal(farD?.parent_turn_id, null, 'Orca dispatch >4h after Codex turn must NOT be falsely linked');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('6. PF-07 & P1-01/02/03: mtime short-circuit + AgentsView dedup + newer same-UUID wins over old empty shell + --exclude-repos strictly enforced', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-pf07-mtime-'));
  let remoteWatermarks = {};
  const server = http.createServer((req, res) => {
    const u = new URL(req.url || '/', 'http://127.0.0.1');
    if (u.pathname === '/api/ingest/watermark') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        user: { displayName: 'Perf', username: 'perf' },
        device: { machineCode: 'perf-m1' },
        sealedWeeks: [],
        sessionWatermarks: remoteWatermarks,
      }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, message: 'ok' }));
  });

  try {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const today = cnDateOffset(0);

    // Put intentionally unparseable content in the 4 pure-file collectors:
    // ONLY a true pre-read stat.mtime short-circuit increments skippedUnchanged for all 4!
    const claudeUuid = '77777777-aaaa-4bbb-8ccc-000000000001';
    const claudeFp = path.join(tmpDir, 'claude_cfg', 'projects', 'p1', `${claudeUuid}.jsonl`);
    fs.mkdirSync(path.dirname(claudeFp), { recursive: true });
    fs.writeFileSync(claudeFp, 'UNREADABLE_IF_PARSED_CLAUDE');

    const wbUuid = '77777777-aaaa-4bbb-8ccc-000000000002';
    const wbFp = path.join(tmpDir, 'wb_home', 'projects', 'p1', `${wbUuid}.jsonl`);
    fs.mkdirSync(path.dirname(wbFp), { recursive: true });
    fs.writeFileSync(wbFp, 'UNREADABLE_IF_PARSED_WORKBUDDY');

    // Non-UUID DeepSeek session ID to test AgentsView `dsh:ses_...` double-prefix dedup (P1-03)
    const dshDirId = 'ses_01prefixed_short';
    const dshFp = path.join(tmpDir, 'dsh_home', 'sessions', 'p1', dshDirId, 'session.jsonl');
    fs.mkdirSync(path.dirname(dshFp), { recursive: true });
    fs.writeFileSync(dshFp, 'UNREADABLE_IF_PARSED_DSH');

    const dbwFp = path.join(tmpDir, 'dbw_dir', 'chat_history.jsonl');
    fs.mkdirSync(path.dirname(dbwFp), { recursive: true });
    fs.writeFileSync(dbwFp, 'UNREADABLE_IF_PARSED_DBW');

    // P1-02: Duplicate same-UUID Claude files across two directories:
    //   dir_a has an OLD empty shell matching remoteWatermarks (mtime = now - 60s)
    //   dir_z has a NEWER valid session (mtime = now - 10s, newer than watermark!)
    const dupUuid = '77777777-aaaa-4bbb-8ccc-000000000099';
    const oldEmptyFp = path.join(tmpDir, 'claude_cfg', 'projects', 'a_old_shell', `${dupUuid}.jsonl`);
    const newValidFp = path.join(tmpDir, 'claude_cfg', 'projects', 'z_new_valid', `${dupUuid}.jsonl`);
    fs.mkdirSync(path.dirname(oldEmptyFp), { recursive: true });
    fs.mkdirSync(path.dirname(newValidFp), { recursive: true });
    fs.writeFileSync(oldEmptyFp, '');
    fs.writeFileSync(
      newValidFp,
      [
        JSON.stringify({ type: 'user', cwd: '/ws/fresh-repo', timestamp: `${today}T03:00:00Z`, message: { content: 'Newer valid same-UUID turn must survive old shell' } }),
        JSON.stringify({ type: 'assistant', timestamp: `${today}T03:01:00Z`, message: { content: [{ type: 'text', text: 'Survived!' }] } }),
      ].join('\n'),
    );
    const oldTimeSec = Math.floor(Date.now() / 1000) - 60;
    const newTimeSec = oldTimeSec + 20;
    fs.utimesSync(oldEmptyFp, oldTimeSec, oldTimeSec);
    fs.utimesSync(newValidFp, newTimeSec, newTimeSec);

    // Also create a valid unchanged Codex session to verify Codex efficiency snapshot is NOT lost!
    const codexUuid = '77777777-aaaa-4bbb-8ccc-000000000005';
    const codexFp = path.join(tmpDir, 'codex_home', 'sessions', '2026', `rollout-${codexUuid}.jsonl`);
    fs.mkdirSync(path.dirname(codexFp), { recursive: true });
    fs.writeFileSync(
      codexFp,
      [
        JSON.stringify({ type: 'session_meta', timestamp: `${today}T01:00:00Z`, payload: { id: codexUuid, cwd: '/ws/eff-repo' } }),
        JSON.stringify({ type: 'event_msg', timestamp: `${today}T01:01:00Z`, payload: { type: 'user_message', message: 'Check Codex efficiency retention' } }),
        JSON.stringify({ type: 'event_msg', timestamp: `${today}T01:02:00Z`, payload: { type: 'agent_message', message: 'Efficiency kept.' } }),
      ].join('\n'),
    );

    // P1-03: Synthetic AgentsView DB containing:
    //   1) Claude session with same UUID
    //   2) DoubaoWork session with DIFFERENT ID pointing to same file_path
    //   3) DeepSeek session with prefixed ID `dsh:ses_01prefixed_short`
    const avDbPath = path.join(tmpDir, 'agentsview.db');
    const avDb = new DatabaseSync(avDbPath);
    avDb.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY, agent TEXT, project TEXT, file_path TEXT,
        cwd TEXT, start_cwd TEXT, started_at TEXT, ended_at TEXT,
        message_count INTEGER, file_mtime INTEGER, deleted_at TEXT, parent_session_id TEXT
      );
      CREATE TABLE messages (
        session_id TEXT, ordinal INTEGER, role TEXT, content TEXT,
        dialogue_text TEXT, timestamp TEXT, is_system INTEGER, has_tool_use INTEGER
      );
    `);
    const insSess = avDb.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    const insMsg = avDb.prepare('INSERT INTO messages VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    // Notice file_mtime is 0 (or newer) in AV so ONLY Layer-1 claimSession dedup blocks these!
    insSess.run(claudeUuid, 'claude', 'p1', claudeFp, '/ws/p1', '/ws/p1', `${today}T01:00:00Z`, `${today}T01:05:00Z`, 99, 0, '', '');
    insMsg.run(claudeUuid, 1, 'user', 'Duplicate Claude turn from AgentsView', 'Duplicate Claude turn from AgentsView', `${today}T01:00:00Z`, 0, 0);
    insSess.run('dbw_external_av_id_123', 'doubaowork', 'dbw', dbwFp, '/ws/dbw', '/ws/dbw', `${today}T01:00:00Z`, `${today}T01:05:00Z`, 99, 0, '', '');
    insMsg.run('dbw_external_av_id_123', 1, 'user', 'Duplicate DoubaoWork turn from AgentsView', 'Duplicate DoubaoWork turn from AgentsView', `${today}T01:00:00Z`, 0, 0);
    insSess.run(`dsh:${dshDirId}`, 'deepseek-harness', 'p1', '/other/moved/path/session.jsonl', '/ws/p1', '/ws/p1', `${today}T01:00:00Z`, `${today}T01:05:00Z`, 99, 0, '', '');
    insMsg.run(`dsh:${dshDirId}`, 1, 'user', 'Duplicate prefixed DSH turn from AgentsView', 'Duplicate prefixed DSH turn from AgentsView', `${today}T01:00:00Z`, 0, 0);
    avDb.close();

    // Compute shortHash(dbwFp) the same way sync-agent does (sha1 hex slice 0..8)
    const { createHash } = await import('node:crypto');
    const dbwId = createHash('sha1').update(String(dbwFp)).digest('hex').slice(0, 8);

    remoteWatermarks = {
      [`claude:${claudeUuid}`]: { nativeMtime: Math.floor(fs.statSync(claudeFp).mtimeMs / 1000), messageCount: 2 },
      [`claude:${dupUuid}`]: { nativeMtime: oldTimeSec, messageCount: 0 },
      [`workbuddy:${wbUuid}`]: { nativeMtime: Math.floor(fs.statSync(wbFp).mtimeMs / 1000), messageCount: 2 },
      [`deepseek-harness:${dshDirId}`]: { nativeMtime: Math.floor(fs.statSync(dshFp).mtimeMs / 1000), messageCount: 2 },
      [`doubaowork:${dbwId}`]: { nativeMtime: Math.floor(fs.statSync(dbwFp).mtimeMs / 1000), messageCount: 2 },
      [`codex:${codexUuid}`]: { nativeMtime: Math.floor(fs.statSync(codexFp).mtimeMs / 1000), messageCount: 2 },
    };

    const dumpFile = path.join(tmpDir, 'pf07-dump.json');
    const { stdout } = await execFileAsync(
      process.execPath,
      [
        SYNC_AGENT_PATH,
        '--url',
        `http://127.0.0.1:${port}/api/ingest/push?token=${'mal'}_pf07_tok_123456`,
        '--agents',
        'claude,workbuddy,deepseek-harness,doubaowork,codex,agentsview',
        '--yes',
        '--dry-run',
        '--dump-json',
        dumpFile,
      ],
      {
        env: makeIsolatedEnv(tmpDir, {
          CLAUDE_CONFIG_DIR: path.join(tmpDir, 'claude_cfg'),
          WORKBUDDY_HOME: path.join(tmpDir, 'wb_home'),
          DSH_HOME: path.join(tmpDir, 'dsh_home'),
          DOUBAOWORK_DIR: path.join(tmpDir, 'dbw_dir'),
          CODEX_HOME: path.join(tmpDir, 'codex_home'),
          AGENTSVIEW_DB_PATH: avDbPath,
        }),
      },
    );

    const payload = JSON.parse(fs.readFileSync(dumpFile, 'utf8'));
    assert.ok(stdout.includes('跳过未变更会话 5 个'), `Expected all 5 unchanged sessions (4 pre-read + 1 codex) skipped, stdout:\n${stdout}`);
    assert.equal(payload.turns.length, 1, `Expected ONLY the 1 newer valid same-UUID turn (0 AgentsView duplicates), got: ${JSON.stringify(payload.turns.map((t) => t.prompt))}`);
    assert.ok(payload.turns[0].prompt.includes('Newer valid same-UUID turn'), 'Newer valid same-UUID session must NOT be swallowed by older empty shell');
    assert.equal(
      payload.efficiency.codex_direct_vs_subagent.direct.session_count,
      1,
      'Codex efficiency snapshot MUST still be populated even when Codex session is unchanged!',
    );

    // P1-01: When all file collectors short-circuit (discoveredRepos from file collectors is empty),
    // --exclude-repos MUST STILL strictly filter Orca private dispatches, runs, and projects!
    const orcaPrivPath = path.join(tmpDir, 'orca_priv.db');
    const opdb = new DatabaseSync(orcaPrivPath);
    opdb.exec(`
      CREATE TABLE runs (id TEXT PRIMARY KEY, objective TEXT, created_at TEXT);
      CREATE TABLE tasks (id TEXT PRIMARY KEY, task_title TEXT, display_name TEXT, spec TEXT, status TEXT, result TEXT, created_at TEXT, completed_at TEXT, run_id TEXT);
      CREATE TABLE dispatch_contexts (id TEXT PRIMARY KEY, task_id TEXT, assignee_handle TEXT, status TEXT, dispatched_at TEXT, completed_at TEXT, progress_note TEXT);
    `);
    opdb.prepare('INSERT INTO runs VALUES (?, ?, ?)').run('r_priv', 'Secret work in /ws/private-secret-repo', `${today}T02:00:00Z`);
    opdb.prepare('INSERT INTO tasks VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      't_priv', 'Private task', 'Private', 'Confidential spec', 'completed', 'Done', `${today}T02:05:00Z`, `${today}T02:25:00Z`, 'r_priv',
    );
    opdb.prepare('INSERT INTO dispatch_contexts VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      'dc_priv', 't_priv', 'antigravity', 'completed', `${today}T02:05:00Z`, `${today}T02:25:00Z`, 'ok',
    );
    opdb.close();

    const exclDump = path.join(tmpDir, 'pf07-exclude-dump.json');
    await execFileAsync(
      process.execPath,
      [
        SYNC_AGENT_PATH,
        '--url',
        `http://127.0.0.1:${port}/api/ingest/push?token=${'mal'}_pf07_tok_123456`,
        '--agents',
        'claude,orca',
        '--exclude-repos',
        'private-secret-repo,fresh-repo',
        '--yes',
        '--dry-run',
        '--dump-json',
        exclDump,
      ],
      {
        env: makeIsolatedEnv(tmpDir, {
          CLAUDE_CONFIG_DIR: path.join(tmpDir, 'claude_cfg'),
          ORCA_DB_PATH: orcaPrivPath,
        }),
      },
    );
    const exclPayload = JSON.parse(fs.readFileSync(exclDump, 'utf8'));
    assert.equal(exclPayload.orca_dispatches.length, 0, '--exclude-repos must block private Orca dispatches even when file collectors short-circuit');
    assert.equal(exclPayload.efficiency.orca_cross_harness.runs.length, 0, '--exclude-repos must block private Orca runs');
    assert.equal(exclPayload.projects.some((p) => p.id === 'private-secret-repo'), false, '--exclude-repos must block private repo from projects');
    assert.equal(exclPayload.turns.length, 0, '--exclude-repos must block fresh-repo turns');

    // R4 & R5:
    //  - R4: Two independent Cursor sessions in AgentsView sharing the SAME `state.vscdb` file_path must BOTH be backfilled!
    //  - R5: Two independent DoubaoWork session files under a parent directory whose name contains a UUID must BOTH be collected!
    const r45AvPath = path.join(tmpDir, 'r45_agentsview.db');
    const r45Db = new DatabaseSync(r45AvPath);
    r45Db.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY, agent TEXT, project TEXT, file_path TEXT,
        cwd TEXT, start_cwd TEXT, started_at TEXT, ended_at TEXT,
        message_count INTEGER, file_mtime INTEGER, deleted_at TEXT, parent_session_id TEXT
      );
      CREATE TABLE messages (
        session_id TEXT, ordinal INTEGER, role TEXT, content TEXT,
        dialogue_text TEXT, timestamp TEXT, is_system INTEGER, has_tool_use INTEGER
      );
    `);
    const sharedVscdb = path.join(tmpDir, 'shared_cursor', 'state.vscdb');
    fs.mkdirSync(path.dirname(sharedVscdb), { recursive: true });
    fs.writeFileSync(sharedVscdb, '');
    const curUuid1 = '88888881-aaaa-4bbb-8ccc-000000000001';
    const curUuid2 = '88888882-aaaa-4bbb-8ccc-000000000002';
    const r45InsSess = r45Db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    const r45InsMsg = r45Db.prepare('INSERT INTO messages VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    r45InsSess.run(curUuid1, 'cursor', 'cur-proj', sharedVscdb, '/ws/cur-proj', '/ws/cur-proj', `${today}T04:00:00Z`, `${today}T04:02:00Z`, 2, 100, '', '');
    r45InsMsg.run(curUuid1, 1, 'user', 'Shared vscdb Cursor session 1', 'Shared vscdb Cursor session 1', `${today}T04:00:00Z`, 0, 0);
    r45InsSess.run(curUuid2, 'cursor', 'cur-proj', sharedVscdb, '/ws/cur-proj', '/ws/cur-proj', `${today}T04:10:00Z`, `${today}T04:12:00Z`, 2, 100, '', '');
    r45InsMsg.run(curUuid2, 1, 'user', 'Shared vscdb Cursor session 2', 'Shared vscdb Cursor session 2', `${today}T04:10:00Z`, 0, 0);
    r45Db.close();

    const r5DbwDir = path.join(tmpDir, 'r5_dbw', '99999999-aaaa-4bbb-8ccc-000000000099');
    fs.mkdirSync(r5DbwDir, { recursive: true });
    fs.writeFileSync(
      path.join(r5DbwDir, 'chat_a.jsonl'),
      JSON.stringify({ role: 'user', cwd: '/ws/dbw-r5', timestamp: `${today}T05:00:00Z`, content: 'Doubao sibling file A under UUID parent dir' }),
    );
    fs.writeFileSync(
      path.join(r5DbwDir, 'chat_b.jsonl'),
      JSON.stringify({ role: 'user', cwd: '/ws/dbw-r5', timestamp: `${today}T05:05:00Z`, content: 'Doubao sibling file B under UUID parent dir' }),
    );

    const r45Dump = path.join(tmpDir, 'r45-dump.json');
    await execFileAsync(
      process.execPath,
      [
        SYNC_AGENT_PATH,
        '--dry-run',
        '--yes',
        '--agents',
        'doubaowork,agentsview',
        '--since',
        today,
        '--until',
        today,
        '--dump-json',
        r45Dump,
      ],
      {
        env: makeIsolatedEnv(tmpDir, {
          DOUBAOWORK_DIR: path.join(tmpDir, 'r5_dbw'),
          AGENTSVIEW_DB_PATH: r45AvPath,
        }),
      },
    );
    const r45Payload = JSON.parse(fs.readFileSync(r45Dump, 'utf8'));
    const r4CursorTurns = r45Payload.turns.filter((t) => t.agent === 'cursor');
    const r5DbwTurns = r45Payload.turns.filter((t) => t.agent === 'doubaowork');
    assert.equal(r4CursorTurns.length, 2, 'R4: Both Cursor sessions sharing state.vscdb must be backfilled from AgentsView');
    assert.equal(r5DbwTurns.length, 2, 'R5: Both DoubaoWork files under a UUID-named parent dir must be collected');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('7. Standalone zero-dependency contract: copied to /tmp runs --help, --dry-run, and ESM import cleanly', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-standalone-copy-'));
  try {
    const standaloneFile = path.join(tmpDir, 'my-ai-life-sync-agent.mjs');
    fs.copyFileSync(SYNC_AGENT_PATH, standaloneFile);

    const env = makeIsolatedEnv(tmpDir);
    const helpRes = await execFileAsync(process.execPath, [standaloneFile, '--help'], { env, timeout: 5000 });
    assert.ok(helpRes.stdout.includes('--url'));

    const today = cnDateOffset(0);
    const dryRes = await execFileAsync(
      process.execPath,
      [standaloneFile, '--dry-run', '--yes', '--since', today, '--until', today],
      { env, timeout: 5000 },
    );
    assert.ok(dryRes.stdout.includes('--dry-run'));

    // ESM import must have zero CLI side effects and preserve exact exports
    const mod = await import(pathToFileURL(standaloneFile).href);
    assert.equal(typeof mod.REDACTION_RULES_VERSION, 'string');
    assert.equal(typeof mod.redactSensitiveText, 'function');
    const res = mod.redactSensitiveText('safe text');
    assert.deepEqual(res, { text: 'safe text', count: 0, categories: [] });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
