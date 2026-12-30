import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../../..');
const REAL_START_SH = path.join(REPO_ROOT, 'start.sh');
const REAL_ENV_TS = path.join(REPO_ROOT, 'apps', 'api', 'src', 'config', 'env.ts');

function buildCleanEnv(overrides = {}) {
  const env = { ...process.env };
  for (const key of [
    'HOST',
    'PORT',
    'MY_AI_LIFE_DB',
    'LOCAL_SYNC_CONFIG',
    'BASE_PATH',
    'PUBLIC_BASE_URL',
    'DEFAULT_ADMIN_ID',
    'DEFAULT_ADMIN_USERNAME',
    'DEFAULT_ADMIN_DISPLAY_NAME',
    'ADMIN_INITIAL_PASSWORD',
  ]) {
    delete env[key];
  }
  return { ...env, ...overrides };
}

function createIsolatedWorkspace({ dotEnvContent = '' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-start-env-test-'));
  fs.mkdirSync(path.join(dir, 'node_modules'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'apps', 'web', 'dist'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'apps', 'api', 'src', 'config'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'apps', 'api', 'src', 'scripts'), { recursive: true });

  fs.writeFileSync(path.join(dir, 'apps', 'api', 'package.json'), JSON.stringify({ type: 'module' }));
  fs.copyFileSync(REAL_ENV_TS, path.join(dir, 'apps', 'api', 'src', 'config', 'env.ts'));
  fs.copyFileSync(REAL_START_SH, path.join(dir, 'start.sh'));
  fs.chmodSync(path.join(dir, 'start.sh'), 0o755);

  if (dotEnvContent) {
    fs.writeFileSync(path.join(dir, '.env'), dotEnvContent, 'utf8');
  }

  const syncLogPath = path.join(dir, 'sync-invocations.json');
  const mainLogPath = path.join(dir, 'main-invocation.json');

  fs.writeFileSync(
    path.join(dir, 'apps', 'api', 'src', 'scripts', 'local-sync.ts'),
    `import fs from 'node:fs';
import { getAppConfig } from '../config/env.ts';
const cfg = getAppConfig();
const record = {
  dbPath: cfg.dbPath,
  dbExistedBeforeSync: fs.existsSync(cfg.dbPath),
  host: cfg.host,
  port: cfg.port,
};
fs.writeFileSync(${JSON.stringify(syncLogPath)}, JSON.stringify(record));
`,
    'utf8',
  );

  fs.writeFileSync(
    path.join(dir, 'apps', 'api', 'src', 'main.ts'),
    `import fs from 'node:fs';
const rawHostBeforeImport = process.env.HOST ?? null;
const rawPortBeforeImport = process.env.PORT ?? null;
const { getAppConfig } = await import('./config/env.ts');
const cfg = getAppConfig();
fs.writeFileSync(${JSON.stringify(mainLogPath)}, JSON.stringify({
  rawHostBeforeImport,
  rawPortBeforeImport,
  cfg,
}));
`,
    'utf8',
  );

  return { dir, syncLogPath, mainLogPath };
}

test('bash -n start.sh passes syntax validation', () => {
  const res = spawnSync('bash', ['-n', REAL_START_SH], { encoding: 'utf8' });
  assert.equal(res.status, 0, `bash -n failed: ${res.stderr}`);
});

test('env.ts loads HOST, PORT, and MY_AI_LIFE_DB from .env and lets explicit shell env vars win', (t) => {
  const customDb = path.join(os.tmpdir(), `mal-custom-${Date.now()}.sqlite`);
  const shellDb = path.join(os.tmpdir(), `mal-shell-${Date.now()}.sqlite`);
  const ws = createIsolatedWorkspace({
    dotEnvContent: [
      'HOST=127.0.0.1',
      'PORT=4299',
      `MY_AI_LIFE_DB=${customDb}`,
      '',
    ].join('\n'),
  });
  t.after(() => fs.rmSync(ws.dir, { recursive: true, force: true }));

  const readConfigScript = `import { getAppConfig } from './apps/api/src/config/env.ts'; console.log(JSON.stringify(getAppConfig()));`;

  // 1. Values loaded from .env when shell env vars are unset
  const fromDotEnv = spawnSync(process.execPath, ['--input-type=module', '-e', readConfigScript], {
    cwd: ws.dir,
    env: buildCleanEnv(),
    encoding: 'utf8',
  });
  assert.equal(fromDotEnv.status, 0, fromDotEnv.stderr);
  const cfg1 = JSON.parse(fromDotEnv.stdout.trim());
  assert.equal(cfg1.host, '127.0.0.1');
  assert.equal(cfg1.port, 4299);
  assert.equal(cfg1.dbPath, customDb);
  assert.equal('localConfigPath' in cfg1, false, 'deprecated localConfigPath should be removed from getAppConfig()');

  // 2. Explicit shell env vars take precedence over .env
  const fromShell = spawnSync(process.execPath, ['--input-type=module', '-e', readConfigScript], {
    cwd: ws.dir,
    env: buildCleanEnv({
      HOST: '10.0.0.8',
      PORT: '4399',
      MY_AI_LIFE_DB: shellDb,
    }),
    encoding: 'utf8',
  });
  assert.equal(fromShell.status, 0, fromShell.stderr);
  const cfg2 = JSON.parse(fromShell.stdout.trim());
  assert.equal(cfg2.host, '10.0.0.8');
  assert.equal(cfg2.port, 4399);
  assert.equal(cfg2.dbPath, shellDb);
});

test('start.sh preserves .env HOST/PORT and skips initial sync when configured MY_AI_LIFE_DB already exists', (t) => {
  const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-custom db-'));
  const customDb = path.join(dbDir, 'custom.sqlite');
  fs.writeFileSync(customDb, 'existing-db-placeholder', 'utf8');

  const ws = createIsolatedWorkspace({
    dotEnvContent: [
      'HOST=127.0.0.1',
      'PORT=4299',
      `MY_AI_LIFE_DB="${customDb}"`,
      '',
    ].join('\n'),
  });
  t.after(() => {
    fs.rmSync(ws.dir, { recursive: true, force: true });
    fs.rmSync(dbDir, { recursive: true, force: true });
  });

  // Note: data/my-ai-life.sqlite intentionally does NOT exist in ws.dir
  const res = spawnSync('bash', [path.join(ws.dir, 'start.sh')], {
    cwd: ws.dir,
    env: buildCleanEnv(),
    encoding: 'utf8',
  });
  assert.equal(res.status, 0, `start.sh failed:\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`);

  // Must NOT run local-sync because configured dbPath already exists
  assert.equal(
    fs.existsSync(ws.syncLogPath),
    false,
    'start.sh should not invoke local-sync.ts when configured MY_AI_LIFE_DB already exists',
  );

  // Must NOT inject default HOST=0.0.0.0 / PORT=4190 overriding .env
  assert.equal(fs.existsSync(ws.mainLogPath), true, 'main.ts should have been invoked');
  const mainLog = JSON.parse(fs.readFileSync(ws.mainLogPath, 'utf8'));
  assert.equal(mainLog.rawHostBeforeImport, null, 'start.sh must not inject HOST env var when unset in shell');
  assert.equal(mainLog.rawPortBeforeImport, null, 'start.sh must not inject PORT env var when unset in shell');
  assert.equal(mainLog.cfg.host, '127.0.0.1');
  assert.equal(mainLog.cfg.port, 4299);
  assert.equal(mainLog.cfg.dbPath, customDb);
  assert.match(res.stdout, /127\.0\.0\.1:4299/);
});

test('start.sh triggers initial sync when configured MY_AI_LIFE_DB is missing (even if default sqlite exists) without pre-creating DB', (t) => {
  const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-missing-db-'));
  const missingDb = path.join(dbDir, 'not-created-yet.sqlite');

  const ws = createIsolatedWorkspace({
    dotEnvContent: [
      'HOST=127.0.0.1',
      'PORT=4310',
      `MY_AI_LIFE_DB=${missingDb}`,
      '',
    ].join('\n'),
  });
  t.after(() => {
    fs.rmSync(ws.dir, { recursive: true, force: true });
    fs.rmSync(dbDir, { recursive: true, force: true });
  });

  // Create default data/my-ai-life.sqlite to ensure start.sh does NOT rely on the hardcoded default path
  fs.mkdirSync(path.join(ws.dir, 'data'), { recursive: true });
  fs.writeFileSync(path.join(ws.dir, 'data', 'my-ai-life.sqlite'), 'default-db', 'utf8');

  const res = spawnSync('bash', [path.join(ws.dir, 'start.sh')], {
    cwd: ws.dir,
    env: buildCleanEnv(),
    encoding: 'utf8',
  });
  assert.equal(res.status, 0, `start.sh failed:\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`);

  assert.equal(
    fs.existsSync(ws.syncLogPath),
    true,
    'start.sh must invoke local-sync.ts when configured MY_AI_LIFE_DB does not exist',
  );
  const syncLog = JSON.parse(fs.readFileSync(ws.syncLogPath, 'utf8'));
  assert.equal(syncLog.dbPath, missingDb);
  assert.equal(
    syncLog.dbExistedBeforeSync,
    false,
    'start.sh must not call getDb() or pre-create the sqlite file before local-sync.ts runs',
  );

  const mainLog = JSON.parse(fs.readFileSync(ws.mainLogPath, 'utf8'));
  assert.equal(mainLog.cfg.host, '127.0.0.1');
  assert.equal(mainLog.cfg.port, 4310);
  assert.equal(mainLog.cfg.dbPath, missingDb);
});

test('start.sh respects explicit shell HOST/PORT/MY_AI_LIFE_DB over .env', (t) => {
  const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-shell-override-'));
  const shellDb = path.join(dbDir, 'shell.sqlite');
  fs.writeFileSync(shellDb, 'shell-db', 'utf8');

  const ws = createIsolatedWorkspace({
    dotEnvContent: [
      'HOST=127.0.0.1',
      'PORT=4299',
      `MY_AI_LIFE_DB=${path.join(dbDir, 'missing-dotenv.sqlite')}`,
      '',
    ].join('\n'),
  });
  t.after(() => {
    fs.rmSync(ws.dir, { recursive: true, force: true });
    fs.rmSync(dbDir, { recursive: true, force: true });
  });

  const res = spawnSync('bash', [path.join(ws.dir, 'start.sh')], {
    cwd: ws.dir,
    env: buildCleanEnv({
      HOST: '127.0.0.2',
      PORT: '4355',
      MY_AI_LIFE_DB: shellDb,
    }),
    encoding: 'utf8',
  });
  assert.equal(res.status, 0, `start.sh failed:\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`);

  assert.equal(fs.existsSync(ws.syncLogPath), false, 'sync should be skipped because shell MY_AI_LIFE_DB exists');
  const mainLog = JSON.parse(fs.readFileSync(ws.mainLogPath, 'utf8'));
  assert.equal(mainLog.cfg.host, '127.0.0.2');
  assert.equal(mainLog.cfg.port, 4355);
  assert.equal(mainLog.cfg.dbPath, shellDb);
  assert.match(res.stdout, /127\.0\.0\.2:4355/);
});
