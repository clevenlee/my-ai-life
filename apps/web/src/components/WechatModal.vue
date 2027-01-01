<template>
  <dialog ref="dlgRef" class="native-dialog" closedby="any" aria-labelledby="wx-dlg-title" @close="onClose">
    <div class="dlg-head">
      <h1 id="wx-dlg-title">💬 新增微信 / 人工协同大节点</h1>
      <button type="button" class="btn btn-sm" @click="close">✕ 关闭</button>
    </div>
    <form class="dlg-body form-grid" @submit.prevent="submit">
      <div class="form-row-2">
        <div class="field">
          <label>所属项目 *</label>
          <select v-model="repo" class="ctrl">
            <option v-if="!repos.length" value="general">通用 / 无特定项目</option>
            <option v-for="r in repos" :key="r.id" :value="r.id">{{ r.label }}</option>
          </select>
        </div>
        <div class="field">
          <label>发生时间（YYYY-MM-DD HH:MM）*</label>
          <input v-model="time" class="ctrl" required placeholder="2026-12-22 10:30" />
        </div>
      </div>
      <div class="field">
        <label>卡片标题 *</label>
        <input v-model="title" class="ctrl" required autofocus placeholder="如：微信群协同：收到客户最终确认与压测报告" />
      </div>
      <div class="field">
        <label>左侧导航摘要（可选，留空自动使用标题）</label>
        <input v-model="navSummary" class="ctrl" placeholder="简明扼要 1-2 句话，显示在左侧时间线导航" />
      </div>
      <div class="field">
        <label>协同事实与背景 *</label>
        <textarea v-model="prompt" class="ctrl" rows="4" required placeholder="记录关键决策、测试包文件名、客户拍板结论等..."></textarea>
      </div>
      <div class="field">
        <label>工程闭环影响（可选）</label>
        <textarea v-model="output" class="ctrl" rows="2" placeholder="对后续开发/修复/上线产生了什么影响..."></textarea>
      </div>
      <div class="field">
        <label>附件名称（可选，逗号分隔）</label>
        <input v-model="attachmentsText" class="ctrl" placeholder="如：人工测试报告20261222.zip, 验收单.docx" />
      </div>
      <div class="dlg-foot" style="margin:6px -20px -16px;">
        <button type="button" class="btn" @click="close">取消</button>
        <button type="submit" class="btn btn-primary" :disabled="saving">
          {{ saving ? '写入中...' : '保存节点到 SQLite' }}
        </button>
      </div>
    </form>
  </dialog>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { ProjectMeta } from '@my-ai-life/shared';
import { api } from '../api/client';
import { attachDialogLightDismissFallback, errMsg } from '../utils/format';

const props = defineProps<{
  open: boolean;
  repos: ProjectMeta[];
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'created', payload: { id: string; isoWeek: string }): void;
  (e: 'toast', msg: string): void;
}>();

const dlgRef = ref<HTMLDialogElement | null>(null);
const saving = ref(false);
const repo = ref(props.repos[0]?.id || 'general');
const time = ref('');
const title = ref('');
const navSummary = ref('');
const prompt = ref('');
const output = ref('');
const attachmentsText = ref('');

let cleanupFallback = () => {};

function syncOpen(isOpen: boolean) {
  const el = dlgRef.value;
  if (isOpen) {
    const validIds = new Set(props.repos.map((r) => r.id));
    if (!repo.value || (props.repos.length > 0 && !validIds.has(repo.value))) {
      repo.value = props.repos[0]?.id || 'general';
    }
    const now = new Date(Date.now() + 8 * 3600 * 1000);
    time.value = now.toISOString().slice(0, 16).replace('T', ' ');
    title.value = '';
    navSummary.value = '';
    prompt.value = '';
    output.value = '';
    attachmentsText.value = '';
  }
  if (!el) return;
  if (isOpen && !el.open) el.showModal();
  else if (!isOpen && el.open) el.close();
}

onMounted(() => {
  if (dlgRef.value) cleanupFallback = attachDialogLightDismissFallback(dlgRef.value);
  if (props.open) syncOpen(true);
});
onBeforeUnmount(() => cleanupFallback());

watch(() => props.open, syncOpen);

function close() {
  dlgRef.value?.close();
}

function onClose() {
  if (dlgRef.value) dlgRef.value.returnValue = '';
  emit('close');
}

async function submit() {
  if (saving.value) return;
  if (!title.value.trim() || !prompt.value.trim() || !time.value.trim()) return;
  saving.value = true;
  try {
    const attachments = attachmentsText.value
      .split(/[,，]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const created = await api.addWechatMilestone({
      repo: repo.value || 'general',
      time: time.value,
      title: title.value,
      navSummary: navSummary.value || undefined,
      prompt: prompt.value,
      output: output.value || undefined,
      attachments,
    });
    emit('created', created);
    emit('toast', `💬 已保存人工大节点到 ${created.isoWeek}`);
    close();
  } catch (err) {
    emit('toast', `保存失败：${errMsg(err)}`);
  } finally {
    saving.value = false;
  }
}
</script>
