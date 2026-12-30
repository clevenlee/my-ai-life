<template>
  <dialog ref="dlgRef" class="native-dialog" closedby="any" aria-labelledby="share-dlg-title" @close="onClose">
    <div class="dlg-head">
      <h1 id="share-dlg-title">🤝 分享我的 AI 使用记录</h1>
      <button type="button" class="btn btn-sm" @click="close">✕ 关闭</button>
    </div>

    <div class="dlg-body">
      <p style="margin:0 0 12px;font-size:13px;color:var(--muted);">
        勾选允许查看你 AI 开发记录、工作复盘、执行效率与优秀提示词的同事（<strong>你的「⭐ 提示词收藏」始终保持个人私密，不会分享给他人</strong>）。
      </p>

      <div v-if="loading" class="empty-state">⏳ 正在加载团队成员列表...</div>
      <div v-else-if="!loadedOk" class="empty-state">
        ⚠️ 成员列表加载失败，请关闭弹窗后重试（为保护现有分享名单，已锁定保存操作）。
      </div>
      <div v-else-if="!peers.length" class="empty-state">
        暂无其他已审批通过的团队成员。待同事注册并由管理员审批通过后，即可在此勾选分享。
      </div>
      <div v-else style="display:flex;flex-direction:column;gap:8px;">
        <div style="display:flex;gap:8px;margin-bottom:4px;">
          <button type="button" class="btn btn-sm" @click="selectAll">全选</button>
          <button type="button" class="btn btn-sm" @click="selectedIds = []">全部取消</button>
        </div>
        <label
          v-for="p in peers"
          :key="p.id"
          style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 12px;border:1px solid var(--border);border-radius:9px;cursor:pointer;background:#f8fafc;"
        >
          <div style="display:flex;align-items:center;gap:10px;">
            <input v-model="selectedIds" type="checkbox" :value="p.id" style="width:16px;height:16px;accent-color:#1d4ed8;" />
            <div>
              <div style="font-weight:700;font-size:13.5px;">
                {{ p.displayName }} <span style="font-weight:500;color:var(--subtle);">(@{{ p.username }})</span>
                <span v-if="p.role === 'admin'" class="badge b-codex" style="margin-left:4px;">管理员</span>
              </div>
              <div style="font-size:11.5px;color:var(--subtle);">
                已有 {{ p.turnCount }} 轮记录
                <span v-if="p.sharedWithMe" class="badge b-good" style="margin-left:6px;">已向你分享</span>
              </div>
            </div>
          </div>
          <span class="badge" :class="selectedIds.includes(p.id) ? 'b-codex' : 'b-muted'">
            {{ selectedIds.includes(p.id) ? '允许查看我的记录' : '未分享' }}
          </span>
        </label>
      </div>
    </div>

    <div class="dlg-foot">
      <button type="button" class="btn" @click="close">取消</button>
      <button type="button" class="btn btn-primary" :disabled="saving || loading || !loadedOk" @click="save">
        {{ saving ? '保存中...' : `保存分享设置（已选 ${selectedIds.length} 人）` }}
      </button>
    </div>
  </dialog>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { SharePeer } from '@my-ai-life/shared';
import { api } from '../api/client';
import { attachDialogLightDismissFallback, errMsg } from '../utils/format';

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'updated'): void;
  (e: 'toast', msg: string): void;
}>();

const dlgRef = ref<HTMLDialogElement | null>(null);
const loading = ref(false);
const loadedOk = ref(false);
const saving = ref(false);
const peers = ref<SharePeer[]>([]);
const selectedIds = ref<string[]>([]);
let reqSeq = 0;

let cleanupFallback = () => {};

async function syncOpen(isOpen: boolean) {
  const el = dlgRef.value;
  if (isOpen) {
    if (el && !el.open) el.showModal();
    const seq = ++reqSeq;
    loading.value = true;
    loadedOk.value = false;
    try {
      const res = await api.getSharePeers();
      if (seq !== reqSeq) return;
      peers.value = res.peers;
      selectedIds.value = res.peers.filter((p) => p.sharedByMe).map((p) => p.id);
      loadedOk.value = true;
    } catch (err) {
      if (seq !== reqSeq) return;
      emit('toast', `加载成员失败：${errMsg(err)}`);
    } finally {
      if (seq === reqSeq) loading.value = false;
    }
  } else if (el && el.open) {
    el.close();
  }
}

onMounted(() => {
  if (dlgRef.value) cleanupFallback = attachDialogLightDismissFallback(dlgRef.value);
  if (props.open) syncOpen(true);
});
onBeforeUnmount(() => cleanupFallback());

watch(() => props.open, syncOpen);

function selectAll() {
  selectedIds.value = peers.value.map((p) => p.id);
}

function close() {
  dlgRef.value?.close();
}

function onClose() {
  if (dlgRef.value) dlgRef.value.returnValue = '';
  emit('close');
}

async function save() {
  if (saving.value || loading.value || !loadedOk.value) return;
  saving.value = true;
  try {
    await api.updateShares(selectedIds.value);
    emit('updated');
    emit('toast', `🤝 已更新分享名单（共 ${selectedIds.value.length} 人可查看你的记录）`);
    close();
  } catch (err) {
    emit('toast', `保存失败：${errMsg(err)}`);
  } finally {
    saving.value = false;
  }
}
</script>
