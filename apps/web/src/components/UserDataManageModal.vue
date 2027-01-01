<template>
  <dialog
    ref="dlgRef"
    class="native-dialog reader-wide"
    aria-labelledby="udm-title"
    @cancel="onCancel"
    @close="onClose"
  >
    <div class="dlg-head">
      <h1 id="udm-title">
        🧹 单人数据管理：{{ summary?.user.displayName || userName }}
        <span v-if="summary" style="font-weight:500;color:var(--subtle);font-size:13px;">(@{{ summary.user.username }})</span>
      </h1>
      <button type="button" class="btn btn-sm" :disabled="purging" @click="close">✕ 关闭</button>
    </div>

    <div class="dlg-body" style="display:flex;flex-direction:column;gap:14px;">
      <div v-if="loading" class="empty-state">⏳ 正在加载该用户数据概览...</div>

      <template v-else-if="summary">
        <!-- User Data KPIs -->
        <div class="kpi-strip" style="margin-bottom:0;">
          <div class="kpi-box"><div class="kpi-box-v">{{ summary.stats.turns.toLocaleString() }}</div><div class="kpi-box-l">AI 对话轮次</div></div>
          <div class="kpi-box"><div class="kpi-box-v">{{ summary.stats.orcaDispatches }}</div><div class="kpi-box-l">Orca 派单</div></div>
          <div class="kpi-box"><div class="kpi-box-v">{{ summary.stats.wechatMilestones }}</div><div class="kpi-box-l">微信/人工节点</div></div>
          <div class="kpi-box"><div class="kpi-box-v">{{ summary.stats.projects }} / {{ summary.stats.weeks }}周</div><div class="kpi-box-l">项目数 / 活跃周</div></div>
          <div class="kpi-box"><div class="kpi-box-v">{{ summary.stats.promptCases }} / ⭐{{ summary.stats.favorites }}</div><div class="kpi-box-l">优秀提示词 / 收藏</div></div>
        </div>
        <div style="font-size:12px;color:var(--muted);">
          📅 当前数据时间跨度：<strong>{{ summary.stats.minDate ? `${summary.stats.minDate} ~ ${summary.stats.maxDate}` : '暂无对话数据' }}</strong>
          · 清理后会自动释放对应周封存与增量水位线，方便用户重新上传。
        </div>

        <div v-if="actionError" class="callout" style="margin:0;padding:8px 12px;background:#fff1f2;border:1px solid #fecdd3;color:#be123c;font-size:12.5px;">
          ⚠️ {{ actionError }}
        </div>

        <!-- 1. Purge by Date Range -->
        <div style="border:1px solid var(--border);border-radius:10px;padding:12px 14px;background:#f8fafc;">
          <div style="font-size:14px;font-weight:800;margin-bottom:8px;">📅 方式一：按时间段清空数据</div>
          <div style="display:flex;align-items:flex-end;gap:10px;flex-wrap:wrap;">
            <div class="field" style="min-width:155px;">
              <label>开始日期 *</label>
              <input v-model="rangeStart" type="date" class="ctrl" />
            </div>
            <div class="field" style="min-width:155px;">
              <label>结束日期 *</label>
              <input v-model="rangeEnd" type="date" class="ctrl" />
            </div>
            <button
              type="button"
              class="btn btn-danger"
              :disabled="purging || !rangeStart || !rangeEnd || rangeInvalid"
              @click="askConfirm({ mode: 'range', startDate: rangeStart, endDate: rangeEnd, desc: `时间段 ${rangeStart} ~ ${rangeEnd} 的全部对话、Orca 与微信节点` })"
            >
              🗑️ 清空该时间段数据
            </button>
          </div>
          <div v-if="rangeInvalid" style="margin-top:6px;font-size:12px;color:#be123c;font-weight:600;">
            ⚠️ 开始日期不能晚于结束日期，请重新选择有效日期范围。
          </div>
        </div>

        <!-- 2. Purge by Specific Upload Batch -->
        <div style="border:1px solid var(--border);border-radius:10px;padding:12px 14px;background:#fff;">
          <div style="font-size:14px;font-weight:800;margin-bottom:4px;">📤 方式二：按某次上传批次清空数据（最近 30 次）</div>
          <div style="font-size:12px;color:var(--subtle);margin-bottom:8px;">
            新版客户端上传的记录会精确绑定上传批次号；旧版本在支持批次追踪前上传的记录如显示「关联 0 条」，请使用上方的「按时间段清空」或「清空全部」。
          </div>
          <div v-if="!summary.uploads.length" style="font-size:12.5px;color:var(--subtle);padding:12px 0;">该用户暂无远程上传记录。</div>
          <div v-else class="tbl-wrap">
            <table class="data-tbl">
              <thead>
                <tr>
                  <th>批次</th>
                  <th>上传时间</th>
                  <th>机器码 / 主机</th>
                  <th class="num">当时新增/更新</th>
                  <th class="num">库内关联剩余</th>
                  <th>状态</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="up in summary.uploads" :key="up.id">
                  <td><code>#{{ up.id }}</code></td>
                  <td style="white-space:nowrap;">{{ up.createdAt.slice(5, 16) }}</td>
                  <td style="font-size:11.5px;color:var(--muted);">
                    <span v-if="up.machineCode" class="badge b-codex" style="margin-right:4px;">{{ up.machineCode }}</span>
                    {{ up.sourceHost }}
                  </td>
                  <td class="num">+{{ up.addedTurns }} / ~{{ up.updatedTurns }}</td>
                  <td class="num">
                    <strong>{{ up.batchTurnsRemaining }}</strong> 轮
                    <template v-if="up.batchOrcaRemaining"> · {{ up.batchOrcaRemaining }} Orca</template>
                  </td>
                  <td>
                    <span
                      class="badge"
                      :class="up.status === 'completed' ? 'b-good' : up.status === 'purged' ? 'b-muted' : 'b-warn'"
                    >
                      {{ up.status === 'purged' ? '已清空' : up.status }}
                    </span>
                  </td>
                  <td>
                    <button
                      v-if="up.status !== 'purged'"
                      type="button"
                      class="btn btn-sm btn-danger"
                      :disabled="purging"
                      @click="askConfirm({ mode: 'upload', uploadLogId: up.id, desc: `上传批次 #${up.id}（${up.createdAt.slice(5, 16)} · 库内关联 ${up.batchTurnsRemaining} 轮对话 / ${up.batchOrcaRemaining} 条 Orca）` })"
                    >
                      清空本次上传
                    </button>
                    <span v-else style="font-size:11.5px;color:var(--subtle);">—</span>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        <!-- 3. Danger Zone: Purge ALL User Data -->
        <div style="border:1.5px solid #fecdd3;border-radius:10px;padding:12px 14px;background:#fff1f2;">
          <div style="font-size:14px;font-weight:800;color:#be123c;margin-bottom:6px;">⚠️ 方式三：清空该用户全部同步数据</div>
          <p style="margin:0 0 8px;font-size:12.5px;color:#881337;">
            将清空 <strong>{{ summary.user.displayName }}</strong> 的全部对话记录、Orca 派单、微信节点、效率快照、项目/周索引与设备水位线（账号与设备授权码保留，可重新上传）。
          </p>
          <label class="toggle-lbl" style="background:#fff;border-color:#fecdd3;color:#9f1239;margin-bottom:10px;">
            <input v-model="includePrompts" type="checkbox" />
            同时清空其「优秀提示词」与「个人收藏」（默认不勾选，予以保留）
          </label>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <input
              v-model="confirmUsernameInput"
              class="ctrl"
              style="width:220px;"
              :placeholder="`请输入用户名 ${summary.user.username} 以解锁`"
            />
            <button
              type="button"
              class="btn btn-danger"
              :disabled="purging || confirmUsernameInput.trim() !== summary.user.username"
              @click="askConfirm({ mode: 'all', includePrompts, desc: `该用户的全部同步数据${includePrompts ? '（含优秀提示词与个人收藏）' : '（保留优秀提示词与个人收藏）'}` })"
            >
              ☢️ 清空全部数据
            </button>
          </div>
        </div>

        <!-- Inline Two-Step Confirmation Bar -->
        <div
          v-if="pendingConfirm"
          ref="confirmBarRef"
          style="border:2px solid #dc2626;border-radius:10px;padding:12px 14px;background:#fef2f2;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;"
        >
          <div style="font-size:13px;color:#7f1d1d;">
            <strong>🚨 二次确认：</strong>确定永久清空 <strong>{{ pendingConfirm.targetDisplayName }}</strong> 的「{{ pendingConfirm.desc }}」吗？此操作不可恢复！
          </div>
          <div style="display:flex;gap:8px;">
            <button type="button" class="btn" :disabled="purging" autofocus @click="pendingConfirm = null">取消</button>
            <button type="button" class="btn btn-danger" :disabled="purging" @click="executePurge">
              {{ purging ? '正在清空...' : '确认永久清空' }}
            </button>
          </div>
        </div>
      </template>

      <div v-else-if="actionError" class="callout" style="margin:0;padding:10px 14px;background:#fff1f2;border:1px solid #fecdd3;color:#be123c;font-size:13px;">
        ⚠️ {{ actionError }}
      </div>
    </div>

    <div class="dlg-foot">
      <button type="button" class="btn btn-primary" :disabled="purging" @click="close">完成</button>
    </div>
  </dialog>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { AdminUserDataSummary } from '@my-ai-life/shared';
