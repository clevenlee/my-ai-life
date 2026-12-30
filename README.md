# My AI Life · 团队 AI 学习与研发复盘分享平台

基于 **TypeScript（Node 24 原生 `node:sqlite` + Vue 3 + Vite）+ SQLite** 构建的轻量级多用户 AI 学习分享与个人研发复盘平台。无需独立数据库服务，单进程启动即可运行。

## 核心特性

1. **账号注册与管理员审批**：支持成员自助注册，默认进入待审批状态，由管理员在后台确认后方可登录；密码使用加盐 `scrypt` 哈希存储。
2. **显式按人分享与视角切换**：每个人的 AI 使用记录默认严格隔离，仅在主动勾选分享同事后，对方才可在顶部「视角切换」中只读学习你的复盘与提示词。
3. **个人级提示词收藏**：支持从开发记录、优秀提示词或同事分享的记录中一键收藏至个人私密收藏夹，维护自定义分类、标签、个人心得与精炼复用版。
4. **多机器独立上传码 + 防串台指纹拦截**：每位成员可为多台电脑分别创建「机器识别码」与独立上报 URL；客户端首次上传自动绑定硬件指纹（`IOPlatformUUID` / `machine-id` / `MachineGuid`），换机误用时服务端以 `409` 自动拦截并记录告警。
5. **零依赖 Node.js 增量同步客户端**：内置单文件 [`packages/sync-agent/sync-agent.mjs`](./packages/sync-agent/sync-agent.mjs)（需 Node ≥ 22.5，零 npm 依赖），支持双向水位线增量同步。
6. **5 大个人视图 + 2 大团队视图 + 管理员后台**：
   - **个人空间（5 大视图）**：
     - `📊 工作复盘`：按自然周（周一~周日）/ 月 / 季 / 年 / 自定义时间段聚合并行项目进展。
     - `📋 开发记录`：400px 可折叠导航、短提示词直出、常规小操作弱化开关、跨 Harness 协同链折叠。
     - `⚡ 执行效率`：5 段独立分析（① Codex 直出 vs 子智能体、② Antigravity Swarm、③ Orca 跨 Harness、④ Orca Bot 编排、⑤ 全平台多 Harness 总览）。
     - `✨ 优秀提示词` & `⭐ 我的收藏`：左右导航对照与个人提示词沉淀。
   - **团队空间（2 大视图）**：
     - `⚔️ AI Native 擂台`：团队全员 AI 使用水平横向对比、AI 教练评估与成长洞察。
     - `🏆 提示词黄金榜`：全员优秀提示词申报、审核与公开学习榜单。
   - `🛠️ 管理后台`：用户审批、登录日志、上传日志、使用统计与管理员专属本机数据刷新。

## 快速开始

### 1. 环境准备

- Node.js `>= 24.0.0`（使用原生 `node:sqlite` 与原生 TypeScript 执行）
- pnpm `>= 11.0.0`

### 2. 复制示例配置

```bash
cp .env.sample .env
```

按需修改 `.env`（如默认管理员用户名、监听地址 `HOST`、监听端口 `PORT` 或自定义数据库路径 `MY_AI_LIFE_DB`，`.env` 已被 `.gitignore` 忽略，不会提交到 Git）。

### 3. 安装依赖并启动

```bash
pnpm install
pnpm build
./start.sh
```

首次启动时若数据库中无管理员账号，会自动创建 `.env` 中配置的管理员（默认 `admin`）并在控制台及 `data/.admin-initial-password.txt` 输出随机初始密码。

## 团队成员上传本机数据

1. 成员注册并由管理员审批通过后，登录系统点击顶部 **「📤 上传数据」**。
2. 为当前电脑新建一个机器识别码（如 `office-mac`），复制专属上报 URL 并下载 `my-ai-life-sync-agent.mjs`。
3. 在本机终端执行：

```bash
node my-ai-life-sync-agent.mjs --url "http://<your-server>:4190/api/ingest/push?token=mal_xxx&machine=office-mac"
```

## 开发与测试

```bash
pnpm typecheck # 全仓 TypeScript + Vue 类型检查、sync-agent.mjs 语法检查与 start.sh 语法检查
pnpm test      # 运行 API 全部单元与集成测试（node --test）
pnpm build     # 构建前端生产产物
```
