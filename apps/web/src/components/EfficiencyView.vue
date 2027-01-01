<template>
  <div class="page-container">
    <div class="eff-anchor-bar">
      <span style="font-size:12px;font-weight:700;color:var(--muted);">快速定位分析段：</span>
      <a class="eff-anchor-pill" href="#eff-sec-codex">① Codex 直出 vs 子智能体</a>
      <a class="eff-anchor-pill" href="#eff-sec-swarm">② Antigravity Swarm</a>
      <a class="eff-anchor-pill" href="#eff-sec-orca">③ Orca 跨 Harness</a>
      <a class="eff-anchor-pill" href="#eff-sec-orca-bot">④ Orca Bot 编排</a>
      <a class="eff-anchor-pill" href="#eff-sec-multi">⑤ 全平台多 Harness 总览</a>
      <span v-if="eff?.updatedAt" style="margin-left:auto;font-size:11.5px;color:var(--subtle);">
        数据快照：{{ eff.updatedAt }}<template v-if="mh.merged_devices > 1"> · 已自动聚合 {{ mh.merged_devices }} 台设备</template>
      </span>
    </div>

    <div v-if="loading" class="empty-state">⏳ 正在加载执行效率数据...</div>
    <template v-else-if="eff">
      <!-- =================================================================== -->
      <!-- SECTION 1: Codex Direct vs Subagent (STRICTLY SEPARATED STANDALONE) -->
      <!-- =================================================================== -->
      <section id="eff-sec-codex" class="panel sec-codex">
        <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:14px;padding-bottom:12px;border-bottom:1px solid var(--border);">
          <div>
            <h2 style="margin:0;font-size:18px;font-weight:800;">
              ① Codex 内部执行模式独立对比：直出（Direct） vs 子智能体（Subagent / Team-Mode）
            </h2>
            <p style="margin:4px 0 0;font-size:13px;color:var(--muted);">
              单独聚焦同一 Codex Harness 内部的两种执行模式（不与 Antigravity Swarm / Orca 混算），统计当前已同步的全部 {{ cd.by_repo?.length || 0 }} 个项目 Codex 主会话实测数据。
            </p>
          </div>
          <span class="badge b-codex">
            原生 JSONL Token 实测：直出 {{ cd.direct.native_token_sessions ?? 0 }}/{{ cd.direct.session_count ?? 0 }} · 子智能体 {{ cd.subagent.native_token_sessions ?? 0 }}/{{ cd.subagent.session_count ?? 0 }}
          </span>
        </div>

        <div class="compare-grid-2">
          <div class="mode-card direct">
            <div class="mode-card-title">
              <span>⚡ Codex 直出模式（0 子智能体）</span>
              <span class="badge b-codex">{{ cd.direct.session_count ?? 0 }} 场会话</span>
            </div>
            <div class="mini-kpi-grid">
              <div class="mini-kpi">
                <div class="mini-kpi-v">{{ cd.direct.user_turns ?? 0 }} 轮</div>
                <div class="mini-kpi-l">人工交互（场均 {{ cd.direct.avg_turns_per_session ?? 0 }} 轮）</div>
              </div>
              <div class="mini-kpi">
                <div class="mini-kpi-v">{{ cd.direct.avg_parent_min_per_turn ?? 0 }} 分钟/轮</div>
                <div class="mini-kpi-l">均轮耗时（总活跃 {{ cd.direct.total_active_min ?? 0 }} 分）</div>
              </div>
              <div class="mini-kpi">
                <div class="mini-kpi-v">{{ cd.direct.msgs_per_turn ?? 0 }} 条/轮</div>
                <div class="mini-kpi-l">单轮消息执行密度（共 {{ fmtInt(cd.direct.total_msgs) }} 条）</div>
              </div>
              <div class="mini-kpi">
                <div class="mini-kpi-v">{{ fmtTokM(cd.direct.total_tokens_m || 0) }}</div>
                <div class="mini-kpi-l">实测总 Token（缓存命中 {{ cd.direct.cache_hit_pct ?? 0 }}%）</div>
              </div>
            </div>
          </div>

          <div class="mode-card subagent">
            <div class="mode-card-title">
              <span>👥 Codex 子智能体 / Team 模式</span>
              <span class="badge b-agy">{{ cd.subagent.session_count ?? 0 }} 场主会话 · {{ cd.subagent.total_children ?? 0 }} 个子智能体</span>
            </div>
            <div class="mini-kpi-grid">
              <div class="mini-kpi">
                <div class="mini-kpi-v">{{ cd.subagent.user_turns ?? 0 }} 轮</div>
                <div class="mini-kpi-l">人工交互（场均 {{ cd.subagent.avg_turns_per_session ?? 0 }} 轮 / {{ cd.subagent.avg_children_per_session ?? 0 }} 子 Agent）</div>
              </div>
              <div class="mini-kpi">
                <div class="mini-kpi-v">{{ cd.subagent.avg_parent_min_per_turn ?? 0 }} 分（并行 {{ cd.subagent.avg_total_min_per_turn ?? 0 }} 分）</div>
                <div class="mini-kpi-l">主线程均耗时 vs 累计并行机时（总 {{ fmtHoursFromMin(cd.subagent.total_active_min) }}h）</div>
              </div>
              <div class="mini-kpi">
                <div class="mini-kpi-v">{{ cd.subagent.msgs_per_turn ?? 0 }} 条/轮（{{ throughputX }}×）</div>
                <div class="mini-kpi-l">吞吐为直出的 {{ throughputX }} 倍（共 {{ fmtInt(cd.subagent.total_msgs) }} 条）</div>
              </div>
              <div class="mini-kpi">
                <div class="mini-kpi-v">{{ fmtTokM(cd.subagent.total_tokens_m || 0) }}</div>
                <div class="mini-kpi-l">实测总 Token（缓存命中 {{ cd.subagent.cache_hit_pct ?? 0 }}% · 产出 {{ fmtTokM(cd.subagent.output_tokens_m || 0) }}）</div>
              </div>
            </div>
          </div>
        </div>

        <h3 style="margin:6px 0 8px;font-size:14px;">🔍 Codex 子智能体模式内部解剖：主线程（编排汇总） vs 子智能体（实际干活）</h3>
        <div class="bar-group">
          <div class="bar-row">
            <div class="bar-lbl">
              <span>消息执行量占比（谁在干重活）</span>
              <span>主线程 {{ fmtInt(cd.subagent.parent_msgs) }} ({{ subParentMsgPct }}%) vs 子智能体 {{ fmtInt(cd.subagent.child_msgs) }} ({{ subChildMsgPct }}%)</span>
            </div>
            <div class="stacked-bar">
              <div class="seg" :style="{ width: `${subParentMsgPct}%`, background: '#3b82f6' }">主线程 {{ subParentMsgPct }}%</div>
              <div class="seg" :style="{ width: `${subChildMsgPct}%`, background: '#7c3aed' }">子智能体 {{ subChildMsgPct }}%</div>
            </div>
          </div>

          <div class="bar-row">
            <div class="bar-lbl">
              <span>累计活跃计算工时占比</span>
              <span>主线程 {{ fmtHoursFromMin(cd.subagent.parent_active_min) }}h ({{ subParentMinPct }}%) vs 子智能体 {{ fmtHoursFromMin(cd.subagent.child_active_min) }}h ({{ subChildMinPct }}%)</span>
            </div>
            <div class="stacked-bar">
              <div class="seg" :style="{ width: `${subParentMinPct}%`, background: '#2563eb' }">主线程 {{ subParentMinPct }}%</div>
              <div class="seg" :style="{ width: `${subChildMinPct}%`, background: '#8b5cf6' }">子智能体 {{ subChildMinPct }}%</div>
            </div>
          </div>

          <div class="bar-row">
            <div class="bar-lbl">
              <span>总 Token 消耗占比（原生 JSONL 实测）</span>
              <span>主线程 {{ fmtTokM(cd.subagent.parent_tokens_m || 0) }} ({{ cd.subagent.parent_share_pct ?? 0 }}%) vs 子智能体 {{ fmtTokM(cd.subagent.child_tokens_m || 0) }} ({{ cd.subagent.child_share_pct ?? 0 }}%)</span>
            </div>
            <div class="stacked-bar">
              <div class="seg" :style="{ width: `${cd.subagent.parent_share_pct ?? 0}%`, background: '#f59e0b' }">主线程重读上下文 {{ cd.subagent.parent_share_pct ?? 0 }}%</div>
              <div class="seg" :style="{ width: `${cd.subagent.child_share_pct ?? 0}%`, background: '#10b981' }">子智能体短上下文执行 {{ cd.subagent.child_share_pct ?? 0 }}%</div>
            </div>
          </div>
        </div>

        <div class="callout callout-blue">
          <strong>💡 Codex 直出 vs 子智能体核心复盘结论：</strong>
          <ul>
            <li><strong>子智能体性价比极高</strong>：子智能体承接了 <strong>{{ subChildMsgPct }}% 的执行消息量</strong> 和 <strong>{{ subChildMinPct }}% 的计算工时</strong>，却只花了 <strong>{{ cd.subagent.child_share_pct ?? 0 }}% 的 Token</strong>——因为每个子智能体短生命周期、上下文短而干净。</li>
            <li><strong>真正的 Token 黑洞是“超长不切新会话的主线程”</strong>：单场 45~170 轮不切会话导致主线程吃掉 <strong>{{ cd.subagent.parent_share_pct ?? 0 }}%（{{ fmtTokM(cd.subagent.parent_tokens_m || 0) }}）</strong>总 Token；<strong>最佳实践</strong>：每完成一个大阶段立即新开主会话或执行 <code>/compact</code>。</li>
            <li><strong>模式决策线</strong>：单点排查、≤5 文件修复、装包联调、Skill 顺序审阅用 <strong>Codex 直出</strong>（均轮 {{ cd.direct.avg_parent_min_per_turn ?? 0 }} 分）；跨模块开发、E2E 独立验收、并行代码审计开 <strong>Codex 子智能体</strong>。</li>
          </ul>
        </div>

        <h3 style="margin:14px 0 6px;font-size:14px;">📦 分项目 Codex 模式分布</h3>
        <div class="tbl-wrap">
          <table class="data-tbl">
            <thead>
              <tr>
                <th>项目</th>
                <th class="num">直出（会话 / 轮次）</th>
                <th class="num">直出 Token</th>
                <th class="num">子智能体（主会话 / 轮次）</th>
                <th class="num">拉起子智能体数</th>
                <th class="num">子智能体总 Token</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="r in cd.by_repo" :key="r.repo">
                <td><span class="repo-badge" :class="`repo-${r.repo}`">{{ r.repo }}</span></td>
                <td class="num">{{ r.direct_sessions ?? 0 }} 场 / {{ r.direct_turns ?? 0 }} 轮</td>
                <td class="num">{{ fmtTokM(r.direct_tokens_m || 0) }}</td>
                <td class="num"><strong>{{ r.subagent_sessions ?? 0 }} 场</strong> / {{ r.subagent_turns ?? 0 }} 轮</td>
                <td class="num"><strong>{{ r.subagent_children ?? 0 }} 个</strong></td>
                <td class="num"><strong>{{ fmtTokM(r.subagent_tokens_m || 0) }}</strong></td>
              </tr>
            </tbody>
          </table>
        </div>

        <div style="display:flex;align-items:center;justify-content:space-between;margin-top:16px;flex-wrap:wrap;gap:8px;">
          <h3 style="margin:0;font-size:14px;">🧾 代表性 Codex 会话明细</h3>
          <div style="display:flex;gap:6px;">
            <button class="btn btn-sm" :class="{ 'btn-primary': codexTableMode === 'subagent' }" @click="codexTableMode = 'subagent'">
              👥 子智能体会话 Top 15
            </button>
            <button class="btn btn-sm" :class="{ 'btn-primary': codexTableMode === 'direct' }" @click="codexTableMode = 'direct'">
              ⚡ 直出会话 Top 12
            </button>
          </div>
        </div>
        <div class="tbl-wrap">
          <table class="data-tbl">
            <thead>
              <tr>
                <th>会话</th>
                <th>项目</th>
                <th>主题摘要</th>
                <th class="num">时间跨度</th>
                <th class="num">人工轮次</th>
                <th class="num">子智能体</th>
                <th class="num">总消息</th>
                <th class="num">活跃耗时</th>
                <th class="num">实测 Token</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="x in codexRows" :key="x.id">
                <td><code>{{ x.id }}</code></td>
                <td><span class="repo-badge" :class="`repo-${x.repo}`">{{ x.repo }}</span></td>
                <td style="max-width:340px;">{{ x.title }}</td>
                <td class="num">{{ (x.started_cn || '').slice(5, 10) }} ~ {{ (x.ended_cn || '').slice(5, 10) }}</td>
                <td class="num">{{ x.user_turns ?? 0 }}</td>
                <td class="num"><strong>{{ x.child_count ?? 0 }}</strong></td>
                <td class="num">{{ fmtInt(x.total_msgs) }}</td>
                <td class="num">{{ x.total_active_min ?? 0 }} 分</td>
                <td class="num">
                  <template v-if="x.has_native_tokens">
                    {{ fmtTokM((Number(x.total_tokens) || 0) / 1e6) }}
                    <span v-if="x.child_count" style="color:var(--subtle);font-size:11px;">
                      (主 {{ fmtTokM((Number(x.parent_tokens) || 0) / 1e6) }} / 子 {{ fmtTokM((Number(x.child_tokens) || 0) / 1e6) }})
                    </span>
                  </template>
                  <span v-else style="color:var(--subtle);">无原生 JSONL</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <!-- =================================================================== -->
      <!-- SECTION 2: Antigravity Swarm (Work vs Orchestration)                -->
      <!-- =================================================================== -->
      <section id="eff-sec-swarm" class="panel sec-swarm">
        <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:14px;padding-bottom:12px;border-bottom:1px solid var(--border);">
          <div>
            <h2 style="margin:0;font-size:18px;font-weight:800;">② Antigravity Swarm 内部效率拆解：实际干活 vs 编排调度</h2>
            <p style="margin:4px 0 0;font-size:13px;color:var(--muted);">
              基于全部 {{ sw.swarm_session_count ?? 0 }} 场 Antigravity Swarm/多智能体会话（累计调度 {{ sw.total_workers ?? 0 }} 个 Worker）的真实 <code>transcript.jsonl</code> 逐步骤工具与 Token 审计。
            </p>
          </div>
          <span class="badge b-agy">
            单 Agent 基线：{{ sw.single_baseline?.count || 0 }} 场 · {{ fmtTokM(sw.single_baseline?.total_tokens_m || 0) }} · {{ sw.single_baseline?.total_min || 0 }} 分钟
          </span>
        </div>

        <div class="kpi-strip">
          <div class="kpi-box"><div class="kpi-box-v">{{ sw.swarm_session_count ?? 0 }} 场 / {{ sw.total_workers ?? 0 }} Workers</div><div class="kpi-box-l">Swarm 会话与并行 Worker</div></div>
          <div class="kpi-box"><div class="kpi-box-v">{{ fmtTokM(sw.total_tokens_m || 0) }}</div><div class="kpi-box-l">Swarm 总 Token 消耗</div></div>
          <div class="kpi-box"><div class="kpi-box-v" style="color:#059669;">{{ swWorkTokPct }}%</div><div class="kpi-box-l">实际干活 Token（{{ fmtTokM(sw.work_tokens_m || 0) }}）</div></div>
          <div class="kpi-box"><div class="kpi-box-v" style="color:#d97706;">{{ swOrchTokPct }}%</div><div class="kpi-box-l">纯编排调度税（{{ fmtTokM(sw.orch_tokens_m || 0) }}）</div></div>
          <div class="kpi-box"><div class="kpi-box-v">{{ fmtHoursFromMin(swTotalMin) }}h</div><div class="kpi-box-l">累计工时（干活 {{ sw.work_min ?? 0 }}m / 编排 {{ sw.orch_min ?? 0 }}m）</div></div>
        </div>

        <div class="bar-group">
          <div class="bar-row">
            <div class="bar-lbl">
              <span>按动作类型拆解 Token（干活 vs 编排）</span>
              <span>实际干活 {{ fmtTokM(sw.work_tokens_m || 0) }} ({{ swWorkTokPct }}%) vs 纯编排 {{ fmtTokM(sw.orch_tokens_m || 0) }} ({{ swOrchTokPct }}%)</span>
            </div>
            <div class="stacked-bar">
              <div class="seg" :style="{ width: `${swWorkTokPct}%`, background: '#10b981' }">实际干活 {{ swWorkTokPct }}%</div>
              <div class="seg" :style="{ width: `${swOrchTokPct}%`, background: '#f59e0b' }">编排 {{ swOrchTokPct }}%</div>
            </div>
          </div>

          <div class="bar-row">
            <div class="bar-lbl">
              <span>按角色归属拆解 Token（Worker 施工 vs Coordinator 协调汇总）</span>
              <span>Worker {{ fmtTokM(sw.worker_tokens_m || 0) }} ({{ swWorkerPct }}%) vs Coordinator {{ fmtTokM(sw.coord_tokens_m || 0) }} ({{ swCoordPct }}%)</span>
            </div>
            <div class="stacked-bar">
              <div class="seg" :style="{ width: `${swWorkerPct}%`, background: '#7c3aed' }">Worker 执行 {{ swWorkerPct }}%</div>
              <div class="seg" :style="{ width: `${swCoordPct}%`, background: '#ec4899' }">Coordinator {{ swCoordPct }}%</div>
            </div>
          </div>

          <div class="bar-row">
            <div class="bar-lbl">
              <span>按活跃时间拆解（干活耗时 vs 编排耗时）</span>
              <span>干活 {{ sw.work_min ?? 0 }} 分 ({{ swWorkMinPct }}%) vs 编排 {{ sw.orch_min ?? 0 }} 分 ({{ swOrchMinPct }}%)</span>
            </div>
            <div class="stacked-bar">
              <div class="seg" :style="{ width: `${swWorkMinPct}%`, background: '#0ea5e9' }">干活 {{ swWorkMinPct }}%</div>
              <div class="seg" :style="{ width: `${swOrchMinPct}%`, background: '#f97316' }">编排 {{ swOrchMinPct }}%</div>
            </div>
          </div>
        </div>

        <div class="callout callout-purple">
          <strong>💡 Antigravity Swarm 效率特征：</strong>纯编排工具调用税仅占 <strong>{{ swOrchTokPct }}% Token / {{ swOrchMinPct }}% 时间</strong>，且 <strong>{{ swWorkerPct }}% 的算力落在独立并行 Worker 上</strong>，极适合跨前后端大批量施工与多路对抗审计。
        </div>

        <div class="tbl-wrap">
          <table class="data-tbl">
            <thead>
              <tr>
                <th>会话</th><th>项目</th><th>Swarm 任务</th><th class="num">日期</th><th class="num">Workers</th>
                <th class="num">白板唤醒</th><th class="num">干活 Token</th><th class="num">编排 Token (占比)</th>
                <th class="num">总 Token</th><th class="num">缓存命中</th><th class="num">干活 / 编排耗时</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="x in sw.sessions" :key="x.id">
                <td><code>{{ x.id }}</code></td>
                <td><span class="repo-badge" :class="`repo-${x.repo}`">{{ x.repo }}</span></td>
                <td>{{ x.label }}</td>
                <td class="num">{{ x.date }}</td>
                <td class="num"><strong>{{ x.worker_count ?? 0 }}</strong></td>
                <td class="num">{{ x.board_wakes ?? 0 }}</td>
                <td class="num">{{ fmtTokM(x.work_tokens_m || 0) }}</td>
                <td class="num">{{ fmtTokM(x.orch_tokens_m || 0) }} ({{ x.orch_pct ?? 0 }}%)</td>
                <td class="num"><strong>{{ fmtTokM(x.total_tokens_m || 0) }}</strong></td>
                <td class="num">{{ x.cache_hit_pct ?? 0 }}%</td>
                <td class="num">{{ x.work_min ?? 0 }}m / {{ x.orch_min ?? 0 }}m</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <!-- =================================================================== -->
      <!-- SECTION 3: Orca Cross-Harness ROI (Codex -> Antigravity)            -->
      <!-- =================================================================== -->
      <section id="eff-sec-orca" class="panel sec-orca">
        <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:14px;padding-bottom:12px;border-bottom:1px solid var(--border);">
          <div>
            <h2 style="margin:0;font-size:18px;font-weight:800;">③ Orca 跨 Harness 编排 ROI 复盘（Codex 协调 ➔ Antigravity 施工）</h2>
            <p style="margin:4px 0 0;font-size:13px;color:var(--muted);">
              审计 <code>orchestration.db</code> 全部 {{ oc.runs?.length || 0 }} 个 Run、{{ oc.total_dispatches ?? 0 }} 次真实派单（累计墙钟 {{ oc.total_wall_hours ?? 0 }} 小时），评估「哪些应派给 Agy 施工、哪些应由 Codex 直接处理」。
            </p>
          </div>
          <span class="badge b-orca">均单墙钟 {{ oc.avg_dispatch_min ?? 0 }} 分钟</span>
        </div>

        <div class="kpi-strip">
          <div class="kpi-box"><div class="kpi-box-v">{{ oc.total_dispatches ?? 0 }} 次</div><div class="kpi-box-l">跨 Harness 派单总数</div></div>
          <div class="kpi-box"><div class="kpi-box-v">{{ oc.total_wall_hours ?? 0 }} 小时</div><div class="kpi-box-l">累计派单墙钟时长</div></div>
          <div class="kpi-box"><div class="kpi-box-v" style="color:#166534;">{{ oc.agy_fit_count ?? 0 }} 次 ({{ orcaFitPct }}%)</div><div class="kpi-box-l">适合派给 Agy（高 ROI）</div></div>
          <div class="kpi-box"><div class="kpi-box-v" style="color:#b45309;">{{ oc.optimize_count ?? 0 }} 次 ({{ orcaOptPct }}%)</div><div class="kpi-box-l">可提效（压缩返修轮次）</div></div>
          <div class="kpi-box"><div class="kpi-box-v" style="color:#be123c;">{{ oc.codex_direct_count ?? 0 }} 次 ({{ orcaCodPct }}%)</div><div class="kpi-box-l">建议 Codex 直接处理</div></div>
        </div>

        <div class="bar-group">
          <div class="bar-row">
            <div class="bar-lbl">
              <span>全部 {{ oc.total_dispatches ?? 0 }} 次跨 Harness 派单 ROI 分布</span>
              <span>高 ROI {{ orcaFitPct }}% · 可提效 {{ orcaOptPct }}% · 应由 Codex 直出 {{ orcaCodPct }}%</span>
            </div>
            <div class="stacked-bar">
              <div class="seg" :style="{ width: `${orcaFitPct}%`, background: '#10b981' }">适合派 Agy {{ orcaFitPct }}%</div>
              <div class="seg" :style="{ width: `${orcaOptPct}%`, background: '#f59e0b' }">可压轮次 {{ orcaOptPct }}%</div>
              <div class="seg" :style="{ width: `${orcaCodPct}%`, background: '#e11d48' }">建议 Codex 直出 {{ orcaCodPct }}%</div>
            </div>
          </div>
        </div>

        <div class="callout callout-teal">
          <strong>💡 跨 Harness 黄金分界线：</strong>约 <strong>{{ orcaCodPct }}%（{{ oc.codex_direct_count ?? 0 }}/{{ oc.total_dispatches ?? 0 }} 次）</strong>的 Orca 派单属于 ≤20 分钟的单点修复或轻量校验，跨 Harness 派发重建上下文成本偏高；建议 ≤5 个文件或 ≤20 分钟的局部修复由 <strong>Codex 直出/小队处理</strong>，跨前后端/大批量施工才派 <strong>Orca ➔ Antigravity Swarm</strong>。
        </div>

        <div class="tbl-wrap" style="margin-bottom:14px;">
          <table class="data-tbl">
            <thead>
              <tr>
                <th>项目</th><th class="num">派单总数</th><th class="num">累计墙钟</th>
                <th class="num">适合派 Agy</th><th class="num">可压轮次</th><th class="num">建议 Codex 直出</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="r in oc.by_repo" :key="r.repo">
                <td><span class="repo-badge" :class="`repo-${r.repo}`">{{ r.repo }}</span></td>
                <td class="num"><strong>{{ r.dispatches ?? 0 }} 次</strong></td>
                <td class="num">{{ r.wall_hours ?? 0 }} 小时</td>
                <td class="num" style="color:#166534;font-weight:700;">{{ r.agy_fit ?? 0 }} 次</td>
                <td class="num" style="color:#92400e;font-weight:700;">{{ r.optimize ?? 0 }} 次</td>
                <td class="num" style="color:#be123c;font-weight:700;">{{ r.codex_direct ?? 0 }} 次 ({{ safePct(r.codex_direct, r.dispatches, 0) }}%)</td>
              </tr>
            </tbody>
          </table>
        </div>

        <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:6px;">
          <h3 style="margin:0;font-size:14px;">📋 全部 Orca 派单逐项 ROI 审计（{{ filteredOrca.length }} 条）</h3>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <select v-model="orcaRepoF" class="ctrl">
              <option value="all">全部项目</option>
              <option v-for="r in oc.by_repo" :key="r.repo" :value="r.repo">{{ r.repo }} ({{ r.dispatches }})</option>
            </select>
            <select v-model="orcaVerdictF" class="ctrl">
              <option value="all">全部判定</option>
              <option value="codex_direct">仅看「建议 Codex 直出」</option>
              <option value="agy_fit">仅看「适合派 Agy」</option>
              <option value="optimize">仅看「可提效压缩」</option>
            </select>
          </div>
        </div>
        <div class="tbl-wrap">
          <table class="data-tbl">
            <thead>
              <tr>
                <th class="num">#</th><th>项目</th><th class="num">派发时间</th><th class="num">墙钟</th>
                <th>派单任务标题</th><th>ROI 判定</th><th>复盘依据</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(d, idx) in filteredOrca" :key="d.id">
                <td class="num">#{{ idx + 1 }}</td>
                <td><span class="repo-badge" :class="`repo-${d.repo}`">{{ d.repo }}</span></td>
                <td class="num">{{ (d.time || '').slice(5, 16) }}</td>
                <td class="num"><strong>{{ d.duration_min ?? 0 }} 分</strong></td>
                <td style="max-width:320px;">{{ d.title }}</td>
                <td>
                  <span class="badge" :class="d.verdict === 'agy_fit' ? 'b-good' : d.verdict === 'codex_direct' ? 'b-danger' : 'b-warn'">
                    {{ d.verdict_label }}
                  </span>
                </td>
                <td style="font-size:12px;color:var(--muted);max-width:280px;">{{ d.reason }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <!-- =================================================================== -->
      <!-- SECTION 4: Orca Bot Prompts & Orchestration Efficiency              -->
      <!-- =================================================================== -->
      <section id="eff-sec-orca-bot" class="panel" style="border-top:4px solid #f59e0b;scroll-margin-top:118px;">
        <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:14px;padding-bottom:12px;border-bottom:1px solid var(--border);">
          <div>
            <h2 style="margin:0;font-size:18px;font-weight:800;">④ Orca Bot 提示词与多 Bot 编排效率</h2>
            <p style="margin:4px 0 0;font-size:13px;color:var(--muted);">
              单独统计 <code>orchestration.db</code> 中 <code>bot_requests</code> / <code>bot_request_outcomes</code> 的 Bot 间调用链路、响应时延、委派深度与应答率。
            </p>
          </div>
          <span class="badge b-gold">Bot 请求 {{ ob.total_requests || 0 }} 次</span>
        </div>

        <div v-if="!ob.total_requests" class="empty-state" style="padding:26px;">
          暂无 Orca Bot 编排记录（重新运行新版同步客户端上传后自动采集 <code>bot_requests</code>）。
        </div>
        <template v-else>
          <div class="kpi-strip">
            <div class="kpi-box"><div class="kpi-box-v">{{ ob.total_requests }} 次</div><div class="kpi-box-l">Bot 编排请求总数</div></div>
            <div class="kpi-box"><div class="kpi-box-v" style="color:#059669;">{{ ob.answered_count ?? 0 }} 次 ({{ safePct(ob.answered_count, ob.total_requests, 0) }}%)</div><div class="kpi-box-l">成功应答数与应答率</div></div>
            <div class="kpi-box"><div class="kpi-box-v">{{ ob.avg_duration_sec ?? 0 }} 秒</div><div class="kpi-box-l">平均 Bot 响应时延</div></div>
            <div class="kpi-box"><div class="kpi-box-v">Depth {{ ob.max_depth ?? 0 }}</div><div class="kpi-box-l">最大 Bot 级联深度</div></div>
          </div>

          <div v-if="ob.by_pair?.length" class="tbl-wrap" style="margin-bottom:14px;">
            <table class="data-tbl">
              <thead>
                <tr><th>Bot 协同链路（发起 ➔ 接收）</th><th class="num">调用次数</th><th class="num">成功应答</th><th class="num">平均耗时</th></tr>
              </thead>
              <tbody>
                <tr v-for="p in ob.by_pair" :key="p.pair">
                  <td><strong>{{ p.pair }}</strong></td>
                  <td class="num">{{ p.count }}</td>
                  <td class="num">{{ p.answered }}</td>
                  <td class="num">{{ p.avg_duration_sec }} 秒</td>
                </tr>
              </tbody>
            </table>
          </div>

          <div v-if="ob.requests?.length" class="tbl-wrap">
            <table class="data-tbl">
              <thead>
                <tr><th>时间</th><th>链路</th><th>来源 / 类型</th><th class="num">深度</th><th class="num">耗时</th><th>结果</th><th>提示词摘要</th></tr>
              </thead>
              <tbody>
                <tr v-for="r in ob.requests" :key="r.id">
                  <td style="white-space:nowrap;">{{ (r.time || '').slice(5, 16) }}</td>
                  <td style="white-space:nowrap;"><strong>{{ r.from_bot }}</strong> ➔ {{ r.to_bot }}</td>
                  <td><span class="badge b-muted">{{ r.source }} · {{ r.purpose }}</span></td>
                  <td class="num">D{{ r.depth }}</td>
                  <td class="num">{{ r.duration_sec }}s</td>
                  <td><span class="badge" :class="r.outcome === 'answered' ? 'b-good' : 'b-warn'">{{ r.outcome }}</span></td>
                  <td style="font-size:12px;color:var(--muted);max-width:340px;">{{ r.request_preview }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </template>
      </section>

      <!-- =================================================================== -->
      <!-- SECTION 5: All-Platform Multi-Harness Live Efficiency Summary       -->
      <!-- =================================================================== -->
      <section id="eff-sec-multi" class="panel" style="border-top:4px solid #059669;scroll-margin-top:118px;">
        <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:14px;padding-bottom:12px;border-bottom:1px solid var(--border);">
          <div>
            <h2 style="margin:0;font-size:18px;font-weight:800;">⑤ 全平台多 Harness 综合效率总览（含 Cursor / Trae / Claude / WorkBuddy 等）</h2>
            <p style="margin:4px 0 0;font-size:13px;color:var(--muted);">
              基于该成员已上传的全部多设备 <code>timeline_turns</code> 实时汇总，覆盖所有支持的 AI 开发平台，多台电脑自动聚合不互相覆盖。
            </p>
          </div>
          <span class="badge b-good">{{ mh.total_agents || 0 }} 个平台 · 共 {{ mh.total_turns || 0 }} 轮</span>
        </div>

        <div v-if="!mh.by_agent?.length" class="empty-state" style="padding:26px;">暂无已上传的对话记录。</div>
        <div v-else class="tbl-wrap">
          <table class="data-tbl">
            <thead>
              <tr>
                <th>平台 / Harness</th>
                <th class="num">会话数</th>
                <th class="num">人工轮次</th>
                <th class="num">核心大任务占比</th>
                <th class="num">累计工时</th>
                <th class="num">均轮耗时</th>
                <th class="num">工具调用总数</th>
                <th class="num">提示词 / 输出总字数</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="a in mh.by_agent" :key="a.agent">
                <td><span class="badge b-codex">{{ a.agent }}</span></td>
                <td class="num">{{ a.sessions ?? 0 }}</td>
                <td class="num"><strong>{{ a.turns ?? 0 }}</strong></td>
                <td class="num">{{ a.major_turns ?? 0 }} ({{ a.major_pct ?? 0 }}%)</td>
                <td class="num">{{ a.active_hours ?? 0 }}h</td>
                <td class="num">{{ a.avg_turn_min ?? 0 }} 分</td>
                <td class="num">{{ fmtInt(a.tool_calls) }} ({{ a.avg_tools_per_turn ?? 0 }}/轮)</td>
                <td class="num">{{ fmtChars(a.prompt_chars || 0) }} / {{ fmtChars(a.output_chars || 0) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { api } from '../api/client';
import {
  errMsg,
  fmtChars,
  fmtHoursFromMin,
  fmtInt,
  fmtTokM,
  isAbortError,
  safeComplementPct,
  safePct,
} from '../utils/format';

const props = defineProps<{ ownerId: string; refreshTick: number; active: boolean }>();
const emit = defineEmits<{ (e: 'toast', msg: string): void }>();

const loading = ref(false);
const eff = ref<Record<string, any> | null>(null);
const codexTableMode = ref<'subagent' | 'direct'>('subagent');
const orcaRepoF = ref('all');
const orcaVerdictF = ref('all');

const cd = computed(() => {
  const raw = eff.value?.codex_direct_vs_subagent;
  return {
    direct: raw?.direct || {},
    subagent: raw?.subagent || {},
    by_repo: Array.isArray(raw?.by_repo) ? raw.by_repo : [],
    top_direct_sessions: Array.isArray(raw?.top_direct_sessions) ? raw.top_direct_sessions : [],
    top_subagent_sessions: Array.isArray(raw?.top_subagent_sessions) ? raw.top_subagent_sessions : [],
  };
});
const sw = computed(() => {
  const raw = eff.value?.antigravity_swarm;
  return {
    ...(raw || {}),
    sessions: Array.isArray(raw?.sessions) ? raw.sessions : [],
    single_baseline: raw?.single_baseline || {},
  };
});
const oc = computed(() => {
  const raw = eff.value?.orca_cross_harness;
  return {
    ...(raw || {}),
    by_repo: Array.isArray(raw?.by_repo) ? raw.by_repo : [],
    dispatches: Array.isArray(raw?.dispatches) ? raw.dispatches : [],
    runs: Array.isArray(raw?.runs) ? raw.runs : [],
  };
});
const ob = computed(() => {
  const raw = eff.value?.orca_bot_orchestration;
  return {
    total_requests: 0,
    answered_count: 0,
    avg_duration_sec: 0,
    max_depth: 0,
    ...(raw || {}),
    by_pair: Array.isArray(raw?.by_pair) ? raw.by_pair : [],
    requests: Array.isArray(raw?.requests) ? raw.requests : [],
  };
});
const mh = computed(() => {
  const raw = eff.value?.multi_harness_summary;
  return {
    total_agents: 0,
    merged_devices: 0,
    total_turns: 0,
    total_hours: 0,
    ...(raw || {}),
    by_agent: Array.isArray(raw?.by_agent) ? raw.by_agent : [],
  };
});

const throughputX = computed(() => {
  const sub = Number(cd.value.subagent?.msgs_per_turn || 0);
  const dir = Number(cd.value.direct?.msgs_per_turn || 0);
  if (sub <= 0 || dir <= 0) return '0.0';
  return (sub / dir).toFixed(1);
});

const subParentMsgPct = computed(() => safePct(cd.value.subagent?.parent_msgs, cd.value.subagent?.total_msgs));
const subChildMsgPct = computed(() => safeComplementPct(cd.value.subagent?.total_msgs, subParentMsgPct.value));
const subParentMinPct = computed(() => safePct(cd.value.subagent?.parent_active_min, cd.value.subagent?.total_active_min));
const subChildMinPct = computed(() => safeComplementPct(cd.value.subagent?.total_active_min, subParentMinPct.value));

const codexRows = computed(() => (codexTableMode.value === 'subagent' ? cd.value.top_subagent_sessions : cd.value.top_direct_sessions));

const swWorkTokPct = computed(() => safePct(sw.value.work_tokens_m, sw.value.total_tokens_m));
const swOrchTokPct = computed(() => safeComplementPct(sw.value.total_tokens_m, swWorkTokPct.value));
const swWorkerPct = computed(() => safePct(sw.value.worker_tokens_m, sw.value.total_tokens_m));
const swCoordPct = computed(() => safeComplementPct(sw.value.total_tokens_m, swWorkerPct.value));
const swTotalMin = computed(() => (Number(sw.value.work_min) || 0) + (Number(sw.value.orch_min) || 0));
const swWorkMinPct = computed(() => safePct(sw.value.work_min, swTotalMin.value));
const swOrchMinPct = computed(() => safeComplementPct(swTotalMin.value, swWorkMinPct.value));

const orcaFitPct = computed(() => safePct(oc.value.agy_fit_count, oc.value.total_dispatches));
const orcaOptPct = computed(() => safePct(oc.value.optimize_count, oc.value.total_dispatches));
const orcaCodPct = computed(() => safeComplementPct(oc.value.total_dispatches, orcaFitPct.value, orcaOptPct.value));

const filteredOrca = computed<any[]>(() =>
  (oc.value.dispatches as any[]).filter((d: any) => {
    if (orcaRepoF.value !== 'all' && d.repo !== orcaRepoF.value) return false;
    if (orcaVerdictF.value !== 'all' && d.verdict !== orcaVerdictF.value) return false;
    return true;
  }),
);

let reqSeq = 0;
let abortCtrl: AbortController | null = null;
let dirty = false;

function markDirty(clearData = false) {
  reqSeq += 1;
  abortCtrl?.abort();
  loading.value = false;
  dirty = true;
  if (clearData) eff.value = null;
}

async function loadEff() {
  abortCtrl?.abort();
  abortCtrl = new AbortController();
  const seq = ++reqSeq;
  dirty = false;
  loading.value = true;
  try {
    const res = await api.getEfficiency(props.ownerId, abortCtrl.signal);
    if (seq !== reqSeq) return;
    eff.value = res;
  } catch (err) {
    if (isAbortError(err) || seq !== reqSeq) return;
    dirty = true;
    emit('toast', `加载执行效率失败：${errMsg(err)}`);
  } finally {
    if (seq === reqSeq) loading.value = false;
  }
}

onMounted(() => {
  if (props.active) loadEff();
  else dirty = true;
});

onBeforeUnmount(() => {
  abortCtrl?.abort();
});

watch(
  () => [props.refreshTick, props.ownerId] as const,
  ([, newOwner], [, oldOwner]) => {
    const ownerChanged = newOwner !== oldOwner;
    if (ownerChanged) eff.value = null;
    if (props.active) loadEff();
    else markDirty(ownerChanged);
  },
);

watch(
  () => props.active,
  (isActive) => {
    if (isActive && dirty) {
      loadEff();
    }
  },
);
</script>