import { api } from '../api/client';
import { errMsg, isAbortError } from '../utils/format';

const props = defineProps<{
  open: boolean;
  userId: string;
  userName: string;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'purged'): void;
  (e: 'toast', msg: string): void;
}>();

const dlgRef = ref<HTMLDialogElement | null>(null);
const confirmBarRef = ref<HTMLElement | null>(null);
const loading = ref(false);
const purging = ref(false);
const actionError = ref('');
const summary = ref<AdminUserDataSummary | null>(null);

const rangeStart = ref('');
const rangeEnd = ref('');
const includePrompts = ref(false);
const confirmUsernameInput = ref('');

const rangeInvalid = computed(() => Boolean(rangeStart.value && rangeEnd.value && rangeStart.value > rangeEnd.value));

interface PendingPurgeConfirm {
  targetUserId: string;
  targetDisplayName: string;
  mode: 'all' | 'range' | 'upload';
  startDate?: string;
  endDate?: string;
  uploadLogId?: number;
  includePrompts?: boolean;
  desc: string;
}

const pendingConfirm = ref<PendingPurgeConfirm | null>(null);
let reqSeq = 0;
let abortCtrl: AbortController | null = null;

function resetViewState() {
  summary.value = null;
  pendingConfirm.value = null;
  actionError.value = '';
  confirmUsernameInput.value = '';
  includePrompts.value = false;
  rangeStart.value = '';
  rangeEnd.value = '';
}

