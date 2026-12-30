import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { URL } from 'node:url';
import { getAppConfig } from './config/env.ts';
import { DB_PATH, ROOT_DIR, getDb } from './db/sqlite.ts';
import { handleApiRequest } from './routes/api.router.ts';

const cfg = getAppConfig();
const PORT = cfg.port;
const HOST = cfg.host;
const WEB_DIST_DIR = path.join(ROOT_DIR, 'apps', 'web', 'dist');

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

function serveStatic(req: http.IncomingMessage, res: http.ServerResponse, pathname: string): void {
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
  const safePath = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '');
  let filePath = path.join(WEB_DIST_DIR, safePath);

  if (!filePath.startsWith(WEB_DIST_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(WEB_DIST_DIR, 'index.html');
  }

  const ext = path.extname(filePath).toLowerCase();
  const mime = MIME_MAP[ext] || 'application/octet-stream';
  res.writeHead(200, {
    'Content-Type': mime,
    'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable',
  });
  fs.createReadStream(filePath).pipe(res);
}

// Initialize SQLite on boot
getDb();

const server = http.createServer(async (req, res) => {
  // Local CORS for dev server convenience
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Ingest-Token, X-Forwarded-Prefix');
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const url = new URL(req.url || '/', `http://${req.headers.host || `${HOST}:${PORT}`}`);
  // Support optional BASE_PATH when reverse proxy forwards full subpath without stripping it
  if (cfg.basePath && (url.pathname === cfg.basePath || url.pathname.startsWith(`${cfg.basePath}/`))) {
    url.pathname = url.pathname.slice(cfg.basePath.length) || '/';
  }
  const handled = await handleApiRequest(req, res, url);
  if (!handled) {
    serveStatic(req, res, url.pathname);
  }
});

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
  console.log(`   🗄️  SQLite : ${DB_PATH}`);
  console.log(`   📦 静态目录: ${fs.existsSync(WEB_DIST_DIR) ? WEB_DIST_DIR : '(未构建，仅提供 API)'}\n`);
});
