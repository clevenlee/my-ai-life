<template>
  <div class="page-container">
    <!-- Admin Local Refresh Control (Exclusively in Admin Panel!) -->
    <div class="panel" style="border-top:4px solid #059669;">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
        <div>
          <h2 style="margin:0;font-size:17px;font-weight:800;">🔄 管理员本机数据刷新控制台</h2>
          <p style="margin:4px 0 0;font-size:12.5px;color:var(--muted);">
            仅管理员可触发本机数据源（Codex / Antigravity / Orca 等）增量刷新至默认管理员账号；已封存历史周、锁定提示词与个人收藏永不覆盖。
          </p>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button class="btn btn-sync" :disabled="syncing" @click="runLocalSync(false)">
            <span :class="{ spin: syncing }">🔄</span>
            {{ syncing ? '正在增量刷新...' : '增量刷新本机数据' }}
          </button>
          <button class="btn" :disabled="syncing" @click="runLocalSync(true)">全量重建本机索引</button>
          <button class="btn" :disabled="sanitizing" title="对存量数据库所有会话与提示词执行一次全量密钥与隐私脱敏扫描" @click="runSanitizeSecrets">
            🛡️ {{ sanitizing ? '正在脱敏巡检...' : '全库隐私脱敏巡检' }}
          </button>
          <button class="btn" @click="loadDashboard">刷新统计面板</button>
        </div>
      </div>

      <div style="margin-top:10px;padding:8px 12px;background:#f8fafc;border:1px solid var(--border);border-radius:8px;font-size:12px;color:var(--muted);display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
        <span>
          🛡️ <strong>三层隐私防线已启用：</strong>客户端离机前自动脱敏 + 服务端入库二次兜底 + 存量库巡检清洗（覆盖 9 大类 API Key、数据库密码、JWT、私钥块、飞书/钉钉/企微密钥及手机号/身份证/银行卡/邮箱/内网 IP）。
        </span>
        <button class="btn btn-sm" @click="tutorialCollapsed = !tutorialCollapsed">
          📖 {{ tutorialCollapsed ? '展开 CLI & Skill 使用教程' : '收起下方教程' }}
        </button>
      </div>

      <div v-if="dash?.recentSyncRuns?.length" class="tbl-wrap" style="margin-top:12px;">
        <table class="data-tbl">
          <thead>
            <tr>
              <th>时间</th><th>模式</th><th>状态</th><th class="num">新增/更新对话</th><th class="num">新增 Orca</th><th class="num">跳过封存周</th><th class="num">耗时</th><th>说明</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in dash.recentSyncRuns.slice(0, 5)" :key="r.id">
              <td>{{ r.startedAt }}</td>
              <td><span class="badge b-muted">{{ r.mode }}</span></td>
              <td><span class="badge" :class="r.status === 'completed' ? 'b-good' : 'b-danger'">{{ r.status }}</span></td>
              <td class="num">+{{ r.addedTurns }} / ~{{ r.updatedTurns }}</td>
              <td class="num">+{{ r.addedOrca }}</td>
              <td class="num">{{ r.sealedWeeksSkipped }}</td>
              <td class="num">{{ r.durationSec ?? '-' }}s</td>
              <td style="font-size:12px;color:var(--muted);">{{ r.message }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- Interactive CLI & AI Coach Skill Tutorial Panel -->
    <div v-if="!tutorialCollapsed" class="panel" style="border-top:4px solid #7c3aed;">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:12px;">
        <div>
          <h2 style="margin:0;font-size:16.5px;font-weight:800;">📖 CLI 客户端与 AI 教练 Skill 实战使用教程</h2>
          <p style="margin:3px 0 0;font-size:12.5px;color:var(--muted);">
            涵盖「服务器管理员批量跑全员擂台 & 诊疗」「团队成员自助上传与个人 AI 教练」「CLI 参数速查」与「自定义 Agent 回写协议」。
          </p>
        </div>

        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <label class="toggle-lbl" style="font-size:12px;" title="勾选后下方命令会自动填入你当前管理员账号的真实 Token，可直接复制执行">
            <input v-model="showRealAdminToken" type="checkbox" />
            🔑 在命令中填入当前管理员真实 Token
          </label>
          <button class="btn btn-sm" @click="tutorialCollapsed = true">▲ 收起教程</button>
        </div>
      </div>

      <!-- Tutorial Tabs -->
      <div class="main-tabs" style="margin-bottom:14px;">
        <button class="main-tab" :class="{ active: tutorialTab === 'team_batch' }" @click="tutorialTab = 'team_batch'">
          🤖 1. 服务器全员批量评估（管理员）
        </button>
        <button class="main-tab" :class="{ active: tutorialTab === 'member_guide' }" @click="tutorialTab = 'member_guide'">
          👤 2. 成员同步 & 个人自评教程（可转发）
        </button>
        <button class="main-tab" :class="{ active: tutorialTab === 'cli_ref' }" @click="tutorialTab = 'cli_ref'">
          ⌨️ 3. CLI 全参数与环境变量速查
        </button>
        <button class="main-tab" :class="{ active: tutorialTab === 'json_schema' }" @click="tutorialTab = 'json_schema'">
          📐 4. Insights 回写 JSON 协议规范
        </button>
      </div>

      <!-- Tab 1: Server Admin Batch Coaching & Arena -->
      <div v-if="tutorialTab === 'team_batch'" style="display:flex;flex-direction:column;gap:12px;font-size:13px;">
        <div class="callout callout-purple" style="margin:0;">
          <strong>🎯 核心工作流说明：</strong>系统本身不绑定大模型 API Key，而是通过 <code>sync-agent.mjs insights</code> 开放协议与 <code>my-ai-life-coach</code> Skill，由服务器上的任意 Coding Agent（Codex / Claude Code / Antigravity 等）按 <code>sourceHash</code> 增量拉取全员未截断的「高摩擦纠偏链 + 标杆回合」，一次性生成<strong>① AI Native 擂台榜单</strong>、<strong>② 每人私密结构化诊疗卡</strong>与<strong>③ AI 提炼优秀提示词草稿</strong>。
        </div>

        <div class="msg-box output-box">
          <div class="msg-head">
            <span>步骤 1：在服务器初始化管理员连接并安装 <code>my-ai-life-coach</code> Skill（仅首次执行一次）</span>
            <button class="btn btn-sm btn-primary" @click="copyCmd(cmdAdminInit, '已复制服务器初始化与 Skill 安装命令')">📋 复制命令</button>
          </div>
          <pre class="md-pre" style="background:#0f172a;color:#e2e8f0;margin:0;padding:10px 14px;font-size:12px;">{{ cmdAdminInit }}</pre>
        </div>

        <div class="msg-box gold-box">
          <div class="msg-head">
            <span>步骤 2（推荐）：直接唤醒服务器上的 Agent 一句话自动跑完全员评估（支持日 day / 周 week / 月 month）</span>
            <div class="msg-actions">
              <button class="btn btn-sm" @click="copyCmd(promptTeamBatchCoach, '已复制 Agent 批量评估提示词')">📋 复制提示词</button>
              <button class="btn btn-sm btn-primary" @click="copyCmd(cmdHeadlessBatchExample, '已复制 Headless 命令行一键执行示例')">⌨️ 复制 Headless 命令</button>
            </div>
          </div>
          <pre class="md-pre" style="background:#0f172a;color:#e2e8f0;margin:0;padding:10px 14px;font-size:12px;white-space:pre-wrap;">{{ cmdHeadlessBatchExample }}</pre>
        </div>

        <div class="msg-box output-box">
          <div class="msg-head">
            <span>步骤 3（底层分步 CLI）：供自定义 Shell 批处理脚本或 Cron 定时任务精细编排</span>
            <button class="btn btn-sm" @click="copyCmd(cmdAdminStepByStep, '已复制分步 CLI 命令')">📋 复制分步命令</button>
          </div>
          <pre class="md-pre" style="background:#0f172a;color:#e2e8f0;margin:0;padding:10px 14px;font-size:12px;">{{ cmdAdminStepByStep }}</pre>
        </div>

        <div class="msg-box spec-box">
          <div class="msg-head">
            <span>步骤 4（可选）：服务器 Crontab 每日/每周无人值守定时跑示例</span>
            <button class="btn btn-sm" @click="copyCmd(cmdCronExample, '已复制 Crontab 定时任务示例')">📋 复制 Cron 配置</button>
          </div>
          <pre class="md-pre" style="background:#0f172a;color:#e2e8f0;margin:0;padding:10px 14px;font-size:12px;">{{ cmdCronExample }}</pre>
        </div>
      </div>

      <!-- Tab 2: Team Member Onboarding & Self-Coach Guide -->
      <div v-else-if="tutorialTab === 'member_guide'" style="display:flex;flex-direction:column;gap:12px;font-size:13px;">
        <div class="callout callout-blue" style="margin:0;display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
          <span>
            📢 <strong>团队推广小贴士：</strong>成员端仅需 Node.js ≥ 22.5（推荐 Node 24），<strong>零第三方 npm 依赖、无需安装 AgentsView</strong>，支持 macOS / Windows / Linux。点击右侧按钮可一键复制整套上手文案发到飞书/微信群。
          </span>
          <button class="btn btn-primary" @click="copyCmd(colleagueBroadcastText, '✅ 已复制「团队成员快速上手指南」，可直接粘贴至飞书/微信群')">
            📋 一键复制群发推广教程
          </button>
        </div>

        <div class="msg-box output-box">
          <div class="msg-head">
            <span>1️⃣ 下载客户端并绑定个人机器专属上传码（首次交互引导，后续自动记忆）</span>
            <button class="btn btn-sm" @click="copyCmd(cmdMemberSync, '已复制成员同步命令')">📋 复制命令</button>
          </div>
          <pre class="md-pre" style="background:#0f172a;color:#e2e8f0;margin:0;padding:10px 14px;font-size:12px;">{{ cmdMemberSync }}</pre>
        </div>

        <div class="msg-box gold-box">
          <div class="msg-head">
            <span>2️⃣ 成员个人 AI 教练自助诊断（仅分析本人数据、写回本人私密复盘页与提示词草稿箱）</span>
            <button class="btn btn-sm btn-primary" @click="copyCmd(cmdMemberSelfCoach, '已复制成员个人 AI 教练命令')">📋 复制命令</button>
          </div>
          <pre class="md-pre" style="background:#0f172a;color:#e2e8f0;margin:0;padding:10px 14px;font-size:12px;white-space:pre-wrap;">{{ cmdMemberSelfCoach }}</pre>
        </div>
      </div>

      <!-- Tab 3: Full CLI Flags & Env Vars Reference -->
      <div v-else-if="tutorialTab === 'cli_ref'" style="display:flex;flex-direction:column;gap:12px;">
        <div class="tbl-wrap" style="margin-top:0;">
          <table class="data-tbl">
            <thead>
              <tr>
                <th style="min-width:250px;">命令 / 参数</th>
                <th style="min-width:110px;">适用场景</th>
                <th>功能说明与实战技巧</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td><code>node my-ai-life-sync-agent.mjs</code></td>
                <td><span class="badge b-good">日常交互同步</span></td>
                <td>启动三步交互式向导（确认时间段 ➔ 勾选 AI 平台 ➔ 勾选本地项目文件夹），上次选择自动记住，一路回车即可完成脱敏增量上传。</td>
              </tr>
              <tr>
                <td><code>--yes</code>（或 <code>-y</code>）</td>
                <td><span class="badge b-codex">脚本 / 定时任务</span></td>
                <td>跳过交互提示，静默沿用已保存的平台与项目过滤配置直接执行增量上传。</td>
              </tr>
              <tr>
                <td><code>--cwd-prefix /path/to/work</code></td>
                <td><span class="badge b-warn">公私目录隔离</span></td>
                <td><strong>强烈推荐：</strong>仅采集工作区路径在该前缀下的会话（例如只传公司项目目录，物理隔离个人业余项目）。</td>
              </tr>
              <tr>
                <td><code>--since YYYY-MM-DD --until YYYY-MM-DD</code></td>
                <td><span class="badge b-muted">补传指定日期</span></td>
                <td>指定采集起止日期（东八区自然日）；搭配 <code>--force</code> 可强制重推已封存历史周或已记录在本地账本中的会话。</td>
              </tr>
              <tr>
                <td><code>--agents codex,antigravity,claude</code></td>
                <td><span class="badge b-muted">平台筛选</span></td>
                <td>支持：<code>codex</code>、<code>antigravity</code>、<code>claude</code>、<code>cursor</code>、<code>trae</code>、<code>workbuddy</code>、<code>deepseek-harness</code>、<code>doubaowork</code>、<code>orca</code>、<code>agentsview</code>。</td>
              </tr>
              <tr>
                <td><code>--dry-run</code></td>
                <td><span class="badge b-orca">本地排障预览</span></td>
                <td>只在本机扫描并打印各平台识别路径、提取轮数、过滤原因及<strong>本地隐私脱敏命中次数</strong>，不向服务器发送任何网络请求。</td>
              </tr>
              <tr>
                <td><code>--config</code>（或 <code>-i</code>）</td>
                <td><span class="badge b-muted">重选项目/平台</span></td>
                <td>重新打开终端方向键+空格多选菜单，调整要纳入或排除的 AI 平台和本地项目仓库。</td>
              </tr>
              <tr>
                <td><code>install-skill [--all]</code></td>
                <td><span class="badge b-agy">安装教练技能</span></td>
                <td>自动把 <code>my-ai-life-coach/SKILL.md</code> 安装至本机已存在的 <code>~/.codex/skills</code>、<code>~/.claude/skills</code>、<code>~/.gemini/config/skills</code> 与 <code>~/.agents/skills</code>。</td>
              </tr>
              <tr>
                <td><code>insights pending / pull / push</code></td>
                <td><span class="badge b-gold">AI 教练协议</span></td>
                <td><code>--scope self</code> 查个人待评（全员可用）；<code>--scope team</code> 查全员待评（仅管理员 Token 可用）；按 <code>sourceHash</code> 严格防重复评估。</td>
              </tr>
            </tbody>
          </table>
        </div>

        <div style="padding:9px 12px;background:#f8fafc;border:1px solid var(--border);border-radius:8px;font-size:12px;color:var(--muted);">
          🔧 <strong>自定义日志路径环境变量（非默认安装路径时使用）：</strong>
          <code>CODEX_HOME</code> · <code>ANTIGRAVITY_HOME</code> · <code>CLAUDE_CONFIG_DIR</code> · <code>CURSOR_USER_DIR</code> · <code>TRAE_USER_DIR</code> · <code>WORKBUDDY_HOME</code> · <code>DSH_HOME</code> · <code>DOUBAOWORK_DIR</code> · <code>ORCA_DB_PATH</code>
        </div>
      </div>

      <!-- Tab 4: Insights Push JSON Contract -->
      <div v-else-if="tutorialTab === 'json_schema'" style="display:flex;flex-direction:column;gap:10px;font-size:12.5px;">
        <div class="callout callout-teal" style="margin:0;">
          <strong>🔐 权限与幂等规则：</strong>
          ① 普通成员调用 <code>insights push</code> 时，仅可写本人 <code>cards</code>（结构化诊疗卡）与 <code>draftPromptCases</code>（进入「✨ 优秀提示词 ➔ 🤖 AI 提炼草稿」待本人确认，绝不覆盖已激活案例）；
          ② 管理员调用时，可指定任意 <code>userId</code>，并可额外附带 <code>arenaReport</code> 与 <code>periodSummary</code> 同步更新「⚔️ AI Native 擂台」榜单。
        </div>

        <div class="msg-box output-box">
          <div class="msg-head">
            <span><code>insights push --file report.json</code> 标准回写 JSON 模板</span>
            <button class="btn btn-sm btn-primary" @click="copyCmd(sampleReportJson, '已复制标准回写 JSON 模板')">📋 复制 JSON 模板</button>
          </div>
          <pre class="md-pre" style="background:#0f172a;color:#e2e8f0;margin:0;padding:10px 14px;font-size:12px;max-height:340px;overflow-y:auto;">{{ sampleReportJson }}</pre>
        </div>
      </div>
    </div>

    <div v-if="loading" class="empty-state">⏳ 正在加载后台管理统计...</div>
    <template v-else-if="dash">
      <!-- Platform Summary KPIs -->
      <div class="kpi-strip">
        <div class="kpi-box"><div class="kpi-box-v">{{ dash.summary.totalUsers }}</div><div class="kpi-box-l">注册总人数（活跃 {{ dash.summary.activeUsers }}）</div></div>
        <div class="kpi-box" :style="dash.summary.pendingUsers > 0 ? 'border-color:#f59e0b;background:#fffbeb;' : ''">
          <div class="kpi-box-v" :style="dash.summary.pendingUsers > 0 ? 'color:#b45309;' : ''">{{ dash.summary.pendingUsers }}</div>
          <div class="kpi-box-l">待管理员审批账号</div>
        </div>
        <div class="kpi-box" :style="dash.summary.pendingHallCount > 0 ? 'border-color:#f59e0b;background:#fffbeb;' : ''">
          <div class="kpi-box-v" :style="dash.summary.pendingHallCount > 0 ? 'color:#b45309;' : ''">🏆 {{ dash.summary.pendingHallCount }}</div>
          <div class="kpi-box-l">待审团队上榜（已上榜 {{ dash.summary.approvedHallCount }}）</div>
        </div>
        <div class="kpi-box"><div class="kpi-box-v">{{ dash.summary.totalLogins }}</div><div class="kpi-box-l">累计成功登录次数</div></div>
        <div class="kpi-box"><div class="kpi-box-v">{{ dash.summary.totalUploads }}</div><div class="kpi-box-l">远程增量上传次数</div></div>
        <div class="kpi-box"><div class="kpi-box-v">{{ dash.summary.totalTurns.toLocaleString() }}</div><div class="kpi-box-l">全平台 AI 对话总轮次</div></div>
        <div class="kpi-box"><div class="kpi-box-v">⭐ {{ dash.summary.totalFavorites }}</div><div class="kpi-box-l">全平台个人提示词收藏</div></div>
      </div>

      <!-- Team Hall of Fame Review Queue -->
      <div class="panel" style="border-top:4px solid #d97706;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:12px;">
          <div>
            <h3 style="margin:0;font-size:15.5px;font-weight:800;">🏆 团队黄金提示词上榜审核与评星</h3>
            <p style="margin:3px 0 0;font-size:12.5px;color:var(--muted);">
              成员提交上榜申请后，管理员可预览内容、评定 1~5 星并批准上榜；上榜后全员在「🏆 团队黄金榜」可见（自动隐藏原始开发记录跳转入口）。
            </p>
          </div>
          <div class="seg-switch">
            <button class="seg-btn" :class="{ active: hallFilter === 'pending' }" @click="hallFilter = 'pending'">
              ⏳ 待审核 ({{ dash.summary.pendingHallCount }})
            </button>
            <button class="seg-btn" :class="{ active: hallFilter === 'approved' }" @click="hallFilter = 'approved'">
              🏆 已上榜 ({{ dash.summary.approvedHallCount }})
            </button>
            <button class="seg-btn" :class="{ active: hallFilter === 'all' }" @click="hallFilter = 'all'">
              全部 ({{ dash.hallApplications.length }})
            </button>
          </div>
        </div>

        <div v-if="!filteredHallApps.length" style="font-size:12.5px;color:var(--subtle);padding:18px 0;text-align:center;">
          当前筛选下暂无上榜申请记录。
        </div>

        <div v-else style="display:flex;flex-direction:column;gap:12px;">
          <div
            v-for="item in filteredHallApps"
            :key="item.id"
            class="hall-review-card"
            :class="{ pending: item.hallStatus === 'pending' }"
          >
            <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap;">
              <div style="min-width:0;flex:1;">
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:5px;">
                  <span
                    class="badge"
                    :class="item.hallStatus === 'pending' ? 'b-warn' : item.hallStatus === 'approved' ? 'b-good' : 'b-danger'"
                  >
                    {{ item.hallStatus === 'pending' ? '⏳ 待审核' : item.hallStatus === 'approved' ? `🏆 已上榜 ${item.hallStars}★` : '❌ 已驳回' }}
                  </span>
                  <span class="badge b-muted">👤 {{ item.ownerDisplayName || item.ownerUsername }}</span>
                  <span class="repo-badge">{{ item.repo === 'general' ? '通用' : item.repo }}</span>
                  <span v-for="t in item.tags" :key="t" class="badge b-codex">{{ t }}</span>
                  <span style="font-size:11.5px;color:var(--subtle);">提交于 {{ item.hallSubmittedAt || item.time }}</span>
                </div>
                <div style="font-size:14.5px;font-weight:800;color:var(--text);">{{ item.title }}</div>
              </div>
              <button class="btn btn-sm" @click="expandedHall[item.id] = !expandedHall[item.id]">
                {{ expandedHall[item.id] ? '▲ 收起预览' : '👁️ 展开正文与附件预览' }}
              </button>
            </div>

            <!-- Expandable Full Markdown & Attachment Preview -->
            <div v-if="expandedHall[item.id]" style="margin-top:10px;display:flex;flex-direction:column;gap:8px;">
              <div class="msg-box prompt-box">
                <div class="msg-head">
                  <span>📝 提示词正文</span>
                  <button
                    v-if="item.originalPrompt.length > 520 || (item.improvedPrompt && item.improvedPrompt.length > 520)"
                    class="btn btn-sm"
                    @click="fullPreview[item.id] = !fullPreview[item.id]"
                  >
                    {{ fullPreview[item.id] ? '▲ 收起正文' : '▼ 展开全部' }}
                  </button>
                </div>
                <div class="msg-content md-container" :class="fullPreview[item.id] ? 'expanded' : 'clamped'">
                  <MarkdownBlock :content="item.originalPrompt" />
                </div>
              </div>
              <div v-if="item.improvedPrompt && item.improvedPrompt.trim()" class="msg-box gold-box">
                <div class="msg-head">
                  <span>✨ 改进版黄金提示词</span>
                  <button
                    v-if="item.improvedPrompt.length > 520"
                    class="btn btn-sm"
                    @click="fullPreview[item.id] = !fullPreview[item.id]"
                  >
                    {{ fullPreview[item.id] ? '▲ 收起正文' : '▼ 展开全部' }}
                  </button>
                </div>
                <div class="msg-content md-container" :class="fullPreview[item.id] ? 'expanded' : 'clamped'">
                  <MarkdownBlock :content="item.improvedPrompt" />
                </div>
              </div>
              <AttachmentGallery v-if="item.attachments?.length" :attachments="item.attachments" />
            </div>

            <!-- Star Picker & Review Controls -->
            <div class="hall-review-controls">
              <div class="star-picker">
                <span style="font-size:12px;font-weight:700;color:var(--muted);">评定星级：</span>
                <button
                  v-for="s in 5"
                  :key="s"
                  type="button"
                  class="star-pick-btn"
                  :aria-label="`评为 ${s} 星`"
                  :class="{ on: (reviewStars[item.id] ?? (item.hallStars || 5)) >= s }"
                  @click="reviewStars[item.id] = s"
                >
                  ★
                </button>
                <span style="font-size:12px;font-weight:700;color:#b45309;">{{ reviewStars[item.id] ?? (item.hallStars || 5) }} 星</span>
              </div>
              <input
                v-model="reviewNotes[item.id]"
                class="ctrl"
                style="flex:1;min-width:200px;"
                type="text"
                :placeholder="item.hallReviewNote || '可选：填写推荐评语或驳回原因...'"
              />
              <div style="display:flex;gap:6px;flex-wrap:wrap;">
                <button class="btn btn-sm btn-primary" :disabled="Boolean(busyAction)" @click="reviewHall(item, 'approve')">
                  {{ item.hallStatus === 'approved' ? '⭐ 更新星级/评语' : '✅ 批准上榜' }}
                </button>
                <button v-if="item.hallStatus === 'pending'" class="btn btn-sm btn-danger" :disabled="Boolean(busyAction)" @click="reviewHall(item, 'reject')">
                  ❌ 驳回
                </button>
                <button v-if="item.hallStatus === 'approved'" class="btn btn-sm btn-danger" :disabled="Boolean(busyAction)" @click="reviewHall(item, 'remove')">
                  ⬇️ 撤下榜单
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- Managed Prompt Tags (Editable & Disable-able, NEVER Deletable) -->
      <div class="panel" style="border-top:4px solid #2563eb;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:10px;">
          <div>
            <h3 style="margin:0;font-size:15.5px;font-weight:800;">🏷️ 提示词标签管理（可新增 / 编辑 / 禁用，不可删除）</h3>
            <p style="margin:3px 0 0;font-size:12.5px;color:var(--muted);">
              包含「场景分类」与「平台 / Harness」两类标签。修改名称将自动同步历史提示词；禁用后新选入时不再展示，历史记录保留显示。
            </p>
          </div>
          <form style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;" @submit.prevent="addPromptTag">
            <input v-model="newTagName" class="ctrl" style="width:170px;" placeholder="新标签名称..." required />
            <select v-model="newTagGroup" class="ctrl">
              <option value="scenario">🎯 场景分类</option>
              <option value="harness">🤖 平台 / Harness</option>
            </select>
            <button type="submit" class="btn btn-primary" :disabled="savingTag">+ 新增标签</button>
          </form>
        </div>

        <div class="tbl-wrap">
          <table class="data-tbl">
            <thead>
              <tr>
                <th>标签名称</th>
                <th>所属分组</th>
                <th>状态</th>
                <th>管理操作（仅编辑 / 启停，不可删除）</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="t in promptTags" :key="t.id" :style="!t.enabled ? 'opacity:0.62;background:#f8fafc;' : ''">
                <td>
                  <template v-if="editingTagId === t.id">
                    <input v-model="editingTagName" class="ctrl" style="width:180px;" />
                  </template>
                  <template v-else>
                    <strong>{{ t.name }}</strong>
                  </template>
                </td>
                <td>
                  <template v-if="editingTagId === t.id">
                    <select v-model="editingTagGroup" class="ctrl">
                      <option value="scenario">🎯 场景分类</option>
                      <option value="harness">🤖 平台 / Harness</option>
                    </select>
                  </template>
                  <template v-else>
                    <span class="badge" :class="t.groupType === 'harness' ? 'b-agy' : 'b-codex'">
                      {{ t.groupType === 'harness' ? '🤖 平台 / Harness' : '🎯 场景分类' }}
                    </span>
                  </template>
                </td>
                <td>
                  <span class="badge" :class="t.enabled ? 'b-good' : 'b-muted'">
                    {{ t.enabled ? '已启用' : '已禁用' }}
                  </span>
                </td>
                <td>
                  <div style="display:flex;gap:6px;flex-wrap:wrap;">
                    <template v-if="editingTagId === t.id">
                      <button class="btn btn-sm btn-primary" :disabled="Boolean(busyAction)" @click="saveEditTag(t.id)">💾 保存</button>
                      <button class="btn btn-sm" :disabled="Boolean(busyAction)" @click="editingTagId = ''">取消</button>
                    </template>
                    <template v-else>
                      <button class="btn btn-sm" :disabled="Boolean(busyAction)" @click="startEditTag(t)">✏️ 编辑</button>
                      <button
                        class="btn btn-sm"
                        :class="t.enabled ? 'btn-danger' : 'btn-primary'"
                        :disabled="Boolean(busyAction)"
                        @click="toggleTagEnabled(t)"
                      >
                        {{ t.enabled ? '🚫 禁用' : '✅ 启用' }}
                      </button>
                    </template>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <!-- User Approval & Role Management Table -->
      <div class="panel">
        <h3 style="margin:0 0 10px;font-size:15px;font-weight:800;">👥 用户审批、管理员权限与活跃统计</h3>
        <div class="tbl-wrap">
          <table class="data-tbl">
            <thead>
              <tr>
                <th>用户</th><th>角色 / 状态</th><th class="num">登录次数</th><th class="num">上传次数</th>
                <th class="num">使用次数</th><th class="num">对话轮次</th><th class="num">个人收藏</th>
                <th>最近登录</th><th>管理操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="u in dash.users" :key="u.id">
                <td>
                  <strong>{{ u.displayName }}</strong>
                  <span style="color:var(--subtle);font-size:12px;"> (@{{ u.username }})</span>
                </td>
                <td>
                  <span class="badge" :class="u.role === 'admin' ? 'b-codex' : 'b-muted'" style="margin-right:4px;">
                    {{ u.role === 'admin' ? '管理员' : '成员' }}
                  </span>
                  <span class="badge" :class="u.status === 'active' ? 'b-good' : u.status === 'pending' ? 'b-warn' : 'b-danger'">
                    {{ u.status === 'active' ? '已通过' : u.status === 'pending' ? '待审批' : '已禁用' }}
                  </span>
                </td>
                <td class="num">{{ u.loginCount }}</td>
                <td class="num">{{ u.uploadCount }}</td>
                <td class="num">{{ u.usageCount }}</td>
                <td class="num"><strong>{{ u.turnCount }}</strong></td>
                <td class="num">{{ u.favoriteCount }}</td>
                <td style="font-size:12px;color:var(--muted);">{{ u.lastLoginAt || '从未登录' }}</td>
                <td>
                  <div style="display:flex;gap:5px;flex-wrap:wrap;">
                    <button v-if="u.status !== 'active'" class="btn btn-sm btn-primary" :disabled="Boolean(busyAction)" @click="setStatus(u.id, 'active')">✅ 批准通过</button>
                    <button v-if="u.status === 'active' && u.role !== 'admin'" class="btn btn-sm btn-danger" :disabled="Boolean(busyAction)" @click="setStatus(u.id, 'disabled')">🚫 禁用</button>
                    <button
                      v-if="u.status === 'active'"
                      class="btn btn-sm"
                      :disabled="Boolean(busyAction)"
                      @click="toggleRole(u.id, u.role === 'admin' ? 'member' : 'admin', u.displayName)"
                    >
                      {{ u.role === 'admin' ? '降为成员' : '👑 设为管理员' }}
                    </button>
                    <button class="btn btn-sm" @click="openUserDataManage(u.id, u.displayName)">🧹 数据管理</button>
                    <button class="btn btn-sm" :disabled="Boolean(busyAction)" @click="resetPw(u.id, u.username)">🔑 重置密码</button>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <!-- Module Usage Distribution -->
      <div v-if="dash.usageByModule.length" class="panel">
        <h3 style="margin:0 0 10px;font-size:15px;font-weight:800;">📈 功能模块使用次数分布</h3>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <div v-for="m in dash.usageByModule" :key="m.module" class="kpi-box" style="min-width:130px;">
            <div class="kpi-box-v">{{ m.count }}</div>
            <div class="kpi-box-l">{{ moduleLabel(m.module) }}</div>
          </div>
        </div>
      </div>

      <!-- Upload Logs & Login Logs -->
      <div class="compare-grid-2">
        <div class="panel">
          <h3 style="margin:0 0 10px;font-size:15px;font-weight:800;">📤 远程数据上传日志（最近 40 条）</h3>
          <div v-if="!dash.uploadLogs.length" style="font-size:12.5px;color:var(--subtle);padding:16px 0;">暂无远程上传记录</div>
          <div v-else class="tbl-wrap">
            <table class="data-tbl">
              <thead>
                <tr><th>时间</th><th>用户</th><th>机器码 / 主机</th><th class="num">新增/更新</th><th>状态</th></tr>
              </thead>
              <tbody>
                <tr v-for="l in dash.uploadLogs" :key="l.id">
                  <td style="white-space:nowrap;">{{ l.createdAt.slice(5, 16) }}</td>
                  <td>{{ l.displayName }}</td>
                  <td style="font-size:11.5px;color:var(--muted);">
                    <span v-if="l.machineCode" class="badge b-codex" style="margin-right:4px;">{{ l.machineCode }}</span>
                    {{ l.sourceHost }}
                  </td>
                  <td class="num">+{{ l.addedTurns }} / ~{{ l.updatedTurns }}</td>
                  <td>
                    <span class="badge" :class="l.status === 'completed' ? 'b-good' : l.status === 'blocked_mismatch' ? 'b-warn' : 'b-danger'" :title="l.message">
                      {{ l.status === 'blocked_mismatch' ? '⚠️ 错机拦截' : l.status }}
                    </span>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        <div class="panel">
          <h3 style="margin:0 0 10px;font-size:15px;font-weight:800;">🔐 登录审计日志（最近 40 条）</h3>
          <div v-if="!dash.loginLogs.length" style="font-size:12.5px;color:var(--subtle);padding:16px 0;">暂无登录记录</div>
          <div v-else class="tbl-wrap">
            <table class="data-tbl">
              <thead>
                <tr><th>时间</th><th>用户名</th><th>结果</th><th>说明</th><th>IP</th></tr>
              </thead>
              <tbody>
                <tr v-for="l in dash.loginLogs" :key="l.id">
                  <td style="white-space:nowrap;">{{ l.createdAt.slice(5, 16) }}</td>
                  <td><code>{{ l.username }}</code></td>
                  <td><span class="badge" :class="l.success ? 'b-good' : 'b-danger'">{{ l.success ? '成功' : '拦截' }}</span></td>
                  <td style="font-size:12px;color:var(--muted);">{{ l.reason }}</td>
                  <td style="font-size:11.5px;color:var(--subtle);">{{ l.ip }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </template>

    <UserDataManageModal
      :open="dataModalOpen"
      :user-id="dataModalUserId"
      :user-name="dataModalUserName"
      @close="dataModalOpen = false"
      @purged="onUserDataPurged"
      @toast="$emit('toast', $event)"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import type { AdminDashboardResponse, AuthUser, PromptCaseItem, PromptTagGroup, PromptTagItem, UserRole, UserStatus } from '@my-ai-life/shared';
import { api, apiUrl, resolvePublicIngestUrl } from '../api/client';
import { copyToClipboard, errMsg, isAbortError } from '../utils/format';
import AttachmentGallery from './AttachmentGallery.vue';
import MarkdownBlock from './MarkdownBlock.vue';
import UserDataManageModal from './UserDataManageModal.vue';

const props = defineProps<{ currentUser?: AuthUser | null }>();

const emit = defineEmits<{
  (e: 'synced'): void;
  (e: 'toast', msg: string): void;
}>();

const loading = ref(false);
const syncing = ref(false);
const busyAction = ref('');
const dash = ref<AdminDashboardResponse | null>(null);
const hallFilter = ref<'pending' | 'approved' | 'all'>('pending');
const expandedHall = reactive<Record<string, boolean>>({});
const fullPreview = reactive<Record<string, boolean>>({});
const reviewStars = reactive<Record<string, number>>({});
const reviewNotes = reactive<Record<string, string>>({});

const promptTags = ref<PromptTagItem[]>([]);
const newTagName = ref('');
const newTagGroup = ref<PromptTagGroup>('scenario');
const savingTag = ref(false);
const editingTagId = ref('');
const editingTagName = ref('');
const editingTagGroup = ref<PromptTagGroup>('scenario');

const dataModalOpen = ref(false);
const dataModalUserId = ref('');
const dataModalUserName = ref('');
const sanitizing = ref(false);

const tutorialCollapsed = ref(false);
const tutorialTab = ref<'team_batch' | 'member_guide' | 'cli_ref' | 'json_schema'>('team_batch');
const showRealAdminToken = ref(false);

const publicAgentDownloadUrl = computed(() => {
  const rel = apiUrl('/api/agent/download');
  if (typeof window === 'undefined') return rel;
  return `${window.location.origin}${rel}`;
});

const displayAdminIngestUrl = computed(() => {
  const real = resolvePublicIngestUrl(props.currentUser?.ingestUrl || '');
  if (!real) {
    const base = typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:4190';
    return `${base}${apiUrl('/api/ingest/push')}?token=<管理员Token>`;
  }
  if (showRealAdminToken.value) return real;
  return real.replace(/([?&]token=)[^&]+/i, '$1<管理员Token_勾选右上角可填入真实值>');
});

const cmdAdminInit = computed(
  () => `# 1. (若不在项目源码目录) 下载单文件客户端
curl -fsSL "${publicAgentDownloadUrl.value}" -o my-ai-life-sync-agent.mjs

# 2. 保存管理员授权 URL（或直接在源码目录用 packages/sync-agent/sync-agent.mjs）
node my-ai-life-sync-agent.mjs --dry-run --yes --url "${displayAdminIngestUrl.value}"

# 3. 一键安装 my-ai-life-coach 技能到服务器 Codex / Claude Code / Antigravity
node my-ai-life-sync-agent.mjs install-skill --all`,
);

const promptTeamBatchCoach =
  '使用 my-ai-life-coach 技能，按团队批量模式 (--scope team --period-type week --lookback-days 14) 检查所有待评估成员，逐人拉取未截断证据包完成深度诊断，回写公开擂台评分、个人私密提示词重构卡与优秀提示词草稿，并生成本期团队综述。';

const cmdHeadlessBatchExample = computed(
  () => `# 方式 A：使用 Codex Headless 一键全自动批处理
codex exec "${promptTeamBatchCoach}"

# 方式 B：使用 Claude Code Headless 一键全自动批处理
claude -p "${promptTeamBatchCoach}"`,
);

const cmdAdminStepByStep = computed(
  () => `# ① 查询全员待评估增量列表（仅返回新增或对话有变更的成员，0 对话或未变更成员自动跳过）
node my-ai-life-sync-agent.mjs insights pending --scope team --period-type week --lookback-days 14 --url "${displayAdminIngestUrl.value}"

# ② 拉取指定成员某周期的完整证据包（含未截断高摩擦纠偏链 frictionChains + 一次成型标杆 oneShotWins）
node my-ai-life-sync-agent.mjs insights pull --period-type week --period-key 2026-W52 --user-id usr_xxx --out /tmp/mal-evidence.json --url "${displayAdminIngestUrl.value}"

# ③ 回写结构化诊疗卡 + AI 提示词草稿 + 擂台评分
node my-ai-life-sync-agent.mjs insights push --file /tmp/mal-report.json --url "${displayAdminIngestUrl.value}"`,
);

const cmdCronExample = `# 每天 23:30 自动增量评估当日团队日榜 & 个人私密诊疗卡
30 23 * * * cd /path/to/my-ai-life && codex exec "使用 my-ai-life-coach 按 --scope team --period-type day --lookback-days 3 批量评估待更新成员并回写" >> /var/log/mal-coach.log 2>&1

# 每周一 01:00 自动评估上周团队周榜与周期综述
0 1 * * 1 cd /path/to/my-ai-life && codex exec "使用 my-ai-life-coach 按 --scope team --period-type week --lookback-days 10 批量评估上周全员表现并生成团队周综述" >> /var/log/mal-coach.log 2>&1`;

const cmdMemberSync = computed(
  () => `# 1. 下载零依赖客户端（macOS / Windows / Linux 通用，需 Node >= 22.5）
curl -fsSL "${publicAgentDownloadUrl.value}" -o my-ai-life-sync-agent.mjs

# 2. 首次运行绑定「📤 上传数据」弹窗中生成的个人机器专属 URL（本地先脱敏再上传）
node my-ai-life-sync-agent.mjs --url "<在网页右上角『上传数据』复制你的专属URL>"

# 3. 以后日常同步只需直接执行（静默无交互可加 --yes；只传工作目录可加 --cwd-prefix /path/to/work）
node my-ai-life-sync-agent.mjs`,
);

const cmdMemberSelfCoach = `# 1. 一键安装个人 AI 教练 Skill 到本地 Codex / Claude Code / Antigravity
node my-ai-life-sync-agent.mjs install-skill

# 2. 在本地任意 AI 编程工具中直接输入以下提示词：
"使用 my-ai-life-coach 分析我本周的开发记录，重点诊断高摩擦纠偏链并把提示词重构对比卡和优秀提示词草稿推回系统"`;

const colleagueBroadcastText = computed(() => {
  const homeUrl = typeof window !== 'undefined' ? `${window.location.origin}${apiUrl('/')}` : 'http://127.0.0.1:4190';
  return `【My AI Life 团队 AI 研发复盘与智能教练上手指南】
1. 访问系统注册登录：${homeUrl}（首次注册后联系管理员审批通过）
2. 点击右上角「📤 上传数据」，为你的电脑创建专属机器码并复制上传 URL（多台电脑请分别建不同机器码）。
3. 本机（需 Node >= 22.5，支持 Mac/Win/Linux，自动识别 Codex/Antigravity/Claude/Cursor/Trae/WorkBuddy/DeepSeek/Orca，上传前自动脱敏密码与密钥）执行：
   curl -fsSL "${publicAgentDownloadUrl.value}" -o my-ai-life-sync-agent.mjs
   node my-ai-life-sync-agent.mjs --url "<粘贴你的专属上传URL>"
4. （推荐）安装个人 AI 教练 Skill：
   node my-ai-life-sync-agent.mjs install-skill
   安装后在本地 Codex / Claude Code / Antigravity 中直接说：「使用 my-ai-life-coach 分析我本周的开发记录并把优化建议推回系统」，即可在网页「📊 工作复盘」与「✨ 优秀提示词 -> AI 提炼草稿」查看专属优化建议！`;
});

const sampleReportJson = `{
  "periodType": "week",
  "periodKey": "2026-W52",
  "userId": "usr_xxx",
  "ruleVersion": "v1.0",
  "sourceHash": "<来自 evidence-pack 的 sourceHash>",
  "cards": [
    {
      "category": "prompt_rewrite",
      "severity": "high",
      "title": "明确改动文件边界与验收命令可避免 3 轮返工",
      "summary": "首轮未限定修改范围导致误改公共层，引发连续纠偏。",
      "repo": "my-service",
      "anchorTurnId": "cod:1a2b3c4d:t0",
      "originalPrompt": "帮我修一下导出报错",
      "suggestedPrompt": "仅在 src/export/service.ts 中修复导出空指针问题，禁止改动公共 DTO；修复后运行 pnpm test 验证。",
      "actions": ["跨模块任务显式声明允许修改的文件白名单", "附上可执行的单测验收命令"]
    },
    {
      "category": "skill_rule",
      "severity": "praise",
      "title": "建议固化到 AGENTS.md 的高频约束",
      "summary": "检测到跨多个会话重复手工输入相同测试规范：",
      "repo": "my-service",
      "ruleSnippet": "## Verification\\n- Always run \`pnpm typecheck && pnpm test\` before completing a task."
    }
  ],
  "draftPromptCases": [
    {
      "repo": "my-service",
      "isoWeek": "2026-W52",
      "anchorId": "cod:9f8e7d6c:t0",
      "tags": ["架构设计和优化", "Codex"],
      "title": "幂等状态机与边界单测一次成型模板",
      "summary": "清晰定义状态流转契约、目录边界与自动化验证标准。",
      "highlights": ["目录职责边界清晰", "自带测试闭环零返修"],
      "originalPrompt": "<原始提示词>",
      "outcome": "一次性通过全部测试零返工",
      "improvedPrompt": "<去业务耦合后的通用黄金提示词模板>"
    }
  ],
  "arenaReport": {
    "dimensions": [
      { "key": "clarity", "label": "指令清晰度", "score": 8.8, "weight": 0.4, "note": "边界与验收清晰" },
      { "key": "leverage", "label": "AI 杠杆率", "score": 8.6, "weight": 0.6, "note": "多模块吞吐稳定" }
    ],
    "bonusScore": 0.2,
    "totalScore": 8.9,
    "tier": "A",
    "publicHighlight": "复杂需求拆解扎实，一次成型率高。",
    "privateCoaching": "本周整体协同节奏稳健，建议将高频重复输入的单测规范写入项目 AGENTS.md。"
  }
}`;

async function copyCmd(text: string, msg: string) {
  const ok = await copyToClipboard(text);
  emit('toast', ok ? msg : '复制失败');
}

async function runSanitizeSecrets() {
  sanitizing.value = true;
  try {
    const res = await api.adminSanitizeSecrets();
    emit(
      'toast',
      `🛡️ 隐私巡检完成 (${res.rulesVersion})：扫描 ${res.scannedRows} 行，新脱敏更新 ${res.updatedRows} 行（共掩码 ${res.redactedHits} 处敏感信息）`,
    );
    if (res.updatedRows > 0) emit('synced');
  } catch (err) {
    emit('toast', `脱敏巡检失败：${err instanceof Error ? err.message : String(err)}`);
  } finally {
    sanitizing.value = false;
  }
}

function openUserDataManage(userId: string, displayName: string) {
  dataModalUserId.value = userId;
  dataModalUserName.value = displayName;
  dataModalOpen.value = true;
}

async function onUserDataPurged() {
  emit('synced');
  await loadDashboard();
}

let tagsSeq = 0;

async function loadPromptTags(forceRefresh = false) {
  const seq = ++tagsSeq;
  try {
    const res = await api.getPromptTags(true, forceRefresh);
    if (seq !== tagsSeq) return;
    promptTags.value = res.items;
  } catch {
    // ignore
  }
}

async function addPromptTag() {
  if (savingTag.value || !newTagName.value.trim()) return;
  savingTag.value = true;
  try {
    await api.adminCreatePromptTag({ name: newTagName.value.trim(), groupType: newTagGroup.value });
    newTagName.value = '';
    await loadPromptTags(true);
    emit('toast', '✅ 已新增提示词标签');
  } catch (err) {
    emit('toast', `新增失败：${errMsg(err)}`);
  } finally {
    savingTag.value = false;
  }
}

function startEditTag(t: PromptTagItem) {
  editingTagId.value = t.id;
  editingTagName.value = t.name;
  editingTagGroup.value = t.groupType;
}

async function saveEditTag(id: string) {
  if (busyAction.value || !editingTagName.value.trim()) return;
  busyAction.value = `tag:${id}`;
  try {
    await api.adminUpdatePromptTag(id, { name: editingTagName.value.trim(), groupType: editingTagGroup.value });
    editingTagId.value = '';
    await loadPromptTags(true);
    emit('toast', '✅ 标签已更新（已同步历史提示词）');
  } catch (err) {
    emit('toast', `更新失败：${errMsg(err)}`);
  } finally {
    busyAction.value = '';
  }
}

async function toggleTagEnabled(t: PromptTagItem) {
  if (busyAction.value) return;
  busyAction.value = `tag:${t.id}`;
  try {
    await api.adminUpdatePromptTag(t.id, { enabled: !t.enabled });
    await loadPromptTags(true);
    emit('toast', t.enabled ? `🚫 已禁用标签「${t.name}」` : `✅ 已重新启用标签「${t.name}」`);
  } catch (err) {
    emit('toast', `操作失败：${errMsg(err)}`);
  } finally {
    busyAction.value = '';
  }
}

const filteredHallApps = computed(() => {
  const list = dash.value?.hallApplications || [];
  if (hallFilter.value === 'all') return list;
  return list.filter((x) => x.hallStatus === hallFilter.value);
});

function moduleLabel(m: string): string {
  const map: Record<string, string> = {
    overview: '概览总览',
    reviews: '工作复盘',
    timeline: '开发记录',
    efficiency: '执行效率',
    prompts: '优秀提示词',
    team_hall: '团队黄金榜',
    favorites: '提示词收藏',
    shares: '分享设置',
    wechat: '微信补录',
  };
  return map[m] || m;
}

let dashSeq = 0;
let dashAbort: AbortController | null = null;

async function loadDashboard() {
  dashAbort?.abort();
  dashAbort = new AbortController();
  const seq = ++dashSeq;
  loading.value = true;
  try {
    const res = await api.getAdminDashboard(dashAbort.signal);
    if (seq !== dashSeq) return;
    dash.value = res;
    for (const item of dash.value.hallApplications) {
      if (reviewStars[item.id] === undefined) reviewStars[item.id] = item.hallStars || 5;
      if (reviewNotes[item.id] === undefined) reviewNotes[item.id] = item.hallReviewNote || '';
    }
    if (hallFilter.value === 'pending' && dash.value.summary.pendingHallCount === 0 && dash.value.summary.approvedHallCount > 0) {
      hallFilter.value = 'approved';
    }
  } catch (err) {
    if (isAbortError(err) || seq !== dashSeq) return;
    emit('toast', `加载后台失败：${errMsg(err)}`);
  } finally {
    if (seq === dashSeq) loading.value = false;
  }
}

async function reviewHall(item: PromptCaseItem, action: 'approve' | 'reject' | 'remove') {
  if (busyAction.value) return;
  busyAction.value = `hall:${item.id}`;
  try {
    const stars = reviewStars[item.id] ?? (item.hallStars || 5);
    const reviewNote = reviewNotes[item.id] ?? '';
    await api.adminReviewPromptHall(item.id, { action, stars, reviewNote });
    emit(
      'toast',
      action === 'approve'
        ? `🏆 已批准「${item.title}」上榜（${stars}星）`
        : action === 'reject'
          ? `已驳回「${item.title}」的上榜申请`
          : `已将「${item.title}」撤下团队黄金榜`,
    );
    emit('synced');
    await loadDashboard();
  } catch (err) {
    emit('toast', `审核失败：${errMsg(err)}`);
  } finally {
    busyAction.value = '';
  }
}

async function setStatus(userId: string, status: UserStatus) {
  if (busyAction.value) return;
  busyAction.value = `status:${userId}`;
  try {
    await api.adminSetUserStatus(userId, status);
    emit('toast', status === 'active' ? '✅ 已批准该账号登录' : '🚫 已禁用该账号');
    emit('synced');
    await loadDashboard();
  } catch (err) {
    emit('toast', `操作失败：${errMsg(err)}`);
  } finally {
    busyAction.value = '';
  }
}

async function toggleRole(userId: string, role: UserRole, displayName: string) {
  if (busyAction.value) return;
  busyAction.value = `role:${userId}`;
  try {
    await api.adminSetUserRole(userId, role);
    emit('toast', role === 'admin' ? `👑 已将 ${displayName} 设为管理员` : `已将 ${displayName} 调整为普通成员`);
    await loadDashboard();
  } catch (err) {
    emit('toast', `调整权限失败：${errMsg(err)}`);
  } finally {
    busyAction.value = '';
  }
}

async function resetPw(userId: string, username: string) {
  if (busyAction.value) return;
  busyAction.value = `pw:${userId}`;
  try {
    const res = await api.adminResetPassword(userId);
    await copyToClipboard(res.newPassword);
    emit('toast', `🔑 ${username} 新密码：${res.newPassword}（已自动复制到剪贴板）`);
  } catch (err) {
    emit('toast', `重置失败：${errMsg(err)}`);
  } finally {
    busyAction.value = '';
  }
}

async function runLocalSync(rebuild: boolean) {
  if (syncing.value) return;
  syncing.value = true;
  emit('toast', rebuild ? '正在全量重建本机索引...' : '正在增量刷新本机数据...');
  try {
    const res = await api.adminSync(rebuild);
    emit('toast', String(res.message || '刷新完成'));
    emit('synced');
    await loadDashboard();
  } catch (err) {
    emit('toast', `刷新失败：${errMsg(err)}`);
  } finally {
    syncing.value = false;
  }
}

onMounted(() => {
  loadDashboard();
  loadPromptTags();
});

onBeforeUnmount(() => {
  dashAbort?.abort();
});
</script>
