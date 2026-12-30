#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT_DIR"

if [ ! -d "node_modules" ]; then
  echo "📦 首次运行，正在安装依赖..."
  pnpm install
fi

APP_CFG_LINES="$(node --input-type=module -e "import { getAppConfig } from './apps/api/src/config/env.ts'; const c = getAppConfig(); console.log(c.dbPath); console.log(c.host); console.log(c.port);")"
DB_PATH="$(printf '%s\n' "$APP_CFG_LINES" | sed -n '1p')"
EFFECTIVE_HOST="$(printf '%s\n' "$APP_CFG_LINES" | sed -n '2p')"
EFFECTIVE_PORT="$(printf '%s\n' "$APP_CFG_LINES" | sed -n '3p')"

if [ ! -f "$DB_PATH" ]; then
  echo "🗄️  首次运行，正在初始化 SQLite 数据库（${DB_PATH}）..."
  node apps/api/src/scripts/local-sync.ts
fi

if [ ! -d "apps/web/dist" ]; then
  echo "🏗️  正在构建前端资源..."
  pnpm build
fi

echo "🚀 启动 My AI Life 本地系统（监听 ${EFFECTIVE_HOST}:${EFFECTIVE_PORT}）..."
exec node apps/api/src/main.ts
