<template>
  <dialog ref="dlgRef" class="native-dialog" closedby="any" aria-labelledby="fav-dlg-title" @close="onClose">
    <div class="dlg-head">
      <h1 id="fav-dlg-title">{{ form.id ? '⭐ 编辑收藏提示词' : '⭐ 收藏提示词到个人库' }}</h1>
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
          <label>收藏分类</label>
          <input v-model="form.category" class="ctrl" list="fav-cat-presets" placeholder="如：编排规范 / 架构重构 / 缺陷修复 / 性能压测" />
          <datalist id="fav-cat-presets">
            <option value="多智能体编排" />
            <option value="架构设计与重构" />
            <option value="缺陷修复与验收" />
            <option value="性能压测与安全" />
            <option value="Skill 与工程规范" />
            <option value="常用模板" />
          </datalist>
        </div>
      </div>

      <div class="form-row-2">
        <div class="field">
          <label>提示词标题 *</label>
          <input v-model="form.title" class="ctrl" required autofocus placeholder="给这条提示词起一个易检索的标题" />
        </div>
        <div class="field">
          <label>标签（逗号或空格分隔）</label>
          <input v-model="tagsText" class="ctrl" placeholder="如：orca, 禁重测, 夜间无人值守" />
        </div>
      </div>

      <div class="field">
        <label>原始提示词正文 *</label>
        <textarea v-model="form.promptText" class="ctrl" rows="6" required placeholder="粘贴或编辑提示词内容..."></textarea>
      </div>

      <div class="field">
        <label>精炼/黄金复用版（可选，留空则使用时直接复用原稿）</label>
        <textarea v-model="form.improvedText" class="ctrl" rows="5" placeholder="可沉淀一份可直接复制复用的模板版本..."></textarea>
      </div>

      <div class="field">
        <label>个人心得 / 使用注意事项（可选）</label>
        <textarea v-model="form.note" class="ctrl" rows="2" placeholder="记录适用场景、踩坑经验或配合的模型/模式..."></textarea>
      </div>

      <div class="dlg-foot" style="margin:6px -20px -16px;">
        <button type="button" class="btn" @click="close">取消</button>
        <button type="submit" class="btn btn-primary" :disabled="saving">
          {{ saving ? '保存中...' : '⭐ 保存到 SQLite 收藏夹' }}
        </button>
      </div>
    </form>
  </dialog>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import type { ProjectMeta, PromptFavoriteItem } from '@my-ai-life/shared';
import { api } from '../api/client';
import { attachDialogLightDismissFallback, errMsg } from '../utils/format';

export interface FavoriteDraft {
  id?: string;
  sourceOwnerId?: string | null;
  sourceType: 'timeline' | 'prompt_case' | 'custom';
  sourceId?: string | null;
  repo: string;
  isoWeek?: string | null;
  category: string;
  tags: string[];
  title: string;
  promptText: string;
  improvedText: string;
  note: string;
}

const props = defineProps<{
  open: boolean;
  draft: FavoriteDraft | null;
  repos: ProjectMeta[];
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'saved', item: PromptFavoriteItem): void;
  (e: 'toast', msg: string): void;
}>();

const dlgRef = ref<HTMLDialogElement | null>(null);
const saving = ref(false);
const tagsText = ref('');
const form = reactive<FavoriteDraft>({
  sourceType: 'custom',
  sourceId: null,
  repo: 'general',
  isoWeek: null,
  category: '常用模板',
  tags: [],
  title: '',
  promptText: '',
  improvedText: '',
  note: '',
});

let cleanupFallback = () => {};

function applyOpenAndDraft(isOpen: boolean, draft: FavoriteDraft | null) {
  const el = dlgRef.value;
  if (draft) {
    form.id = draft.id;
    form.sourceOwnerId = draft.sourceOwnerId ?? null;
    form.sourceType = draft.sourceType || 'custom';
    form.sourceId = draft.sourceId ?? null;
    form.repo = draft.repo || 'general';
    form.isoWeek = draft.isoWeek ?? null;
    form.category = draft.category || '常用模板';
    form.title = draft.title || '';
    form.promptText = draft.promptText || '';
    form.improvedText = draft.improvedText || '';
    form.note = draft.note || '';
    tagsText.value = (draft.tags || []).join(', ');
  }
  if (!el) return;
  if (isOpen && !el.open) el.showModal();
  else if (!isOpen && el.open) el.close();
}

onMounted(() => {
  if (dlgRef.value) cleanupFallback = attachDialogLightDismissFallback(dlgRef.value);
  if (props.open || props.draft) applyOpenAndDraft(props.open, props.draft);
});
onBeforeUnmount(() => cleanupFallback());

watch(
  () => [props.open, props.draft] as const,
  ([isOpen, draft]) => {
    applyOpenAndDraft(isOpen, draft);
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
  if (saving.value) return;
  if (!form.title.trim() || !form.promptText.trim()) return;
  saving.value = true;
  const isEdit = Boolean(form.id);
  try {
    const tags = tagsText.value
      .split(/[,，\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const saved = await api.saveFavorite({
      id: form.id,
      sourceOwnerId: form.sourceOwnerId,
      sourceType: form.sourceType,
      sourceId: form.sourceId,
      repo: form.repo,
      isoWeek: form.isoWeek,
      category: form.category || '常用模板',
      tags,
      title: form.title,
      promptText: form.promptText,
      improvedText: form.improvedText,
      note: form.note,
    });
    emit('saved', saved);
    emit('toast', isEdit ? '已更新收藏提示词' : '⭐ 已收藏到个人提示词库');
    close();
  } catch (err) {
    emit('toast', `保存失败：${errMsg(err)}`);
  } finally {
    saving.value = false;
  }
}
</script>
