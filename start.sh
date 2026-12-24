#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT_DIR"

if [ ! -d "node_modules" ]; then
  echo "📦 首次运行，正在安装依赖..."
  pnpm install
fi

if [ ! -f "data/my-ai-life.sqlite" ]; then
  echo "🗄️  首次运行，正在初始化 SQLite 数据库..."
  python3 scripts/sync-to-sqlite.py --db data/my-ai-life.sqlite --record-run
fi

if [ ! -d "apps/web/dist" ]; then
  echo "🏗️  正在构建前端资源..."
  pnpm build
fi

PORT="${PORT:-4190}"
HOST="${HOST:-0.0.0.0}"
echo "🚀 启动 My AI Life 本地系统（监听 ${HOST}:${PORT}）..."
exec env HOST="${HOST}" PORT="${PORT}" node apps/api/src/main.ts
