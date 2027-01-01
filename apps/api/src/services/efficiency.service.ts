import { getDb, nowCnStr, parseJsonSafe } from '../db/sqlite.ts';

function num(v: unknown): number {
  const n = Number(v || 0);
  return Number.isFinite(n) ? n : 0;
}

function r1(v: number): number {
  return Math.round(v * 10) / 10;
}

function r3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

function mergeCodexMode(items: Record<string, any>[]): Record<string, any> {
  const session_count = items.reduce((a, x) => a + num(x.session_count), 0);
  const user_turns = items.reduce((a, x) => a + num(x.user_turns), 0);
  const total_children = items.reduce((a, x) => a + num(x.total_children), 0);
  const parent_msgs = items.reduce((a, x) => a + num(x.parent_msgs), 0);
  const child_msgs = items.reduce((a, x) => a + num(x.child_msgs), 0);
  const total_msgs = parent_msgs + child_msgs;
  const parent_active_min = r1(items.reduce((a, x) => a + num(x.parent_active_min), 0));
  const child_active_min = r1(items.reduce((a, x) => a + num(x.child_active_min), 0));
  const total_active_min = r1(parent_active_min + child_active_min);
  const native_token_sessions = items.reduce((a, x) => a + num(x.native_token_sessions), 0);
  const parent_tokens_m = r3(items.reduce((a, x) => a + num(x.parent_tokens_m), 0));
  const child_tokens_m = r3(items.reduce((a, x) => a + num(x.child_tokens_m), 0));
  const total_tokens_m = r3(parent_tokens_m + child_tokens_m);
  const output_tokens_m = r3(items.reduce((a, x) => a + num(x.output_tokens_m), 0));
  const weightedCache = items.reduce((a, x) => {
    const w = num(x.total_tokens_m);
    return w > 0 ? a + num(x.cache_hit_pct) * w : a;
  }, 0);
  const cacheWeight = items.reduce((a, x) => {
    const w = num(x.total_tokens_m);
    return w > 0 ? a + w : a;
  }, 0);

  return {
    session_count,
    user_turns,
    avg_turns_per_session: r1(user_turns / Math.max(1, session_count)),
    total_children,
    avg_children_per_session: r1(total_children / Math.max(1, session_count)),
    parent_msgs,
    child_msgs,
    total_msgs,
    msgs_per_turn: r1(total_msgs / Math.max(1, user_turns)),
    parent_active_min,
    child_active_min,
    total_active_min,
    avg_parent_min_per_turn: Math.round((parent_active_min / Math.max(1, user_turns)) * 100) / 100,
    avg_total_min_per_turn: Math.round((total_active_min / Math.max(1, user_turns)) * 100) / 100,
    native_token_sessions,
    parent_tokens_m,
    child_tokens_m,
    total_tokens_m,
    output_tokens_m,
    cache_hit_pct: cacheWeight > 0 ? r1(weightedCache / cacheWeight) : 0,
    parent_share_pct: total_tokens_m > 0 ? r1((parent_tokens_m / total_tokens_m) * 100) : 0,
    child_share_pct: total_tokens_m > 0 ? r1((child_tokens_m / total_tokens_m) * 100) : 0,
  };
}

/**
 * Merge all devices' efficiency snapshots for `ownerUserId` into `efficiency_snapshots`
 * so uploading from Machine B NEVER overwrites Machine A's efficiency data!
 */
