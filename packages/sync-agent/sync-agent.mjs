#!/usr/bin/env node
/**
 * My AI Life - Standalone Zero-Dependency Cross-Platform Native Incremental Sync Agent
 *
 * Completely independent of AgentsView (never reads ~/.agentsview/sessions.db,
 * preventing any duplicate sessions even when AgentsView is installed).
 *
 * Supported Native Agents (macOS / Windows / Linux):
 *   1. Codex (~/.codex/sessions)
 *   2. Antigravity & Antigravity CLI (~/.gemini/antigravity, ~/.gemini/antigravity-cli)
 *   3. Claude Code (~/.claude/projects)
 *   4. WorkBuddy (~/.workbuddy/projects)
 *   5. DeepSeek Harness & DeepSeek Harness Desktop (~/.dsh/sessions)
 *   6. DoubaoWork / 豆包工作 (~/DoubaoWork, ~/.doubaowork, AppData/DoubaoWork, $DOUBAOWORK_DIR)
 *   7. Cursor (Cursor/User/globalStorage & workspaceStorage state.vscdb)
 *   8. Trae / Trae CN (Trae/User/globalStorage & workspaceStorage state.vscdb)
 *   9. Orca Cross-Harness & Orca Bot Orchestration (AppData/orca/orchestration.db)
 *  10. AgentsView Fallback (~/.agentsview/sessions.db, ONLY backfills sessions missing from native logs, 4-layer dedup)
 *
 * Requirements: Node.js >= 22.5 (recommended Node 24+, uses built-in `node:sqlite` & `node:zlib` zstd)
 *
 * Usage:
 *   node my-ai-life-sync-agent.mjs --url "http://your-server-host:4190/api/ingest/push?token=mal_xxx"
 *   node my-ai-life-sync-agent.mjs                              # Uses saved URL in ~/.my-ai-life-agent.json
 *   node my-ai-life-sync-agent.mjs --since 2026-12-01 --until 2026-12-24
 *   node my-ai-life-sync-agent.mjs --cwd-prefix /path/to/workspace # Filter sessions by workspace/cwd prefix
 *   node my-ai-life-sync-agent.mjs --no-agentsview              # Disable AgentsView history fallback
 *   node my-ai-life-sync-agent.mjs --agentsview-only            # Only backfill from AgentsView
 *   node my-ai-life-sync-agent.mjs --force                      # Bypass local pushed ledger & sealed weeks
 *   node my-ai-life-sync-agent.mjs --rebuild                    # Force re-upload including sealed weeks & local ledger
 *   node my-ai-life-sync-agent.mjs --dry-run                    # Scan locally without uploading
 */

import { execFileSync, execSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { DatabaseSync } from 'node:sqlite';
import zlib from 'node:zlib';

const HOME = os.homedir();
const CONFIG_PATH = path.join(HOME, '.my-ai-life-agent.json');
const PUSHED_LEDGER_PATH = path.join(HOME, '.my-ai-life-pushed-ledger.json');
const MACHINE_ID_FILE = path.join(HOME, '.my-ai-life-machine-id');

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

const ORCH_TOOLS = new Set([
  'swarm', 'invoke_subagent', 'send_message', 'manage_subagents', 'define_subagent',
  'schedule', 'manage_task', 'update_focus', 'update_steps', 'run_workflow',
]);

const NOISE_PREFIXES = [
  '<SYSTEM_MESSAGE>',
  'The following is a <SYSTEM_MESSAGE>',
  '<subagent_notification>',
  '<turn_aborted>',
  '<INSTRUCTIONS>',
  '# AGENTS.md instructions',
  '<permissions instructions>',
  '[board]',
  '[swarm]',
  'You are a ',
  'You are an ',
  '<CONTEXT_SUMMARY>',
  '──── From:',
  '--- From:',
  '[Message] timestamp=',
  'Stop hook blocked termination:',
  '[Checkpoint]',
  '<external_codex_apps_open_page>',
  '<external_codex_apps_selected_page',
  '<task_notification>',
  'Execution paused —',
  '[SYSTEM]',
  '[ORCA_',
  'Model produced invalid output',
  'This session is being continued from a previous conversation',
];

const MINOR_PREFIXES = [
  '继续', '好的', '好', '可以', '确认', '同意', '没问题', '行', 'ok', 'yes',
  '提交', 'push', 'git ', '清理', '删除', '按你的', '采用', '选', '1', '2', '3',
  '已关闭', '重启', '开始吧', '执行吧', '按方案', '下一步', '继续工作', '可以的',
];

// ---------------------------------------------------------------------------
// Cross-platform directory resolution (macOS / Windows / Linux)
// ---------------------------------------------------------------------------

function resolvePlatformDirs() {
  const plat = process.platform;
  let appData;
  let localAppData;
  if (plat === 'darwin') {
    appData = path.join(HOME, 'Library', 'Application Support');
    localAppData = appData;
  } else if (plat === 'win32') {
    appData = process.env.APPDATA || path.join(HOME, 'AppData', 'Roaming');
    localAppData = process.env.LOCALAPPDATA || path.join(HOME, 'AppData', 'Local');
  } else {
    appData = process.env.XDG_CONFIG_HOME || path.join(HOME, '.config');
    localAppData = process.env.XDG_DATA_HOME || path.join(HOME, '.local', 'share');
  }

  const dedupeExisting = (dirs) => {
    const seen = new Set();
    const out = [];
    for (const d of dirs) {
      if (!d) continue;
      const resolved = path.resolve(d);
      if (seen.has(resolved)) continue;
      seen.add(resolved);
      if (fs.existsSync(resolved)) out.push(resolved);
    }
    return out;
  };

  return {
    codexSessionsDirs: dedupeExisting([
      process.env.CODEX_HOME ? path.join(process.env.CODEX_HOME, 'sessions') : '',
      path.join(HOME, '.codex', 'sessions'),
    ]),
    antigravityRoots: [
      {
        agent: 'antigravity',
        dir: process.env.ANTIGRAVITY_HOME || path.join(HOME, '.gemini', 'antigravity'),
      },
      {
        agent: 'antigravity-cli',
        dir: path.join(HOME, '.gemini', 'antigravity-cli'),
      },
    ].filter((x) => fs.existsSync(x.dir)),
    claudeProjectsDirs: dedupeExisting([
      process.env.CLAUDE_CONFIG_DIR ? path.join(process.env.CLAUDE_CONFIG_DIR, 'projects') : '',
      path.join(HOME, '.claude', 'projects'),
    ]),
    workbuddyProjectsDirs: dedupeExisting([
      process.env.WORKBUDDY_HOME ? path.join(process.env.WORKBUDDY_HOME, 'projects') : '',
      path.join(HOME, '.workbuddy', 'projects'),
      path.join(appData, 'WorkBuddy', 'projects'),
    ]),
    dshSessionsDirs: dedupeExisting([
      process.env.DSH_HOME ? path.join(process.env.DSH_HOME, 'sessions') : '',
      path.join(HOME, '.dsh', 'sessions'),
      path.join(appData, '@deepseek-ai', 'dsh-desktop', 'sessions'),
      path.join(localAppData, '@deepseek-ai', 'dsh-desktop', 'sessions'),
    ]),
    doubaoDirs: dedupeExisting([
      process.env.DOUBAOWORK_DIR || '',
      path.join(HOME, 'DoubaoWork'),
      path.join(HOME, '.doubaowork'),
      path.join(HOME, '.doubao'),
      path.join(appData, 'DoubaoWork'),
      path.join(localAppData, 'DoubaoWork'),
      path.join(appData, 'Doubao'),
      path.join(localAppData, 'Doubao'),
    ]),
    cursorUserDirs: dedupeExisting([
      process.env.CURSOR_USER_DIR || '',
      path.join(appData, 'Cursor', 'User'),
      path.join(localAppData, 'Cursor', 'User'),
    ]),
    traeUserDirs: dedupeExisting([
      process.env.TRAE_USER_DIR || '',
      path.join(appData, 'Trae', 'User'),
      path.join(appData, 'Trae CN', 'User'),
      path.join(localAppData, 'Trae', 'User'),
      path.join(localAppData, 'Trae CN', 'User'),
    ]),
    orcaDbCandidates: dedupeExisting([
      process.env.ORCA_DB_PATH || '',
      path.join(appData, 'orca', 'orchestration.db'),
      path.join(localAppData, 'orca', 'orchestration.db'),
      path.join(HOME, '.orca', 'orchestration.db'),
    ]),
    agentsViewDbCandidates: dedupeExisting([
      process.env.AGENTSVIEW_DB_PATH || '',
      path.join(HOME, '.agentsview', 'sessions.db'),
      path.join(appData, 'agentsview', 'sessions.db'),
      path.join(localAppData, 'agentsview', 'sessions.db'),
    ]),
  };
}

// ---------------------------------------------------------------------------
// Utility helpers
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const opts = {
    url: '',
    since: '',
    until: '',
    cwdPrefix: process.env.MY_AI_LIFE_CWD_PREFIX || '',
    rebuild: false,
    force: false,
    dryRun: false,
    yes: false,
    reconfig: false,
    noAgentsView: false,
    agentsViewOnly: false,
    includeAgents: null,
    excludeAgents: null,
    includeRepos: null,
    excludeRepos: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--url' && argv[i + 1]) opts.url = argv[++i];
    else if (a === '--since' && argv[i + 1]) opts.since = argv[++i];
    else if (a === '--until' && argv[i + 1]) opts.until = argv[++i];
    else if (a === '--cwd-prefix' && argv[i + 1]) opts.cwdPrefix = argv[++i];
    else if (a === '--agents' && argv[i + 1]) opts.includeAgents = argv[++i].split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
    else if (a === '--exclude-agents' && argv[i + 1]) opts.excludeAgents = argv[++i].split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
    else if (a === '--repos' && argv[i + 1]) opts.includeRepos = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--exclude-repos' && argv[i + 1]) opts.excludeRepos = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--rebuild') {
      opts.rebuild = true;
      opts.force = true;
    } else if (a === '--force' || a === '-f') opts.force = true;
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--yes' || a === '-y') opts.yes = true;
    else if (a === '--config' || a === '-i') opts.reconfig = true;
    else if (a === '--no-agentsview') opts.noAgentsView = true;
    else if (a === '--agentsview-only') opts.agentsViewOnly = true;
  }
  return opts;
}

function loadPushedLedgerStore() {
  if (!fs.existsSync(PUSHED_LEDGER_PATH)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(PUSHED_LEDGER_PATH, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function getLocalPushedLedger(ledgerKey) {
  const store = loadPushedLedgerStore();
  const entry = store[ledgerKey] || {};
  return {
    turnIds: new Set(Array.isArray(entry.turnIds) ? entry.turnIds : []),
    orcaIds: new Set(Array.isArray(entry.orcaIds) ? entry.orcaIds : []),
    sessions: entry.sessions && typeof entry.sessions === 'object' ? entry.sessions : {},
    lastPushAt: entry.lastPushAt || '',
  };
}

function updateLocalPushedLedger(ledgerKey, { turns = [], orcaDispatches = [], sessionWatermarks = {} }) {
  const store = loadPushedLedgerStore();
  const prev = store[ledgerKey] || {};
  const turnIds = new Set(Array.isArray(prev.turnIds) ? prev.turnIds : []);
  const orcaIds = new Set(Array.isArray(prev.orcaIds) ? prev.orcaIds : []);
  const sessions = prev.sessions && typeof prev.sessions === 'object' ? { ...prev.sessions } : {};

  for (const t of turns) if (t?.id) turnIds.add(String(t.id));
  for (const o of orcaDispatches) if (o?.id) orcaIds.add(String(o.id));
  const nowStr = toCnStr(Date.now());
  for (const [sid, sw] of Object.entries(sessionWatermarks || {})) {
    sessions[sid] = {
      nativeMtime: Number(sw?.native_mtime || 0),
      messageCount: Number(sw?.message_count || 0),
      pushedAt: nowStr,
    };
  }

  store[ledgerKey] = {
    turnIds: [...turnIds],
    orcaIds: [...orcaIds],
    sessions,
    lastPushAt: nowStr,
  };
  try {
    fs.writeFileSync(PUSHED_LEDGER_PATH, JSON.stringify(store, null, 2), { mode: 0o600 });
  } catch {
    // ignore
  }
}

function todayCnDate() {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

function daysAgoCnDate(days) {
  return new Date(Date.now() + 8 * 3600 * 1000 - days * 86400 * 1000).toISOString().slice(0, 10);
}

function isValidDateStr(s) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(s || '').trim());
}

function loadAgentConfig() {
  if (!fs.existsSync(CONFIG_PATH)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveAgentConfig(patch) {
  const prev = loadAgentConfig();
  const next = { ...prev, ...patch };
  try {
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(next, null, 2), { mode: 0o600 });
  } catch {
    // ignore
  }
  return next;
}

async function askLine(promptText) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(promptText)).trim();
  } finally {
    rl.close();
  }
}

/**
 * Zero-dependency interactive multi-select checkbox menu (arrow keys + Space + 'a' + Enter).
 * Automatically falls back to numbered input on non-TTY / restricted terminals.
 */
async function promptMultiSelect(title, items, initialSelectedSet) {
  if (!items.length) return [];

  // Fallback for non-TTY terminals
  if (!process.stdin.isTTY || !process.stdout.isTTY || typeof process.stdin.setRawMode !== 'function') {
    console.log(`\n${title}`);
    items.forEach((it, idx) => {
      const mark = initialSelectedSet.has(it.value) ? '✓' : ' ';
      console.log(`  [${mark}] ${idx + 1}. ${it.label}${it.hint ? ` (${it.hint})` : ''}`);
    });
    const ans = await askLine('输入要保留的编号（逗号分隔，如 1,2,3；输入 all 全选；直接回车保持当前选择）: ');
    if (!ans) return items.filter((it) => initialSelectedSet.has(it.value)).map((it) => it.value);
    if (ans.toLowerCase() === 'all') return items.map((it) => it.value);
    const idxs = new Set(
      ans
        .split(/[,，\s]+/)
        .map((n) => Number(n) - 1)
        .filter((n) => Number.isInteger(n) && n >= 0 && n < items.length),
    );
    return items.filter((_, i) => idxs.has(i)).map((it) => it.value);
  }

  return new Promise((resolve) => {
    const selected = new Set(items.filter((it) => initialSelectedSet.has(it.value)).map((it) => it.value));
    let cursor = 0;
    let renderedLines = 0;

    const render = () => {
      if (renderedLines > 0) {
        process.stdout.write(`\x1b[${renderedLines}A\x1b[0J`);
      }
      const lines = [
        `${title}  (↑/↓移动 · 空格勾选 · a全选/反选 · 回车确认)`,
        ...items.map((it, idx) => {
          const pointer = idx === cursor ? '❯' : ' ';
          const box = selected.has(it.value) ? '[✓]' : '[ ]';
          const hint = it.hint ? `  \x1b[90m${it.hint}\x1b[0m` : '';
          return `${pointer} ${box} ${it.label}${hint}`;
        }),
      ];
      process.stdout.write(`${lines.join('\n')}\n`);
      renderedLines = lines.length;
    };

    const cleanup = () => {
      process.stdin.off('data', onKey);
      try {
        process.stdin.setRawMode(false);
      } catch {
        // ignore
      }
      process.stdin.pause();
    };

    const onKey = (buf) => {
      const s = buf.toString('utf8');
      if (s === '\u0003') {
        // Ctrl+C
        cleanup();
        console.log('\n已取消操作。');
        process.exit(0);
      } else if (s === '\r' || s === '\n') {
        cleanup();
        resolve(items.filter((it) => selected.has(it.value)).map((it) => it.value));
        return;
      } else if (s === '\x1b[A' || s === 'k') {
        cursor = (cursor - 1 + items.length) % items.length;
      } else if (s === '\x1b[B' || s === 'j') {
        cursor = (cursor + 1) % items.length;
      } else if (s === ' ') {
        const val = items[cursor].value;
        if (selected.has(val)) selected.delete(val);
        else selected.add(val);
      } else if (s === 'a' || s === 'A') {
        if (selected.size === items.length) selected.clear();
        else items.forEach((it) => selected.add(it.value));
      }
      render();
    };

    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on('data', onKey);
    render();
  });
}

function toMs(ts) {
  if (ts === null || ts === undefined || ts === '') return 0;
  if (typeof ts === 'number') {
    if (!Number.isFinite(ts) || ts <= 0) return 0;
    return ts > 1e12 ? ts : ts * 1000;
  }
  const num = Number(ts);
  if (/^\d{10,13}$/.test(String(ts).trim()) && Number.isFinite(num)) {
    return num > 1e12 ? num : num * 1000;
  }
  let s = String(ts).trim();
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(s)) {
    s = s.replace(' ', 'T') + '+00:00';
  }
  const ms = Date.parse(s);
  return Number.isNaN(ms) ? 0 : ms;
}

