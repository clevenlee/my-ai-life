import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const ROOT_DIR = path.resolve(__dirname, '../../../..');

/**
 * Load key=value pairs from `.env` at repository root without overwriting already-set process.env vars.
 */
function loadDotEnv(): void {
  const envFile = path.join(ROOT_DIR, '.env');
  if (!fs.existsSync(envFile)) return;
  try {
    const lines = fs.readFileSync(envFile, 'utf8').split(/\r?\n/);
    for (const raw of lines) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim();
      let val = line.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (key && process.env[key] === undefined) {
        process.env[key] = val;
      }
    }
  } catch {
    // ignore unreadable .env
  }
}

loadDotEnv();

export function getAppConfig() {
  const dbRaw = process.env.MY_AI_LIFE_DB || path.join('data', 'my-ai-life.sqlite');
  const dbPath = path.isAbsolute(dbRaw) ? dbRaw : path.resolve(ROOT_DIR, dbRaw);
  const localConfigRaw = process.env.LOCAL_SYNC_CONFIG || path.join('config', 'local.json');
  const localConfigPath = path.isAbsolute(localConfigRaw) ? localConfigRaw : path.resolve(ROOT_DIR, localConfigRaw);

  const rawBasePath = (process.env.BASE_PATH || '').trim();
  const basePath = rawBasePath && rawBasePath !== '/' ? `/${rawBasePath.replace(/^\/+|\/+$/g, '')}` : '';
  const publicBaseUrl = (process.env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');

  return {
    rootDir: ROOT_DIR,
    host: process.env.HOST || '0.0.0.0',
    port: Number(process.env.PORT || 4190),
    basePath,
    publicBaseUrl,
    dbPath,
    localConfigPath,
    defaultAdminId: process.env.DEFAULT_ADMIN_ID || 'usr_admin',
    defaultAdminUsername: (process.env.DEFAULT_ADMIN_USERNAME || 'admin').trim().toLowerCase(),
    defaultAdminDisplayName: process.env.DEFAULT_ADMIN_DISPLAY_NAME || '管理员',
    adminInitialPassword: process.env.ADMIN_INITIAL_PASSWORD || '',
  };
}
