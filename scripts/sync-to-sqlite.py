#!/usr/bin/env python3
"""
Incremental cross-platform native multi-agent telemetry -> SQLite sync engine for my-ai-life.

Completely independent of AgentsView (never reads ~/.agentsview/sessions.db,
preventing any duplicate sessions even when AgentsView is installed).

Supported Native Read-Only Sources (macOS / Windows / Linux):
  - Codex (~/.codex/sessions/**/*.jsonl)
  - Antigravity & Antigravity CLI (~/.gemini/antigravity*, conversation_summaries.db + brain/*/transcript.jsonl)
  - Claude Code (~/.claude/projects/**/*.jsonl)
  - WorkBuddy (~/.workbuddy/projects/**/*.jsonl)
  - DeepSeek Harness & DeepSeek Harness Desktop (~/.dsh/sessions/**/session*.jsonl[.zstd])
  - DoubaoWork / 豆包工作 (~/DoubaoWork, ~/.doubaowork, AppData/DoubaoWork, $DOUBAOWORK_DIR)
  - Orca Cross-Harness (AppData/orca/orchestration.db)

Strict incremental guarantees:
  - Sealed historical ISO weeks (Monday-Sunday) are skipped unless --rebuild is set.
  - Locked curated prompt_cases, user prompt_favorites, and manual wechat_milestones are NEVER overwritten.
"""

import argparse
import hashlib
import json
import os
import platform
import re
import sqlite3
import subprocess
import sys
import time
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import unquote

TZ_CN = timezone(timedelta(hours=8))
START_CN = "2026-10-01 00:00:00"

ROOT_DIR = Path(__file__).resolve().parent.parent
DEFAULT_DB = ROOT_DIR / "data" / "my-ai-life.sqlite"
SCHEMA_SQL = ROOT_DIR / "apps" / "api" / "src" / "db" / "schema.sql"
LOCAL_CONFIG_PATH = Path(os.environ.get("LOCAL_SYNC_CONFIG", str(ROOT_DIR / "config" / "local.json")))


def load_local_config():
    cfg = {
        "ownerId": os.environ.get("DEFAULT_ADMIN_ID", "usr_admin"),
        "since": "2026-10-01",
        "projects": [],
        "orcaRunRepoMap": {},
        "sessionRepoOverrides": {},
        "extraSwarmWorkers": {},
        "excludeSessionIds": [],
        "seedPromptsPath": "",
        "seedWechatPath": "",
    }
    if LOCAL_CONFIG_PATH.exists():
        try:
            loaded = json.loads(LOCAL_CONFIG_PATH.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                cfg.update(loaded)
        except Exception:
            pass
    return cfg


LOCAL_CFG = load_local_config()
DEFAULT_OWNER_ID = str(LOCAL_CFG.get("ownerId") or "usr_admin")
START_CN = f"{LOCAL_CFG.get('since') or '2026-10-01'} 00:00:00"
PROJECTS_DEF = [
    (p["id"], p.get("label") or p["id"], p.get("localPath") or "", int(p.get("sortOrder") or (idx + 1)))
    for idx, p in enumerate(LOCAL_CFG.get("projects") or [])
    if p.get("id")
]
PROJECT_KEYWORDS = [
    (p["id"], [str(k).lower() for k in (p.get("keywords") or [p["id"]])])
    for p in (LOCAL_CFG.get("projects") or [])
    if p.get("id")
]
TARGET_REPOS = [p[0] for p in PROJECTS_DEF]
ORCA_RUN_REPO_MAP = dict(LOCAL_CFG.get("orcaRunRepoMap") or {})
SESSION_REPO_OVERRIDES = dict(LOCAL_CFG.get("sessionRepoOverrides") or {})
EXTRA_SWARM_WORKERS = dict(LOCAL_CFG.get("extraSwarmWorkers") or {})
EXCLUDE_SESSION_IDS = set(LOCAL_CFG.get("excludeSessionIds") or [])

_sp = str(LOCAL_CFG.get("seedPromptsPath") or "").strip()
_sw = str(LOCAL_CFG.get("seedWechatPath") or "").strip()
SEED_PROMPTS = (ROOT_DIR / _sp) if _sp and not Path(_sp).is_absolute() else (Path(_sp) if _sp else None)
SEED_WECHAT = (ROOT_DIR / _sw) if _sw and not Path(_sw).is_absolute() else (Path(_sw) if _sw else None)

ORCH_TOOLS = {
    "swarm", "invoke_subagent", "send_message", "manage_subagents", "define_subagent",
    "schedule", "manage_task", "update_focus", "update_steps", "run_workflow",
}

UUID_RE = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.I)

NOISE_PREFIXES = (
    "<SYSTEM_MESSAGE>",
    "The following is a <SYSTEM_MESSAGE>",
    "<subagent_notification>",
    "<turn_aborted>",
    "<INSTRUCTIONS>",
    "# AGENTS.md instructions",
    "<permissions instructions>",
    "[board]",
    "[swarm]",
    "You are a ",
    "You are an ",
    "<CONTEXT_SUMMARY>",
    "──── From:",
    "--- From:",
    "[Message] timestamp=",
    "Stop hook blocked termination:",
    "[Checkpoint]",
    "<external_codex_apps_open_page>",
    "<external_codex_apps_selected_page",
    "<task_notification>",
    "Execution paused —",
    "[SYSTEM]",
    "[ORCA_",
    "Model produced invalid output",
    "This session is being continued from a previous conversation",
)

MINOR_PREFIXES = (
    "继续", "好的", "好", "可以", "确认", "同意", "没问题", "行", "ok", "yes",
    "提交", "push", "git ", "清理", "删除", "按你的", "采用", "选", "1", "2", "3", "已关闭",
    "重启", "开始吧", "执行吧", "按方案", "下一步", "继续工作", "可以的",
)


def resolve_platform_dirs():
    home = Path.home()
    sys_name = platform.system().lower()
    if sys_name == "darwin":
        app_data = home / "Library" / "Application Support"
        local_app_data = app_data
    elif sys_name == "windows":
        app_data = Path(os.environ.get("APPDATA") or (home / "AppData" / "Roaming"))
        local_app_data = Path(os.environ.get("LOCALAPPDATA") or (home / "AppData" / "Local"))
    else:
        app_data = Path(os.environ.get("XDG_CONFIG_HOME") or (home / ".config"))
        local_app_data = Path(os.environ.get("XDG_DATA_HOME") or (home / ".local" / "share"))

    def dedupe(paths):
        seen = set()
        out = []
        for p in paths:
            if not p:
                continue
            rp = Path(p).expanduser().resolve()
            if rp in seen or not rp.exists():
                continue
            seen.add(rp)
            out.append(rp)
        return out

    return {
        "codex_dirs": dedupe([
            Path(os.environ["CODEX_HOME"]) / "sessions" if os.environ.get("CODEX_HOME") else None,
            home / ".codex" / "sessions",
        ]),
        "antigravity_roots": [
            (agent, p)
            for agent, p in [
                ("antigravity", Path(os.environ.get("ANTIGRAVITY_HOME") or (home / ".gemini" / "antigravity"))),
                ("antigravity-cli", home / ".gemini" / "antigravity-cli"),
            ]
            if p.exists()
        ],
        "claude_dirs": dedupe([
            Path(os.environ["CLAUDE_CONFIG_DIR"]) / "projects" if os.environ.get("CLAUDE_CONFIG_DIR") else None,
            home / ".claude" / "projects",
        ]),
        "workbuddy_dirs": dedupe([
            Path(os.environ["WORKBUDDY_HOME"]) / "projects" if os.environ.get("WORKBUDDY_HOME") else None,
            home / ".workbuddy" / "projects",
            app_data / "WorkBuddy" / "projects",
        ]),
        "dsh_dirs": dedupe([
            Path(os.environ["DSH_HOME"]) / "sessions" if os.environ.get("DSH_HOME") else None,
            home / ".dsh" / "sessions",
            app_data / "@deepseek-ai" / "dsh-desktop" / "sessions",
            local_app_data / "@deepseek-ai" / "dsh-desktop" / "sessions",
        ]),
        "doubao_dirs": dedupe([
            os.environ.get("DOUBAOWORK_DIR") or None,
            home / "DoubaoWork",
            home / ".doubaowork",
            home / ".doubao",
            app_data / "DoubaoWork",
            local_app_data / "DoubaoWork",
            app_data / "Doubao",
            local_app_data / "Doubao",
        ]),
        "orca_dbs": dedupe([
            os.environ.get("ORCA_DB_PATH") or None,
            app_data / "orca" / "orchestration.db",
            local_app_data / "orca" / "orchestration.db",
            home / ".orca" / "orchestration.db",
        ]),
    }


def now_cn_str():
    return datetime.now(TZ_CN).strftime("%Y-%m-%d %H:%M:%S")