export function mergeDeviceEfficiencySnapshots(ownerUserId: string): void {
  const db = getDb();
  const rows = db
    .prepare('SELECT device_id, section_key, payload_json FROM device_efficiency_snapshots WHERE owner_user_id = ?')
    .all(ownerUserId) as { device_id: string; section_key: string; payload_json: string }[];

  if (!rows.length) return;

  const byKey = new Map<string, Record<string, any>[]>();
  for (const r of rows) {
    const arr = byKey.get(r.section_key) || [];
    arr.push(parseJsonSafe<Record<string, any>>(r.payload_json, {}));
    byKey.set(r.section_key, arr);
  }

  const ts = nowCnStr();
  const upsert = db.prepare(
    `INSERT INTO efficiency_snapshots(owner_user_id, section_key, payload_json, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(owner_user_id, section_key) DO UPDATE SET
       payload_json = excluded.payload_json,
       updated_at = excluded.updated_at`,
  );

  // 1. Merge codex_direct_vs_subagent
  const codexList = byKey.get('codex_direct_vs_subagent');
  if (codexList?.length) {
    if (codexList.length === 1) {
      upsert.run(ownerUserId, 'codex_direct_vs_subagent', JSON.stringify(codexList[0]), ts);
    } else {
      const repoMap = new Map<string, Record<string, any>>();
      for (const c of codexList) {
        for (const r of c.by_repo || []) {
          const cur = repoMap.get(r.repo) || {
            repo: r.repo,
            direct_sessions: 0,
            subagent_sessions: 0,
            subagent_children: 0,
            direct_turns: 0,
            subagent_turns: 0,
            direct_tokens_m: 0,
            subagent_tokens_m: 0,
          };
          cur.direct_sessions += num(r.direct_sessions);
          cur.subagent_sessions += num(r.subagent_sessions);
          cur.subagent_children += num(r.subagent_children);
          cur.direct_turns += num(r.direct_turns);
          cur.subagent_turns += num(r.subagent_turns);
          cur.direct_tokens_m = r3(cur.direct_tokens_m + num(r.direct_tokens_m));
          cur.subagent_tokens_m = r3(cur.subagent_tokens_m + num(r.subagent_tokens_m));
          repoMap.set(r.repo, cur);
        }
      }
      const dedupeById = (arr: any[]) => {
        const m = new Map<string, any>();
        for (const x of arr) if (x?.id) m.set(String(x.id), x);
        return [...m.values()];
      };
      const merged = {
        direct: mergeCodexMode(codexList.map((c) => c.direct || {})),
        subagent: mergeCodexMode(codexList.map((c) => c.subagent || {})),
        by_repo: [...repoMap.values()],
        top_direct_sessions: dedupeById(codexList.flatMap((c) => c.top_direct_sessions || []))
          .sort((a, b) => num(b.total_msgs) - num(a.total_msgs))
          .slice(0, 15),
        top_subagent_sessions: dedupeById(codexList.flatMap((c) => c.top_subagent_sessions || []))
          .sort((a, b) => num(b.child_count) - num(a.child_count))
          .slice(0, 18),
      };
      upsert.run(ownerUserId, 'codex_direct_vs_subagent', JSON.stringify(merged), ts);
    }
  }

  // 2. Merge antigravity_swarm
  const agyList = byKey.get('antigravity_swarm');
  if (agyList?.length) {
    if (agyList.length === 1) {
      upsert.run(ownerUserId, 'antigravity_swarm', JSON.stringify(agyList[0]), ts);
    } else {
      const sessMap = new Map<string, any>();
      for (const a of agyList) {
        for (const s of a.sessions || []) if (s?.id) sessMap.set(String(s.id), s);
      }
      const sessions = [...sessMap.values()];
      const merged = {
        swarm_session_count: sessions.length,
        single_session_count: agyList.reduce((a, x) => a + num(x.single_session_count), 0),
        total_workers: sessions.reduce((a, x) => a + num(x.worker_count), 0),
        total_tokens_m: r3(sessions.reduce((a, x) => a + num(x.total_tokens_m), 0)),
        orch_tokens_m: r3(sessions.reduce((a, x) => a + num(x.orch_tokens_m), 0)),
        work_tokens_m: r3(sessions.reduce((a, x) => a + num(x.work_tokens_m), 0)),
        coord_tokens_m: r3(sessions.reduce((a, x) => a + num(x.coord_tokens_m), 0)),
        worker_tokens_m: r3(sessions.reduce((a, x) => a + num(x.worker_tokens_m), 0)),
        orch_min: r1(sessions.reduce((a, x) => a + num(x.orch_min), 0)),
        work_min: r1(sessions.reduce((a, x) => a + num(x.work_min), 0)),
        sessions,
        single_baseline: {
          count: agyList.reduce((a, x) => a + num(x.single_baseline?.count), 0),
          total_tokens_m: r3(agyList.reduce((a, x) => a + num(x.single_baseline?.total_tokens_m), 0)),
          total_min: r1(agyList.reduce((a, x) => a + num(x.single_baseline?.total_min), 0)),
        },
      };
      upsert.run(ownerUserId, 'antigravity_swarm', JSON.stringify(merged), ts);
    }
  }

  // 3. Merge orca_cross_harness
  const orcaList = byKey.get('orca_cross_harness');
  if (orcaList?.length) {
    if (orcaList.length === 1) {
      upsert.run(ownerUserId, 'orca_cross_harness', JSON.stringify(orcaList[0]), ts);
    } else {
      const dispMap = new Map<string, any>();
      const runMap = new Map<string, any>();
      for (const o of orcaList) {
        for (const r of o.runs || []) if (r?.run_id) runMap.set(String(r.run_id), r);
        for (const d of o.dispatches || []) if (d?.id) dispMap.set(String(d.id), d);
      }
      const dispatches = [...dispMap.values()].sort((a, b) => String(a.time || '').localeCompare(String(b.time || '')));
      const normOrcaRepo = (x: Record<string, any>) => String(x?.repo || '').trim() || 'orca';
      const repos = [...new Set(dispatches.map((d) => normOrcaRepo(d)))].sort();
      const merged = {
        runs: [...runMap.values()],
        total_dispatches: dispatches.length,
        total_wall_hours: r1(dispatches.reduce((a, x) => a + num(x.duration_min), 0) / 60),
        avg_dispatch_min: r1(dispatches.reduce((a, x) => a + num(x.duration_min), 0) / Math.max(1, dispatches.length)),
        agy_fit_count: dispatches.filter((x) => x.verdict === 'agy_fit').length,
        optimize_count: dispatches.filter((x) => x.verdict === 'optimize').length,
        codex_direct_count: dispatches.filter((x) => x.verdict === 'codex_direct').length,
        by_repo: repos.map((repo) => {
          const grp = dispatches.filter((x) => normOrcaRepo(x) === repo);
          return {
            repo,
            dispatches: grp.length,
            wall_hours: r1(grp.reduce((a, x) => a + num(x.duration_min), 0) / 60),
            agy_fit: grp.filter((x) => x.verdict === 'agy_fit').length,
            optimize: grp.filter((x) => x.verdict === 'optimize').length,
            codex_direct: grp.filter((x) => x.verdict === 'codex_direct').length,
          };
        }),
        dispatches,
      };
      upsert.run(ownerUserId, 'orca_cross_harness', JSON.stringify(merged), ts);
    }
  }

  // 4. Merge orca_bot_orchestration
  const botList = byKey.get('orca_bot_orchestration');
  if (botList?.length) {
    const reqMap = new Map<string, any>();
    for (const b of botList) {
      for (const r of b.requests || []) if (r?.id) reqMap.set(String(r.id), r);
    }
    const requests = [...reqMap.values()].sort((a, b) => String(a.time || '').localeCompare(String(b.time || '')));
    const pairs = [...new Set(requests.map((x) => `${x.from_bot} ➔ ${x.to_bot}`))];
    const merged = {
      total_requests: requests.length,
      answered_count: requests.filter((x) => x.outcome === 'answered').length,
      avg_duration_sec: Math.round(requests.reduce((a, x) => a + num(x.duration_sec), 0) / Math.max(1, requests.length)),
      max_depth: requests.reduce((m, x) => Math.max(m, num(x.depth)), 0),
      by_pair: pairs.map((pair) => {
        const grp = requests.filter((x) => `${x.from_bot} ➔ ${x.to_bot}` === pair);
        return {
          pair,
          count: grp.length,
          answered: grp.filter((x) => x.outcome === 'answered').length,
          avg_duration_sec: Math.round(grp.reduce((a, x) => a + num(x.duration_sec), 0) / Math.max(1, grp.length)),
        };
      }),
      requests: requests.slice(-60),
    };
    upsert.run(ownerUserId, 'orca_bot_orchestration', JSON.stringify(merged), ts);
  }
}

