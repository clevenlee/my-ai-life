<template>
  <div class="page-container">
    <!-- Admin Local Refresh Control (Exclusively in Admin Panel!) -->
    <div class="panel" style="border-top:4px solid #059669;">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
        <div>
          <h2 style="margin:0;font-size:17px;font-weight:800;">🔄 管理员本机数据刷新控制台</h2>
          <p style="margin:4px 0 0;font-size:12.5px;color:var(--muted);">
            仅管理员可触发本机数据源（AgentsView / Codex / Antigravity / Orca）增量刷新至默认管理员账号；已封存历史周、锁定提示词与个人收藏永不覆盖。
          </p>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button class="btn btn-sync" :disabled="syncing" @click="runLocalSync(false)">
            <span :class="{ spin: syncing }">🔄</span>
            {{ syncing ? '正在增量刷新...' : '增量刷新本机数据' }}
          </button>
          <button class="btn" :disabled="syncing" @click="runLocalSync(true)">全量重建本机索引</button>
          <button class="btn" @click="loadDashboard">刷新统计面板</button>
        </div>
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

    <div v-if="loading" class="empty-state">⏳ 正在加载后台管理统计...</div>
    <template v-else-if="dash">
      <!-- Platform Summary KPIs -->
      <div class="kpi-strip">
        <div class="kpi-box"><div class="kpi-box-v">{{ dash.summary.totalUsers }}</div><div class="kpi-box-l">注册总人数（活跃 {{ dash.summary.activeUsers }}）</div></div>
        <div class="kpi-box" :style="dash.summary.pendingUsers > 0 ? 'border-color:#f59e0b;background:#fffbeb;' : ''">
          <div class="kpi-box-v" :style="dash.summary.pendingUsers > 0 ? 'color:#b45309;' : ''">{{ dash.summary.pendingUsers }}</div>
          <div class="kpi-box-l">待管理员审批账号</div>
        </div>
        <div class="kpi-box"><div class="kpi-box-v">{{ dash.summary.totalLogins }}</div><div class="kpi-box-l">累计成功登录次数</div></div>
        <div class="kpi-box"><div class="kpi-box-v">{{ dash.summary.totalUploads }}</div><div class="kpi-box-l">远程增量上传次数</div></div>
        <div class="kpi-box"><div class="kpi-box-v">{{ dash.summary.totalUsageCalls }}</div><div class="kpi-box-l">累计功能使用次数</div></div>
        <div class="kpi-box"><div class="kpi-box-v">{{ dash.summary.totalTurns.toLocaleString() }}</div><div class="kpi-box-l">全平台 AI 对话总轮次</div></div>
        <div class="kpi-box"><div class="kpi-box-v">⭐ {{ dash.summary.totalFavorites }}</div><div class="kpi-box-l">全平台个人提示词收藏</div></div>
      </div>

      <!-- User Approval & Usage Table -->
      <div class="panel">
        <h3 style="margin:0 0 10px;font-size:15px;font-weight:800;">👥 用户审批与使用活跃统计</h3>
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
                    <button v-if="u.status !== 'active'" class="btn btn-sm btn-primary" @click="setStatus(u.id, 'active')">✅ 批准通过</button>
                    <button v-if="u.status === 'active' && u.role !== 'admin'" class="btn btn-sm btn-danger" @click="setStatus(u.id, 'disabled')">🚫 禁用</button>
                    <button class="btn btn-sm" @click="resetPw(u.id, u.username)">🔑 重置密码</button>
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
  </div>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue';
import type { AdminDashboardResponse, UserStatus } from '@my-ai-life/shared';
import { api } from '../api/client';
import { copyToClipboard } from '../utils/format';

const emit = defineEmits<{
  (e: 'synced'): void;
  (e: 'toast', msg: string): void;
}>();

const loading = ref(false);
const syncing = ref(false);
const dash = ref<AdminDashboardResponse | null>(null);

function moduleLabel(m: string): string {
  const map: Record<string, string> = {
    overview: '概览总览',
    reviews: '工作复盘',
    timeline: '开发记录',
    efficiency: '执行效率',
    prompts: '优秀提示词',
    favorites: '提示词收藏',
    shares: '分享设置',
    wechat: '微信补录',
  };
  return map[m] || m;
}

async function loadDashboard() {
  loading.value = true;
  try {
    dash.value = await api.getAdminDashboard();
  } catch (err) {
    emit('toast', `加载后台失败：${err instanceof Error ? err.message : String(err)}`);
  } finally {
    loading.value = false;
  }
}

async function setStatus(userId: string, status: UserStatus) {
  try {
    await api.adminSetUserStatus(userId, status);
    emit('toast', status === 'active' ? '✅ 已批准该账号登录' : '🚫 已禁用该账号');
    await loadDashboard();
  } catch (err) {
    emit('toast', `操作失败：${err instanceof Error ? err.message : String(err)}`);
  }
}

async function resetPw(userId: string, username: string) {
  try {
    const res = await api.adminResetPassword(userId);
    await copyToClipboard(res.newPassword);
    emit('toast', `🔑 ${username} 新密码：${res.newPassword}（已自动复制到剪贴板）`);
  } catch (err) {
    emit('toast', `重置失败：${err instanceof Error ? err.message : String(err)}`);
  }
}

async function runLocalSync(rebuild: boolean) {
  syncing.value = true;
  emit('toast', rebuild ? '正在全量重建本机索引...' : '正在增量刷新本机数据...');
  try {
    const res = await api.adminSync(rebuild);
    emit('toast', String(res.message || '刷新完成'));
    emit('synced');
    await loadDashboard();
  } catch (err) {
    emit('toast', `刷新失败：${err instanceof Error ? err.message : String(err)}`);
  } finally {
    syncing.value = false;
  }
}

onMounted(loadDashboard);
</script>