def parse_dt_cn(ts):
    if ts is None or ts == "":
        return None
    if isinstance(ts, (int, float)):
        if ts <= 0:
            return None
        sec = ts / 1000.0 if ts > 1e12 else float(ts)
        try:
            return datetime.fromtimestamp(sec, tz=timezone.utc).astimezone(TZ_CN)
        except Exception:
            return None
    s = str(ts).strip()
    if re.match(r"^\d{10,13}$", s):
        num = float(s)
        sec = num / 1000.0 if num > 1e12 else num
        try:
            return datetime.fromtimestamp(sec, tz=timezone.utc).astimezone(TZ_CN)
        except Exception:
            return None
    if re.match(r"^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}", s):
        s = s.replace(" ", "T") + "+00:00"
    elif s.endswith("Z"):
        s = s[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(s)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(TZ_CN)
    except Exception:
        return None


def fmt_cn(dt):
    return dt.strftime("%Y-%m-%d %H:%M:%S") if dt else ""


def to_cn_str(ts):
    return fmt_cn(parse_dt_cn(ts))


def iso_week_info(cn_ts):
    dt = datetime.strptime(cn_ts[:10], "%Y-%m-%d")
    iso_y, iso_w, _ = dt.isocalendar()
    monday = dt - timedelta(days=dt.weekday())
    sunday = monday + timedelta(days=6)
    return f"{iso_y}-W{iso_w:02d}", monday.strftime("%Y-%m-%d"), sunday.strftime("%Y-%m-%d")


def iso_week_bounds(iso_week):
    y_str, w_str = iso_week.split("-W")
    monday = datetime.fromisocalendar(int(y_str), int(w_str), 1)
    sunday = monday + timedelta(days=6)
    return monday.strftime("%Y-%m-%d"), sunday.strftime("%Y-%m-%d")


def current_iso_week():
    dt = datetime.now(TZ_CN)
    y, w, _ = dt.isocalendar()
    return f"{y}-W{w:02d}"


def match_repo(text, session_id=""):
    for suffix, repo_id in SESSION_REPO_OVERRIDES.items():
        if session_id.endswith(suffix):
            return repo_id
    raw = str(text or "").strip()
    if raw.startswith("file://"):
        raw = unquote(raw[7:])
    t = raw.lower()
    for repo_id, kws in PROJECT_KEYWORDS:
        if any(k in t for k in kws):
            return repo_id
    if not PROJECT_KEYWORDS and raw:
        return normalize_repo_fallback(raw)
    return None


def normalize_repo_fallback(raw_path):
    s = str(raw_path or "").strip()
    if not s:
        return "general"
    if s.startswith("file://"):
        s = unquote(s[7:])
    s = s.replace("\\", "/")
    m = re.search(r"([^/]+)-worktrees(?:/|$)", s)
    if m:
        return m.group(1)
    m2 = re.search(r"orca-workspaces/([^/]+)(?:/|$)", s)
    if m2:
        return m2.group(1)
    parts = [p for p in s.split("/") if p]
    return (parts[-1].lstrip(".") if parts else "general") or "general"


def extract_text_from_blocks(content):
    if not content:
        return ""
    if isinstance(content, str):
        return content.strip()
    if isinstance(content, list):
        parts = []
        for b in content:
            if not b:
                continue
            if isinstance(b, str):
                parts.append(b)
            elif isinstance(b, dict):
                btype = str(b.get("type") or "")
                if btype in ("tool_result", "tool_use", "thinking", "reasoning"):
                    continue
                if isinstance(b.get("text"), str) and b["text"].strip():
                    parts.append(b["text"])
                elif isinstance(b.get("content"), str) and b["content"].strip():
                    parts.append(b["content"])
        return "\n".join(parts).strip()
    if isinstance(content, dict) and isinstance(content.get("text"), str):
        return content["text"].strip()
    return ""


def read_possibly_zstd(fp: Path) -> str:
    if fp.suffix in (".zstd", ".zst"):
        # Try Python 3.14+ stdlib compression.zstd or third-party zstandard
        try:
            import zstandard  # type: ignore
            return zstandard.ZstdDecompressor().decompress(fp.read_bytes()).decode("utf-8", errors="replace")
        except Exception:
            pass
        # Fallback to zstd CLI
        try:
            return subprocess.check_output(["zstd", "-dc", str(fp)], stderr=subprocess.DEVNULL).decode("utf-8", errors="replace")
        except Exception:
            pass
        # Fallback to Node 24 built-in zlib.zstdDecompressSync
        try:
            return subprocess.check_output(
                ["node", "-e", "const fs=require('node:fs'),z=require('node:zlib');process.stdout.write(z.zstdDecompressSync(fs.readFileSync(process.argv[1])))", str(fp)],
                stderr=subprocess.DEVNULL,
            ).decode("utf-8", errors="replace")
        except Exception:
            return ""
    try:
        return fp.read_text(encoding="utf-8", errors="replace")
    except Exception:
        return ""


def clean_user_prompt(raw):
    if not raw:
        return ""
    s = str(raw).strip()
    m = re.search(r"<USER_REQUEST>\s*(.*?)\s*</USER_REQUEST>", s, re.S)
    if m:
        s = m.group(1).strip()
    s = re.sub(r"<ADDITIONAL_METADATA>.*?</ADDITIONAL_METADATA>", "", s, flags=re.S).strip()
    s = re.sub(r"<environment_context>.*?</environment_context>", "", s, flags=re.S).strip()
    s = re.sub(r"<collaboration_mode>.*?</collaboration_mode>", "", s, flags=re.S).strip()
    if "<codex_internal_context" in s:
        gm = re.search(r'User set the goal:\s*"(.*?)"\s*User set goal status', s, re.S)
        if gm:
            s = gm.group(1).strip()
        else:
            s = re.sub(r"<codex_internal_context.*?</codex_internal_context>", "", s, flags=re.S).strip()
    for pref in NOISE_PREFIXES:
        if s.startswith(pref):
            return ""
    if "[orca]" in s[:120].lower() and ("dispatch" in s[:250].lower() or "worker_done" in s[:250].lower()):
        return ""
    if "Task ID:" in s[:120] and "Dispatch ID:" in s[:250]:
        return ""
    if s.startswith("{") and s.endswith("}") and len(s) < 400:
        return ""
    return s.strip()


def parse_question_reply(prompt):
    if "<send_user_message_question_reply>" not in prompt:
        return None
    m = re.search(r"<send_user_message_question_reply>\s*(.*?)\s*</send_user_message_question_reply>", prompt, re.S)
    if not m:
        return None
    try:
        items = json.loads(m.group(1).strip())
        if isinstance(items, list) and items:
            parts = []
            short_ans = []
            for it in items:
                q = (it.get("question") or "").strip()
                a = (it.get("answer") or "").strip()
                if a:
                    short_ans.append(a)
                parts.append(f"【AI 提问】{q}\n【人类选择/回复】{a}")
            return ("\n\n".join(parts), "；".join(short_ans))
    except Exception:
        pass
    return None


def fmt_duration(sec):
    sec = max(0, int(sec))
    if sec < 60:
        return f"{sec}秒"
    m = sec // 60
    if m < 60:
        return f"{m}分钟"
    h = m // 60
    rm = m % 60
    return f"{h}小时{rm}分" if rm else f"{h}小时"


def clean_md_plain(text):
    s = re.sub(r"```.*?```", " [代码块] ", text, flags=re.S)
    s = re.sub(r"\[([^\]]+)\]\([^\)]+\)", r"\1", s)
    s = re.sub(r"`([^`]+)`", r"\1", s)
    s = re.sub(r"/Users/[^\s,;，；。\]\)]+", lambda m: Path(m.group(0)).name, s)
    s = re.sub(r"[#*_>]+", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def build_nav_summary(prompt, qa_short=None):
    if qa_short:
        s = f"回答 AI 确认：{qa_short}"
        return s[:96] + ("…" if len(s) > 96 else "")
    cleaned = clean_md_plain(prompt)
    if len(cleaned) <= 98:
        return cleaned
    for sep in ("。", "；", "！", "？", "\n"):
        idx = cleaned.find(sep, 40, 125)
        if idx != -1:
            return cleaned[:idx + 1]
    return cleaned[:105].rstrip() + "…"


def make_card_title(prompt, qa_short=None):
    if qa_short:
        s = f"确认回复：{qa_short}"
        return s[:54] + ("…" if len(s) > 54 else "")
    cleaned = clean_md_plain(prompt)
    for sep in ("。", "；", "\n", "？", "！"):
        idx = cleaned.find(sep, 14, 58)
        if idx != -1:
            return cleaned[:idx]
    return cleaned[:52] + ("…" if len(cleaned) > 52 else "")


def classify_work_type(prompt, title=""):
    t = (prompt + " " + title).lower()
    if any(k in t for k in ("压测", "k6", "性能", "并发", "缓存", "cdn", "延迟", "瓶颈", "6000", "7680")):
        return "性能优化"
    if any(k in t for k in ("复审", "审阅", "审计", "review", "检查代码", "复核", "核查")):
        return "代码审核"
    if any(k in t for k in ("架构", "重构", "解耦", "迁移", "裁剪", "脚手架", "对齐", "ghostfolio", "分层", "saas", "多租户")):
        return "架构优化"
    if any(k in t for k in ("修复", "bug", "缺陷", "问题包", "报错", "失败", "修一下", "返修", "202612")):
        return "缺陷修复"
    if any(k in t for k in ("e2e", "测试", "验收", "单测", "集成测试", "复测", "vitest", "覆盖度")):
        return "测试验收"
    if any(k in t for k in ("skill", "规范", "worktree", "插件", "hooks", "记忆", "文档", "模板", "门禁")):
        return "工程规范与工具"
    if any(k in t for k in ("计划", "规划", "prd", "原型", "方案", "需求", "设计", "分析", "分享", "复盘")):
        return "需求与规划"
    return "功能实现"


def short_hash(s: str) -> str:
    return hashlib.sha1(s.encode("utf-8")).hexdigest()[:8]


def agent_prefix(agent: str) -> str:
    return {
        "codex": "cod",
        "antigravity": "ant",
        "antigravity-cli": "ant",
        "claude": "cla",
        "workbuddy": "wor",
        "deepseek-harness": "dsh",
        "doubaowork": "dbw",
    }.get(agent, agent[:3])


def init_db(db_path: Path, owner_id: str = DEFAULT_OWNER_ID):
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(db_path))
    conn.row_factory = sqlite3.Row
    if SCHEMA_SQL.exists():
        conn.executescript(SCHEMA_SQL.read_text(encoding="utf-8"))
    for pid, label, lpath, order in PROJECTS_DEF:
        conn.execute(
            "INSERT OR IGNORE INTO projects(owner_user_id, id, label, local_path, sort_order) VALUES (?, ?, ?, ?, ?)",
            (owner_id, pid, label, lpath, order),
        )
    if SEED_PROMPTS and SEED_PROMPTS.exists():
        cases = json.loads(SEED_PROMPTS.read_text(encoding="utf-8"))
        for idx, c in enumerate(cases):
            conn.execute(
                """INSERT OR IGNORE INTO prompt_cases(
                    id, owner_user_id, curated_batch, locked, tag, repo, iso_week, anchor_id, time,
                    title, summary, highlights_json, original_prompt, corrections_json,
                    outcome, improved_prompt, sort_order
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    c["id"], owner_id, c.get("curated_batch", "seed"), 1 if c.get("locked", True) else 0,
                    c.get("tag", "实战案例"), c.get("repo", "general"), c.get("iso_week", "2026-W51"),
                    c.get("anchor_id", ""), c.get("time", ""), c.get("title", ""), c.get("summary", ""),
                    json.dumps(c.get("highlights", []), ensure_ascii=False),
                    c.get("original_prompt", ""),
                    json.dumps(c.get("corrections", []), ensure_ascii=False),
                    c.get("outcome", ""), c.get("improved_prompt", ""), idx + 1,
                ),
            )
    if SEED_WECHAT and SEED_WECHAT.exists():
        wlist = json.loads(SEED_WECHAT.read_text(encoding="utf-8"))
        ts_now = now_cn_str()
        for w in wlist:
            conn.execute(
                """INSERT OR IGNORE INTO wechat_milestones(
                    id, owner_user_id, iso_week, repo, time, end_time, nav_summary, title, prompt, output, attachments_json, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    w["id"], owner_id, w["iso_week"], w["repo"], w["time"], w.get("end_time", w["time"]),
                    w.get("nav_summary", w["title"]), w["title"], w.get("prompt", ""),
                    w.get("output", ""), json.dumps(w.get("attachments", []), ensure_ascii=False), ts_now,
                ),
            )
    conn.commit()
    return conn


def finalize_turns(raw_turns, session_id, short_id, repo, agent, mode, seen_turn_ids):
    out = []
    pref = agent_prefix(agent)
    for idx, t in enumerate(raw_turns):
        if not t["time"] or t["time"] < START_CN:
            continue
        tid = f"{pref}:{short_id}:t{idx}"
        if tid in seen_turn_ids:
            continue
        seen_turn_ids.add(tid)
        outs = [o for o in t["outputs"] if o and o.strip()]
        final_out = outs[-1] if outs else ""
        if len(outs) >= 2 and len(final_out) < 180:
            final_out = outs[-2] + "\n\n---\n\n" + final_out
        dt1 = parse_dt_cn(t["time"].replace(" ", "T") + "+08:00")
        dt2 = parse_dt_cn((t["end_time"] or t["time"]).replace(" ", "T") + "+08:00")
        dur_sec = max(0, int((dt2 - dt1).total_seconds())) if (dt1 and dt2) else 0
        iso_w, _, _ = iso_week_info(t["time"])
        out.append({
            "id": tid, "session_id": session_id, "repo": repo, "agent": agent, "mode": mode,
            "iso_week": iso_w, "time": t["time"], "end_time": t["end_time"] or t["time"],
            "duration_sec": dur_sec, "duration": fmt_duration(dur_sec),
            "prompt": t["prompt"], "output": final_out[:16000],
            "prompt_chars": len(t["prompt"]), "output_chars": len(final_out),
            "tool_calls": t["tool_calls"], "orca_children": [],
        })
    return out


# ---------------------------------------------------------------------------
# Native Parsers (Codex, Antigravity, Claude, WorkBuddy, DeepSeek, DoubaoWork, Orca)
# ---------------------------------------------------------------------------

def parse_codex_jsonl(fp: Path):
    in_tok = cache_tok = out_tok = reason_tok = tot_tok = 0
    prev_t = first_t = last_t = None
    active_sec = 0.0
    turns = []
    cur_turn = None
    tool_calls = 0
    msg_count = 0
    cwd = ""
    parent_uuid = ""
    m = UUID_RE.search(fp.name)
    suuid = m.group(0).lower() if m else ""

    try:
        lines = fp.read_text(encoding="utf-8", errors="replace").splitlines()
    except Exception:
        return None
    for line in lines:
        if not line.strip():
            continue
        try:
            obj = json.loads(line)
        except Exception:
            continue
        ts_dt = parse_dt_cn(obj.get("timestamp"))
        if ts_dt:
            if not first_t or ts_dt < first_t:
                first_t = ts_dt
            if not last_t or ts_dt > last_t:
                last_t = ts_dt
            if prev_t:
                gap = (ts_dt - prev_t).total_seconds()
                if 0 <= gap <= 600:
                    active_sec += gap
            prev_t = ts_dt

        otype = obj.get("type")
        payload = obj.get("payload") or {}
        if otype == "session_meta":
            if payload.get("id") and not suuid:
                suuid = str(payload["id"]).lower()
            if payload.get("cwd") and not cwd:
                cwd = str(payload["cwd"])
            src = payload.get("source")
            if isinstance(src, dict):
                ptid = (((src.get("subagent") or {}).get("thread_spawn") or {}).get("parent_thread_id") or "")
                if ptid:
                    parent_uuid = str(ptid).lower()
        elif otype == "event_msg":
            etype = payload.get("type")
            if etype == "token_count":
                tu = (payload.get("info") or {}).get("total_token_usage") or {}
                if tu:
                    in_tok = max(in_tok, int(tu.get("input_tokens") or 0))
                    cache_tok = max(cache_tok, int(tu.get("cached_input_tokens") or 0))
                    out_tok = max(out_tok, int(tu.get("output_tokens") or 0))
                    reason_tok = max(reason_tok, int(tu.get("reasoning_output_tokens") or 0))
                    tot_tok = max(tot_tok, int(tu.get("total_tokens") or 0))
            elif etype == "user_message":
                msg_count += 1
                msg = clean_user_prompt(payload.get("message") or "")
                if msg:
                    clipped = msg[:6000]
                    if not cur_turn or cur_turn["prompt"] != clipped:
                        if cur_turn:
                            turns.append(cur_turn)
                        cn = fmt_cn(ts_dt)
                        cur_turn = {"time": cn, "end_time": cn, "prompt": clipped, "outputs": [], "tool_calls": 0}
            elif etype == "agent_message":
                msg_count += 1
                txt = (payload.get("message") or "").strip()
                if txt and cur_turn:
                    cur_turn["outputs"].append(txt[:16000])
                    if ts_dt:
                        cur_turn["end_time"] = fmt_cn(ts_dt)
        elif otype == "response_item":
            rtype = payload.get("type")
            if rtype in ("function_call", "custom_tool_call"):
                tool_calls += 1
                msg_count += 1
                if cur_turn:
                    cur_turn["tool_calls"] += 1
            elif rtype == "message" and payload.get("role") == "user":
                msg_count += 1
                msg = clean_user_prompt(extract_text_from_blocks(payload.get("content")))
                if msg:
                    clipped = msg[:6000]
                    if not cur_turn or cur_turn["prompt"] != clipped:
                        if cur_turn:
                            turns.append(cur_turn)
                        cn = fmt_cn(ts_dt)
                        cur_turn = {"time": cn, "end_time": cn, "prompt": clipped, "outputs": [], "tool_calls": 0}
            elif rtype == "message" and payload.get("role") == "assistant" and cur_turn:
                msg_count += 1
                txt = extract_text_from_blocks(payload.get("content"))
                if txt and (not cur_turn["outputs"] or cur_turn["outputs"][-1] != txt[:16000]):
                    cur_turn["outputs"].append(txt[:16000])
                    if ts_dt:
                        cur_turn["end_time"] = fmt_cn(ts_dt)
    if cur_turn:
        turns.append(cur_turn)
    if not suuid:
        suuid = short_hash(str(fp))
    return {
        "uuid": suuid,
        "session_id": f"codex:{suuid}",
        "parent_uuid": parent_uuid,
        "cwd": cwd,
        "started_cn": fmt_cn(first_t),
        "ended_cn": fmt_cn(last_t or first_t),
        "mtime": int(fp.stat().st_mtime),
        "msg_count": msg_count,
        "input_tokens": in_tok,
        "cached_input_tokens": cache_tok,
        "output_tokens": out_tok,
        "reasoning_output_tokens": reason_tok,
        "total_tokens": tot_tok or (in_tok + out_tok),
        "active_min": round(active_sec / 60.0, 1),
        "tool_calls": tool_calls,
        "turns": turns,
    }


def parse_agy_transcript(tf: Path, cid: str, window_start=datetime(2026, 10, 1, 0, 0, tzinfo=TZ_CN)):
    if not tf.exists():
        return None
    orch_tokens = work_tokens = prose_tokens = 0
    orch_steps = work_steps = 0
    orch_sec = work_sec = 0.0
    total_in = total_cache = total_out = 0
    child_ids = set()
    board_wakes = 0
    first_prompt = ""
    first_dt = last_dt = prev_t = prev_cat = None
    line_count = 0
    turns = []
    cur = None

    for line in tf.read_text(encoding="utf-8", errors="replace").splitlines():
        if not line.strip():
            continue
        line_count += 1
        try:
            s = json.loads(line)
        except Exception:
            continue
        t = parse_dt_cn(s.get("created_at"))
        st = s.get("type")
        content = s.get("content") or ""
        if t:
            first_dt = first_dt or t
            last_dt = t

        if st == "USER_INPUT":
            if "[board]" in content or "[swarm]" in content:
                board_wakes += 1
            else:
                cp = clean_user_prompt(content)
                if cp:
                    if not first_prompt:
                        first_prompt = cp[:200]
                    if cur:
                        turns.append(cur)
                    cn = fmt_cn(t)
                    cur = {"time": cn, "end_time": cn, "prompt": cp[:6000], "outputs": [], "tool_calls": 0}
        elif st == "GENERIC" and "conversationId" in content:
            for m in re.findall(r'"conversationId"\s*:\s*"([0-9a-f-]{36})"', content, re.I):
                if m.lower() != cid.lower():
                    child_ids.add(m.lower())
        elif st == "PLANNER_RESPONSE":
            tcs = s.get("tool_calls") or []
            if cur:
                cur["tool_calls"] += len(tcs)
                txt = (s.get("response") or s.get("content") or "").strip()
                if txt:
                    cur["outputs"].append(txt[:16000])
                if t:
                    cur["end_time"] = fmt_cn(t)
            if not t or t >= window_start:
                it = int(s.get("input_tokens") or 0)
                ct = int(s.get("cache_read_tokens") or 0)
                ot = int(s.get("output_tokens") or 0)
                tot = it + ct + ot
                total_in += it
                total_cache += ct
                total_out += ot
                names = {tc.get("name", "") for tc in tcs if isinstance(tc, dict)}
                if not names:
                    cat = "prose"
                    prose_tokens += tot
                elif names.issubset(ORCH_TOOLS) or ("swarm" in names or "invoke_subagent" in names or "send_message" in names):
                    cat = "orch"
                    orch_tokens += tot
                    orch_steps += 1
                else:
                    cat = "work"
                    work_tokens += tot
                    work_steps += 1
                if t and prev_t:
                    gap = (t - prev_t).total_seconds()
                    if 0 <= gap <= 600:
                        if cat == "orch":
                            orch_sec += gap
                        else:
                            work_sec += gap
                prev_cat = cat
        elif t and prev_t and prev_cat:
            gap = (t - prev_t).total_seconds()
            if 0 <= gap <= 600:
                if prev_cat == "orch":
                    orch_sec += gap
                else:
                    work_sec += gap
        if t:
            prev_t = t
    if cur:
        turns.append(cur)

    return {
        "id": cid,
        "mtime": int(tf.stat().st_mtime),
        "line_count": line_count,
        "first_cn": fmt_cn(first_dt),
        "last_cn": fmt_cn(last_dt or first_dt),
        "title": make_card_title(first_prompt) if first_prompt else cid[:8],
        "turns": turns,
        "orch_tokens": orch_tokens,
        "work_tokens": work_tokens,
        "prose_tokens": prose_tokens,
        "total_tokens": total_in + total_cache + total_out,
        "cache_tokens": total_cache,
        "orch_steps": orch_steps,
        "work_steps": work_steps,
        "orch_min": round(orch_sec / 60.0, 1),
        "work_min": round(work_sec / 60.0, 1),
        "board_wakes": board_wakes,
        "child_ids": sorted(child_ids),
    }


def extract_live_sources():
    """Read native local agent logs directly (zero AgentsView dependency, zero duplicates)."""
    dirs = resolve_platform_dirs()

    seen_session_keys = set()
    seen_turn_ids = set()

    def claim_session(canonical_id: str, raw_key: str = "") -> bool:
        k1 = canonical_id.lower()
        k2 = f"raw:{raw_key.lower()}" if raw_key else ""
        if k1 in seen_session_keys or (k2 and k2 in seen_session_keys):
            return False
        seen_session_keys.add(k1)
        if k2:
            seen_session_keys.add(k2)
        return True

    all_human_turns = []
    sessions_wm = {}
    codex_mode_sessions = []
    agy_swarm_sessions = []
    agy_single_sessions = []
    discovered_projects = {}

    # 1. Orca dispatches
    orca_dispatches = []
    orca_runs_summary = []
    if dirs["orca_dbs"]:
        oconn = sqlite3.connect(f"file:{dirs['orca_dbs'][0]}?mode=ro", uri=True)
        oconn.row_factory = sqlite3.Row
        ocur = oconn.cursor()
        for r in ocur.execute("SELECT id, objective, created_at FROM runs ORDER BY created_at ASC").fetchall():
            rid = r["id"]
            repo = ORCA_RUN_REPO_MAP.get(rid) or match_repo(r["objective"] or "")
            if not repo:
                continue
            ORCA_RUN_REPO_MAP[rid] = repo
            orca_runs_summary.append({
                "run_id": rid, "repo": repo,
                "created_cn": to_cn_str(r["created_at"]),
                "objective": r["objective"] or "",
            })
        q = """
            SELECT t.id as task_id, t.task_title, t.display_name, t.spec, t.status as task_status,
                   t.result as task_result, t.created_at as task_created_at, t.completed_at as task_completed_at, t.run_id,
                   dc.id as dispatch_id, dc.assignee_handle, dc.status as dispatch_status,
                   dc.dispatched_at, dc.completed_at as dispatch_completed_at, dc.progress_note
            FROM tasks t
            LEFT JOIN dispatch_contexts dc ON dc.task_id = t.id
            ORDER BY t.created_at ASC
        """
        for r in ocur.execute(q).fetchall():
            d = dict(r)
            repo = ORCA_RUN_REPO_MAP.get(d["run_id"])
            if not repo:
                continue
            t_start = parse_dt_cn(d.get("dispatched_at") or d.get("task_created_at"))
            t_end = parse_dt_cn(d.get("dispatch_completed_at") or d.get("task_completed_at")) or t_start
            cn_start = fmt_cn(t_start)
            cn_end = fmt_cn(t_end)
            if not cn_start or cn_start < START_CN:
                continue
            dur_sec = max(60, int((t_end - t_start).total_seconds())) if (t_start and t_end) else 60
            dur_min = round(dur_sec / 60.0, 1)
            title = (d.get("task_title") or d.get("display_name") or d.get("task_id") or "").strip()
            spec = (d.get("spec") or "").strip()
            res = (d.get("task_result") or d.get("progress_note") or "").strip()
            status = d.get("dispatch_status") or d.get("task_status") or "completed"

            if any(k in title for k in ("全栈", "首轮开发", "T01", "18项", "多正式监测", "20261218002", "阶段", "试点", "构建", "实现", "持久化", "迁移", "集成", "契约")) and dur_min >= 18:
                verdict, verdict_label = "agy_fit", "适合派给 Agy 施工（高 ROI）"
                reason = "跨前后端/多模块批量施工任务，派给 Agy 并行执行吞吐优势明显。"
            elif status in ("failed", "cancelled", "timeout") or dur_min > 150:
                verdict, verdict_label = "optimize", "可提效（需控轮次/防空转）"
                reason = "单次派发跨度过长或中途阻塞/返修，建议拆小边界并加禁重测约束。"
            elif dur_min <= 20 or any(k in title for k in ("专项修复 2/3", "第2/5轮", "第3/5轮", "第1/5轮", "小修", "核对", "检查", "验证", "微调")):
                verdict, verdict_label = "codex_direct", "建议 Codex 直接处理"
                reason = "单点局部修复或轻量校验，跨 Harness 派发上下文同步与等待开销偏高。"
            else:
                is_fix = any(k in title for k in ("修复", "返修", "复测"))
                verdict = "optimize" if is_fix else "agy_fit"
                verdict_label = "可提效（压缩返修轮次）" if is_fix else "适合派给 Agy 施工（高 ROI）"
                reason = "返修阶段易出现重复回归，锁定单点验收红线可合并轮次。" if is_fix else "中等以上独立子模块施工，委托执行性价比良好。"

            iso_w, _, _ = iso_week_info(cn_start)
            orca_dispatches.append({
                "id": f"orca:{d['dispatch_id'] or d['task_id']}",
                "repo": repo, "run_id": d["run_id"], "iso_week": iso_w,
                "time": cn_start, "end_time": cn_end, "duration": fmt_duration(dur_sec),
                "duration_min": dur_min, "title": title, "status": status,
                "assignee_handle": d.get("assignee_handle") or "antigravity",
                "prompt": spec[:5000], "output": res[:8000],
                "prompt_chars": len(spec), "output_chars": len(res),
                "verdict": verdict, "verdict_label": verdict_label, "reason": reason,
            })
        oconn.close()

    # 2. Codex native JSONL
    codex_parsed = []
    seen_codex_u = set()
    for d in dirs["codex_dirs"]:
        for fp in d.rglob("*.jsonl"):
            info = parse_codex_jsonl(fp)
            if not info or info["uuid"] in seen_codex_u:
                continue
            seen_codex_u.add(info["uuid"])
            if info["ended_cn"] and info["ended_cn"] < START_CN and info["started_cn"] < START_CN:
                continue
            codex_parsed.append(info)

    codex_children = defaultdict(list)
    codex_tops = []
    for info in codex_parsed:
        if info["parent_uuid"]:
            codex_children[info["parent_uuid"]].append(info)
        else:
            codex_tops.append(info)

    for info in codex_tops:
        repo = match_repo(info["cwd"], info["session_id"])
        if not repo:
            continue
        if not claim_session(info["session_id"], info["uuid"]):
            continue
        ch_list = codex_children.get(info["uuid"], [])
        mode = "subagent" if ch_list else "direct"
        turns = finalize_turns(info["turns"], info["session_id"], info["uuid"][:8], repo, "codex", mode, seen_turn_ids)
        all_human_turns.extend(turns)
        sessions_wm[info["session_id"]] = {
            "repo": repo, "agent": "codex", "mode": mode, "child_count": len(ch_list),
            "started_cn": info["started_cn"], "ended_cn": info["ended_cn"],
            "message_count": info["msg_count"], "extracted_turns": len(turns),
            "native_mtime": info["mtime"],
        }

        c_msgs = sum(c["msg_count"] for c in ch_list)
        c_min = round(sum(c["active_min"] for c in ch_list), 1)
        c_in = sum(c["input_tokens"] for c in ch_list)
        c_cache = sum(c["cached_input_tokens"] for c in ch_list)
        c_out = sum(c["output_tokens"] for c in ch_list)
        c_tot = sum(c["total_tokens"] for c in ch_list)
        first_msg = info["turns"][0]["prompt"] if info["turns"] else info["uuid"]
        codex_mode_sessions.append({
            "id": info["uuid"][:8], "full_id": info["session_id"], "repo": repo, "mode": mode,
            "started_cn": info["started_cn"], "ended_cn": info["ended_cn"],
            "title": make_card_title(first_msg),
            "user_turns": len(turns), "child_count": len(ch_list),
            "parent_msgs": info["msg_count"], "child_msgs": c_msgs, "total_msgs": info["msg_count"] + c_msgs,
            "parent_active_min": info["active_min"], "child_active_min": c_min,
            "total_active_min": round(info["active_min"] + c_min, 1),
            "has_native_tokens": bool(info["total_tokens"] > 0 or c_tot > 0),
            "parent_tokens": info["total_tokens"], "parent_input_tokens": info["input_tokens"],
            "parent_cached_tokens": info["cached_input_tokens"], "parent_output_tokens": info["output_tokens"],
            "child_tokens": c_tot, "child_input_tokens": c_in, "child_cached_tokens": c_cache, "child_output_tokens": c_out,
            "total_tokens": info["total_tokens"] + c_tot,
        })

    # 3. Antigravity & Antigravity CLI native
    for agent_name, root_dir in dirs["antigravity_roots"]:
        summary_map = {}
        children_by_parent = defaultdict(list)
        sum_db = root_dir / "conversation_summaries.db"
        if sum_db.exists():
            try:
                sconn = sqlite3.connect(f"file:{sum_db}?mode=ro", uri=True)
                sconn.row_factory = sqlite3.Row
                for r in sconn.execute("SELECT conversation_id, title, step_count, last_modified_time, workspace_uris, parent_conversation_id FROM conversation_summaries").fetchall():
                    cid = (r["conversation_id"] or "").lower()
                    if not cid:
                        continue
                    ws = ""
                    raw_ws = r["workspace_uris"] or ""
                    if raw_ws:
                        try:
                            arr = json.loads(raw_ws)
                            ws = arr[0] if isinstance(arr, list) and arr else str(arr)
                        except Exception:
                            ws = str(raw_ws).split(",")[0].strip()
                    pid = (r["parent_conversation_id"] or "").lower()
                    summary_map[cid] = {
                        "title": r["title"] or "", "step_count": int(r["step_count"] or 0),
                        "last_cn": to_cn_str(r["last_modified_time"]), "ws": ws, "parent_id": pid,
                    }
                    if pid:
                        children_by_parent[pid].append(cid)
                sconn.close()
            except Exception:
                pass

        brain_dir = root_dir / "brain"
        parsed_by_cid = {}
        if brain_dir.exists():
            for sub in brain_dir.iterdir():
                if not sub.is_dir():
                    continue
                tf = sub / ".system_generated" / "logs" / "transcript.jsonl"
                if tf.exists():
                    cid = sub.name.lower()
                    p = parse_agy_transcript(tf, cid)
                    if p:
                        parsed_by_cid[cid] = p

        known_children = {c for arr in children_by_parent.values() for c in arr}
        for cid, p in parsed_by_cid.items():
            for ch in p["child_ids"]:
                known_children.add(ch)
                if ch not in children_by_parent[cid]:
                    children_by_parent[cid].append(ch)

        for cid, p in parsed_by_cid.items():
            if cid in known_children:
                continue
            meta = summary_map.get(cid, {})
            last_cn = p["last_cn"] or meta.get("last_cn") or ""
            if last_cn and last_cn < START_CN and (not p["first_cn"] or p["first_cn"] < START_CN):
                continue
            sid = f"{agent_name}:{cid}"
            repo = match_repo(meta.get("ws", ""), sid)
            if not repo:
                continue
            if not claim_session(sid, cid):
                continue

            ch_ids = [c for c in children_by_parent.get(cid, []) if c != cid]
            for extra in EXTRA_SWARM_WORKERS.get(cid, []):
                if extra not in ch_ids:
                    ch_ids.append(extra)
            mode = "swarm" if ch_ids else "single"

            turns = finalize_turns(p["turns"], sid, cid[:8], repo, agent_name, mode, seen_turn_ids)
            all_human_turns.extend(turns)
            sessions_wm[sid] = {
                "repo": repo, "agent": agent_name, "mode": mode, "child_count": len(ch_ids),
                "started_cn": p["first_cn"], "ended_cn": last_cn,
                "message_count": max(meta.get("step_count", 0), p["line_count"]),
                "extracted_turns": len(turns), "native_mtime": p["mtime"],
            }

            if cid not in EXCLUDE_SESSION_IDS and p["total_tokens"] > 0:
                workers = [parsed_by_cid[c] for c in ch_ids if c in parsed_by_cid and parsed_by_cid[c]["total_tokens"] > 0]
                tot_orch = p["orch_tokens"] + sum(w["orch_tokens"] for w in workers)
                tot_work = p["work_tokens"] + p["prose_tokens"] + sum(w["work_tokens"] + w["prose_tokens"] for w in workers)
                tot_tok = p["total_tokens"] + sum(w["total_tokens"] for w in workers)
                tot_cache = p["cache_tokens"] + sum(w["cache_tokens"] for w in workers)
                orch_min = round(p["orch_min"] + sum(w["orch_min"] for w in workers), 1)
                work_min = round(p["work_min"] + sum(w["work_min"] for w in workers), 1)
                rec = {
                    "id": cid[:8], "repo": repo, "label": meta.get("title") or p["title"],
                    "date": (p["first_cn"] or last_cn)[:10],
                    "worker_count": len(workers), "board_wakes": p["board_wakes"],
                    "coord_tokens_m": round(p["total_tokens"] / 1e6, 3),
                    "worker_tokens_m": round(sum(w["total_tokens"] for w in workers) / 1e6, 3),
                    "orch_tokens_m": round(tot_orch / 1e6, 3), "work_tokens_m": round(tot_work / 1e6, 3),
                    "total_tokens_m": round(tot_tok / 1e6, 3),
                    "orch_pct": round((tot_orch / tot_tok) * 100, 1) if tot_tok else 0.0,
                    "cache_hit_pct": round((tot_cache / tot_tok) * 100, 1) if tot_tok else 0.0,
                    "orch_min": orch_min, "work_min": work_min, "total_min": round(orch_min + work_min, 1),
                }
                if workers or p["orch_steps"] >= 3:
                    agy_swarm_sessions.append(rec)
                else:
                    agy_single_sessions.append(rec)

    # 4. Claude Code native (~/.claude/projects/**/*.jsonl)
    for d in dirs["claude_dirs"]:
        for fp in d.rglob("*.jsonl"):
            m = UUID_RE.search(fp.stem)
            raw_u = (m.group(0) if m else fp.stem).lower()
            sid = f"claude:{raw_u}"
            cwd = ""
            is_sidechain = False
            first_dt = last_dt = None
            msg_count = 0
            turns = []
            cur = None
            for ln in fp.read_text(encoding="utf-8", errors="replace").splitlines():
                if not ln.strip():
                    continue
                try:
                    o = json.loads(ln)
                except Exception:
                    continue
                if o.get("isSidechain") is True:
                    is_sidechain = True
                if o.get("cwd") and not cwd:
                    cwd = str(o["cwd"])
                dt = parse_dt_cn(o.get("timestamp"))
                if dt:
                    first_dt = first_dt or dt
                    last_dt = dt
                if o.get("type") == "user" and isinstance(o.get("message"), dict):
                    msg_count += 1
                    txt = clean_user_prompt(extract_text_from_blocks(o["message"].get("content")))
                    if txt:
                        if cur:
                            turns.append(cur)
                        cn = fmt_cn(dt)
                        cur = {"time": cn, "end_time": cn, "prompt": txt[:6000], "outputs": [], "tool_calls": 0}
                elif o.get("type") == "assistant" and isinstance(o.get("message"), dict) and cur:
                    msg_count += 1
                    content = o["message"].get("content")
                    if isinstance(content, list):
                        cur["tool_calls"] += sum(1 for b in content if isinstance(b, dict) and b.get("type") == "tool_use")
                    txt = extract_text_from_blocks(content)
                    if txt:
                        cur["outputs"].append(txt[:16000])
                        if dt:
                            cur["end_time"] = fmt_cn(dt)
            if cur:
                turns.append(cur)
            if is_sidechain or not turns:
                continue
            started_cn, ended_cn = fmt_cn(first_dt), fmt_cn(last_dt or first_dt)
            if ended_cn and ended_cn < START_CN and started_cn < START_CN:
                continue
            repo = match_repo(cwd or fp.parent.name, sid)
            if not repo or not claim_session(sid, raw_u):
                continue
            built = finalize_turns(turns, sid, raw_u[:8], repo, "claude", "single", seen_turn_ids)
            all_human_turns.extend(built)
            sessions_wm[sid] = {
                "repo": repo, "agent": "claude", "mode": "single", "child_count": 0,
                "started_cn": started_cn, "ended_cn": ended_cn,
                "message_count": msg_count, "extracted_turns": len(built),
                "native_mtime": int(fp.stat().st_mtime),
            }

    # 5. WorkBuddy native (~/.workbuddy/projects/**/*.jsonl)
    for d in dirs["workbuddy_dirs"]:
        for fp in d.rglob("*.jsonl"):
            m = UUID_RE.search(fp.stem)
            raw_id = (m.group(0) if m else fp.stem).lower()
            sid = f"workbuddy:{raw_id}"
            cwd = ""
            first_dt = last_dt = None
            msg_count = 0
            turns = []
            cur = None
            for ln in fp.read_text(encoding="utf-8", errors="replace").splitlines():
                if not ln.strip():
                    continue
                try:
                    o = json.loads(ln)
                except Exception:
                    continue
                if o.get("cwd") and not cwd:
                    cwd = str(o["cwd"])
                dt = parse_dt_cn(o.get("timestamp"))
                if dt:
                    first_dt = first_dt or dt
                    last_dt = dt
                if o.get("type") == "message":
                    role = str(o.get("role") or "").lower()
                    if role == "user":
                        msg_count += 1
                        txt = clean_user_prompt(extract_text_from_blocks(o.get("content")))
                        if txt:
                            if cur:
                                turns.append(cur)
                            cn = fmt_cn(dt)
                            cur = {"time": cn, "end_time": cn, "prompt": txt[:6000], "outputs": [], "tool_calls": 0}
                    elif role == "assistant" and cur:
                        msg_count += 1
                        content = o.get("content")
                        if isinstance(content, list):
                            cur["tool_calls"] += sum(1 for b in content if isinstance(b, dict) and b.get("type") in ("tool_use", "function_call", "tool-call"))
                        txt = extract_text_from_blocks(content)
                        if txt:
                            cur["outputs"].append(txt[:16000])
                            if dt:
                                cur["end_time"] = fmt_cn(dt)
            if cur:
                turns.append(cur)
            if not turns:
                continue
            started_cn, ended_cn = fmt_cn(first_dt), fmt_cn(last_dt or first_dt)
            if ended_cn and ended_cn < START_CN and started_cn < START_CN:
                continue
            repo = match_repo(cwd or fp.parent.name, sid)
            if not repo or not claim_session(sid, raw_id):
                continue
            built = finalize_turns(turns, sid, raw_id[:8], repo, "workbuddy", "single", seen_turn_ids)
            all_human_turns.extend(built)
            sessions_wm[sid] = {
                "repo": repo, "agent": "workbuddy", "mode": "single", "child_count": 0,
                "started_cn": started_cn, "ended_cn": ended_cn,
                "message_count": msg_count, "extracted_turns": len(built),
                "native_mtime": int(fp.stat().st_mtime),
            }

    # 6. DeepSeek Harness & Desktop native (~/.dsh/sessions/**/session*.jsonl[.zstd])
    for d in dirs["dsh_dirs"]:
        for fp in d.rglob("session*.jsonl*"):
            raw_text = read_possibly_zstd(fp)
            if not raw_text:
                continue
            raw_id = fp.parent.name
            cwd = ""
            delegation_depth = 0
            first_dt = last_dt = None
            msg_count = 0
            turns = []
            cur = None
            for ln in raw_text.splitlines():
                if not ln.strip():
                    continue
                try:
                    o = json.loads(ln)
                except Exception:
                    continue
                dt = parse_dt_cn(o.get("time") or o.get("createdAt") or o.get("timestamp"))
                if dt:
                    first_dt = first_dt or dt
                    last_dt = dt
                otype = o.get("type")
                if otype == "session":
                    if o.get("id"):
                        raw_id = str(o["id"])
                    if o.get("cwd"):
                        cwd = str(o["cwd"])
                    if isinstance(o.get("delegationDepth"), int):
                        delegation_depth = o["delegationDepth"]
                elif otype == "user/message":
                    msg_count += 1
                    data = o.get("data") or {}
                    txt = clean_user_prompt(extract_text_from_blocks(data.get("content") or (data.get("message") or {}).get("content")))
                    if txt:
                        if cur:
                            turns.append(cur)
                        cn = fmt_cn(dt)
                        cur = {"time": cn, "end_time": cn, "prompt": txt[:6000], "outputs": [], "tool_calls": 0}
                elif otype == "assistant/message" and cur:
                    msg_count += 1
                    data = o.get("data") or {}
                    txt = extract_text_from_blocks((data.get("message") or {}).get("content") or data.get("content"))
                    if txt:
                        cur["outputs"].append(txt[:16000])
                        if dt:
                            cur["end_time"] = fmt_cn(dt)
                elif otype == "tool/call" and cur:
                    cur["tool_calls"] += 1
                    msg_count += 1
            if cur:
                turns.append(cur)
            if delegation_depth > 0 or not turns:
                continue
            started_cn, ended_cn = fmt_cn(first_dt), fmt_cn(last_dt or first_dt)
            if ended_cn and ended_cn < START_CN and started_cn < START_CN:
                continue
            norm_id = raw_id.lower()
            m = UUID_RE.search(norm_id)
            uuid_only = (m.group(0) if m else norm_id).lower()
            sid = f"deepseek-harness:{norm_id}"
            repo = match_repo(cwd or fp.parent.parent.name, sid)
            if not repo or not claim_session(sid, uuid_only):
                continue
            built = finalize_turns(turns, sid, uuid_only[:8], repo, "deepseek-harness", "single", seen_turn_ids)
            all_human_turns.extend(built)
            sessions_wm[sid] = {
                "repo": repo, "agent": "deepseek-harness", "mode": "single", "child_count": 0,
                "started_cn": started_cn, "ended_cn": ended_cn,
                "message_count": msg_count, "extracted_turns": len(built),
                "native_mtime": int(fp.stat().st_mtime),
            }

    # 7. DoubaoWork / 豆包工作 (defensive cross-platform scanner)
    for d in dirs["doubao_dirs"]:
        for fp in d.rglob("*"):
            if not fp.is_file() or fp.suffix.lower() not in (".jsonl", ".json"):
                continue
            full_s = str(fp)
            if re.search(r"[/\\](skills|Cache|Code Cache|GPUCache|logs?)[/\\]", full_s, re.I):
                continue
            if not re.search(r"(session|chat|conv|history|thread|message)", full_s, re.I):
                continue
            try:
                if fp.stat().st_size == 0 or fp.stat().st_size > 50 * 1024 * 1024:
                    continue
                txt = fp.read_text(encoding="utf-8", errors="replace")
                if fp.suffix.lower() == ".jsonl":
                    items = [json.loads(l) for l in txt.splitlines() if l.strip()]
                else:
                    parsed = json.loads(txt)
                    items = parsed if isinstance(parsed, list) else (parsed.get("messages") or parsed.get("turns") or []) if isinstance(parsed, dict) else []
            except Exception:
                continue
            raw_id = short_hash(full_s)
            sid = f"doubaowork:{raw_id}"
            cwd = ""
            first_dt = last_dt = None
            msg_count = 0
            turns = []
            cur = None
            mtime_dt = parse_dt_cn(fp.stat().st_mtime)
            for o in items:
                if not isinstance(o, dict):
                    continue
                if o.get("cwd") and not cwd:
                    cwd = str(o["cwd"])
                dt = parse_dt_cn(o.get("timestamp") or o.get("created_at") or o.get("createdAt") or o.get("time")) or mtime_dt
                if dt:
                    first_dt = first_dt or dt
                    last_dt = dt
                role = str(o.get("role") or o.get("sender") or o.get("type") or "").lower()
                content = extract_text_from_blocks(o.get("content") or o.get("text") or (o.get("message") or {}).get("content") if isinstance(o.get("message"), dict) else o.get("message"))
                if not content:
                    continue
                if role in ("user", "human"):
                    msg_count += 1
                    cleaned = clean_user_prompt(content)
                    if cleaned:
                        if cur:
                            turns.append(cur)
                        cn = fmt_cn(dt)
                        cur = {"time": cn, "end_time": cn, "prompt": cleaned[:6000], "outputs": [], "tool_calls": 0}
                elif role in ("assistant", "ai", "bot", "model") and cur:
                    msg_count += 1
                    cur["outputs"].append(content[:16000])
                    if dt:
                        cur["end_time"] = fmt_cn(dt)
            if cur:
                turns.append(cur)
            if not turns:
                continue
            started_cn, ended_cn = fmt_cn(first_dt), fmt_cn(last_dt or first_dt)
            if ended_cn and ended_cn < START_CN and started_cn < START_CN:
                continue
            repo = match_repo(cwd, sid) or normalize_repo_fallback(cwd) if cwd else "doubaowork"
            if not claim_session(sid, raw_id):
                continue
            discovered_projects[repo] = cwd
            built = finalize_turns(turns, sid, raw_id, repo, "doubaowork", "single", seen_turn_ids)
            all_human_turns.extend(built)
            sessions_wm[sid] = {
                "repo": repo, "agent": "doubaowork", "mode": "single", "child_count": 0,
                "started_cn": started_cn, "ended_cn": ended_cn,
                "message_count": msg_count, "extracted_turns": len(built),
                "native_mtime": int(fp.stat().st_mtime),
            }

    # Link Orca dispatches to parent Codex turns
    all_human_turns.sort(key=lambda x: x["time"])
    codex_idx_by_repo = defaultdict(list)
    for i, t in enumerate(all_human_turns):
        if t["agent"] == "codex":
            codex_idx_by_repo[t["repo"]].append((t["time"], i))
    for od in orca_dispatches:
        best_i = None
        for ct_time, i in codex_idx_by_repo.get(od["repo"], []):
            if ct_time <= od["time"]:
                best_i = i
            else:
                break
        if best_i is not None:
            all_human_turns[best_i]["orca_children"].append(od)
            all_human_turns[best_i]["mode"] = "orca_coordinator"

    def agg_codex(items):
        n = len(items)
        turns = sum(x["user_turns"] for x in items)
        children = sum(x["child_count"] for x in items)
        p_msgs = sum(x["parent_msgs"] for x in items)
        c_msgs = sum(x["child_msgs"] for x in items)
        p_min = round(sum(x["parent_active_min"] for x in items), 1)
        c_min = round(sum(x["child_active_min"] for x in items), 1)
        tok_items = [x for x in items if x["has_native_tokens"]]
        p_tok = sum(x["parent_tokens"] for x in tok_items)
        c_tok = sum(x["child_tokens"] for x in tok_items)
        tot_tok = p_tok + c_tok
        p_cache = sum(x["parent_cached_tokens"] for x in tok_items)
        c_cache = sum(x["child_cached_tokens"] for x in tok_items)
        p_in = sum(x["parent_input_tokens"] for x in tok_items)
        c_in = sum(x["child_input_tokens"] for x in tok_items)
        p_out = sum(x["parent_output_tokens"] for x in tok_items)
        c_out = sum(x["child_output_tokens"] for x in tok_items)
        return {
            "session_count": n, "user_turns": turns, "avg_turns_per_session": round(turns / max(1, n), 1),
            "total_children": children, "avg_children_per_session": round(children / max(1, n), 1),
            "parent_msgs": p_msgs, "child_msgs": c_msgs, "total_msgs": p_msgs + c_msgs,
            "msgs_per_turn": round((p_msgs + c_msgs) / max(1, turns), 1),
            "parent_active_min": p_min, "child_active_min": c_min, "total_active_min": round(p_min + c_min, 1),
            "avg_parent_min_per_turn": round(p_min / max(1, turns), 2),
            "avg_total_min_per_turn": round((p_min + c_min) / max(1, turns), 2),
            "native_token_sessions": len(tok_items),
            "parent_tokens_m": round(p_tok / 1e6, 3), "child_tokens_m": round(c_tok / 1e6, 3),
            "total_tokens_m": round(tot_tok / 1e6, 3), "output_tokens_m": round((p_out + c_out) / 1e6, 3),
            "cache_hit_pct": round(((p_cache + c_cache) / max(1, p_in + c_in)) * 100, 1),
            "parent_share_pct": round((p_tok / max(1, tot_tok)) * 100, 1) if tot_tok else 0.0,
            "child_share_pct": round((c_tok / max(1, tot_tok)) * 100, 1) if tot_tok else 0.0,
        }

    direct_list = [x for x in codex_mode_sessions if x["mode"] == "direct"]
    sub_list = [x for x in codex_mode_sessions if x["mode"] == "subagent"]
    agy_swarm_sessions.sort(key=lambda x: -x["total_tokens_m"])

    efficiency = {
        "codex_direct_vs_subagent": {
            "direct": agg_codex(direct_list),
            "subagent": agg_codex(sub_list),
            "by_repo": [
                {
                    "repo": r,
                    "direct_sessions": sum(1 for x in direct_list if x["repo"] == r),
                    "subagent_sessions": sum(1 for x in sub_list if x["repo"] == r),
                    "subagent_children": sum(x["child_count"] for x in sub_list if x["repo"] == r),
                    "direct_turns": sum(x["user_turns"] for x in direct_list if x["repo"] == r),
                    "subagent_turns": sum(x["user_turns"] for x in sub_list if x["repo"] == r),
                    "direct_tokens_m": round(sum(x["total_tokens"] for x in direct_list if x["repo"] == r) / 1e6, 3),
                    "subagent_tokens_m": round(sum(x["total_tokens"] for x in sub_list if x["repo"] == r) / 1e6, 3),
                }
                for r in TARGET_REPOS
                if any(x["repo"] == r for x in codex_mode_sessions)
            ],
            "top_direct_sessions": sorted(direct_list, key=lambda x: -x["total_msgs"])[:12],
            "top_subagent_sessions": sorted(sub_list, key=lambda x: -x["child_count"])[:15],
        },
        "antigravity_swarm": {
            "swarm_session_count": len(agy_swarm_sessions),
            "single_session_count": len(agy_single_sessions),
            "total_workers": sum(x["worker_count"] for x in agy_swarm_sessions),
            "total_tokens_m": round(sum(x["total_tokens_m"] for x in agy_swarm_sessions), 3),
            "orch_tokens_m": round(sum(x["orch_tokens_m"] for x in agy_swarm_sessions), 3),
            "work_tokens_m": round(sum(x["work_tokens_m"] for x in agy_swarm_sessions), 3),
            "coord_tokens_m": round(sum(x["coord_tokens_m"] for x in agy_swarm_sessions), 3),
            "worker_tokens_m": round(sum(x["worker_tokens_m"] for x in agy_swarm_sessions), 3),
            "orch_min": round(sum(x["orch_min"] for x in agy_swarm_sessions), 1),
            "work_min": round(sum(x["work_min"] for x in agy_swarm_sessions), 1),
            "sessions": agy_swarm_sessions,
            "single_baseline": {
                "count": len(agy_single_sessions),
                "total_tokens_m": round(sum(x["total_tokens_m"] for x in agy_single_sessions), 3),
                "total_min": round(sum(x["total_min"] for x in agy_single_sessions), 1),
            },
        },
        "orca_cross_harness": {
            "runs": orca_runs_summary,
            "total_dispatches": len(orca_dispatches),
            "total_wall_hours": round(sum(x["duration_min"] for x in orca_dispatches) / 60.0, 1),
            "avg_dispatch_min": round(sum(x["duration_min"] for x in orca_dispatches) / max(1, len(orca_dispatches)), 1),
            "agy_fit_count": sum(1 for x in orca_dispatches if x["verdict"] == "agy_fit"),
            "optimize_count": sum(1 for x in orca_dispatches if x["verdict"] == "optimize"),
            "codex_direct_count": sum(1 for x in orca_dispatches if x["verdict"] == "codex_direct"),
            "by_repo": [
                {
                    "repo": r,
                    "dispatches": sum(1 for x in orca_dispatches if x["repo"] == r),
                    "wall_hours": round(sum(x["duration_min"] for x in orca_dispatches if x["repo"] == r) / 60.0, 1),
                    "agy_fit": sum(1 for x in orca_dispatches if x["repo"] == r and x["verdict"] == "agy_fit"),
                    "optimize": sum(1 for x in orca_dispatches if x["repo"] == r and x["verdict"] == "optimize"),
                    "codex_direct": sum(1 for x in orca_dispatches if x["repo"] == r and x["verdict"] == "codex_direct"),
                }
                for r in sorted({x["repo"] for x in orca_dispatches})
            ],
            "dispatches": [
                {k: d[k] for k in ("id", "repo", "run_id", "time", "duration_min", "duration", "title", "status", "assignee_handle", "prompt_chars", "output_chars", "verdict", "verdict_label", "reason")}
                for d in orca_dispatches
            ],
        },
    }

    return {
        "sessions_watermark": sessions_wm,
        "human_turns": all_human_turns,
        "efficiency": efficiency,
        "discovered_projects": discovered_projects,
    }


def sync_to_sqlite(conn: sqlite3.Connection, payload: dict, rebuild: bool = False, owner_id: str = DEFAULT_OWNER_ID):
    t0 = time.time()
    ts_now = now_cn_str()
    cur_week = current_iso_week()

    for pid, lpath in (payload.get("discovered_projects") or {}).items():
        conn.execute(
            "INSERT OR IGNORE INTO projects(owner_user_id, id, label, local_path, sort_order) VALUES (?, ?, ?, ?, 50)",
            (owner_id, pid, pid, lpath or ""),
        )

    sealed_weeks = {
        r["iso_week"]
        for r in conn.execute("SELECT iso_week FROM weeks WHERE owner_user_id = ? AND sealed = 1", (owner_id,)).fetchall()
    } if not rebuild else set()
    existing_turn_ids = {r["id"] for r in conn.execute("SELECT id FROM timeline_turns WHERE owner_user_id = ?", (owner_id,)).fetchall()}
    existing_turn_sig = {
        (r["session_id"], r["time"], r["prompt"]): r["id"]
        for r in conn.execute("SELECT id, session_id, time, prompt FROM timeline_turns WHERE owner_user_id = ?", (owner_id,)).fetchall()
    }
    existing_orca_ids = {r["id"] for r in conn.execute("SELECT id FROM orca_dispatches WHERE owner_user_id = ?", (owner_id,)).fetchall()}
    curated_anchors = {r["anchor_id"] for r in conn.execute("SELECT anchor_id FROM prompt_cases WHERE owner_user_id = ? AND anchor_id != ''", (owner_id,)).fetchall()}

    added_turns = 0
    updated_turns = 0
    added_orca = 0
    skipped_sealed_weeks = set()
    weeks_seen = set()

    for t in payload.get("human_turns", []):
        raw_p = (t.get("prompt") or "").strip()
        if not raw_p or any(raw_p.startswith(p) for p in NOISE_PREFIXES):
            continue
        wk = t.get("iso_week") or iso_week_info(t["time"])[0]
        weeks_seen.add(wk)

        if wk in sealed_weeks and not rebuild:
            skipped_sealed_weeks.add(wk)
            continue

        qa = parse_question_reply(raw_p)
        is_qa = qa is not None
        display_prompt, qa_short = qa if is_qa else (raw_p, None)
        orca_ch = t.get("orca_children") or []
        dur_sec = int(t.get("duration_sec") or 0)
        tool_calls = int(t.get("tool_calls") or 0)
        out_txt = t.get("output") or ""
        out_chars = int(t.get("output_chars") or len(out_txt))

        is_routine = (
            is_qa
            or (len(display_prompt) < 42 and any(display_prompt.lower().startswith(p) for p in MINOR_PREFIXES))
            or (len(display_prompt) < 28 and dur_sec < 240 and not orca_ch)
            or (len(display_prompt) < 85 and any(k in display_prompt for k in ("提交代码", "提交并推", "push", "git status", "清理分支", "删除分支")) and dur_sec < 300 and not orca_ch)
        )
        is_major = bool(orca_ch) or (t["id"] in curated_anchors) or (
            not is_routine and (dur_sec >= 480 or tool_calls >= 12 or out_chars >= 3500 or len(display_prompt) >= 120)
        )
        one_line = " ".join(display_prompt.split())
        is_raw_nav = (not is_qa) and (len(one_line) < 100)
        outline = one_line if is_raw_nav else build_nav_summary(display_prompt, qa_short)
        title = make_card_title(display_prompt, qa_short)
        work_type = classify_work_type(display_prompt, title)

        sig = (t.get("session_id", ""), t["time"], display_prompt)
        effective_id = existing_turn_sig.get(sig, t["id"])
        is_new = effective_id not in existing_turn_ids
        conn.execute(
            """INSERT INTO timeline_turns(
                id, owner_user_id, session_id, repo, agent, mode, iso_week, time, end_time,
                duration, duration_sec, importance, is_raw_prompt_nav,
                outline_text, title, prompt, output, prompt_chars, output_chars, tool_calls, work_type
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                mode = excluded.mode,
                end_time = excluded.end_time,
                duration = excluded.duration,
                duration_sec = excluded.duration_sec,
                importance = excluded.importance,
                output = excluded.output,
                output_chars = excluded.output_chars,
                tool_calls = excluded.tool_calls,
                work_type = excluded.work_type
            """,
            (
                effective_id, owner_id, t.get("session_id", ""), t["repo"], t["agent"], t["mode"], wk,
                t["time"], t.get("end_time") or t["time"], t.get("duration") or fmt_duration(dur_sec),
                dur_sec, "major" if is_major else "minor", 1 if is_raw_nav else 0,
                outline, title, display_prompt, out_txt, len(display_prompt), out_chars, tool_calls, work_type,
            ),
        )
        if is_new:
            added_turns += 1
            existing_turn_ids.add(effective_id)
            existing_turn_sig[sig] = effective_id
        else:
            updated_turns += 1

        for c in orca_ch:
            c_new = c["id"] not in existing_orca_ids
            c_wk = c.get("iso_week") or iso_week_info(c["time"])[0]
            conn.execute(
                """INSERT INTO orca_dispatches(
                    id, owner_user_id, parent_turn_id, repo, run_id, iso_week, time, end_time,
                    duration, duration_min, title, status, assignee_handle,
                    prompt, output, prompt_chars, output_chars, verdict, verdict_label, reason
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    parent_turn_id = excluded.parent_turn_id,
                    status = excluded.status,
                    end_time = excluded.end_time,
                    duration = excluded.duration,
                    duration_min = excluded.duration_min,
                    output = excluded.output,
                    output_chars = excluded.output_chars
                """,
                (
                    c["id"], owner_id, t["id"], c["repo"], c.get("run_id", ""), c_wk,
                    c["time"], c.get("end_time", c["time"]), c.get("duration", ""),
                    float(c.get("duration_min") or 0), c.get("title", ""), c.get("status", "completed"),
                    c.get("assignee_handle", "antigravity"), c.get("prompt", ""), c.get("output", ""),
                    int(c.get("prompt_chars") or len(c.get("prompt", ""))),
                    int(c.get("output_chars") or len(c.get("output", ""))),
                    c.get("verdict", "agy_fit"), c.get("verdict_label", ""), c.get("reason", ""),
                ),
            )
            if c_new:
                added_orca += 1
                existing_orca_ids.add(c["id"])

    for r in conn.execute("SELECT DISTINCT iso_week FROM wechat_milestones WHERE owner_user_id = ?", (owner_id,)).fetchall():
        weeks_seen.add(r["iso_week"])
    for r in conn.execute("SELECT DISTINCT iso_week FROM timeline_turns WHERE owner_user_id = ?", (owner_id,)).fetchall():
        weeks_seen.add(r["iso_week"])

    latest_data_week = max(weeks_seen) if weeks_seen else cur_week
    seal_cutoff = min(cur_week, latest_data_week) if cur_week > latest_data_week else cur_week
    for wk in sorted(weeks_seen):
        mon, sun = iso_week_bounds(wk)
        should_seal = 1 if wk < seal_cutoff else 0
        conn.execute(
            """INSERT INTO weeks(owner_user_id, iso_week, monday, sunday, sealed, sealed_at)
               VALUES (?, ?, ?, ?, ?, ?)
               ON CONFLICT(owner_user_id, iso_week) DO UPDATE SET
                 sealed = CASE WHEN weeks.sealed = 1 AND ? = 0 THEN 1 ELSE excluded.sealed END,
                 sealed_at = COALESCE(weeks.sealed_at, excluded.sealed_at)
            """,
            (owner_id, wk, mon, sun, should_seal, ts_now if should_seal else None, 1 if rebuild else 0),
        )

    for sid, sw in (payload.get("sessions_watermark") or {}).items():
        conn.execute(
            """INSERT INTO session_watermarks(
                owner_user_id, session_id, repo, agent, mode, child_count, started_cn, ended_cn,
                message_count, extracted_turns, native_mtime, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(owner_user_id, session_id) DO UPDATE SET
                child_count = excluded.child_count,
                ended_cn = excluded.ended_cn,
                message_count = excluded.message_count,
                extracted_turns = excluded.extracted_turns,
                native_mtime = excluded.native_mtime,
                updated_at = excluded.updated_at
            """,
            (
                owner_id, sid, sw["repo"], sw["agent"], sw["mode"], sw.get("child_count", 0),
                sw.get("started_cn", ""), sw.get("ended_cn", ""), sw.get("message_count", 0),
                sw.get("extracted_turns", 0), sw.get("native_mtime", 0), ts_now,
            ),
        )

    eff = payload.get("efficiency") or {}
    for key in ("codex_direct_vs_subagent", "antigravity_swarm", "orca_cross_harness"):
        if key in eff:
            conn.execute(
                """INSERT INTO efficiency_snapshots(owner_user_id, section_key, payload_json, updated_at)
                   VALUES (?, ?, ?, ?)
                   ON CONFLICT(owner_user_id, section_key) DO UPDATE SET
                     payload_json = excluded.payload_json,
                     updated_at = excluded.updated_at
                """,
                (owner_id, key, json.dumps(eff[key], ensure_ascii=False), ts_now),
            )

    today_date = datetime.now(TZ_CN).strftime("%Y-%m-%d")
    for k, v in (
        ("last_sync_at", ts_now),
        ("window", f"2026-10-01 ~ {today_date}"),
        ("active_week", latest_data_week),
    ):
        conn.execute(
            """INSERT INTO app_meta(key, value, updated_at) VALUES (?, ?, ?)
               ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at""",
            (k, v, ts_now),
        )

    conn.commit()
    dur = round(time.time() - t0, 2)
    return {
        "status": "completed",
        "mode": "rebuild" if rebuild else "incremental",
        "finishedAt": ts_now,
        "durationSec": dur,
        "addedTurns": added_turns,
        "updatedTurns": updated_turns,
        "addedOrca": added_orca,
        "sealedWeeksSkipped": len(skipped_sealed_weeks),
        "totalTurnsInDb": conn.execute("SELECT COUNT(*) FROM timeline_turns").fetchone()[0],
        "totalOrcaInDb": conn.execute("SELECT COUNT(*) FROM orca_dispatches").fetchone()[0],
        "totalWechatInDb": conn.execute("SELECT COUNT(*) FROM wechat_milestones").fetchone()[0],
        "totalPromptsInDb": conn.execute("SELECT COUNT(*) FROM prompt_cases").fetchone()[0],
    }


def main():
    parser = argparse.ArgumentParser(description="Incremental native multi-agent -> SQLite sync engine")
    parser.add_argument("--db", default=str(DEFAULT_DB), help="SQLite DB path")
    parser.add_argument("--owner-id", default=DEFAULT_OWNER_ID, help="Target owner_user_id in SQLite")
    parser.add_argument("--from-snapshot", default="", help="Optional snapshot JSON path instead of reading live local logs")
    parser.add_argument("--rebuild", action="store_true", help="Force rewrite sealed historical weeks (preserves favorites & locked prompts)")
    parser.add_argument("--record-run", action="store_true", help="Insert a record into sync_runs table")
    args = parser.parse_args()

    conn = init_db(Path(args.db), owner_id=args.owner_id)
    run_id = None
    started_at = now_cn_str()
    if args.record_run:
        cur = conn.execute(
            "INSERT INTO sync_runs(owner_user_id, mode, status, started_at, message) VALUES (?, ?, 'running', ?, '正在直采本机原生多智能体数据...')",
            (args.owner_id, "rebuild" if args.rebuild else "incremental", started_at),
        )
        run_id = cur.lastrowid
        conn.commit()

    try:
        if args.from_snapshot:
            payload = json.loads(Path(args.from_snapshot).read_text(encoding="utf-8"))
        else:
            payload = extract_live_sources()
        res = sync_to_sqlite(conn, payload, rebuild=args.rebuild, owner_id=args.owner_id)
        msg = f"同步成功（纯原生直采）：新增 {res['addedTurns']} 轮对话、更新 {res['updatedTurns']} 轮、新增 {res['addedOrca']} 次 Orca，跳过 {res['sealedWeeksSkipped']} 个已封存周（{res['durationSec']}s）"
        res["message"] = msg
        if run_id is not None:
            conn.execute(
                """UPDATE sync_runs SET status='completed', finished_at=?, duration_sec=?,
                   added_turns=?, updated_turns=?, added_orca=?, sealed_weeks_skipped=?, message=?
                   WHERE id=?""",
                (res["finishedAt"], res["durationSec"], res["addedTurns"], res["updatedTurns"],
                 res["addedOrca"], res["sealedWeeksSkipped"], msg, run_id),
            )
            conn.commit()
        print("__SYNC_RESULT_JSON__:" + json.dumps(res, ensure_ascii=False))
    except Exception as e:
        err_msg = str(e)
        if run_id is not None:
            conn.execute(
                "UPDATE sync_runs SET status='failed', finished_at=?, message=? WHERE id=?",
                (now_cn_str(), err_msg, run_id),
            )
            conn.commit()
        print("__SYNC_RESULT_JSON__:" + json.dumps({"status": "failed", "message": err_msg}, ensure_ascii=False))
        sys.exit(1)
    finally:
        conn.close()


if __name__ == "__main__":
    main()