/**
 * Dynamically compute full multi-harness efficiency summary across ALL uploaded platforms
 * (Codex, Antigravity, Claude Code, Cursor, Trae, WorkBuddy, DeepSeek Harness, DoubaoWork, etc.)
 */
function buildLiveMultiHarnessSummary(ownerUserId: string): Record<string, unknown> {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT agent,
              COUNT(*) as turns,
              SUM(CASE WHEN importance = 'major' THEN 1 ELSE 0 END) as major_turns,
              COUNT(DISTINCT session_id) as sessions,
              SUM(duration_sec) as total_sec,
              SUM(tool_calls) as total_tools,
              SUM(prompt_chars) as total_prompt_chars,
              SUM(output_chars) as total_output_chars
       FROM timeline_turns
       WHERE owner_user_id = ?
       GROUP BY agent
       ORDER BY turns DESC`,
    )
    .all(ownerUserId) as Record<string, unknown>[];

  let totalSecAll = 0;
  const byAgent = rows.map((r) => {
    const turns = num(r.turns);
    const majorTurns = num(r.major_turns);
    const totalSec = num(r.total_sec);
    const totalTools = num(r.total_tools);
    totalSecAll += totalSec;
    return {
      agent: String(r.agent || 'unknown'),
      sessions: num(r.sessions),
      turns,
      major_turns: majorTurns,
      major_pct: r1((majorTurns / Math.max(1, turns)) * 100),
      active_hours: r1(totalSec / 3600),
      avg_turn_min: r1(totalSec / 60 / Math.max(1, turns)),
      tool_calls: totalTools,
      avg_tools_per_turn: r1(totalTools / Math.max(1, turns)),
      prompt_chars: num(r.total_prompt_chars),
      output_chars: num(r.total_output_chars),
    };
  });

  const deviceCount = num(
    (
      db
        .prepare('SELECT COUNT(DISTINCT device_id) as c FROM device_efficiency_snapshots WHERE owner_user_id = ?')
        .get(ownerUserId) as { c?: number } | undefined
    )?.c,
  );

  return {
    total_agents: byAgent.length,
    merged_devices: deviceCount,
    total_turns: byAgent.reduce((a, x) => a + x.turns, 0),
    total_hours: r1(totalSecAll / 3600),
    by_agent: byAgent,
  };
}

export function getEfficiencyData(ownerUserId: string): Record<string, unknown> {
  const db = getDb();
  const rows = db
    .prepare('SELECT section_key, payload_json, updated_at FROM efficiency_snapshots WHERE owner_user_id = ?')
    .all(ownerUserId) as { section_key: string; payload_json: string; updated_at: string }[];

  let latestUpdatedAt = '';
  for (const r of rows) {
    if (r.updated_at && r.updated_at > latestUpdatedAt) {
      latestUpdatedAt = r.updated_at;
    }
  }
  const result: Record<string, unknown> = {
    updatedAt: latestUpdatedAt,
  };
  for (const r of rows) {
    result[r.section_key] = parseJsonSafe<Record<string, unknown>>(r.payload_json, {});
  }
  // Always include live multi-harness summary computed across ALL platforms in timeline_turns!
  result.multi_harness_summary = buildLiveMultiHarnessSummary(ownerUserId);
  return result;
}