function toCnStr(ts) {
  const ms = toMs(ts);
  if (!ms) return '';
  const cn = new Date(ms + 8 * 3600 * 1000);
  return cn.toISOString().slice(0, 19).replace('T', ' ');
}

function isoWeekInfo(dateStr) {
  const [y, m, d] = dateStr.slice(0, 10).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const wd = (dt.getUTCDay() + 6) % 7;
  const mon = new Date(dt.getTime() - wd * 86400000);
  const sun = new Date(mon.getTime() + 6 * 86400000);
  const thursday = new Date(mon.getTime() + 3 * 86400000);
  const yearStart = new Date(Date.UTC(thursday.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((thursday.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return {
    isoWeek: `${thursday.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`,
    monday: mon.toISOString().slice(0, 10),
    sunday: sun.toISOString().slice(0, 10),
  };
}

function currentIsoWeek() {
  const cn = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  return isoWeekInfo(cn).isoWeek;
}

function fmtDuration(sec) {
  const s = Math.max(0, Math.floor(sec));
  if (s < 60) return `${s}秒`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}分钟`;
  const h = Math.floor(m / 60);
  const rm = m % 60;
  return rm ? `${h}小时${rm}分` : `${h}小时`;
}

function normalizeFsPath(rawPath) {
  let raw = String(rawPath || '').trim();
  if (!raw) return '';
  if (raw.startsWith('file://')) {
    try {
      raw = decodeURIComponent(raw.replace(/^file:\/\//, ''));
      if (/^\/[A-Za-z]:/.test(raw)) raw = raw.slice(1);
    } catch {
      raw = raw.replace(/^file:\/\//, '');
    }
  }
  let norm = raw.replace(/\\/g, '/').replace(/\/+/g, '/');
  if (norm.length > 1 && norm.endsWith('/')) norm = norm.slice(0, -1);
  return norm;
}

function matchesCwdPrefix(rawPath, prefix) {
  const normPrefix = normalizeFsPath(prefix);
  if (!normPrefix) return true;
  const normPath = normalizeFsPath(rawPath);
  if (!normPath) return false;
  if (process.platform === 'win32') {
    const pLow = normPath.toLowerCase();
    const prefLow = normPrefix.toLowerCase();
    return pLow === prefLow || pLow.startsWith(`${prefLow}/`);
  }
  return normPath === normPrefix || normPath.startsWith(`${normPrefix}/`);
}

function normalizeRepoName(rawPathOrProject) {
  let raw = String(rawPathOrProject || '').trim();
  if (!raw) return 'general';
  if (raw.startsWith('file://')) {
    try {
      raw = decodeURIComponent(raw.replace(/^file:\/\//, ''));
      if (/^\/[A-Za-z]:/.test(raw)) raw = raw.slice(1);
    } catch {
      raw = raw.replace(/^file:\/\//, '');
    }
  }
  const norm = raw.replace(/\\/g, '/');
  // Fold `<repo>-worktrees/<branch>` to `<repo>`
  const wtMatch = norm.match(/([^/]+)-worktrees(?:\/|$)/);
  if (wtMatch) return wtMatch[1];
  // Fold `orca-workspaces/<repo>/<animal>` to `<repo>`
  const orcaWt = norm.match(/orca-workspaces\/([^/]+)(?:\/|$)/);
  if (orcaWt) return orcaWt[1];
  const parts = norm.split('/').filter(Boolean);
  const base = parts[parts.length - 1] || 'general';
  return base.replace(/^\.+/, '') || 'general';
}

function decodeEncodedProjectDir(dirName) {
  let s = String(dirName || '').replace(/^--+|--+$/g, '');
  if (!s) return 'general';
  const parts = s.split('-').filter(Boolean);
  return parts[parts.length - 1] || s;
}

function cleanUserPrompt(raw) {
  if (!raw) return '';
  let s = String(raw).trim();
  const ur = s.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/);
  if (ur) s = ur[1].trim();
  s = s.replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, '').trim();
  s = s.replace(/<environment_context>[\s\S]*?<\/environment_context>/g, '').trim();
  s = s.replace(/<collaboration_mode>[\s\S]*?<\/collaboration_mode>/g, '').trim();
  if (s.includes('<codex_internal_context')) {
    const gm = s.match(/User set the goal:\s*"([\s\S]*?)"\s*User set goal status/);
    s = gm ? gm[1].trim() : s.replace(/<codex_internal_context[\s\S]*?<\/codex_internal_context>/g, '').trim();
  }
  for (const p of NOISE_PREFIXES) {
    if (s.startsWith(p)) return '';
  }
  if (
    s.slice(0, 120).toLowerCase().includes('[orca]') &&
    (s.slice(0, 250).toLowerCase().includes('dispatch') || s.slice(0, 250).toLowerCase().includes('worker_done'))
  ) {
    return '';
  }
  if (s.slice(0, 120).includes('Task ID:') && s.slice(0, 250).includes('Dispatch ID:')) return '';
  if (s.startsWith('{') && s.endsWith('}') && s.length < 400) return '';
  return s.trim();
}

function parseQuestionReply(prompt) {
  if (!prompt.includes('<send_user_message_question_reply>')) return null;
  const m = prompt.match(/<send_user_message_question_reply>\s*([\s\S]*?)\s*<\/send_user_message_question_reply>/);
  if (!m) return null;
  try {
    const arr = JSON.parse(m[1].trim());
    if (Array.isArray(arr) && arr.length) {
      const shortAns = arr.map((it) => String(it.answer || '').trim()).filter(Boolean).join('；');
      const full = arr
        .map((it) => `【AI 提问】${String(it.question || '').trim()}\n【人类选择/回复】${String(it.answer || '').trim()}`)
        .join('\n\n');
      return { full, shortAns };
    }
  } catch {
    // ignore
  }
  return null;
}

function cleanPlain(text) {
  return text
    .replace(/```[\s\S]*?```/g, ' [代码块] ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/[#*_>]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function makeTitle(prompt, qaShort) {
  if (qaShort) return `确认回复：${qaShort}`.slice(0, 54);
  const c = cleanPlain(prompt);
  for (const sep of ['。', '；', '\n', '？', '！']) {
    const idx = c.indexOf(sep, 14);
    if (idx !== -1 && idx <= 58) return c.slice(0, idx);
  }
  return c.length > 52 ? `${c.slice(0, 52)}…` : c || '人工指令';
}

function makeOutline(prompt, qaShort) {
  if (qaShort) return `回答 AI 确认：${qaShort}`.slice(0, 96);
  const oneLine = prompt.replace(/\s+/g, ' ').trim();
  if (oneLine.length < 100) return oneLine;
  const c = cleanPlain(prompt);
  for (const sep of ['。', '；', '！', '？']) {
    const idx = c.indexOf(sep, 40);
    if (idx !== -1 && idx <= 125) return c.slice(0, idx + 1);
  }
  return `${c.slice(0, 105)}…`;
}

function classifyWorkType(prompt, title) {
  const t = `${prompt} ${title}`.toLowerCase();
  if (/压测|k6|性能|并发|缓存|cdn|延迟|瓶颈/.test(t)) return '性能优化';
  if (/复审|审阅|审计|review|检查代码|复核|核查/.test(t)) return '代码审核';
  if (/架构|重构|解耦|迁移|裁剪|脚手架|对齐|分层|saas|多租户/.test(t)) return '架构优化';
  if (/修复|bug|缺陷|问题包|报错|失败|修一下|返修/.test(t)) return '缺陷修复';
  if (/e2e|测试|验收|单测|集成测试|复测|vitest|覆盖度/.test(t)) return '测试验收';
  if (/skill|规范|worktree|插件|hooks|记忆|文档|模板|门禁/.test(t)) return '工程规范与工具';
  if (/计划|规划|prd|原型|方案|需求|设计|分析|分享|复盘/.test(t)) return '需求与规划';
  return '功能实现';
}

function extractTextFromBlocks(content) {
  if (!content) return '';
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    const parts = [];
    for (const block of content) {
      if (!block) continue;
      if (typeof block === 'string') {
        parts.push(block);
      } else if (typeof block === 'object') {
        const btype = String(block.type || '');
        if (btype === 'tool_result' || btype === 'tool_use' || btype === 'thinking' || btype === 'reasoning') continue;
        if (typeof block.text === 'string' && block.text.trim()) parts.push(block.text);
        else if (typeof block.content === 'string' && block.content.trim()) parts.push(block.content);
      }
    }
    return parts.join('\n').trim();
  }
  if (typeof content === 'object' && typeof content.text === 'string') {
    return content.text.trim();
  }
  return '';
}

function walkFiles(dir, predicate, out = [], maxDepth = 6, depth = 0) {
  if (!fs.existsSync(dir) || depth > maxDepth) return out;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'Cache' || entry.name === 'Code Cache') {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, predicate, out, maxDepth, depth + 1);
    } else if (predicate(full, entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function readPossiblyZstdText(fp) {
  if (fp.endsWith('.zstd') || fp.endsWith('.zst')) {
    const buf = fs.readFileSync(fp);
    if (typeof zlib.zstdDecompressSync === 'function') {
      return zlib.zstdDecompressSync(buf).toString('utf8');
    }
    // Fallback to zstd CLI on Node 22.5~23.x
    try {
      return execFileSync('zstd', ['-dc', fp], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      return '';
    }
  }
  return fs.readFileSync(fp, 'utf8');
}

function shortHash(str) {
  return crypto.createHash('sha1').update(String(str)).digest('hex').slice(0, 8);
}

function agentPrefix(agent) {
  const map = {
    codex: 'cod',
    antigravity: 'ant',
    'antigravity-cli': 'ant',
    claude: 'cla',
    workbuddy: 'wor',
    'deepseek-harness': 'dsh',
    'deepseek-harness-desktop': 'dsh',
    doubaowork: 'dbw',
    cursor: 'cur',
    trae: 'tra',
  };
  return map[agent] || agent.slice(0, 3);
}

let activeEndCn = '';
let turnFilterStats = { outOfRange: 0, sealed: 0, minDate: '', maxDate: '' };

function resetTurnFilterStats() {
  turnFilterStats = { outOfRange: 0, sealed: 0, minDate: '', maxDate: '' };
}

function buildTurnRecords(rawTurns, meta, startCn, sealedWeeks, weeksMap, seenTurnIds) {
  const out = [];
  const curWk = currentIsoWeek();
  const pref = agentPrefix(meta.agent);
  const shortSid = meta.shortId || shortHash(meta.sessionId);

  rawTurns.forEach((t, idx) => {
    if (!t.time) return;
    const dStr = t.time.slice(0, 10);
    if (dStr) {
      if (!turnFilterStats.minDate || dStr < turnFilterStats.minDate) turnFilterStats.minDate = dStr;
      if (!turnFilterStats.maxDate || dStr > turnFilterStats.maxDate) turnFilterStats.maxDate = dStr;
    }
    if (t.time < startCn || (activeEndCn && t.time > activeEndCn)) {
      turnFilterStats.outOfRange += 1;
      return;
    }
    const wkInfo = isoWeekInfo(t.time);
    if (sealedWeeks.has(wkInfo.isoWeek)) {
      turnFilterStats.sealed += 1;
      return;
    }

    const turnId = `${pref}:${shortSid}:t${idx}`;
    if (seenTurnIds.has(turnId)) return;
    seenTurnIds.add(turnId);

    weeksMap.set(wkInfo.isoWeek, {
      iso_week: wkInfo.isoWeek,
      monday: wkInfo.monday,
      sunday: wkInfo.sunday,
      sealed: wkInfo.isoWeek < curWk,
    });

    const qa = parseQuestionReply(t.prompt);
    const displayPrompt = qa ? qa.full : t.prompt;
    const qaShort = qa ? qa.shortAns : null;
    const outs = (t.outputs || []).filter((o) => o && o.trim());
    let finalOut = outs[outs.length - 1] || '';
    if (outs.length >= 2 && finalOut.length < 180) {
      finalOut = `${outs[outs.length - 2]}\n\n---\n\n${finalOut}`;
    }
    const startMs = Date.parse(t.time.replace(' ', 'T') + '+08:00');
    const endMs = Date.parse((t.endTime || t.time).replace(' ', 'T') + '+08:00');
    const durSec = Number.isFinite(startMs) && Number.isFinite(endMs) ? Math.max(0, Math.floor((endMs - startMs) / 1000)) : 0;

    const isRoutine =
      Boolean(qa) ||
      (displayPrompt.length < 42 && MINOR_PREFIXES.some((p) => displayPrompt.toLowerCase().startsWith(p))) ||
      (displayPrompt.length < 28 && durSec < 240);
    const isMajor = !isRoutine && (durSec >= 480 || (t.toolCalls || 0) >= 12 || finalOut.length >= 3500 || displayPrompt.length >= 120);
    const title = makeTitle(displayPrompt, qaShort);

    out.push({
      id: turnId,
      session_id: meta.sessionId,
      repo: meta.repo,
      agent: meta.agent,
      mode: meta.mode,
      iso_week: wkInfo.isoWeek,
      time: t.time,
      end_time: t.endTime || t.time,
      duration: fmtDuration(durSec),
      duration_sec: durSec,
      importance: isMajor ? 'major' : 'minor',
      is_raw_prompt_nav: !qa && displayPrompt.replace(/\s+/g, ' ').length < 100,
      outline_text: makeOutline(displayPrompt, qaShort),
      title,
      prompt: displayPrompt,
      output: finalOut.slice(0, 14000),
      prompt_chars: displayPrompt.length,
      output_chars: finalOut.length,
      tool_calls: t.toolCalls || 0,
      work_type: classifyWorkType(displayPrompt, title),
    });
  });

  return out;
}

// ---------------------------------------------------------------------------
// Adapter 1: Codex (~/.codex/sessions/**/*.jsonl)
// ---------------------------------------------------------------------------

function parseCodexSessionFile(fp) {
  let stat;
  try {
    stat = fs.statSync(fp);
  } catch {
    return null;
  }
  const mtime = Math.floor(stat.mtimeMs / 1000);
  const baseUuid = (path.basename(fp).match(UUID_RE)?.[0] || '').toLowerCase();

  let sessionUuid = baseUuid;
  let cwd = '';
  let parentThreadId = '';
  let startedMs = 0;
  let endedMs = 0;
  let prevMs = 0;
  let activeSec = 0;
  let inTok = 0;
  let cacheTok = 0;
  let outTok = 0;
  let totTok = 0;
  let msgCount = 0;
  let toolCalls = 0;
  const turns = [];
  let cur = null;

  let text;
  try {
    text = fs.readFileSync(fp, 'utf8');
  } catch {
    return null;
  }

  for (const ln of text.split('\n')) {
    if (!ln.trim()) continue;
    let obj;
    try {
      obj = JSON.parse(ln);
    } catch {
      continue;
    }
    const ms = toMs(obj.timestamp);
    if (ms) {
      if (!startedMs || ms < startedMs) startedMs = ms;
      if (ms > endedMs) endedMs = ms;
      if (prevMs && ms >= prevMs && ms - prevMs <= 600_000) activeSec += (ms - prevMs) / 1000;
      prevMs = ms;
    }

    const otype = obj.type;
    const payload = obj.payload || {};

    if (otype === 'session_meta') {
      if (payload.id && !sessionUuid) sessionUuid = String(payload.id).toLowerCase();
      if (payload.cwd && !cwd) cwd = String(payload.cwd);
      const src = payload.source;
      if (src && typeof src === 'object' && src.subagent?.thread_spawn?.parent_thread_id) {
        parentThreadId = String(src.subagent.thread_spawn.parent_thread_id).toLowerCase();
      }
      if (payload.timestamp && !startedMs) startedMs = toMs(payload.timestamp);
    } else if (otype === 'event_msg') {
      const etype = payload.type;
      if (etype === 'token_count') {
        const tu = payload.info?.total_token_usage;
        if (tu) {
          inTok = Math.max(inTok, Number(tu.input_tokens || 0));
          cacheTok = Math.max(cacheTok, Number(tu.cached_input_tokens || 0));
          outTok = Math.max(outTok, Number(tu.output_tokens || 0));
          totTok = Math.max(totTok, Number(tu.total_tokens || 0));
        }
      } else if (etype === 'user_message') {
        msgCount += 1;
        const msg = cleanUserPrompt(payload.message || '');
        if (msg) {
          const clipped = msg.slice(0, 6000);
          if (!cur || cur.prompt !== clipped) {
            if (cur) turns.push(cur);
            const cn = toCnStr(ms);
            cur = { time: cn, endTime: cn, prompt: clipped, outputs: [], toolCalls: 0 };
          }
        }
      } else if (etype === 'agent_message') {
        msgCount += 1;
        const txt = String(payload.message || '').trim();
        if (txt && cur) {
          cur.outputs.push(txt.slice(0, 14000));
          if (ms) cur.endTime = toCnStr(ms);
        }
      }
    } else if (otype === 'response_item') {
      const rtype = payload.type;
      if (rtype === 'function_call' || rtype === 'custom_tool_call') {
        toolCalls += 1;
        msgCount += 1;
        if (cur) cur.toolCalls += 1;
      } else if (rtype === 'message' && payload.role === 'user') {
        msgCount += 1;
        const msg = cleanUserPrompt(extractTextFromBlocks(payload.content));
        if (msg) {
          const clipped = msg.slice(0, 6000);
          if (!cur || cur.prompt !== clipped) {
            if (cur) turns.push(cur);
            const cn = toCnStr(ms);
            cur = { time: cn, endTime: cn, prompt: clipped, outputs: [], toolCalls: 0 };
          }
        }
      } else if (rtype === 'message' && payload.role === 'assistant' && cur) {
        msgCount += 1;
        const txt = extractTextFromBlocks(payload.content);
        if (txt && (!cur.outputs.length || cur.outputs[cur.outputs.length - 1] !== txt.slice(0, 14000))) {
          cur.outputs.push(txt.slice(0, 14000));
          if (ms) cur.endTime = toCnStr(ms);
        }
      }
    }
  }
  if (cur) turns.push(cur);

  if (!sessionUuid) sessionUuid = shortHash(fp);
  return {
    uuid: sessionUuid,
    sessionId: `codex:${sessionUuid}`,
    parentUuid: parentThreadId,
    cwd,
    repo: normalizeRepoName(cwd),
    startedCn: toCnStr(startedMs),
    endedCn: toCnStr(endedMs || startedMs),
    mtime,
    msgCount,
    toolCalls,
    turns,
    inputTokens: inTok,
    cachedTokens: cacheTok,
    outputTokens: outTok,
    totalTokens: totTok || inTok + outTok,
    activeMin: Math.round((activeSec / 60) * 10) / 10,
  };
}

function collectCodex(dirs, ctx) {
  const files = [];
  for (const d of dirs) walkFiles(d, (_, name) => name.endsWith('.jsonl'), files);
  if (!files.length) return { codexDirect: [], codexSub: [] };

  const parsed = [];
  const seenFileUuid = new Set();
  for (const fp of files) {
    const info = parseCodexSessionFile(fp);
    if (!info) continue;
    if (seenFileUuid.has(info.uuid)) continue;
    seenFileUuid.add(info.uuid);
    if (info.endedCn && info.endedCn < ctx.startCn && info.startedCn < ctx.startCn) continue;
    parsed.push(info);
  }

  const childrenByParent = new Map();
  const topSessions = [];
  for (const s of parsed) {
    if (s.parentUuid) {
      const arr = childrenByParent.get(s.parentUuid) || [];
      arr.push(s);
      childrenByParent.set(s.parentUuid, arr);
    } else {
      topSessions.push(s);
    }
  }

  const codexDirect = [];
  const codexSub = [];

  for (const s of topSessions) {
    if (!ctx.matchesCwd(s.cwd)) continue;
    if (!ctx.claimSession(s.sessionId, s.uuid)) continue;
    ctx.registerProject(s.repo, s.cwd);

    const children = childrenByParent.get(s.uuid) || [];
    const mode = children.length > 0 ? 'subagent' : 'direct';

    const cMsgs = children.reduce((a, c) => a + c.msgCount, 0);
    const cMin = Math.round(children.reduce((a, c) => a + c.activeMin, 0) * 10) / 10;
    const cTok = children.reduce((a, c) => a + c.totalTokens, 0);
    const cIn = children.reduce((a, c) => a + c.inputTokens, 0);
    const cCache = children.reduce((a, c) => a + c.cachedTokens, 0);
    const cOut = children.reduce((a, c) => a + c.outputTokens, 0);

    const effRec = {
      id: s.uuid.slice(0, 8),
      repo: s.repo,
      mode,
      started_cn: s.startedCn,
      ended_cn: s.endedCn,
      title: makeTitle(s.turns[0]?.prompt || s.uuid),
      user_turns: s.turns.length,
      child_count: children.length,
      parent_msgs: s.msgCount,
      child_msgs: cMsgs,
      total_msgs: s.msgCount + cMsgs,
      parent_active_min: s.activeMin,
      child_active_min: cMin,
      total_active_min: Math.round((s.activeMin + cMin) * 10) / 10,
      has_native_tokens: s.totalTokens > 0 || cTok > 0,
      parent_tokens: s.totalTokens,
      parent_input_tokens: s.inputTokens,
      parent_cached_tokens: s.cachedTokens,
      parent_output_tokens: s.outputTokens,
      child_tokens: cTok,
      child_input_tokens: cIn,
      child_cached_tokens: cCache,
      child_output_tokens: cOut,
      total_tokens: s.totalTokens + cTok,
    };
    if (mode === 'subagent') codexSub.push(effRec);
    else codexDirect.push(effRec);

    if (ctx.isUnchanged(s.sessionId, s.msgCount, s.mtime)) {
      ctx.skippedUnchanged += 1;
      continue;
    }

    const turns = buildTurnRecords(
      s.turns,
      { sessionId: s.sessionId, shortId: s.uuid.slice(0, 8), repo: s.repo, agent: 'codex', mode },
      ctx.startCn,
      ctx.sealedWeeks,
      ctx.weeksMap,
      ctx.seenTurnIds,
    );
    ctx.turnsToPush.push(...turns);
    ctx.recordWatermark(s.sessionId, {
      repo: s.repo,
      agent: 'codex',
      mode,
      child_count: children.length,
      started_cn: s.startedCn,
      ended_cn: s.endedCn,
      message_count: s.msgCount,
      extracted_turns: s.turns.length,
      native_mtime: s.mtime,
    });
  }

  return { codexDirect, codexSub };
}

// ---------------------------------------------------------------------------
// Adapter 2: Antigravity & Antigravity CLI (~/.gemini/antigravity*)
// ---------------------------------------------------------------------------

function parseAntigravityTranscript(tf, startMs) {
  let stat;
  try {
    stat = fs.statSync(tf);
  } catch {
    return null;
  }
  const mtime = Math.floor(stat.mtimeMs / 1000);
  let text;
  try {
    text = fs.readFileSync(tf, 'utf8');
  } catch {
    return null;
  }

  let orchTok = 0;
  let workTok = 0;
  let proseTok = 0;
  let orchSteps = 0;
  let workSteps = 0;
  let orchSec = 0;
  let workSec = 0;
  let totalIn = 0;
  let totalCache = 0;
  let totalOut = 0;
  let boardWakes = 0;
  let firstPrompt = '';
  let firstMs = 0;
  let lastMs = 0;
  let prevMs = 0;
  let prevCat = '';
  let lineCount = 0;
  const childIds = new Set();
  const turns = [];
  let cur = null;

  for (const ln of text.split('\n')) {
    if (!ln.trim()) continue;
    lineCount += 1;
    let s;
    try {
      s = JSON.parse(ln);
    } catch {
      continue;
    }
    const ms = toMs(s.created_at);
    const st = s.type;
    const content = String(s.content || '');

    if (ms) {
      if (!firstMs || ms < firstMs) firstMs = ms;
      if (ms > lastMs) lastMs = ms;
    }

    if (st === 'USER_INPUT') {
      if (content.includes('[board]') || content.includes('[swarm]')) {
        boardWakes += 1;
      } else {
        const cleaned = cleanUserPrompt(content);
        if (cleaned) {
          if (!firstPrompt) firstPrompt = cleaned.slice(0, 200);
          if (cur) turns.push(cur);
          const cn = toCnStr(ms);
          cur = { time: cn, endTime: cn, prompt: cleaned.slice(0, 6000), outputs: [], toolCalls: 0 };
        }
      }
    } else if (st === 'GENERIC' && content.includes('conversationId')) {
      for (const m of content.matchAll(/"conversationId"\s*:\s*"([0-9a-f-]{36})"/gi)) {
        childIds.add(m[1].toLowerCase());
      }
    } else if (st === 'PLANNER_RESPONSE') {
      const tcs = Array.isArray(s.tool_calls) ? s.tool_calls : [];
      if (cur) {
        cur.toolCalls += tcs.length;
        const txt = String(s.response || s.content || '').trim();
        if (txt) cur.outputs.push(txt.slice(0, 14000));
        if (ms) cur.endTime = toCnStr(ms);
      }

      if (!startMs || !ms || ms >= startMs) {
        const it = Number(s.input_tokens || 0);
        const ct = Number(s.cache_read_tokens || 0);
        const ot = Number(s.output_tokens || 0);
        const tot = it + ct + ot;
        totalIn += it;
        totalCache += ct;
        totalOut += ot;
        const names = tcs.map((tc) => String(tc?.name || '')).filter(Boolean);
        let cat = 'prose';
        if (!names.length) {
          proseTok += tot;
        } else if (
          names.every((n) => ORCH_TOOLS.has(n)) ||
          names.some((n) => n === 'swarm' || n === 'invoke_subagent' || n === 'send_message')
        ) {
          cat = 'orch';
          orchTok += tot;
          orchSteps += 1;
        } else {
          cat = 'work';
          workTok += tot;
          workSteps += 1;
        }
        if (ms && prevMs && ms >= prevMs && ms - prevMs <= 600_000) {
          if (cat === 'orch') orchSec += (ms - prevMs) / 1000;
          else workSec += (ms - prevMs) / 1000;
        }
        prevCat = cat;
      }
    } else if (ms && prevMs && prevCat && ms >= prevMs && ms - prevMs <= 600_000) {
      if (prevCat === 'orch') orchSec += (ms - prevMs) / 1000;
      else workSec += (ms - prevMs) / 1000;
    }

    if (ms) prevMs = ms;
  }
  if (cur) turns.push(cur);

  return {
    mtime,
    lineCount,
    firstCn: toCnStr(firstMs),
    lastCn: toCnStr(lastMs || firstMs),
    firstPrompt,
    turns,
    childIds: [...childIds],
    boardWakes,
    orchTok,
    workTok,
    proseTok,
    orchSteps,
    workSteps,
    totalTokens: totalIn + totalCache + totalOut,
    cacheTokens: totalCache,
    orchMin: Math.round((orchSec / 60) * 10) / 10,
    workMin: Math.round((workSec / 60) * 10) / 10,
  };
}

function collectAntigravity(roots, ctx) {
  const swarmSessions = [];
  const singleSessions = [];
  const startMs = toMs(`${ctx.since}T00:00:00Z`);

  for (const root of roots) {
    const summaryMap = new Map();
    const childrenByParent = new Map();
    const sumDbPath = path.join(root.dir, 'conversation_summaries.db');
    if (fs.existsSync(sumDbPath)) {
      try {
        const db = new DatabaseSync(sumDbPath, { readOnly: true });
        const rows = db
          .prepare(
            `SELECT conversation_id, title, step_count, last_modified_time, workspace_uris, parent_conversation_id
             FROM conversation_summaries`,
          )
          .all();
        for (const r of rows) {
          const cid = String(r.conversation_id || '').toLowerCase();
          if (!cid) continue;
          let wsUri = '';
          let wsUris = [];
          if (r.workspace_uris) {
            try {
              const parsed = JSON.parse(String(r.workspace_uris));
              if (Array.isArray(parsed) && parsed.length) {
                wsUris = parsed.map((u) => String(u || '')).filter(Boolean);
                wsUri = wsUris[0] || '';
              } else if (typeof parsed === 'string') {
                wsUri = parsed;
                wsUris = [parsed];
              }
            } catch {
              wsUris = String(r.workspace_uris)
                .split(',')
                .map((u) => u.trim())
                .filter(Boolean);
              wsUri = wsUris[0] || '';
            }
          }
          const parentId = r.parent_conversation_id ? String(r.parent_conversation_id).toLowerCase() : '';
          summaryMap.set(cid, {
            cid,
            title: String(r.title || ''),
            stepCount: Number(r.step_count || 0),
            lastModifiedCn: toCnStr(r.last_modified_time),
            wsUri,
            wsUris,
            parentId,
          });
          if (parentId) {
            const arr = childrenByParent.get(parentId) || [];
            arr.push(cid);
            childrenByParent.set(parentId, arr);
          }
        }
        db.close();
      } catch {
        // DB may be locked or absent on some installs; fall back to brain/ scan
      }
    }

    const brainDir = path.join(root.dir, 'brain');
    const transcriptByCid = new Map();
    if (fs.existsSync(brainDir)) {
      let dirs;
      try {
        dirs = fs.readdirSync(brainDir, { withFileTypes: true });
      } catch {
        dirs = [];
      }
      for (const e of dirs) {
        if (!e.isDirectory()) continue;
        const cid = e.name.toLowerCase();
        const tf = path.join(brainDir, e.name, '.system_generated', 'logs', 'transcript.jsonl');
        if (fs.existsSync(tf)) transcriptByCid.set(cid, tf);
      }
    }

    // Parse all available transcripts in this root
    const parsedByCid = new Map();
    for (const [cid, tf] of transcriptByCid.entries()) {
      const p = parseAntigravityTranscript(tf, startMs);
      if (p) parsedByCid.set(cid, p);
    }

    // Also link parent->child discovered via transcript tool calls
    const knownChildren = new Set();
    for (const [pid, arr] of childrenByParent.entries()) {
      for (const c of arr) knownChildren.add(c);
    }
    for (const [cid, p] of parsedByCid.entries()) {
      for (const ch of p.childIds) {
        if (ch !== cid) {
          knownChildren.add(ch);
          const arr = childrenByParent.get(cid) || [];
          if (!arr.includes(ch)) arr.push(ch);
          childrenByParent.set(cid, arr);
        }
      }
    }

    for (const [cid, p] of parsedByCid.entries()) {
      if (knownChildren.has(cid)) continue; // skip worker/subagent conversations as top-level
      const meta = summaryMap.get(cid);
      const lastCn = p.lastCn || meta?.lastModifiedCn || '';
      if (lastCn && lastCn < ctx.startCn && (!p.firstCn || p.firstCn < ctx.startCn)) continue;

      const wsCandidates = meta?.wsUris?.length ? meta.wsUris : meta?.wsUri ? [meta.wsUri] : [];
      let wsUri = wsCandidates[0] || '';
      if (ctx.cwdPrefix) {
        const matched = wsCandidates.find((u) => ctx.matchesCwd(u));
        if (!matched) continue;
        wsUri = matched;
      }

      const sessionId = `${root.agent}:${cid}`;
      if (!ctx.claimSession(sessionId, cid)) continue;

      const repo = normalizeRepoName(wsUri);
      ctx.registerProject(repo, wsUri.replace(/^file:\/\//, ''));

      const childCids = (childrenByParent.get(cid) || []).filter((x) => x !== cid);
      const mode = childCids.length > 0 ? 'swarm' : 'single';

      // Efficiency metrics for Antigravity Swarm vs Single
      if (p.totalTokens > 0) {
        const workers = childCids.map((id) => parsedByCid.get(id)).filter((w) => w && w.totalTokens > 0);
        const totOrch = p.orchTok + workers.reduce((a, w) => a + w.orchTok, 0);
        const totWork = p.workTok + p.proseTok + workers.reduce((a, w) => a + w.workTok + w.proseTok, 0);
        const totTok = p.totalTokens + workers.reduce((a, w) => a + w.totalTokens, 0);
        const totCache = p.cacheTokens + workers.reduce((a, w) => a + w.cacheTokens, 0);
        const orchMin = Math.round((p.orchMin + workers.reduce((a, w) => a + w.orchMin, 0)) * 10) / 10;
        const workMin = Math.round((p.workMin + workers.reduce((a, w) => a + w.workMin, 0)) * 10) / 10;

        const rec = {
          id: cid.slice(0, 8),
          repo,
          label: meta?.title || makeTitle(p.firstPrompt || cid.slice(0, 8)),
          date: (p.firstCn || lastCn).slice(0, 10),
          worker_count: workers.length,
          board_wakes: p.boardWakes,
          coord_tokens_m: Math.round((p.totalTokens / 1e6) * 1000) / 1000,
          worker_tokens_m: Math.round((workers.reduce((a, w) => a + w.totalTokens, 0) / 1e6) * 1000) / 1000,
          orch_tokens_m: Math.round((totOrch / 1e6) * 1000) / 1000,
          work_tokens_m: Math.round((totWork / 1e6) * 1000) / 1000,
          total_tokens_m: Math.round((totTok / 1e6) * 1000) / 1000,
          orch_pct: totTok ? Math.round((totOrch / totTok) * 1000) / 10 : 0,
          cache_hit_pct: totTok ? Math.round((totCache / totTok) * 1000) / 10 : 0,
          orch_min: orchMin,
          work_min: workMin,
          total_min: Math.round((orchMin + workMin) * 10) / 10,
        };
        if (workers.length > 0 || p.orchSteps >= 3) swarmSessions.push(rec);
        else singleSessions.push(rec);
      }

      const msgCount = Math.max(meta?.stepCount || 0, p.lineCount);
      if (ctx.isUnchanged(sessionId, msgCount, p.mtime)) {
        ctx.skippedUnchanged += 1;
        continue;
      }

      const turns = buildTurnRecords(
        p.turns,
        { sessionId, shortId: cid.slice(0, 8), repo, agent: root.agent, mode },
        ctx.startCn,
        ctx.sealedWeeks,
        ctx.weeksMap,
        ctx.seenTurnIds,
      );
      ctx.turnsToPush.push(...turns);
      ctx.recordWatermark(sessionId, {
        repo,
        agent: root.agent,
        mode,
        child_count: childCids.length,
        started_cn: p.firstCn,
        ended_cn: lastCn,
        message_count: msgCount,
        extracted_turns: p.turns.length,
        native_mtime: p.mtime,
      });
    }
  }

  swarmSessions.sort((a, b) => b.total_tokens_m - a.total_tokens_m);
  return { swarmSessions, singleSessions };
}

// ---------------------------------------------------------------------------
// Adapter 3: Claude Code (~/.claude/projects/**/*.jsonl)
// ---------------------------------------------------------------------------

function collectClaudeCode(dirs, ctx) {
  const files = [];
  for (const d of dirs) walkFiles(d, (_, name) => name.endsWith('.jsonl'), files);

  for (const fp of files) {
    let stat;
    try {
      stat = fs.statSync(fp);
    } catch {
      continue;
    }
    const mtime = Math.floor(stat.mtimeMs / 1000);
    const rawUuid = (path.basename(fp, '.jsonl').match(UUID_RE)?.[0] || path.basename(fp, '.jsonl')).toLowerCase();
    const sessionId = `claude:${rawUuid}`;

    let text;
    try {
      text = fs.readFileSync(fp, 'utf8');
    } catch {
      continue;
    }

    let cwd = '';
    let isSidechain = false;
    let firstMs = 0;
    let lastMs = 0;
    let msgCount = 0;
    const turns = [];
    let cur = null;

    for (const ln of text.split('\n')) {
      if (!ln.trim()) continue;
      let o;
      try {
        o = JSON.parse(ln);
      } catch {
        continue;
      }
      if (o.isSidechain === true) isSidechain = true;
      if (o.cwd && !cwd) cwd = String(o.cwd);
      const ms = toMs(o.timestamp);
      if (ms) {
        if (!firstMs || ms < firstMs) firstMs = ms;
        if (ms > lastMs) lastMs = ms;
      }

      if (o.type === 'user' && o.message) {
        msgCount += 1;
        const txt = cleanUserPrompt(extractTextFromBlocks(o.message.content));
        if (txt) {
          if (cur) turns.push(cur);
          const cn = toCnStr(ms);
          cur = { time: cn, endTime: cn, prompt: txt.slice(0, 6000), outputs: [], toolCalls: 0 };
        }
      } else if (o.type === 'assistant' && o.message && cur) {
        msgCount += 1;
        const blocks = Array.isArray(o.message.content) ? o.message.content : [];
        for (const b of blocks) {
          if (b && b.type === 'tool_use') cur.toolCalls += 1;
        }
        const txt = extractTextFromBlocks(o.message.content);
        if (txt) {
          cur.outputs.push(txt.slice(0, 14000));
          if (ms) cur.endTime = toCnStr(ms);
        }
      }
    }
    if (cur) turns.push(cur);
    if (isSidechain || !turns.length) continue;

    const startedCn = toCnStr(firstMs);
    const endedCn = toCnStr(lastMs || firstMs);
    if (endedCn && endedCn < ctx.startCn && startedCn < ctx.startCn) continue;

    if (!ctx.matchesCwd(cwd)) continue;
    if (!ctx.claimSession(sessionId, rawUuid)) continue;
    const repo = cwd ? normalizeRepoName(cwd) : decodeEncodedProjectDir(path.basename(path.dirname(fp)));
    ctx.registerProject(repo, cwd);

    if (ctx.isUnchanged(sessionId, msgCount, mtime) || ctx.isUnchanged(rawUuid, msgCount, mtime)) {
      ctx.skippedUnchanged += 1;
      continue;
    }

    const built = buildTurnRecords(
      turns,
      { sessionId, shortId: rawUuid.slice(0, 8), repo, agent: 'claude', mode: 'single' },
      ctx.startCn,
      ctx.sealedWeeks,
      ctx.weeksMap,
      ctx.seenTurnIds,
    );
    ctx.turnsToPush.push(...built);
    ctx.recordWatermark(sessionId, {
      repo,
      agent: 'claude',
      mode: 'single',
      child_count: 0,
      started_cn: startedCn,
      ended_cn: endedCn,
      message_count: msgCount,
      extracted_turns: turns.length,
      native_mtime: mtime,
    });
  }
}

// ---------------------------------------------------------------------------
// Adapter 4: WorkBuddy (~/.workbuddy/projects/**/*.jsonl)
// ---------------------------------------------------------------------------

function collectWorkBuddy(dirs, ctx) {
  const files = [];
  for (const d of dirs) walkFiles(d, (_, name) => name.endsWith('.jsonl'), files);

  for (const fp of files) {
    let stat;
    try {
      stat = fs.statSync(fp);
    } catch {
      continue;
    }
    const mtime = Math.floor(stat.mtimeMs / 1000);
    const rawId = (path.basename(fp, '.jsonl').match(UUID_RE)?.[0] || path.basename(fp, '.jsonl')).toLowerCase();
    const sessionId = `workbuddy:${rawId}`;

    let text;
    try {
      text = fs.readFileSync(fp, 'utf8');
    } catch {
      continue;
    }

    let cwd = '';
    let firstMs = 0;
    let lastMs = 0;
    let msgCount = 0;
    const turns = [];
    let cur = null;

    for (const ln of text.split('\n')) {
      if (!ln.trim()) continue;
      let o;
      try {
        o = JSON.parse(ln);
      } catch {
        continue;
      }
      if (o.cwd && !cwd) cwd = String(o.cwd);
      const ms = toMs(o.timestamp);
      if (ms) {
        if (!firstMs || ms < firstMs) firstMs = ms;
        if (ms > lastMs) lastMs = ms;
      }

      if (o.type === 'message') {
        const role = String(o.role || '').toLowerCase();
        if (role === 'user') {
          msgCount += 1;
          const txt = cleanUserPrompt(extractTextFromBlocks(o.content));
          if (txt) {
            if (cur) turns.push(cur);
            const cn = toCnStr(ms);
            cur = { time: cn, endTime: cn, prompt: txt.slice(0, 6000), outputs: [], toolCalls: 0 };
          }
        } else if (role === 'assistant' && cur) {
          msgCount += 1;
          const blocks = Array.isArray(o.content) ? o.content : [];
          for (const b of blocks) {
            if (b && (b.type === 'tool_use' || b.type === 'function_call' || b.type === 'tool-call')) {
              cur.toolCalls += 1;
            }
          }
          const txt = extractTextFromBlocks(o.content);
          if (txt) {
            cur.outputs.push(txt.slice(0, 14000));
            if (ms) cur.endTime = toCnStr(ms);
          }
        }
      } else if ((o.type === 'tool_call' || o.type === 'function_call') && cur) {
        cur.toolCalls += 1;
      }
    }
    if (cur) turns.push(cur);
    if (!turns.length) continue;

    const startedCn = toCnStr(firstMs);
    const endedCn = toCnStr(lastMs || firstMs);
    if (endedCn && endedCn < ctx.startCn && startedCn < ctx.startCn) continue;

    if (!ctx.matchesCwd(cwd)) continue;
    if (!ctx.claimSession(sessionId, rawId)) continue;
    const repo = cwd ? normalizeRepoName(cwd) : decodeEncodedProjectDir(path.basename(path.dirname(fp)));
    ctx.registerProject(repo, cwd);

    if (ctx.isUnchanged(sessionId, msgCount, mtime)) {
      ctx.skippedUnchanged += 1;
      continue;
    }

    const built = buildTurnRecords(
      turns,
      { sessionId, shortId: rawId.slice(0, 8), repo, agent: 'workbuddy', mode: 'single' },
      ctx.startCn,
      ctx.sealedWeeks,
      ctx.weeksMap,
      ctx.seenTurnIds,
    );
    ctx.turnsToPush.push(...built);
    ctx.recordWatermark(sessionId, {
      repo,
      agent: 'workbuddy',
      mode: 'single',
      child_count: 0,
      started_cn: startedCn,
      ended_cn: endedCn,
      message_count: msgCount,
      extracted_turns: turns.length,
      native_mtime: mtime,
    });
  }
}

// ---------------------------------------------------------------------------
// Adapter 5 & 6: DeepSeek Harness & DeepSeek Harness Desktop (~/.dsh/sessions)
// ---------------------------------------------------------------------------

function collectDeepSeekHarness(dirs, ctx) {
  const files = [];
  for (const d of dirs) {
    walkFiles(
      d,
      (_, name) => /^session.*\.jsonl(\.zstd|\.zst)?$/i.test(name),
      files,
    );
  }

  for (const fp of files) {
    let stat;
    try {
      stat = fs.statSync(fp);
    } catch {
      continue;
    }
    const mtime = Math.floor(stat.mtimeMs / 1000);
    const rawText = readPossiblyZstdText(fp);
    if (!rawText) continue;

    let rawId = path.basename(path.dirname(fp));
    let cwd = '';
    let delegationDepth = 0;
    let firstMs = 0;
    let lastMs = 0;
    let msgCount = 0;
    const turns = [];
    let cur = null;

    for (const ln of rawText.split('\n')) {
      if (!ln.trim()) continue;
      let o;
      try {
        o = JSON.parse(ln);
      } catch {
        continue;
      }
      const ms = toMs(o.time || o.createdAt || o.timestamp);
      if (ms) {
        if (!firstMs || ms < firstMs) firstMs = ms;
        if (ms > lastMs) lastMs = ms;
      }

      if (o.type === 'session') {
        if (o.id) rawId = String(o.id);
        if (o.cwd) cwd = String(o.cwd);
        if (typeof o.delegationDepth === 'number') delegationDepth = o.delegationDepth;
      } else if (o.type === 'user/message') {
        msgCount += 1;
        const content = o.data?.content ?? o.data?.message?.content;
        const txt = cleanUserPrompt(extractTextFromBlocks(content));
        if (txt) {
          if (cur) turns.push(cur);
          const cn = toCnStr(ms);
          cur = { time: cn, endTime: cn, prompt: txt.slice(0, 6000), outputs: [], toolCalls: 0 };
        }
      } else if (o.type === 'assistant/message' && cur) {
        msgCount += 1;
        const content = o.data?.message?.content ?? o.data?.content;
        const txt = extractTextFromBlocks(content);
        if (txt) {
          cur.outputs.push(txt.slice(0, 14000));
          if (ms) cur.endTime = toCnStr(ms);
        }
      } else if (o.type === 'tool/call' && cur) {
        cur.toolCalls += 1;
        msgCount += 1;
      }
    }
    if (cur) turns.push(cur);
    if (delegationDepth > 0 || !turns.length) continue;

    const startedCn = toCnStr(firstMs);
    const endedCn = toCnStr(lastMs || firstMs);
    if (endedCn && endedCn < ctx.startCn && startedCn < ctx.startCn) continue;

    const normId = rawId.toLowerCase();
    const uuidOnly = (normId.match(UUID_RE)?.[0] || normId).toLowerCase();
    const sessionId = `deepseek-harness:${normId}`;
    if (!ctx.matchesCwd(cwd)) continue;
    if (!ctx.claimSession(sessionId, uuidOnly)) continue;

    const repo = cwd ? normalizeRepoName(cwd) : decodeEncodedProjectDir(path.basename(path.dirname(path.dirname(fp))));
    ctx.registerProject(repo, cwd);

    if (ctx.isUnchanged(sessionId, msgCount, mtime)) {
      ctx.skippedUnchanged += 1;
      continue;
    }

    const built = buildTurnRecords(
      turns,
      { sessionId, shortId: uuidOnly.slice(0, 8), repo, agent: 'deepseek-harness', mode: 'single' },
      ctx.startCn,
      ctx.sealedWeeks,
      ctx.weeksMap,
      ctx.seenTurnIds,
    );
    ctx.turnsToPush.push(...built);
    ctx.recordWatermark(sessionId, {
      repo,
      agent: 'deepseek-harness',
      mode: 'single',
      child_count: 0,
      started_cn: startedCn,
      ended_cn: endedCn,
      message_count: msgCount,
      extracted_turns: turns.length,
      native_mtime: mtime,
    });
  }
}

// ---------------------------------------------------------------------------
// Adapter 7: DoubaoWork / 豆包工作 (defensive cross-platform local scanner)
// ---------------------------------------------------------------------------

function collectDoubaoWork(dirs, ctx) {
  const files = [];
  for (const d of dirs) {
    walkFiles(
      d,
      (full, name) => {
        if (/[/\\](skills|Cache|Code Cache|GPUCache|logs?)[/\\]/i.test(full)) return false;
        return /\.(jsonl|json)$/i.test(name) && /(session|chat|conv|history|thread|message)/i.test(full);
      },
      files,
      5,
    );
  }

  for (const fp of files) {
    let stat;
    try {
      stat = fs.statSync(fp);
    } catch {
      continue;
    }
    if (stat.size === 0 || stat.size > 50 * 1024 * 1024) continue;
    const mtime = Math.floor(stat.mtimeMs / 1000);
    const rawId = shortHash(fp);
    const sessionId = `doubaowork:${rawId}`;

    let items = [];
    try {
      const txt = fs.readFileSync(fp, 'utf8');
      if (fp.endsWith('.jsonl')) {
        items = txt.split('\n').filter(Boolean).map((l) => JSON.parse(l));
      } else {
        const parsed = JSON.parse(txt);
        if (Array.isArray(parsed)) items = parsed;
        else if (Array.isArray(parsed?.messages)) items = parsed.messages;
        else if (Array.isArray(parsed?.turns)) items = parsed.turns;
      }
    } catch {
      continue;
    }

    let firstMs = 0;
    let lastMs = 0;
    let msgCount = 0;
    let cwd = '';
    const turns = [];
    let cur = null;

    for (const o of items) {
      if (!o || typeof o !== 'object') continue;
      if (o.cwd && !cwd) cwd = String(o.cwd);
      const ms = toMs(o.timestamp || o.created_at || o.createdAt || o.time) || stat.mtimeMs;
      if (!firstMs || ms < firstMs) firstMs = ms;
      if (ms > lastMs) lastMs = ms;

      const role = String(o.role || o.sender || o.type || '').toLowerCase();
      const content = extractTextFromBlocks(o.content ?? o.text ?? o.message?.content ?? o.message);
      if (!content) continue;

      if (role === 'user' || role === 'human') {
        msgCount += 1;
        const cleaned = cleanUserPrompt(content);
        if (cleaned) {
          if (cur) turns.push(cur);
          const cn = toCnStr(ms);
          cur = { time: cn, endTime: cn, prompt: cleaned.slice(0, 6000), outputs: [], toolCalls: 0 };
        }
      } else if ((role === 'assistant' || role === 'ai' || role === 'bot' || role === 'model') && cur) {
        msgCount += 1;
        cur.outputs.push(content.slice(0, 14000));
        cur.endTime = toCnStr(ms);
      }
    }
    if (cur) turns.push(cur);
    if (!turns.length) continue;

    const startedCn = toCnStr(firstMs);
    const endedCn = toCnStr(lastMs || firstMs);
    if (endedCn && endedCn < ctx.startCn && startedCn < ctx.startCn) continue;
    if (!ctx.matchesCwd(cwd)) continue;
    if (!ctx.claimSession(sessionId, rawId)) continue;

    const repo = cwd ? normalizeRepoName(cwd) : 'doubaowork';
    ctx.registerProject(repo, cwd);

    if (ctx.isUnchanged(sessionId, msgCount, mtime)) {
      ctx.skippedUnchanged += 1;
      continue;
    }

    const built = buildTurnRecords(
      turns,
      { sessionId, shortId: rawId, repo, agent: 'doubaowork', mode: 'single' },
      ctx.startCn,
      ctx.sealedWeeks,
      ctx.weeksMap,
      ctx.seenTurnIds,
    );
    ctx.turnsToPush.push(...built);
    ctx.recordWatermark(sessionId, {
      repo,
      agent: 'doubaowork',
      mode: 'single',
      child_count: 0,
      started_cn: startedCn,
      ended_cn: endedCn,
      message_count: msgCount,
      extracted_turns: turns.length,
      native_mtime: mtime,
    });
  }
}

// ---------------------------------------------------------------------------
// Adapter 8: Cursor & Trae (VS Code state.vscdb SQLite reader)
// ---------------------------------------------------------------------------

function readWorkspaceRepoName(wsDir) {
  try {
    const wsJson = path.join(wsDir, 'workspace.json');
    if (fs.existsSync(wsJson)) {
      const obj = JSON.parse(fs.readFileSync(wsJson, 'utf8'));
      const uri = obj.folder || obj.workspace || '';
      if (uri) return { repo: normalizeRepoName(uri), localPath: String(uri) };
    }
  } catch {
    // ignore
  }
  return { repo: '', localPath: '' };
}

function extractTurnsFromIdeMessages(messages, fallbackMs) {
  const turns = [];
  let cur = null;
  let msgCount = 0;
  let firstMs = 0;
  let lastMs = 0;
  for (const m of messages || []) {
    if (!m || typeof m !== 'object') continue;
    const ms = toMs(m.timestamp || m.createdAt || m.created_at || m.time || m.timingInfo?.clientStartTime) || fallbackMs;
    if (ms) {
      if (!firstMs || ms < firstMs) firstMs = ms;
      if (ms > lastMs) lastMs = ms;
    }
    const rawRole = String(m.role || m.sender || m.type || '').toLowerCase();
    const isUser = rawRole === 'user' || rawRole === 'human' || m.type === 1;
    const isAi = rawRole === 'assistant' || rawRole === 'ai' || rawRole === 'bot' || rawRole === 'model' || m.type === 2;
    const text = extractTextFromBlocks(m.text ?? m.content ?? m.rawText ?? m.richText ?? m.message);
    if (!text) continue;

    if (isUser) {
      msgCount += 1;
      const cleaned = cleanUserPrompt(text);
      if (cleaned) {
        if (cur) turns.push(cur);
        const cn = toCnStr(ms);
        cur = { time: cn, endTime: cn, prompt: cleaned.slice(0, 6000), outputs: [], toolCalls: 0 };
      }
    } else if (isAi && cur) {
      msgCount += 1;
      cur.outputs.push(text.slice(0, 14000));
      if (ms) cur.endTime = toCnStr(ms);
    }
  }
  if (cur) turns.push(cur);
  return { turns, msgCount, firstMs, lastMs };
}

function collectVscdbIde(userDirs, agentName, ctx) {
  const dbTargets = [];
  for (const uDir of userDirs) {
    const globalDb = path.join(uDir, 'globalStorage', 'state.vscdb');
    if (fs.existsSync(globalDb)) dbTargets.push({ dbPath: globalDb, repo: agentName, localPath: '' });
    const wsRoot = path.join(uDir, 'workspaceStorage');
    if (fs.existsSync(wsRoot)) {
      let entries = [];
      try {
        entries = fs.readdirSync(wsRoot, { withFileTypes: true });
      } catch {
        entries = [];
      }
      for (const e of entries) {
        if (!e.isDirectory()) continue;
        const wsDir = path.join(wsRoot, e.name);
        const wsDb = path.join(wsDir, 'state.vscdb');
        if (fs.existsSync(wsDb)) {
          const info = readWorkspaceRepoName(wsDir);
          dbTargets.push({ dbPath: wsDb, repo: info.repo || agentName, localPath: info.localPath });
        }
      }
    }
  }

  for (const target of dbTargets) {
    let stat;
    try {
      stat = fs.statSync(target.dbPath);
    } catch {
      continue;
    }
    const mtime = Math.floor(stat.mtimeMs / 1000);
    let db;
    try {
      db = new DatabaseSync(target.dbPath, { readOnly: true });
    } catch {
      continue;
    }

    try {
      const tables = new Set(
        db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => String(r.name)),
      );

      // 1. Cursor modern `cursorDiskKV` (`composerData:*` + `bubbleId:*`)
      if (tables.has('cursorDiskKV')) {
        const compRows = db
          .prepare("SELECT key, value FROM cursorDiskKV WHERE key LIKE 'composerData:%'")
          .all();
        for (const row of compRows) {
          let comp;
          try {
            comp = JSON.parse(String(row.value || ''));
          } catch {
            continue;
          }
          const cid = String(comp.composerId || row.key.replace(/^composerData:/, '') || shortHash(row.key));
          const wsPath = comp.workspaceUri || comp.cwd || target.localPath || '';
          if (!ctx.matchesCwd(wsPath)) continue;
          const sessionId = `${agentName}:${cid}`;
          if (!ctx.claimSession(sessionId, cid)) continue;

          let bubbles = Array.isArray(comp.conversation) ? comp.conversation : [];
          if (!bubbles.length && Array.isArray(comp.fullConversationHeadersOnly)) {
            bubbles = comp.fullConversationHeadersOnly
              .map((h) => {
                try {
                  const br = db
                    .prepare('SELECT value FROM cursorDiskKV WHERE key = ?')
                    .get(`bubbleId:${cid}:${h.bubbleId}`);
                  return br?.value ? JSON.parse(String(br.value)) : null;
                } catch {
                  return null;
                }
              })
              .filter(Boolean);
          }

          const parsed = extractTurnsFromIdeMessages(bubbles, toMs(comp.createdAt || comp.lastUpdatedAt) || stat.mtimeMs);
          if (!parsed.turns.length) continue;
          const startedCn = toCnStr(parsed.firstMs || stat.mtimeMs);
          const endedCn = toCnStr(parsed.lastMs || parsed.firstMs || stat.mtimeMs);
          if (endedCn && endedCn < ctx.startCn && startedCn < ctx.startCn) continue;
          if (ctx.endCn && startedCn > ctx.endCn) continue;

          const repo = normalizeRepoName(comp.workspaceUri || comp.cwd || target.repo || agentName);
          ctx.registerProject(repo, target.localPath);
          if (ctx.isUnchanged(sessionId, parsed.msgCount, mtime)) {
            ctx.skippedUnchanged += 1;
            continue;
          }

          const built = buildTurnRecords(
            parsed.turns,
            { sessionId, shortId: shortHash(cid), repo, agent: agentName, mode: 'single' },
            ctx.startCn,
            ctx.sealedWeeks,
            ctx.weeksMap,
            ctx.seenTurnIds,
          );
          ctx.turnsToPush.push(...built);
          ctx.recordWatermark(sessionId, {
            repo,
            agent: agentName,
            mode: 'single',
            child_count: 0,
            started_cn: startedCn,
            ended_cn: endedCn,
            message_count: parsed.msgCount,
            extracted_turns: parsed.turns.length,
            native_mtime: mtime,
          });
        }
      }

      // 2. VS Code `ItemTable` (Cursor legacy aichat + Trae / Trae CN icube-ai-agent-storage)
      if (tables.has('ItemTable')) {
        const keyRows = db
          .prepare(
            `SELECT key, value FROM ItemTable
             WHERE key IN (
               'workbench.panel.aichat.view.aichat.chatdata',
               'aiService.prompts',
               'composer.composerData'
             )
             OR key LIKE 'icube-ai-agent-storage%'
             OR key LIKE '%trae%chat%'
             OR key LIKE '%aichat%chatdata%'`,
          )
          .all();

        for (const row of keyRows) {
          let data;
          try {
            data = JSON.parse(String(row.value || ''));
          } catch {
            continue;
          }

          const buckets = [];
          if (Array.isArray(data?.tabs)) {
            for (const tab of data.tabs) {
              buckets.push({
                id: String(tab.tabId || tab.id || shortHash(JSON.stringify(tab).slice(0, 120))),
                msgs: tab.bubbles || tab.messages || [],
                ts: tab.lastSendTime || tab.createdAt,
              });
            }
          } else if (Array.isArray(data?.allComposers)) {
            for (const c of data.allComposers) {
              if (Array.isArray(c.conversation) && c.conversation.length) {
                buckets.push({
                  id: String(c.composerId || shortHash(JSON.stringify(c).slice(0, 120))),
                  msgs: c.conversation,
                  ts: c.lastUpdatedAt || c.createdAt,
                });
              }
            }
          } else if (Array.isArray(data?.list) || Array.isArray(data?.sessions) || Array.isArray(data?.conversations)) {
            const arr = data.list || data.sessions || data.conversations;
            for (const s of arr) {
              if (!s || typeof s !== 'object') continue;
              const msgs = s.messages || s.turns || s.history || s.bubbles || [];
              if (Array.isArray(msgs) && msgs.length) {
                buckets.push({
                  id: String(s.sessionId || s.id || shortHash(JSON.stringify(s).slice(0, 120))),
                  msgs,
                  ts: s.updatedAt || s.createdAt || s.timestamp,
                });
              }
            }
          } else if (Array.isArray(data) && data.length && typeof data[0] === 'object') {
            buckets.push({ id: shortHash(`${target.dbPath}:${row.key}`), msgs: data, ts: stat.mtimeMs });
          }

          for (const b of buckets) {
            if (!ctx.matchesCwd(target.localPath)) continue;
            const sessionId = `${agentName}:${b.id}`;
            if (!ctx.claimSession(sessionId, b.id)) continue;
            const parsed = extractTurnsFromIdeMessages(b.msgs, toMs(b.ts) || stat.mtimeMs);
            if (!parsed.turns.length) continue;
            const startedCn = toCnStr(parsed.firstMs || stat.mtimeMs);
            const endedCn = toCnStr(parsed.lastMs || parsed.firstMs || stat.mtimeMs);
            if (endedCn && endedCn < ctx.startCn && startedCn < ctx.startCn) continue;
            if (ctx.endCn && startedCn > ctx.endCn) continue;

            const repo = target.repo || agentName;
            ctx.registerProject(repo, target.localPath);
            if (ctx.isUnchanged(sessionId, parsed.msgCount, mtime)) {
              ctx.skippedUnchanged += 1;
              continue;
            }

            const built = buildTurnRecords(
              parsed.turns,
              { sessionId, shortId: shortHash(b.id), repo, agent: agentName, mode: 'single' },
              ctx.startCn,
              ctx.sealedWeeks,
              ctx.weeksMap,
              ctx.seenTurnIds,
            );
            ctx.turnsToPush.push(...built);
            ctx.recordWatermark(sessionId, {
              repo,
              agent: agentName,
              mode: 'single',
              child_count: 0,
              started_cn: startedCn,
              ended_cn: endedCn,
              message_count: parsed.msgCount,
              extracted_turns: parsed.turns.length,
              native_mtime: mtime,
            });
          }
        }
      }
    } catch {
      // ignore unreadable tables
    } finally {
      try {
        db.close();
      } catch {
        // ignore
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Adapter 9: Orca Cross-Harness & Orca Bot Orchestration (orchestration.db)
// ---------------------------------------------------------------------------

function collectOrca(candidates, ctx) {
  const orcaPath = candidates[0];
  if (!orcaPath) return { runs: [], dispatches: [], botRequests: [] };

  const runs = [];
  const dispatches = [];
  const botRequests = [];
  try {
    const db = new DatabaseSync(orcaPath, { readOnly: true });
    const runRepoMap = new Map();
    const runPathMap = new Map();
    for (const r of db.prepare('SELECT id, objective, created_at FROM runs ORDER BY created_at ASC').all()) {
      const obj = String(r.objective || '');
      const runPath = obj.match(/(?:[A-Za-z]:)?\/[^\s,;)"]+/)?.[0] || '';
      const repo = normalizeRepoName(runPath || 'orca');
      runRepoMap.set(String(r.id), repo);
      runPathMap.set(String(r.id), runPath);
      if (!ctx.matchesCwd(runPath)) continue;
      runs.push({
        run_id: String(r.id),
        repo,
        created_cn: toCnStr(r.created_at),
        objective: obj,
      });
    }

    const rows = db
      .prepare(
        `SELECT t.id as task_id, t.task_title, t.display_name, t.spec, t.status as task_status,
                t.result as task_result, t.created_at as task_created_at, t.completed_at as task_completed_at, t.run_id,
                dc.id as dispatch_id, dc.assignee_handle, dc.status as dispatch_status,
                dc.dispatched_at, dc.completed_at as dispatch_completed_at, dc.progress_note
         FROM tasks t
         LEFT JOIN dispatch_contexts dc ON dc.task_id = t.id
         ORDER BY t.created_at ASC`,
      )
      .all();

    for (const d of rows) {
      const startMs = toMs(d.dispatched_at || d.task_created_at);
      const endMs = toMs(d.dispatch_completed_at || d.task_completed_at) || startMs;
      const cnStart = toCnStr(startMs);
      const cnEnd = toCnStr(endMs);
      if (!cnStart || cnStart < ctx.startCn) continue;
      if (ctx.endCn && cnStart > ctx.endCn) continue;
      const wkInfo = isoWeekInfo(cnStart);
      if (ctx.sealedWeeks.has(wkInfo.isoWeek)) continue;

      const durSec = Math.max(60, Math.floor((endMs - startMs) / 1000));
      const durMin = Math.round((durSec / 60) * 10) / 10;
      const title = String(d.task_title || d.display_name || d.task_id || '').trim();
      const spec = String(d.spec || '').trim();
      const res = String(d.task_result || d.progress_note || '').trim();
      const status = String(d.dispatch_status || d.task_status || 'completed');
      const runPath = runPathMap.get(String(d.run_id)) || '';
      if (!ctx.matchesCwd(runPath)) continue;
      const repo = runRepoMap.get(String(d.run_id)) || 'orca';

      let verdict = 'agy_fit';
      let verdictLabel = '适合派给 Agy 施工（高 ROI）';
      let reason = '独立子模块施工，委托执行性价比良好。';
      if (status === 'failed' || status === 'cancelled' || status === 'timeout' || durMin > 150) {
        verdict = 'optimize';
        verdictLabel = '可提效（需控轮次/防空转）';
        reason = '单次派发跨度过长或中途阻塞/返修，建议拆小边界并加禁重测约束。';
      } else if (durMin <= 20) {
        verdict = 'codex_direct';
        verdictLabel = '建议 Codex 直接处理';
        reason = '单点局部修复或轻量校验，跨 Harness 派发上下文同步开销偏高。';
      }

      dispatches.push({
        id: `orca:${d.dispatch_id || d.task_id}`,
        parent_turn_id: null,
        repo,
        run_id: String(d.run_id || ''),
        iso_week: wkInfo.isoWeek,
        time: cnStart,
        end_time: cnEnd,
        duration: fmtDuration(durSec),
        duration_min: durMin,
        title,
        status,
        assignee_handle: String(d.assignee_handle || 'antigravity'),
        prompt: spec.slice(0, 5000),
        output: res.slice(0, 8000),
        prompt_chars: spec.length,
        output_chars: res.length,
        verdict,
        verdict_label: verdictLabel,
        reason,
      });
    }

    // Collect Orca Bot-to-Bot / Lark Bot prompts & orchestration efficiency
    try {
      const botTable = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='bot_requests'")
        .get();
      if (botTable) {
        const bRows = db
          .prepare(
            `SELECT br.message_id, br.from_bot_id, br.to_bot_id, br.purpose, br.depth,
                    br.record, br.created_at, bo.outcome, bo.recorded_at, bo.ended_at
             FROM bot_requests br
             LEFT JOIN bot_request_outcomes bo ON bo.message_id = br.message_id
             ORDER BY br.created_at ASC`,
          )
          .all();
        for (const b of bRows) {
          const startMs = toMs(b.created_at);
          const endMs = toMs(b.ended_at || b.recorded_at) || startMs;
          const cnStart = toCnStr(startMs);
          if (!cnStart || cnStart < ctx.startCn) continue;
          if (ctx.endCn && cnStart > ctx.endCn) continue;
          let rec = {};
          try {
            rec = JSON.parse(String(b.record || '{}'));
          } catch {
            rec = {};
          }
          const durSec = Math.max(0, Math.floor((endMs - startMs) / 1000));
          const reqText = String(rec.request || '').trim();
          const botPath = String(rec.cwd || rec.workspace || rec.workspacePath || '');
          if (ctx.cwdPrefix && !ctx.matchesCwd(botPath)) continue;
          botRequests.push({
            id: String(b.message_id),
            time: cnStart,
            from_bot: String(rec.fromBotName || b.from_bot_id || 'bot'),
            to_bot: String(rec.toBotName || b.to_bot_id || 'bot'),
            purpose: String(b.purpose || rec.purpose || 'question'),
            depth: Number(b.depth || rec.depth || 1),
            source: String(rec.conversation?.source || 'orca'),
            outcome: String(b.outcome || 'pending'),
            duration_sec: durSec,
            prompt_chars: reqText.length,
            request_preview: reqText.slice(0, 220),
          });
        }
      }
    } catch {
      // ignore if bot_requests table schema differs
    }

    db.close();
  } catch {
    // ignore if unreadable
  }

  return { runs, dispatches, botRequests };
}

// ---------------------------------------------------------------------------
// Adapter 10: AgentsView History Fallback (~/.agentsview/sessions.db)
// ONLY backfills sessions/turns missing from native logs (e.g. deleted locally)
// with Session UUID + Content Signature strict deduplication!
// ---------------------------------------------------------------------------

function normalizeAvAgent(rawAgent) {
  const a = String(rawAgent || '').toLowerCase().trim();
  if (!a) return 'codex';
  if (a.includes('codex')) return 'codex';
  if (a.includes('antigravity')) return a.includes('cli') ? 'antigravity-cli' : 'antigravity';
  if (a.includes('claude')) return 'claude';
  if (a.includes('cursor')) return 'cursor';
  if (a.includes('trae')) return 'trae';
  if (a.includes('workbuddy')) return 'workbuddy';
  if (a.includes('deepseek') || a === 'dsh') return 'deepseek-harness';
  if (a.includes('doubao')) return 'doubaowork';
  return a;
}

function makeTurnContentSig(agent, timeStr, prompt) {
  const normAgent = normalizeAvAgent(agent);
  const minute = String(timeStr || '').slice(0, 16);
  const pHash = shortHash(String(prompt || '').trim().slice(0, 300));
  return `${normAgent}|${minute}|${pHash}`;
}

function collectAgentsViewFallback(candidates, ctx, nativeContentSigs) {
  const avPath = candidates[0];
  if (!avPath) return { skippedDupSessions: 0, skippedDupTurns: 0 };

  let skippedDupSessions = 0;
  let skippedDupTurns = 0;
  let db;
  try {
    db = new DatabaseSync(avPath, { readOnly: true });
  } catch {
    return { skippedDupSessions: 0, skippedDupTurns: 0 };
  }

  try {
    const sessCols = new Set(db.prepare('PRAGMA table_info(sessions)').all().map((c) => String(c.name)));
    const msgCols = new Set(db.prepare('PRAGMA table_info(messages)').all().map((c) => String(c.name)));
    if (!sessCols.size || !msgCols.size) return { skippedDupSessions: 0, skippedDupTurns: 0 };

    const selDeleted = sessCols.has('deleted_at') ? 'AND (deleted_at IS NULL OR deleted_at = \'\')' : '';
    const selParent = sessCols.has('parent_session_id') ? 'AND (parent_session_id IS NULL OR parent_session_id = \'\')' : '';
    const selCwd = sessCols.has('cwd') ? 'cwd' : "'' as cwd";
    const selStartCwd = sessCols.has('start_cwd') ? 'start_cwd' : "'' as start_cwd";
    const selMtime = sessCols.has('file_mtime')
      ? 'CASE WHEN file_mtime > 1000000000000000 THEN CAST(file_mtime / 1000000000 AS INTEGER) WHEN file_mtime > 1000000000000 THEN CAST(file_mtime / 1000 AS INTEGER) ELSE COALESCE(file_mtime, 0) END as file_mtime'
      : '0 as file_mtime';

    const sessions = db
      .prepare(
        `SELECT id, agent, project, file_path, ${selCwd}, ${selStartCwd}, started_at, ended_at, message_count, ${selMtime}
         FROM sessions
         WHERE 1=1 ${selDeleted} ${selParent}
         ORDER BY started_at ASC`,
      )
      .all();

    const selDialogue = msgCols.has('dialogue_text') ? 'dialogue_text' : "'' as dialogue_text";
    const selIsSys = msgCols.has('is_system') ? 'is_system' : '0 as is_system';
    const selHasTool = msgCols.has('has_tool_use') ? 'has_tool_use' : '0 as has_tool_use';
    const msgStmt = db.prepare(
      `SELECT role, content, ${selDialogue}, timestamp, ${selIsSys}, ${selHasTool}
       FROM messages
       WHERE session_id = ?
       ORDER BY ordinal ASC`,
    );

    for (const s of sessions) {
      const rawId = String(s.id || '').trim();
      if (!rawId) continue;

      const agent = normalizeAvAgent(s.agent);
      const uuidMatch = (rawId.match(UUID_RE) || String(s.file_path || '').match(UUID_RE))?.[0]?.toLowerCase() || '';
      const canonicalId = uuidMatch ? `${agent}:${uuidMatch}` : `${agent}:${rawId.toLowerCase()}`;

      // Layer 1 Dedup: skip entire session if native scanner already claimed this UUID/session!
      if (!ctx.claimSession(canonicalId, uuidMatch || rawId)) {
        skippedDupSessions += 1;
        continue;
      }

      const cwd = String(s.cwd || s.start_cwd || '').trim();
      if (ctx.cwdPrefix && !ctx.matchesCwd(cwd || String(s.file_path || ''))) continue;

      const startedCn = toCnStr(s.started_at);
      const endedCn = toCnStr(s.ended_at || s.started_at);
      if (endedCn && endedCn < ctx.startCn && startedCn < ctx.startCn) continue;

      const msgCount = Number(s.message_count || 0);
      const mtime = Math.floor(Number(s.file_mtime || 0));
      if (ctx.isUnchanged(canonicalId, msgCount, mtime)) {
        ctx.skippedUnchanged += 1;
        continue;
      }

      const repo = cwd
        ? normalizeRepoName(cwd)
        : s.project && s.project !== '_'
          ? normalizeRepoName(s.project)
          : agent;
      ctx.registerProject(repo, cwd);

      const msgs = msgStmt.all(rawId);
      const turns = [];
      let cur = null;
      for (const m of msgs) {
        if (Number(m.is_system || 0) === 1) continue;
        const role = String(m.role || '').toLowerCase();
        const ms = toMs(m.timestamp) || toMs(s.started_at);
        const cn = toCnStr(ms);
        const rawText = String(m.dialogue_text || m.content || '').trim();
        if (!rawText) continue;

        if (role === 'user' || role === 'human') {
          const cleaned = cleanUserPrompt(rawText);
          if (cleaned) {
            if (cur) turns.push(cur);
            cur = { time: cn, endTime: cn, prompt: cleaned.slice(0, 6000), outputs: [], toolCalls: 0 };
          }
        } else if (role === 'assistant' && cur) {
          if (Number(m.has_tool_use || 0) === 1) cur.toolCalls += 1;
          const cleanOut = rawText.replace(/^\[Thinking\][\s\S]*?(?=\n\n|$)/i, '').trim();
          if (cleanOut) {
            cur.outputs.push(cleanOut.slice(0, 14000));
            if (cn) cur.endTime = cn;
          }
        }
      }
      if (cur) turns.push(cur);
      if (!turns.length) continue;

      const built = buildTurnRecords(
        turns,
        {
          sessionId: canonicalId,
          shortId: (uuidMatch || shortHash(rawId)).slice(0, 8),
          repo,
          agent,
          mode: 'single',
        },
        ctx.startCn,
        ctx.sealedWeeks,
        ctx.weeksMap,
        ctx.seenTurnIds,
      );

      // Layer 2 Dedup: skip any individual turn whose (agent, minute, promptHash) already exists from native logs!
      const uniqueBuilt = [];
      for (const bt of built) {
        const sig = makeTurnContentSig(bt.agent, bt.time, bt.prompt);
        if (nativeContentSigs.has(sig)) {
          skippedDupTurns += 1;
          continue;
        }
        nativeContentSigs.add(sig);
        uniqueBuilt.push(bt);
      }

      if (uniqueBuilt.length) {
        ctx.turnsToPush.push(...uniqueBuilt);
        ctx.recordWatermark(canonicalId, {
          repo,
          agent,
          mode: 'single',
          child_count: 0,
          started_cn: startedCn,
          ended_cn: endedCn,
          message_count: msgCount,
          extracted_turns: turns.length,
          native_mtime: mtime,
        });
      }
    }
  } catch {
    // ignore unreadable schema
  } finally {
    try {
      db.close();
    } catch {
      // ignore
    }
  }

  return { skippedDupSessions, skippedDupTurns };
}

// ---------------------------------------------------------------------------
// Auth & Hardware Identity
// ---------------------------------------------------------------------------

async function resolveIngestUrl(cliUrl, { persist = true } = {}) {
  if (cliUrl) {
    if (persist) saveAgentConfig({ ingestUrl: cliUrl });
    return cliUrl;
  }
  const cfg = loadAgentConfig();
  if (cfg.ingestUrl) return cfg.ingestUrl;
  const answer = await askLine('请输入系统个人授权上传地址（如 http://your-server-host:4190/api/ingest/push?token=mal_xxx）：\n> ');
  if (!answer) {
    console.error('❌ 未输入授权上传地址，已退出。');
    process.exit(1);
  }
  if (persist) saveAgentConfig({ ingestUrl: answer });
  console.log(`✅ 已保存授权地址至 ${CONFIG_PATH}（下次直接运行 node ${path.basename(process.argv[1])} 即可）`);
  return answer;
}

function readHardwareId() {
  try {
    if (process.platform === 'darwin') {
      const out = execSync('ioreg -rd1 -c IOPlatformExpertDevice', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      const m = out.match(/"IOPlatformUUID"\s*=\s*"([^"]+)"/);
      if (m?.[1]) return `darwin:${m[1].trim()}`;
    } else if (process.platform === 'linux' && fs.existsSync('/etc/machine-id')) {
      const id = fs.readFileSync('/etc/machine-id', 'utf8').trim();
      if (id) return `linux:${id}`;
    } else if (process.platform === 'win32') {
      const out = execSync('reg query HKLM\\SOFTWARE\\Microsoft\\Cryptography /v MachineGuid', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      const m = out.match(/MachineGuid\s+REG_SZ\s+(\S+)/i);
      if (m?.[1]) return `win32:${m[1].trim()}`;
    }
  } catch {
    // fall through
  }
  if (fs.existsSync(MACHINE_ID_FILE)) {
    const saved = fs.readFileSync(MACHINE_ID_FILE, 'utf8').trim();
    if (saved) return saved;
  }
  const gen = `local:${crypto.randomUUID()}`;
  try {
    fs.writeFileSync(MACHINE_ID_FILE, gen, { mode: 0o600 });
  } catch {
    // ignore
  }
  return gen;
}

function computeMachineIdentity() {
  const host = os.hostname();
  const platform = `${os.platform()}/${os.arch()}`;
  const osUser = os.userInfo().username || '';
  const hw = readHardwareId();
  const fingerprint = crypto.createHash('sha256').update(`${hw}|${platform}|${osUser}`).digest('hex').slice(0, 32);
  return { host, platform, osUser, fingerprint };
}

function requestJson(urlObj, { method = 'GET', body = null, timeoutMs = 60_000 } = {}) {
  return new Promise((resolve, reject) => {
    const isHttps = urlObj.protocol === 'https:';
    const lib = isHttps ? https : http;
    const payloadBuf = body !== null ? Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8') : null;
    const headers = { Accept: 'application/json' };
    if (payloadBuf) {
      headers['Content-Type'] = 'application/json; charset=utf-8';
      headers['Content-Length'] = String(payloadBuf.byteLength);
    }

    const req = lib.request(
      {
        protocol: urlObj.protocol,
        hostname: urlObj.hostname,
        port: urlObj.port || (isHttps ? 443 : 80),
        path: `${urlObj.pathname}${urlObj.search}`,
        method,
        headers,
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let data = {};
          try {
            data = text ? JSON.parse(text) : {};
          } catch {
            data = { error: text.slice(0, 300) || `HTTP ${res.statusCode}` };
          }
          resolve({ ok: (res.statusCode || 0) >= 200 && (res.statusCode || 0) < 300, status: res.statusCode || 0, data });
        });
      },
    );

    req.on('timeout', () => {
      req.destroy(Object.assign(new Error(`连接超时 (${Math.round(timeoutMs / 1000)}s)`), { code: 'ETIMEDOUT' }));
    });
    req.on('error', (err) => reject(err));
    if (payloadBuf) req.write(payloadBuf);
    req.end();
  });
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const identity = computeMachineIdentity();

  let pushUrl = null;
  let sealedWeeks = new Set();
  let remoteWm = {};
  let resolvedMachineCode = 'default';

  if (!opts.dryRun || opts.url) {
    const pushUrlStr = await resolveIngestUrl(opts.url, { persist: !opts.cwdPrefix });
    if (pushUrlStr) {
      pushUrl = new URL(pushUrlStr);
      const token = pushUrl.searchParams.get('token') || '';
      const machineParam = pushUrl.searchParams.get('machine') || '';
      if (!token) {
        console.error('❌ 上传地址中缺少 ?token=xxx 参数');
        process.exit(1);
      }

      const wmUrl = new URL(pushUrl.toString());
      wmUrl.pathname = wmUrl.pathname.replace(/\/api\/ingest\/push\/?$/, '/api/ingest/watermark');
      wmUrl.search = '';
      wmUrl.searchParams.set('token', token);
      if (machineParam) wmUrl.searchParams.set('machine', machineParam);
      wmUrl.searchParams.set('fingerprint', identity.fingerprint);
      wmUrl.searchParams.set('host', identity.host);
      wmUrl.searchParams.set('platform', identity.platform);
      wmUrl.searchParams.set('osUser', identity.osUser);

      console.log(`🔗 正在连接服务器校验设备并获取增量水位线: ${wmUrl.origin}${wmUrl.pathname} ...`);
      console.log(`💻 本机标识: ${identity.host} (${identity.platform}) · 指纹 ${identity.fingerprint.slice(0, 10)}...`);
      const wmRes = await requestJson(wmUrl, { method: 'GET', timeoutMs: 15_000 });
      const wmData = wmRes.data;
      if (!wmRes.ok) {
        if (wmRes.status === 409 || wmData.code === 'MACHINE_MISMATCH') {
          console.error('\n============================================================');
          console.error(wmData.error || '❌ 检测到机器不匹配，上传已拦截！');
          console.error('============================================================\n');
          process.exit(2);
        }
        console.error(`❌ 鉴权失败: ${wmData.error || wmRes.status}`);
        process.exit(1);
      }

      sealedWeeks = opts.rebuild || opts.force ? new Set() : new Set(wmData.sealedWeeks || []);
      // When explicit --since or --force is passed, bypass session mtime skip so missed turns can be scanned
      // (local pushed ledger still filters already-pushed turns unless --force / --rebuild is set).
      remoteWm = opts.rebuild || opts.force || Boolean(opts.since) ? {} : wmData.sessionWatermarks || {};
      resolvedMachineCode = wmData.device?.machineCode || machineParam || 'default';
      console.log(
        `👤 授权用户: ${wmData.user.displayName} (${wmData.user.username}) | 机器识别码: ${resolvedMachineCode} | 已封存周: ${sealedWeeks.size} | 已有会话水位: ${Object.keys(remoteWm).length}`,
      );
    }
  } else {
    console.log(`🧪 本地离线 --dry-run 扫描模式 (${identity.host} · ${identity.platform})`);
  }

  const ledgerKey = pushUrl ? `${pushUrl.origin}${pushUrl.pathname}|${resolvedMachineCode}` : `local-dry-run|${identity.host}`;
  const localLedger = opts.force || opts.rebuild
    ? { turnIds: new Set(), orcaIds: new Set(), sessions: {}, lastPushAt: '' }
    : getLocalPushedLedger(ledgerKey);
  if (opts.force || opts.rebuild) {
    console.log('⚡ 已开启强制重推模式（--force / --rebuild），将忽略本地已推送记录重新扫描上传。');
  } else if (localLedger.turnIds.size > 0 || localLedger.orcaIds.size > 0) {
    console.log(
      `📒 本地已推送账本 (${PUSHED_LEDGER_PATH})：已记录 ${localLedger.turnIds.size} 轮对话 / ${localLedger.orcaIds.size} 条 Orca（重复项自动跳过，强推请加 --force）`,
    );
  }

  const dirs = resolvePlatformDirs();
  const savedCfg = loadAgentConfig();
  const today = todayCnDate();

  // Always print Harness detection summary so troubleshooting missing data is instant!
  const allPlatforms = [
    { value: 'codex', label: 'Codex', detected: dirs.codexSessionsDirs.length > 0, hint: dirs.codexSessionsDirs[0] || '' },
    { value: 'antigravity', label: 'Antigravity / CLI', detected: dirs.antigravityRoots.length > 0, hint: dirs.antigravityRoots[0]?.dir || '' },
    { value: 'claude', label: 'Claude Code', detected: dirs.claudeProjectsDirs.length > 0, hint: dirs.claudeProjectsDirs[0] || '' },
    { value: 'cursor', label: 'Cursor', detected: dirs.cursorUserDirs.length > 0, hint: dirs.cursorUserDirs[0] || '' },
    { value: 'trae', label: 'Trae / Trae CN', detected: dirs.traeUserDirs.length > 0, hint: dirs.traeUserDirs[0] || '' },
    { value: 'workbuddy', label: 'WorkBuddy', detected: dirs.workbuddyProjectsDirs.length > 0, hint: dirs.workbuddyProjectsDirs[0] || '' },
    { value: 'deepseek-harness', label: 'DeepSeek Harness', detected: dirs.dshSessionsDirs.length > 0, hint: dirs.dshSessionsDirs[0] || '' },
    { value: 'doubaowork', label: '豆包工作', detected: dirs.doubaoDirs.length > 0, hint: dirs.doubaoDirs[0] || '' },
    { value: 'orca', label: 'Orca (含 Bot 编排)', detected: dirs.orcaDbCandidates.length > 0, hint: dirs.orcaDbCandidates[0] || '' },
    { value: 'agentsview', label: 'AgentsView (历史补缺)', detected: dirs.agentsViewDbCandidates.length > 0, hint: dirs.agentsViewDbCandidates[0] || '' },
  ];
  const detectedPlatforms = allPlatforms.filter((p) => p.detected);
  const undetectedPlatforms = allPlatforms.filter((p) => !p.detected);

  console.log(`\n🔎 本机 Harness 探测结果（已识别 ${detectedPlatforms.length}/${allPlatforms.length} 个平台）：`);
  if (detectedPlatforms.length === 0) {
    console.log('   ⚠️ 未在默认路径检测到任何受支持的 AI 工具数据目录！');
    console.log('   💡 可通过环境变量指定自定义目录：CODEX_HOME / ANTIGRAVITY_HOME / CLAUDE_CONFIG_DIR / CURSOR_USER_DIR / TRAE_USER_DIR / WORKBUDDY_HOME / DSH_HOME / DOUBAOWORK_DIR / ORCA_DB_PATH');
  } else {
    for (const p of detectedPlatforms) {
      console.log(`   ✅ ${p.label.padEnd(20)} → ${p.hint}`);
    }
    if (undetectedPlatforms.length > 0) {
      console.log(`   ⚪ 未检测到目录: ${undetectedPlatforms.map((p) => p.label).join('、')}`);
    }
  }

  // -------------------------------------------------------------------------
  // Interactive Step 1: Time Range (default: lastUploadedDate ~ today, or last 30 days ~ today)
  // -------------------------------------------------------------------------
  const hasLastDate = isValidDateStr(savedCfg.lastUploadedDate);
  let sinceDate = isValidDateStr(opts.since)
    ? opts.since
    : hasLastDate
      ? savedCfg.lastUploadedDate
      : daysAgoCnDate(30);
  let untilDate = isValidDateStr(opts.until) ? opts.until : today;
  const rangeDefaultHint = hasLastDate ? '上次上传日期 ~ 今天' : '首次默认近一个月 ~ 今天';

  const interactive = !opts.yes && process.stdin.isTTY;

  if (interactive) {
    console.log('\n============================================================');
    console.log('🧭 My AI Life 增量同步向导（不修改可直接一路回车确认执行）');
    console.log('============================================================');
    console.log(`📅 [步骤 1/3] 时间段：${sinceDate} ~ ${untilDate}（${rangeDefaultHint}）`);
    const ansRange = await askLine(
      '   直接回车保持默认，或输入 起始日期 [结束日期]（例: 2026-12-01 或 2026-12-01 2026-12-24）: ',
    );
    if (ansRange) {
      const parts = ansRange.split(/[\s,~至]+/).filter(Boolean);
      if (parts[0] && isValidDateStr(parts[0])) sinceDate = parts[0];
      if (parts[1] && isValidDateStr(parts[1])) untilDate = parts[1];
      console.log(`   ✔ 已调整时间段为：${sinceDate} ~ ${untilDate}`);
    }
  }

  // -------------------------------------------------------------------------
  // Interactive Step 2: Platform (Harness) Selection
  // -------------------------------------------------------------------------
  let excludedAgents = new Set(Array.isArray(savedCfg.excludedAgents) ? savedCfg.excludedAgents : []);
  if (opts.agentsViewOnly) {
    excludedAgents = new Set(detectedPlatforms.map((p) => p.value).filter((v) => v !== 'agentsview'));
  } else if (opts.includeAgents) {
    const inc = new Set(opts.includeAgents);
    excludedAgents = new Set(detectedPlatforms.map((p) => p.value).filter((v) => !inc.has(v)));
  } else if (opts.excludeAgents) {
    excludedAgents = new Set(opts.excludeAgents);
  }
  if (opts.noAgentsView) excludedAgents.add('agentsview');

  let selectedAgents = new Set(detectedPlatforms.map((p) => p.value).filter((v) => !excludedAgents.has(v)));
  const hasSavedFilter = Boolean(savedCfg.filterConfigured);

  if (interactive && detectedPlatforms.length > 0) {
    const chosenLabels = detectedPlatforms.filter((p) => selectedAgents.has(p.value)).map((p) => p.label);
    const skippedLabels = detectedPlatforms.filter((p) => !selectedAgents.has(p.value)).map((p) => p.label);
    console.log(
      `\n🤖 [步骤 2/3] AI 平台：已选 [${chosenLabels.join(', ') || '无'}]${skippedLabels.length ? ` · 不传 [${skippedLabels.join(', ')}]` : ''}`,
    );
    let editPlatforms = opts.reconfig || !hasSavedFilter;
    if (!editPlatforms) {
      const ans = await askLine('   直接回车沿用以上平台，输入 n 重新勾选: ');
      if (ans.toLowerCase() === 'n') editPlatforms = true;
    }
    if (editPlatforms) {
      const picked = await promptMultiSelect('? 请勾选本次要上传的 AI 平台：', detectedPlatforms, selectedAgents);
      selectedAgents = new Set(picked);
      excludedAgents = new Set(detectedPlatforms.map((p) => p.value).filter((v) => !selectedAgents.has(v)));
    }
  }

  const seenSessionKeys = new Set();
  const normalizedCwdPrefix = normalizeFsPath(opts.cwdPrefix);
  if (normalizedCwdPrefix) {
    console.log(`📂 工作区路径前缀过滤 (--cwd-prefix): ${normalizedCwdPrefix}`);
  }
  activeEndCn = untilDate ? `${untilDate} 23:59:59` : '';
  const ctx = {
    since: sinceDate,
    until: untilDate,
    startCn: `${sinceDate} 00:00:00`,
    endCn: activeEndCn,
    cwdPrefix: normalizedCwdPrefix,
    sealedWeeks,
    remoteWm,
    projectsMap: new Map(),
    weeksMap: new Map(),
    turnsToPush: [],
    newWatermarks: {},
    seenTurnIds: new Set(),
    skippedUnchanged: 0,
    matchesCwd(rawPath) {
      return matchesCwdPrefix(rawPath, normalizedCwdPrefix);
    },
    claimSession(canonicalId, rawKey) {
      const k1 = canonicalId.toLowerCase();
      const k2 = rawKey ? `raw:${rawKey.toLowerCase()}` : '';
      if (seenSessionKeys.has(k1) || (k2 && seenSessionKeys.has(k2))) return false;
      seenSessionKeys.add(k1);
      if (k2) seenSessionKeys.add(k2);
      return true;
    },
    isUnchanged(sessionId, msgCount, nativeMtime) {
      const prev = remoteWm[sessionId] || (!opts.force && !opts.rebuild && !opts.since ? localLedger.sessions[sessionId] : null);
      if (!prev) return false;
      if (nativeMtime > 0 && Number(prev.nativeMtime || 0) >= nativeMtime) return true;
      if (nativeMtime === 0 && Number(prev.messageCount || 0) >= msgCount) return true;
      return false;
    },
    registerProject(repo, localPath) {
      if (!this.projectsMap.has(repo)) {
        this.projectsMap.set(repo, { id: repo, label: repo, local_path: localPath || '' });
      }
    },
    recordWatermark(sessionId, wm) {
      this.newWatermarks[sessionId] = wm;
    },
  };

  console.log(
    `\n🔍 正在扫描已选平台原生日志（时间范围：${sinceDate} ~ ${untilDate}）...`,
  );
  const harnessStats = [];
  let totalSealedSkipped = 0;
  let totalOutOfRangeSkipped = 0;
  const runHarness = (label, fn) => {
    const beforeTurns = ctx.turnsToPush.length;
    const beforeSkipped = ctx.skippedUnchanged;
    resetTurnFilterStats();
    const result = fn();
    totalSealedSkipped += turnFilterStats.sealed;
    totalOutOfRangeSkipped += turnFilterStats.outOfRange;
    harnessStats.push({
      label,
      turns: ctx.turnsToPush.length - beforeTurns,
      skippedSessions: ctx.skippedUnchanged - beforeSkipped,
      sealedTurns: turnFilterStats.sealed,
      outOfRangeTurns: turnFilterStats.outOfRange,
      minDate: turnFilterStats.minDate,
      maxDate: turnFilterStats.maxDate,
    });
    return result;
  };

  const { codexDirect, codexSub } = selectedAgents.has('codex')
    ? runHarness('Codex', () => collectCodex(dirs.codexSessionsDirs, ctx))
    : { codexDirect: [], codexSub: [] };
  const { swarmSessions, singleSessions } = selectedAgents.has('antigravity')
    ? runHarness('Antigravity / CLI', () => collectAntigravity(dirs.antigravityRoots, ctx))
    : { swarmSessions: [], singleSessions: [] };
  if (selectedAgents.has('claude')) runHarness('Claude Code', () => collectClaudeCode(dirs.claudeProjectsDirs, ctx));
  if (selectedAgents.has('workbuddy')) runHarness('WorkBuddy', () => collectWorkBuddy(dirs.workbuddyProjectsDirs, ctx));
  if (selectedAgents.has('deepseek-harness')) runHarness('DeepSeek Harness', () => collectDeepSeekHarness(dirs.dshSessionsDirs, ctx));
  if (selectedAgents.has('doubaowork')) runHarness('豆包工作', () => collectDoubaoWork(dirs.doubaoDirs, ctx));
  if (selectedAgents.has('cursor')) runHarness('Cursor', () => collectVscdbIde(dirs.cursorUserDirs, 'cursor', ctx));
  if (selectedAgents.has('trae')) runHarness('Trae / Trae CN', () => collectVscdbIde(dirs.traeUserDirs, 'trae', ctx));
  const orca = selectedAgents.has('orca')
    ? collectOrca(dirs.orcaDbCandidates, ctx)
    : { runs: [], dispatches: [], botRequests: [] };

  // Build Layer-2 content signatures from all native turns before running AgentsView fallback
  const nativeContentSigs = new Set(ctx.turnsToPush.map((t) => makeTurnContentSig(t.agent, t.time, t.prompt)));
  let avDedup = { skippedDupSessions: 0, skippedDupTurns: 0 };
  if (selectedAgents.has('agentsview')) {
    avDedup = runHarness('AgentsView (历史补缺)', () =>
      collectAgentsViewFallback(dirs.agentsViewDbCandidates, ctx, nativeContentSigs),
    );
  }

  // Print per-harness extraction breakdown immediately so colleagues can see exact counts & filter reasons!
  console.log(`\n📊 各 Harness 提取明细（${sinceDate} ~ ${untilDate}）：`);
  for (const st of harnessStats) {
    const extras = [];
    if (st.label === 'AgentsView (历史补缺)' && (avDedup.skippedDupSessions > 0 || avDedup.skippedDupTurns > 0)) {
      extras.push(`已自动去重跳过 ${avDedup.skippedDupSessions} 个原生已有会话 / ${avDedup.skippedDupTurns} 轮重复对话`);
    }
    if (st.sealedTurns > 0) extras.push(`🔒 已封存周跳过 ${st.sealedTurns} 轮`);
    if (st.outOfRangeTurns > 0) {
      const span = st.minDate && st.maxDate ? `，实际日志日期 ${st.minDate} ~ ${st.maxDate}` : '';
      extras.push(`📅 超出所选时间段 ${st.outOfRangeTurns} 轮${span}`);
    }
    if (st.turns === 0 && st.skippedSessions === 0 && !extras.length) {
      extras.push('该时间段内无匹配对话');
    }
    const suffix = extras.length ? `（${extras.join('；')}）` : '';
    console.log(
      `   • ${st.label.padEnd(20)}: 提取 ${String(st.turns).padStart(4)} 轮对话 | 跳过未变更会话 ${st.skippedSessions} 个${suffix}`,
    );
  }
  if (selectedAgents.has('orca')) {
    console.log(
      `   • ${'Orca (含 Bot 编排)'.padEnd(18)}: 提取 ${String(orca.dispatches.length).padStart(4)} 条派单 · ${orca.botRequests.length} 条 Bot 请求`,
    );
  }
  if (totalSealedSkipped > 0) {
    console.log(`   💡 提示：共有 ${totalSealedSkipped} 轮对话因所属历史周已封存被跳过；如需强制补传历史周，请加 --force 参数重新运行。`);
  }
  if (totalOutOfRangeSkipped > 0 && ctx.turnsToPush.length === 0) {
    console.log(`   💡 提示：共有 ${totalOutOfRangeSkipped} 轮对话不在当前时间段（${sinceDate} ~ ${untilDate}）内，请核对上方「实际日志日期」并调整 --since / --until。`);
  }

  // Deduplicate against local pushed ledger (unless --force / --rebuild)
  let skippedLocalTurns = 0;
  let skippedLocalOrca = 0;
  if (!opts.force && !opts.rebuild) {
    const beforeT = ctx.turnsToPush.length;
    ctx.turnsToPush = ctx.turnsToPush.filter((t) => !localLedger.turnIds.has(t.id));
    skippedLocalTurns = beforeT - ctx.turnsToPush.length;

    const beforeO = orca.dispatches.length;
    orca.dispatches = orca.dispatches.filter((d) => !localLedger.orcaIds.has(d.id));
    skippedLocalOrca = beforeO - orca.dispatches.length;

    if (skippedLocalTurns > 0 || skippedLocalOrca > 0) {
      console.log(
        `   📒 本地账本去重：已跳过此前推送过的 ${skippedLocalTurns} 轮对话 / ${skippedLocalOrca} 条 Orca（强推请加 --force）`,
      );
    }
  }

  // -------------------------------------------------------------------------
  // Interactive Step 3: Local Project / Folder Selection
  // -------------------------------------------------------------------------
  const turnCountByRepo = new Map();
  for (const t of ctx.turnsToPush) {
    turnCountByRepo.set(t.repo, (turnCountByRepo.get(t.repo) || 0) + 1);
  }
  const discoveredRepos = [...ctx.projectsMap.values()]
    .map((p) => ({
      value: p.id,
      label: p.id,
      hint: `${turnCountByRepo.get(p.id) || 0} 轮${p.local_path ? ` · ${p.local_path}` : ''}`,
      turns: turnCountByRepo.get(p.id) || 0,
    }))
    .sort((a, b) => b.turns - a.turns || a.label.localeCompare(b.label));

  let filterMode = savedCfg.filterMode === 'include' ? 'include' : 'exclude';
  let excludedRepos = new Set(Array.isArray(savedCfg.excludedRepos) ? savedCfg.excludedRepos : []);
  let includedRepos = new Set(Array.isArray(savedCfg.includedRepos) ? savedCfg.includedRepos : []);

  if (opts.includeRepos) {
    filterMode = 'include';
    includedRepos = new Set(opts.includeRepos);
  } else if (opts.excludeRepos) {
    filterMode = 'exclude';
    excludedRepos = new Set(opts.excludeRepos);
  }

  let allowedRepos = new Set(
    discoveredRepos
      .map((r) => r.value)
      .filter((r) => (filterMode === 'include' ? includedRepos.has(r) : !excludedRepos.has(r))),
  );

  if (interactive && discoveredRepos.length > 0) {
    const allowedList = discoveredRepos.filter((r) => allowedRepos.has(r.value)).map((r) => r.value);
    const blockedList = discoveredRepos.filter((r) => !allowedRepos.has(r.value)).map((r) => r.value);
    console.log(
      `\n📁 [步骤 3/3] 本地项目/文件夹（共扫描到 ${discoveredRepos.length} 个 · 记忆策略：${filterMode === 'include' ? '白名单模式' : '排除模式'}）`,
    );
    console.log(
      `   将上传 (${allowedList.length} 个): ${allowedList.slice(0, 8).join(', ')}${allowedList.length > 8 ? ` 等共 ${allowedList.length} 个` : ''}`,
    );
    if (blockedList.length) {
      console.log(`   已排除 (${blockedList.length} 个): ${blockedList.join(', ')}`);
    }
    let editRepos = opts.reconfig || !hasSavedFilter;
    if (!editRepos) {
      const ans = await askLine('   直接回车沿用以上项目，输入 n 重新勾选项目/文件夹: ');
      if (ans.toLowerCase() === 'n') editRepos = true;
    }
    if (editRepos) {
      const picked = await promptMultiSelect('? 请勾选要上传的本地项目 / 文件夹：', discoveredRepos, allowedRepos);
      allowedRepos = new Set(picked);
      const modeAns = await askLine(
        '   以后出现新项目时自动纳入？直接回车=自动纳入(排除模式)，输入 w=严格白名单(仅传已勾项目): ',
      );
      if (modeAns.toLowerCase() === 'w') {
        filterMode = 'include';
        includedRepos = new Set(picked);
      } else {
        filterMode = 'exclude';
        excludedRepos = new Set(discoveredRepos.map((r) => r.value).filter((v) => !allowedRepos.has(v)));
      }
    }
  }

  // Apply project filter across turns, projects, Orca dispatches, watermarks & efficiency records
  const repoAllowed = (repo) => !discoveredRepos.length || allowedRepos.has(repo);
  ctx.turnsToPush = ctx.turnsToPush.filter((t) => repoAllowed(t.repo));
  for (const r of [...ctx.projectsMap.keys()]) {
    if (!repoAllowed(r)) ctx.projectsMap.delete(r);
  }
  for (const [sid, wm] of Object.entries(ctx.newWatermarks)) {
    if (!repoAllowed(wm.repo)) delete ctx.newWatermarks[sid];
  }
  orca.dispatches = orca.dispatches.filter((d) => repoAllowed(d.repo));
  const filteredCodexDirect = codexDirect.filter((x) => repoAllowed(x.repo));
  const filteredCodexSub = codexSub.filter((x) => repoAllowed(x.repo));
  const filteredSwarmSessions = swarmSessions.filter((x) => repoAllowed(x.repo));
  const filteredSingleSessions = singleSessions.filter((x) => repoAllowed(x.repo));

  // Save filter preferences so next run remembers them (skip when --cwd-prefix is used to avoid cross-workspace interference)
  if (!normalizedCwdPrefix) {
    saveAgentConfig({
      filterConfigured: true,
      filterMode,
      excludedAgents: [...excludedAgents],
      excludedRepos: [...excludedRepos],
      includedRepos: [...includedRepos],
    });
  }

  // Link Orca dispatches to nearest preceding Codex turn
  ctx.turnsToPush.sort((a, b) => a.time.localeCompare(b.time));
  const codexByRepo = new Map();
  for (const t of ctx.turnsToPush) {
    if (t.agent === 'codex') {
      const arr = codexByRepo.get(t.repo) || [];
      arr.push(t);
      codexByRepo.set(t.repo, arr);
    }
  }
  for (const od of orca.dispatches) {
    const arr = codexByRepo.get(od.repo) || [];
    let best = null;
    for (const ct of arr) {
      if (ct.time <= od.time) best = ct;
      else break;
    }
    if (best) {
      od.parent_turn_id = best.id;
      best.mode = 'orca_coordinator';
    }
  }

  const aggCodex = (items) => {
    const n = items.length;
    const turns = items.reduce((a, x) => a + x.user_turns, 0);
    const children = items.reduce((a, x) => a + x.child_count, 0);
    const pMsgs = items.reduce((a, x) => a + x.parent_msgs, 0);
    const cMsgs = items.reduce((a, x) => a + x.child_msgs, 0);
    const pMin = Math.round(items.reduce((a, x) => a + x.parent_active_min, 0) * 10) / 10;
    const cMin = Math.round(items.reduce((a, x) => a + x.child_active_min, 0) * 10) / 10;
    const tokItems = items.filter((x) => x.has_native_tokens);
    const pTok = tokItems.reduce((a, x) => a + x.parent_tokens, 0);
    const cTok = tokItems.reduce((a, x) => a + x.child_tokens, 0);
    const totTok = pTok + cTok;
    const pCache = tokItems.reduce((a, x) => a + x.parent_cached_tokens, 0);
    const cCache = tokItems.reduce((a, x) => a + x.child_cached_tokens, 0);
    const pIn = tokItems.reduce((a, x) => a + x.parent_input_tokens, 0);
    const cIn = tokItems.reduce((a, x) => a + x.child_input_tokens, 0);
    const pOut = tokItems.reduce((a, x) => a + x.parent_output_tokens, 0);
    const cOut = tokItems.reduce((a, x) => a + x.child_output_tokens, 0);
    return {
      session_count: n,
      user_turns: turns,
      avg_turns_per_session: Math.round((turns / Math.max(1, n)) * 10) / 10,
      total_children: children,
      avg_children_per_session: Math.round((children / Math.max(1, n)) * 10) / 10,
      parent_msgs: pMsgs,
      child_msgs: cMsgs,
      total_msgs: pMsgs + cMsgs,
      msgs_per_turn: Math.round(((pMsgs + cMsgs) / Math.max(1, turns)) * 10) / 10,
      parent_active_min: pMin,
      child_active_min: cMin,
      total_active_min: Math.round((pMin + cMin) * 10) / 10,
      avg_parent_min_per_turn: Math.round((pMin / Math.max(1, turns)) * 100) / 100,
      avg_total_min_per_turn: Math.round(((pMin + cMin) / Math.max(1, turns)) * 100) / 100,
      native_token_sessions: tokItems.length,
      parent_tokens_m: Math.round((pTok / 1e6) * 1000) / 1000,
      child_tokens_m: Math.round((cTok / 1e6) * 1000) / 1000,
      total_tokens_m: Math.round((totTok / 1e6) * 1000) / 1000,
      output_tokens_m: Math.round(((pOut + cOut) / 1e6) * 1000) / 1000,
      cache_hit_pct: Math.round(((pCache + cCache) / Math.max(1, pIn + cIn)) * 1000) / 10,
      parent_share_pct: totTok > 0 ? Math.round((pTok / totTok) * 1000) / 10 : 0,
      child_share_pct: totTok > 0 ? Math.round((cTok / totTok) * 1000) / 10 : 0,
    };
  };

  const byAgentCount = {};
  for (const t of ctx.turnsToPush) {
    byAgentCount[t.agent] = (byAgentCount[t.agent] || 0) + 1;
  }

  const payload = {
    sourceHost: identity.host,
    machineFingerprint: identity.fingerprint,
    platform: identity.platform,
    osUser: identity.osUser,
    mode: opts.rebuild || opts.force ? 'rebuild' : 'incremental',
    projects: [...ctx.projectsMap.values()],
    weeks: [...ctx.weeksMap.values()],
    turns: ctx.turnsToPush,
    orca_dispatches: orca.dispatches,
    session_watermarks: ctx.newWatermarks,
    efficiency: {
      codex_direct_vs_subagent: {
        direct: aggCodex(filteredCodexDirect),
        subagent: aggCodex(filteredCodexSub),
        by_repo: [...ctx.projectsMap.keys()]
          .map((r) => ({
            repo: r,
            direct_sessions: filteredCodexDirect.filter((x) => x.repo === r).length,
            subagent_sessions: filteredCodexSub.filter((x) => x.repo === r).length,
            subagent_children: filteredCodexSub.filter((x) => x.repo === r).reduce((a, x) => a + x.child_count, 0),
            direct_turns: filteredCodexDirect.filter((x) => x.repo === r).reduce((a, x) => a + x.user_turns, 0),
            subagent_turns: filteredCodexSub.filter((x) => x.repo === r).reduce((a, x) => a + x.user_turns, 0),
            direct_tokens_m: Math.round((filteredCodexDirect.filter((x) => x.repo === r).reduce((a, x) => a + x.total_tokens, 0) / 1e6) * 1000) / 1000,
            subagent_tokens_m: Math.round((filteredCodexSub.filter((x) => x.repo === r).reduce((a, x) => a + x.total_tokens, 0) / 1e6) * 1000) / 1000,
          }))
          .filter((x) => x.direct_sessions + x.subagent_sessions > 0),
        top_direct_sessions: filteredCodexDirect.sort((a, b) => b.total_msgs - a.total_msgs).slice(0, 12),
        top_subagent_sessions: filteredCodexSub.sort((a, b) => b.child_count - a.child_count).slice(0, 15),
      },
      antigravity_swarm: {
        swarm_session_count: filteredSwarmSessions.length,
        single_session_count: filteredSingleSessions.length,
        total_workers: filteredSwarmSessions.reduce((a, x) => a + x.worker_count, 0),
        total_tokens_m: Math.round(filteredSwarmSessions.reduce((a, x) => a + x.total_tokens_m, 0) * 1000) / 1000,
        orch_tokens_m: Math.round(filteredSwarmSessions.reduce((a, x) => a + x.orch_tokens_m, 0) * 1000) / 1000,
        work_tokens_m: Math.round(filteredSwarmSessions.reduce((a, x) => a + x.work_tokens_m, 0) * 1000) / 1000,
        coord_tokens_m: Math.round(filteredSwarmSessions.reduce((a, x) => a + x.coord_tokens_m, 0) * 1000) / 1000,
        worker_tokens_m: Math.round(filteredSwarmSessions.reduce((a, x) => a + x.worker_tokens_m, 0) * 1000) / 1000,
        orch_min: Math.round(filteredSwarmSessions.reduce((a, x) => a + x.orch_min, 0) * 10) / 10,
        work_min: Math.round(filteredSwarmSessions.reduce((a, x) => a + x.work_min, 0) * 10) / 10,
        sessions: filteredSwarmSessions,
        single_baseline: {
          count: filteredSingleSessions.length,
          total_tokens_m: Math.round(filteredSingleSessions.reduce((a, x) => a + x.total_tokens_m, 0) * 1000) / 1000,
          total_min: Math.round(filteredSingleSessions.reduce((a, x) => a + x.total_min, 0) * 10) / 10,
        },
      },
      orca_cross_harness: {
        runs: orca.runs,
        total_dispatches: orca.dispatches.length,
        total_wall_hours: Math.round((orca.dispatches.reduce((a, x) => a + x.duration_min, 0) / 60) * 10) / 10,
        avg_dispatch_min: Math.round((orca.dispatches.reduce((a, x) => a + x.duration_min, 0) / Math.max(1, orca.dispatches.length)) * 10) / 10,
        agy_fit_count: orca.dispatches.filter((x) => x.verdict === 'agy_fit').length,
        optimize_count: orca.dispatches.filter((x) => x.verdict === 'optimize').length,
        codex_direct_count: orca.dispatches.filter((x) => x.verdict === 'codex_direct').length,
        by_repo: [...new Set(orca.dispatches.map((x) => x.repo))].sort().map((r) => ({
          repo: r,
          dispatches: orca.dispatches.filter((x) => x.repo === r).length,
          wall_hours: Math.round((orca.dispatches.filter((x) => x.repo === r).reduce((a, x) => a + x.duration_min, 0) / 60) * 10) / 10,
          agy_fit: orca.dispatches.filter((x) => x.repo === r && x.verdict === 'agy_fit').length,
          optimize: orca.dispatches.filter((x) => x.repo === r && x.verdict === 'optimize').length,
          codex_direct: orca.dispatches.filter((x) => x.repo === r && x.verdict === 'codex_direct').length,
        })),
        dispatches: orca.dispatches.map((d) => ({
          id: d.id, repo: d.repo, run_id: d.run_id, time: d.time, duration_min: d.duration_min,
          duration: d.duration, title: d.title, status: d.status, assignee_handle: d.assignee_handle,
          prompt_chars: d.prompt_chars, output_chars: d.output_chars,
          verdict: d.verdict, verdict_label: d.verdict_label, reason: d.reason,
        })),
      },
      orca_bot_orchestration: {
        total_requests: orca.botRequests.length,
        answered_count: orca.botRequests.filter((x) => x.outcome === 'answered').length,
        avg_duration_sec: Math.round(
          orca.botRequests.reduce((a, x) => a + x.duration_sec, 0) / Math.max(1, orca.botRequests.length),
        ),
        max_depth: orca.botRequests.reduce((m, x) => Math.max(m, x.depth), 0),
        by_pair: [...new Set(orca.botRequests.map((x) => `${x.from_bot} ➔ ${x.to_bot}`))].map((pair) => {
          const grp = orca.botRequests.filter((x) => `${x.from_bot} ➔ ${x.to_bot}` === pair);
          return {
            pair,
            count: grp.length,
            answered: grp.filter((x) => x.outcome === 'answered').length,
            avg_duration_sec: Math.round(grp.reduce((a, x) => a + x.duration_sec, 0) / Math.max(1, grp.length)),
          };
        }),
        requests: orca.botRequests.slice(-50),
      },
    },
  };

  const agentSummary = Object.entries(byAgentCount)
    .map(([k, v]) => `${k}:${v}`)
    .join(', ');
  console.log(
    `\n📦 汇总结果（${sinceDate} ~ ${untilDate}）：项目 ${payload.projects.length} 个 | 待上传新对话 ${ctx.turnsToPush.length} 轮 (${agentSummary || '无新增'}) | Orca ${orca.dispatches.length} 条 | Bot ${orca.botRequests.length} 条 | 跳过未变更会话 ${ctx.skippedUnchanged} 个`,
  );

  if (opts.dryRun || !pushUrl) {
    console.log('🧪 --dry-run 模式，未实际发送请求。');
    return;
  }

  if (
    !opts.force &&
    !opts.rebuild &&
    ctx.turnsToPush.length === 0 &&
    orca.dispatches.length === 0 &&
    orca.botRequests.length === 0
  ) {
    console.log(
      '✨ 所选范围内没有新的未推送数据，已跳过上传。如需扩大时间范围可加 --since YYYY-MM-DD，如需强制重新推送已推记录请加 --force。',
    );
    return;
  }

  if (interactive) {
    const confirmAns = await askLine('🚀 确认开始上传以上数据？[Y/n] (直接回车执行，输入 n 取消): ');
    if (confirmAns.toLowerCase() === 'n') {
      console.log('已取消本次上传（你的过滤偏好已保存）。');
      return;
    }
  }

  const res = await requestJson(pushUrl, { method: 'POST', body: payload, timeoutMs: 120_000 });
  const result = res.data;
  if (!res.ok) {
    console.error(`❌ 上传失败: ${result.error || res.status}`);
    process.exit(1);
  }
  updateLocalPushedLedger(ledgerKey, {
    turns: payload.turns,
    orcaDispatches: payload.orca_dispatches,
    sessionWatermarks: payload.session_watermarks,
  });
  if (!normalizedCwdPrefix) {
    saveAgentConfig({ lastUploadedDate: today });
  }
  console.log(`✅ ${result.message}`);
  console.log(`📒 已更新本地推送账本（本次记录 ${payload.turns.length} 轮对话 / ${payload.orca_dispatches.length} 条 Orca，下次自动跳过；强推请加 --force）。`);
  if (!normalizedCwdPrefix) {
    console.log(`💾 已记住本次上传时间 (${today}) 与平台/项目过滤配置，下次运行直接回车即可继续增量同步。`);
  }
}

main().catch((err) => {
  const code = err?.code || err?.cause?.code || '';
  const causeMsg = err?.cause?.message ? ` (${err.cause.message})` : '';
  console.error(`❌ 同步异常: ${err instanceof Error ? err.message : err}${causeMsg}${code ? ` [${code}]` : ''}`);
  if (['ECONNREFUSED', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND'].includes(code)) {
    console.error('💡 排查建议：');
    console.error('   1) 请在浏览器打开服务器地址 + /api/health 确认网络可达（如 Tailscale/局域网是否连通）；');
    console.error('   2) 若刚刚在升级/重启服务端，请等待 3 秒后重试；');
    console.error('   3) 同局域网可直接把 URL 中的 IP 换成服务端局域网 IP 再试。');
  }
  process.exit(1);
});
