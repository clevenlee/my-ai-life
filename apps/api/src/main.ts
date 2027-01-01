import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { URL } from 'node:url';
import { getAppConfig } from './config/env.ts';
import { closeDb, ROOT_DIR, getDb } from './db/sqlite.ts';
import { handleApiRequest, streamFileSafely } from './routes/api.router.ts';

const cfg = getAppConfig();
const PORT = cfg.port;
const HOST = cfg.host;
const WEB_DIST_DIR = path.resolve(ROOT_DIR, 'apps', 'web', 'dist');
const LOCAL_DEV_ORIGIN_RE = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i;

const MIME_MAP: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function resolveCorsOrigin(req: http.IncomingMessage): string | null {
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
  if (!origin) return null;

  const configuredRaw = (process.env.CORS_ORIGINS || '').trim();
  if (configuredRaw) {
    const allowed = configuredRaw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (allowed.includes('*')) return '*';
    return allowed.includes(origin) ? origin : null;
  }

  // Default when CORS_ORIGINS is not explicitly configured: allow same-origin & local dev ports
  const reqHost = typeof req.headers.host === 'string' ? req.headers.host.trim().toLowerCase() : '';
  const validForwardedHost =
    process.env.TRUST_PROXY === '1' && typeof req.headers['x-forwarded-host'] === 'string'
      ? req.headers['x-forwarded-host'].split(',')[0].trim().toLowerCase()
      : '';
  const safeForwardedHost =
    validForwardedHost && /^(?:\[[0-9a-f:]+\]|[a-z0-9.-]+)(?::\d{1,5})?$/.test(validForwardedHost)
      ? validForwardedHost
      : '';
  if (LOCAL_DEV_ORIGIN_RE.test(origin)) return origin;
  try {
    const parsed = new URL(origin);
    const originHost = parsed.host.toLowerCase();
    if ((reqHost && originHost === reqHost) || (safeForwardedHost && originHost === safeForwardedHost)) {
      return origin;
    }
  } catch {
    return null;
  }
  return null;
}

function serveStatic(_req: http.IncomingMessage, res: http.ServerResponse, pathname: string): void {
  if (!fs.existsSync(WEB_DIST_DIR)) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(
      '<h1>My AI Life API 运行中</h1><p>前端尚未构建，请运行 <code>pnpm build</code> 后刷新，或使用 <code>pnpm dev:web</code>。</p>',
    );
    return;
  }

  let relPath = pathname === '/' ? '/index.html' : pathname;
  try {
    relPath = decodeURIComponent(relPath);
  } catch {
    relPath = '/index.html';
  }
  const normalizedSub = relPath.startsWith('/') ? relPath : `/${relPath}`;
  const candidatePath = path.resolve(WEB_DIST_DIR, `.${normalizedSub}`);
  const rel = path.relative(WEB_DIST_DIR, candidatePath);
  let filePath = candidatePath;

  if (
    rel.startsWith('..') ||
    path.isAbsolute(rel) ||
    !fs.existsSync(filePath) ||
    fs.statSync(filePath).isDirectory()
  ) {
    filePath = path.join(WEB_DIST_DIR, 'index.html');
  }

  const ext = path.extname(filePath).toLowerCase();
  const mime = MIME_MAP[ext] || 'application/octet-stream';
  streamFileSafely(res, filePath, {
    'Content-Type': mime,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable',
  });
}

// Initialize SQLite on boot
getDb();

const server = http.createServer(async (req, res) => {
  try {
    // Configurable CORS policy (defaults to same-origin + localhost dev ports; override with CORS_ORIGINS)
    const allowedOrigin = resolveCorsOrigin(req);
    if (allowedOrigin) {
      res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
      if (allowedOrigin !== '*') {
        res.setHeader('Vary', 'Origin');
      }
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Ingest-Token, X-Forwarded-Prefix');
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    let url: URL;
    try {
      url = new URL(req.url || '/', `http://${req.headers.host || `${HOST}:${PORT}`}`);
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ error: '无效的请求 URL' }));
      return;
    }

    // Support optional BASE_PATH when reverse proxy forwards full subpath without stripping it
    if (cfg.basePath && (url.pathname === cfg.basePath || url.pathname.startsWith(`${cfg.basePath}/`))) {
      url.pathname = url.pathname.slice(cfg.basePath.length) || '/';
    }
    const handled = await handleApiRequest(req, res, url);
    if (!handled) {
      serveStatic(req, res, url.pathname);
    }
  } catch (err) {
    console.error('[main] unhandled request error:', err);
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ error: '服务器内部错误' }));
    } else if (!res.writableEnded) {
      res.destroy();
    }
  }
});

let shuttingDown = false;
function gracefulShutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n🛑 收到 ${signal}，正在优雅关闭 HTTP 服务与 SQLite 连接...`);
  server.close((err) => {
    if (err) {
      console.error('[shutdown] HTTP server close error:', err);
    }
    try {
      closeDb();
    } catch (dbErr) {
      console.error('[shutdown] SQLite close error:', dbErr);
    }
    process.exit(err ? 1 : 0);
  });
  setTimeout(() => {
    console.warn('[shutdown] graceful shutdown timed out; forcing exit');
    try {
      closeDb();
    } catch (dbErr) {
      console.error('[shutdown] forced SQLite close error:', dbErr);
    }
    process.exit(1);
  }, 5000).unref();
}

process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));

server.listen(PORT, HOST, () => {
  console.log(`\n🚀 My AI Life 本地系统已启动! (监听 ${HOST}:${PORT})`);
  console.log(`   👉 本机访问: http://127.0.0.1:${PORT}`);
  const nets = os.networkInterfaces();
  for (const list of Object.values(nets)) {
    for (const info of list || []) {
      if (info.family === 'IPv4' && !info.internal) {
        console.log(`   🌐 局域网  : http://${info.address}:${PORT}`);
      }
    }
  }
  console.log(`   🗄️  SQLite : ${getAppConfig().dbPath}`);
  console.log(`   📦 静态目录: ${fs.existsSync(WEB_DIST_DIR) ? WEB_DIST_DIR : '(未构建，仅提供 API)'}\n`);
});