async function loadSummary() {
  const targetId = props.userId;
  if (!targetId) {
    resetViewState();
    return;
  }
  abortCtrl?.abort();
  abortCtrl = new AbortController();
  const seq = ++reqSeq;
  loading.value = true;
  resetViewState();
  try {
    const data = await api.adminGetUserDataSummary(targetId, abortCtrl.signal);
    if (seq !== reqSeq || data.user.id !== props.userId) return;
    summary.value = data;
    rangeStart.value = data.stats.minDate || '';
    rangeEnd.value = data.stats.maxDate || '';
  } catch (err) {
    if (isAbortError(err) || seq !== reqSeq) return;
    actionError.value = errMsg(err);
  } finally {
    if (seq === reqSeq) loading.value = false;
  }
}

watch([rangeStart, rangeEnd, includePrompts], () => {
  if (pendingConfirm.value) pendingConfirm.value = null;
});

function syncOpenState(isOpen: boolean) {
  const el = dlgRef.value;
  if (isOpen) {
    if (el && !el.open) el.showModal();
    loadSummary();
  } else {
    abortCtrl?.abort();
    resetViewState();
    if (el && el.open) el.close();
  }
}

onMounted(() => {
  if (props.open) syncOpenState(true);
});

onBeforeUnmount(() => {
  abortCtrl?.abort();
});

watch(
  () => [props.open, props.userId] as const,
  ([isOpen]) => {
    syncOpenState(isOpen);
  },
);

async function askConfirm(payload: Omit<PendingPurgeConfirm, 'targetUserId' | 'targetDisplayName'>) {
  if (purging.value || !summary.value) return;
  if (summary.value.user.id !== props.userId) return;
  if (payload.mode === 'range' && rangeInvalid.value) return;
  actionError.value = '';
  pendingConfirm.value = {
    ...payload,
    targetUserId: summary.value.user.id,
    targetDisplayName: summary.value.user.displayName,
  };
  await nextTick();
  confirmBarRef.value?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

async function executePurge() {
  if (purging.value || !pendingConfirm.value || !summary.value) return;
  const frozen = pendingConfirm.value;
  if (frozen.targetUserId !== props.userId || frozen.targetUserId !== summary.value.user.id) {
    pendingConfirm.value = null;
    actionError.value = '目标用户已切换，请重新确认后再操作。';
    return;
  }
  purging.value = true;
  actionError.value = '';
  try {
    const res = await api.adminPurgeUserData(frozen.targetUserId, {
      mode: frozen.mode,
      startDate: frozen.startDate,
      endDate: frozen.endDate,
      uploadLogId: frozen.uploadLogId,
      includePrompts: frozen.includePrompts,
    });
    emit('toast', res.message);
    pendingConfirm.value = null;
    confirmUsernameInput.value = '';
    emit('purged');
    await loadSummary();
  } catch (err) {
    actionError.value = `清空失败：${errMsg(err)}`;
    emit('toast', actionError.value);
  } finally {
    purging.value = false;
  }
}

function onCancel(e: Event) {
  if (purging.value) {
    e.preventDefault();
  }
}

function close() {
  if (purging.value) return;
  dlgRef.value?.close();
}

function onClose() {
  pendingConfirm.value = null;
  emit('close');
}
</script>
