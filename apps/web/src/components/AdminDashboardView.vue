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
                  <button v-if="item.originalPrompt.length > 520" class="btn btn-sm" @click="fullPreview[item.id] = !fullPreview[item.id]">
                    {{ fullPreview[item.id] ? '▲ 收起正文' : '▼ 展开全部' }}
                  </button>
                </div>
                <div class="msg-content md-container" :class="fullPreview[item.id] ? 'expanded' : 'clamped'">
                  <MarkdownBlock :content="item.originalPrompt" />
                </div>
              </div>
              <div v-if="item.improvedPrompt && item.improvedPrompt.trim()" class="msg-box gold-box">
                <div class="msg-head"><span>✨ 改进版黄金提示词</span></div>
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
                <button class="btn btn-sm btn-primary" @click="reviewHall(item, 'approve')">
                  {{ item.hallStatus === 'approved' ? '⭐ 更新星级/评语' : '✅ 批准上榜' }}
                </button>
                <button v-if="item.hallStatus === 'pending'" class="btn btn-sm btn-danger" @click="reviewHall(item, 'reject')">
                  ❌ 驳回
                </button>
                <button v-if="item.hallStatus === 'approved'" class="btn btn-sm btn-danger" @click="reviewHall(item, 'remove')">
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
                      <button class="btn btn-sm btn-primary" @click="saveEditTag(t.id)">💾 保存</button>
                      <button class="btn btn-sm" @click="editingTagId = ''">取消</button>
                    </template>
                    <template v-else>
                      <button class="btn btn-sm" @click="startEditTag(t)">✏️ 编辑</button>
                      <button
                        class="btn btn-sm"
                        :class="t.enabled ? 'btn-danger' : 'btn-primary'"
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
                    <button v-if="u.status !== 'active'" class="btn btn-sm btn-primary" @click="setStatus(u.id, 'active')">✅ 批准通过</button>
                    <button v-if="u.status === 'active' && u.role !== 'admin'" class="btn btn-sm btn-danger" @click="setStatus(u.id, 'disabled')">🚫 禁用</button>
                    <button
                      v-if="u.status === 'active'"
                      class="btn btn-sm"
                      @click="toggleRole(u.id, u.role === 'admin' ? 'member' : 'admin', u.displayName)"
                    >
                      {{ u.role === 'admin' ? '降为成员' : '👑 设为管理员' }}
                    </button>
                    <button class="btn btn-sm" @click="openUserDataManage(u.id, u.displayName)">🧹 数据管理</button>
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
import { computed, onMounted, reactive, ref } from 'vue';
import type { AdminDashboardResponse, PromptCaseItem, PromptTagGroup, PromptTagItem, UserRole, UserStatus } from '@my-ai-life/shared';
import { api } from '../api/client';
import { copyToClipboard } from '../utils/format';
import AttachmentGallery from './AttachmentGallery.vue';
import MarkdownBlock from './MarkdownBlock.vue';
import UserDataManageModal from './UserDataManageModal.vue';

const emit = defineEmits<{
  (e: 'synced'): void;
  (e: 'toast', msg: string): void;
}>();

const loading = ref(false);
const syncing = ref(false);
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

function openUserDataManage(userId: string, displayName: string) {
  dataModalUserId.value = userId;
  dataModalUserName.value = displayName;
  dataModalOpen.value = true;
}

async function onUserDataPurged() {
  emit('synced');
  await loadDashboard();
}

async function loadPromptTags() {
  try {
    const res = await api.getPromptTags(true);
    promptTags.value = res.items;
  } catch {
    // ignore
  }
}

async function addPromptTag() {
  if (!newTagName.value.trim()) return;
  savingTag.value = true;
  try {
    await api.adminCreatePromptTag({ name: newTagName.value.trim(), groupType: newTagGroup.value });
    newTagName.value = '';
    await loadPromptTags();
    emit('toast', '✅ 已新增提示词标签');
  } catch (err) {
    emit('toast', `新增失败：${err instanceof Error ? err.message : String(err)}`);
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
  if (!editingTagName.value.trim()) return;
  try {
    await api.adminUpdatePromptTag(id, { name: editingTagName.value.trim(), groupType: editingTagGroup.value });
    editingTagId.value = '';
    await loadPromptTags();
    emit('toast', '✅ 标签已更新（已同步历史提示词）');
  } catch (err) {
    emit('toast', `更新失败：${err instanceof Error ? err.message : String(err)}`);
  }
}

async function toggleTagEnabled(t: PromptTagItem) {
  try {
    await api.adminUpdatePromptTag(t.id, { enabled: !t.enabled });
    await loadPromptTags();
    emit('toast', t.enabled ? `🚫 已禁用标签「${t.name}」` : `✅ 已重新启用标签「${t.name}」`);
  } catch (err) {
    emit('toast', `操作失败：${err instanceof Error ? err.message : String(err)}`);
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

async function loadDashboard() {
  loading.value = true;
  try {
    dash.value = await api.getAdminDashboard();
    for (const item of dash.value.hallApplications) {
      if (reviewStars[item.id] === undefined) reviewStars[item.id] = item.hallStars || 5;
      if (reviewNotes[item.id] === undefined) reviewNotes[item.id] = item.hallReviewNote || '';
    }
    if (hallFilter.value === 'pending' && dash.value.summary.pendingHallCount === 0 && dash.value.summary.approvedHallCount > 0) {
      hallFilter.value = 'approved';
    }
  } catch (err) {
    emit('toast', `加载后台失败：${err instanceof Error ? err.message : String(err)}`);
  } finally {
    loading.value = false;
  }
}

async function reviewHall(item: PromptCaseItem, action: 'approve' | 'reject' | 'remove') {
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
    emit('toast', `审核失败：${err instanceof Error ? err.message : String(err)}`);
  }
}

async function setStatus(userId: string, status: UserStatus) {
  try {
    await api.adminSetUserStatus(userId, status);
    emit('toast', status === 'active' ? '✅ 已批准该账号登录' : '🚫 已禁用该账号');
    emit('synced');
    await loadDashboard();
  } catch (err) {
    emit('toast', `操作失败：${err instanceof Error ? err.message : String(err)}`);
  }
}

async function toggleRole(userId: string, role: UserRole, displayName: string) {
  try {
    await api.adminSetUserRole(userId, role);
    emit('toast', role === 'admin' ? `👑 已将 ${displayName} 设为管理员` : `已将 ${displayName} 调整为普通成员`);
    await loadDashboard();
  } catch (err) {
    emit('toast', `调整权限失败：${err instanceof Error ? err.message : String(err)}`);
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

onMounted(() => {
  loadDashboard();
  loadPromptTags();
});
</script>
