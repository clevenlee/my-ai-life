<template>
  <dialog ref="dlgRef" class="native-dialog" closedby="any" aria-labelledby="pc-dlg-title" @close="onClose">
    <div class="dlg-head">
      <h1 id="pc-dlg-title">{{ form.id ? '✏️ 编辑优秀提示词' : '✨ 选入我的优秀提示词（可供分享同事学习）' }}</h1>
      <button type="button" class="btn btn-sm" @click="close">✕ 关闭</button>
    </div>
    <form class="dlg-body form-grid" @submit.prevent="submit">
      <div class="form-row-2">
        <div class="field">
          <label>所属项目</label>
          <select v-model="form.repo" class="ctrl">
            <option value="general">通用 / 跨项目</option>
            <option v-for="r in repos" :key="r.id" :value="r.id">{{ r.label }}</option>
          </select>
        </div>
        <div class="field">
          <label>场景分类标签</label>
          <input v-model="form.tag" class="ctrl" list="pc-tag-presets" placeholder="如：多智能体编排 / 架构重构 / 缺陷修复" />
          <datalist id="pc-tag-presets">
            <option value="多智能体编排" />
            <option value="架构设计与重构" />
            <option value="原型驱动与验收" />
            <option value="缺陷修复与止损" />
            <option value="性能压测与安全" />
            <option value="工程规范与工具" />
            <option value="实战精选" />
          </datalist>
        </div>
      </div>

      <div class="field">
        <label>案例标题 *</label>
        <input v-model="form.title" class="ctrl" required autofocus placeholder="一句话说明这条提示词解决的痛点与价值" />
      </div>

      <div class="field">
        <label>左侧导航摘要（简明 1-2 句）</label>
        <input v-model="form.summary" class="ctrl" placeholder="展示在左侧 400px 导航目录中的摘要" />
      </div>

      <div class="field">
        <label>推荐理由 / 亮点（每行一条，可选）</label>
        <textarea v-model="highlightsText" class="ctrl" rows="3" placeholder="例如：明确锁定验收红线与禁重测纪律，大幅减少返修轮次"></textarea>
      </div>

      <div class="field">
        <label>原始提示词正文 *</label>
        <textarea v-model="form.originalPrompt" class="ctrl" rows="5" required placeholder="原始提问正文..."></textarea>
      </div>

      <div class="field">
        <label>改进版黄金提示词（可直接给同事复用，留空则默认沿用原稿）</label>
        <textarea v-model="form.improvedPrompt" class="ctrl" rows="5" placeholder="结合实际效果优化后的可复用模板..."></textarea>
      </div>

      <div class="field">
        <label>实效复盘（可选）</label>
        <textarea v-model="form.outcome" class="ctrl" rows="2" placeholder="说明这条提示词的实际产出与避坑效果..."></textarea>
      </div>

      <div class="dlg-foot" style="margin:6px -20px -16px;">
        <button type="button" class="btn" @click="close">取消</button>
        <button type="submit" class="btn btn-primary" :disabled="saving">
          {{ saving ? '保存中...' : '✨ 保存到优秀提示词' }}
        </button>
      </div>
    </form>
  </dialog>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import type { ProjectMeta, PromptCaseItem } from '@my-ai-life/shared';
import { api } from '../api/client';
import { attachDialogLightDismissFallback } from '../utils/format';

export interface PromptCaseDraft {
  id?: string;
  tag: string;
  repo: string;
  isoWeek: string;
  anchorId: string;
  time: string;
  title: string;
  summary: string;
  highlights: string[];
  originalPrompt: string;
  outcome: string;
  improvedPrompt: string;
}

const props = defineProps<{
  open: boolean;
  draft: PromptCaseDraft | null;
  repos: ProjectMeta[];
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'saved', item: PromptCaseItem): void;
  (e: 'toast', msg: string): void;
}>();

const dlgRef = ref<HTMLDialogElement | null>(null);
const saving = ref(false);
const highlightsText = ref('');
const form = reactive<PromptCaseDraft>({
  tag: '实战精选',
  repo: 'general',
  isoWeek: '',
  anchorId: '',
  time: '',
  title: '',
  summary: '',
  highlights: [],
  originalPrompt: '',
  outcome: '',
  improvedPrompt: '',
});

let cleanupFallback = () => {};
onMounted(() => {
  if (dlgRef.value) cleanupFallback = attachDialogLightDismissFallback(dlgRef.value);
});
onBeforeUnmount(() => cleanupFallback());

watch(
  () => [props.open, props.draft] as const,
  ([isOpen, draft]) => {
    const el = dlgRef.value;
    if (draft) {
      form.id = draft.id;
      form.tag = draft.tag || '实战精选';
      form.repo = draft.repo || 'general';
      form.isoWeek = draft.isoWeek || '';
      form.anchorId = draft.anchorId || '';
      form.time = draft.time || '';
      form.title = draft.title || '';
      form.summary = draft.summary || '';
      form.originalPrompt = draft.originalPrompt || '';
      form.outcome = draft.outcome || '';
      form.improvedPrompt = draft.improvedPrompt || '';
      highlightsText.value = (draft.highlights || []).join('\n');
    }
    if (!el) return;
    if (isOpen && !el.open) el.showModal();
    else if (!isOpen && el.open) el.close();
  },
);

function close() {
  dlgRef.value?.close();
}

function onClose() {
  if (dlgRef.value) dlgRef.value.returnValue = '';
  emit('close');
}

async function submit() {
  if (!form.title.trim() || !form.originalPrompt.trim()) return;
  saving.value = true;
  try {
    const highlights = highlightsText.value
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    const saved = await api.savePromptCase({
      id: form.id,
      tag: form.tag || '实战精选',
      repo: form.repo || 'general',
      isoWeek: form.isoWeek,
      anchorId: form.anchorId,
      time: form.time,
      title: form.title,
      summary: form.summary || form.title,
      highlights,
      originalPrompt: form.originalPrompt,
      outcome: form.outcome,
      improvedPrompt: form.improvedPrompt || form.originalPrompt,
    });
    emit('saved', saved);
    emit('toast', form.id ? '✅ 已更新优秀提示词' : '✨ 已选入我的优秀提示词（分享给同事后对方即可学习）');
    close();
  } catch (err) {
    emit('toast', `保存失败：${err instanceof Error ? err.message : String(err)}`);
  } finally {
    saving.value = false;
  }
}
</script>
