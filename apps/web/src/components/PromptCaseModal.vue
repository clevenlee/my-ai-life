<template>
  <dialog
    ref="dlgRef"
    class="native-dialog"
    style="width:min(920px,95vw);"
    aria-labelledby="pc-dlg-title"
    @close="onClose"
    @paste="onPaste"
  >
    <div class="dlg-head">
      <h1 id="pc-dlg-title">
        {{ form.id ? '✏️ 编辑优秀提示词' : form.anchorId ? '✨ 选入我的优秀提示词' : '✍️ 手动新建优秀提示词' }}
      </h1>
      <button type="button" class="btn btn-sm" @click="close">✕ 关闭</button>
    </div>
    <form class="dlg-body form-grid" @submit.prevent="submit">
      <div class="form-row-2">
        <div class="field">
          <label>所属项目（手动新建可选「通用 / 无特定项目」）</label>
          <select v-model="form.repo" class="ctrl">
            <option value="general">通用 / 无特定项目</option>
            <option v-for="r in repos" :key="r.id" :value="r.id">{{ r.label }}</option>
          </select>
        </div>
        <div class="field">
          <label>案例标题 *</label>
          <input v-model="form.title" class="ctrl" required autofocus placeholder="一句话说明这条提示词解决的痛点与价值" />
        </div>
      </div>

      <!-- Managed Multi-Select Scenario & Platform (Harness) Tags -->
      <div class="field">
        <label>
          🎯 场景分类标签 *（多选，至少选 1 项；已选 {{ form.tags.length }} 项）
        </label>
        <div class="tag-picker">
          <button
            v-for="t in visibleScenarioTags"
            :key="t.id"
            type="button"
            class="tag-chip"
            :class="{ selected: form.tags.includes(t.name), disabled: !t.enabled }"
            @click="toggleTag(t.name)"
          >
            {{ form.tags.includes(t.name) ? '✓ ' : '' }}{{ t.name }}{{ !t.enabled ? ' (已禁用)' : '' }}
          </button>
        </div>
      </div>

      <div class="field">
        <label>
          🤖 平台 / Harness 标签（来源为开发记录时自动识别主模型或 Orca，可随时修改）
        </label>
        <div class="tag-picker">
          <button
            v-for="t in visibleHarnessTags"
            :key="t.id"
            type="button"
            class="tag-chip harness"
            :class="{ selected: form.tags.includes(t.name), disabled: !t.enabled }"
            @click="toggleTag(t.name)"
          >
            {{ form.tags.includes(t.name) ? '✓ ' : '' }}{{ t.name }}{{ !t.enabled ? ' (已禁用)' : '' }}
          </button>
        </div>
      </div>

      <div class="field">
        <label>左侧导航摘要（可选，留空自动取标题）</label>
        <input v-model="form.summary" class="ctrl" placeholder="简明 1~2 句，便于在左侧目录快速检索" />
      </div>

      <div class="field">
        <label>原始提示词正文 *（支持 Markdown 语法）</label>
        <textarea
          v-model="form.originalPrompt"
          class="ctrl"
          rows="6"
          required
          placeholder="输入原始提示词正文，支持 Markdown（标题、列表、代码块、加粗、表格等）..."
        ></textarea>
      </div>

      <div class="field">
        <label>改进版黄金提示词（可选，支持 Markdown；留空则不显示，不会自动拷贝原稿）</label>
        <textarea
          v-model="form.improvedPrompt"
          class="ctrl"
          rows="5"
          placeholder="可选：结合实际效果提炼出的可直接复用模板；如果不需要可留空..."
        ></textarea>
      </div>

      <div class="form-row-2">
        <div class="field">
          <label>推荐理由 / 亮点（每行一条，可选）</label>
          <textarea v-model="highlightsText" class="ctrl" rows="3" placeholder="例如：明确验收边界与输出格式，一次出结果"></textarea>
        </div>
        <div class="field">
          <label>实效复盘（可选）</label>
          <textarea v-model="form.outcome" class="ctrl" rows="3" placeholder="说明这条提示词的实际产出、耗时变化或避坑效果..."></textarea>
        </div>
      </div>

      <!-- Image & Attachment Uploader -->
      <div class="field">
        <label>🖼️ 图片与附件上传（图片将直接展示在卡片中；支持点击选择、拖拽或 Ctrl+V 粘贴截图，单文件 ≤ 10MB）</label>
        <div
          class="upload-dropzone"
          :class="{ dragging }"
          @dragover.prevent="dragging = true"
          @dragleave.prevent="dragging = false"
          @drop.prevent="onDrop"
          @click="fileInputRef?.click()"
        >
          <input ref="fileInputRef" type="file" multiple style="display:none;" @change="onFilePick" />
          <span v-if="uploading">⏳ 正在上传附件...</span>
          <span v-else>📎 点击选择图片/附件，拖拽文件到此处，或直接 <strong>Ctrl+V / Cmd+V</strong> 粘贴截图</span>
        </div>

        <div v-if="form.attachments.length" class="edit-att-list">
          <div v-for="(att, idx) in form.attachments" :key="att.id" class="edit-att-item">
            <img v-if="att.isImage" :src="authUrl(att.url)" :alt="att.name" class="edit-att-thumb" />
            <span v-else class="edit-att-icon">📄</span>
            <div class="edit-att-meta">
              <div class="edit-att-name" :title="att.name">{{ att.name }}</div>
              <div class="edit-att-size">{{ fmtSize(att.size) }} {{ att.isImage ? '· 图片直显' : '· 附件下载' }}</div>
            </div>
            <button type="button" class="btn btn-sm btn-danger" @click="removeAttachment(idx)">移除</button>
          </div>
        </div>
      </div>

      <!-- Quick Submit to Team Hall of Fame option -->
      <label
        v-if="!form.hallStatus || form.hallStatus === 'none' || form.hallStatus === 'rejected'"
        class="toggle-lbl"
        style="background:#fffbeb;border-color:#fde68a;color:#92400e;width:fit-content;"
      >
        <input v-model="submitToHallAfterSave" type="checkbox" />
        🏆 保存后同时申请上榜「团队黄金榜」（管理员确认并评星级后全员可见）
      </label>

      <div v-if="formError" class="callout" style="margin:0;padding:8px 12px;background:#fff1f2;border:1px solid #fecdd3;color:#be123c;font-size:12.5px;">
        ⚠️ {{ formError }}
      </div>

      <div class="dlg-foot" style="margin:6px -20px -16px;">
        <button type="button" class="btn" @click="close">取消</button>
        <button type="submit" class="btn btn-primary" :disabled="saving || uploading">
          {{ saving ? '保存中...' : submitToHallAfterSave ? '✨ 保存并申请上榜' : '✨ 保存优秀提示词' }}
        </button>
      </div>
    </form>
  </dialog>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import {
  PROMPT_HARNESS_TAGS,
  PROMPT_SCENARIO_TAGS,
  type HallOfFameStatus,
  type ProjectMeta,
  type PromptAttachment,
  type PromptCaseItem,
  type PromptTagItem,
} from '@my-ai-life/shared';
import { api, attachmentAuthUrl } from '../api/client';

export interface PromptCaseDraft {
  id?: string;
  tag?: string;
  tags: string[];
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
  attachments?: PromptAttachment[];
  hallStatus?: HallOfFameStatus;
}

const fallbackTags: PromptTagItem[] = [
  ...PROMPT_SCENARIO_TAGS.map((name, i) => ({
    id: `fb_sc_${i}`,
    name,
    groupType: 'scenario' as const,
    enabled: true,
    sortOrder: i,
    createdAt: '',
    updatedAt: '',
  })),
  ...PROMPT_HARNESS_TAGS.map((name, i) => ({
    id: `fb_hr_${i}`,
    name,
    groupType: 'harness' as const,
    enabled: true,
    sortOrder: 100 + i,
    createdAt: '',
    updatedAt: '',
  })),
];
const allTags = ref<PromptTagItem[]>(fallbackTags);

async function loadPromptTags() {
  try {
    const res = await api.getPromptTags(true);
    if (res.items.length) allTags.value = res.items;
  } catch {
    // fallback to built-in defaults
  }
}

const visibleScenarioTags = computed(() =>
  allTags.value.filter((t) => t.groupType === 'scenario' && (t.enabled || form.tags.includes(t.name))),
);
const visibleHarnessTags = computed(() =>
  allTags.value.filter((t) => t.groupType === 'harness' && (t.enabled || form.tags.includes(t.name))),
);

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
const fileInputRef = ref<HTMLInputElement | null>(null);
const saving = ref(false);
const uploading = ref(false);
const dragging = ref(false);
const submitToHallAfterSave = ref(false);
const highlightsText = ref('');
const formError = ref('');

const form = reactive<{
  id?: string;
  tags: string[];
  repo: string;
  isoWeek: string;
  anchorId: string;
  time: string;
  title: string;
  summary: string;
  originalPrompt: string;
  outcome: string;
  improvedPrompt: string;
  attachments: PromptAttachment[];
  hallStatus?: HallOfFameStatus;
}>({
  tags: [],
  repo: 'general',
  isoWeek: '',
  anchorId: '',
  time: '',
  title: '',
  summary: '',
  originalPrompt: '',
  outcome: '',
  improvedPrompt: '',
  attachments: [],
  hallStatus: 'none',
});

watch(
  () => [props.open, props.draft] as const,
  ([isOpen, draft]) => {
    const el = dlgRef.value;
    if (isOpen) loadPromptTags();
    if (draft) {
      formError.value = '';
      form.id = draft.id;
      const validSet = new Set(allTags.value.map((t) => t.name));
      const validTags = (draft.tags || []).filter((t) => validSet.has(t));
      if (!validTags.length && draft.tag && validSet.has(draft.tag)) validTags.push(draft.tag);
      form.tags = [...new Set(validTags)];
      form.repo = draft.repo || 'general';
      form.isoWeek = draft.isoWeek || '';
      form.anchorId = draft.anchorId || '';
      form.time = draft.time || '';
      form.title = draft.title || '';
      form.summary = draft.summary || '';
      form.originalPrompt = draft.originalPrompt || '';
      form.outcome = draft.outcome || '';
      form.improvedPrompt = draft.improvedPrompt || '';
      form.attachments = [...(draft.attachments || [])];
      form.hallStatus = draft.hallStatus || 'none';
      highlightsText.value = (draft.highlights || []).join('\n');
      submitToHallAfterSave.value = false;
    }
    if (!el) return;
    if (isOpen && !el.open) el.showModal();
    else if (!isOpen && el.open) el.close();
  },
);

function authUrl(url: string): string {
  return attachmentAuthUrl(url);
}

function fmtSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function toggleTag(tag: string) {
  const idx = form.tags.indexOf(tag);
  if (idx >= 0) form.tags.splice(idx, 1);
  else form.tags.push(tag);
}

function removeAttachment(idx: number) {
  form.attachments.splice(idx, 1);
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error(`读取文件失败：${file.name}`));
    reader.readAsDataURL(file);
  });
}

async function uploadFiles(files: FileList | File[]) {
  const list = Array.from(files);
  if (!list.length) return;
  formError.value = '';
  uploading.value = true;
  let uploadedCount = 0;
  try {
    for (const f of list) {
      if (f.size > 10 * 1024 * 1024) {
        formError.value = `文件「${f.name}」超过 10MB 上限，已跳过`;
        emit('toast', `⚠️ ${formError.value}`);
        continue;
      }
      const dataBase64 = await readFileAsBase64(f);
      const res = await api.uploadAttachment({
        fileName: f.name || `screenshot-${Date.now()}.png`,
        mimeType: f.type || 'application/octet-stream',
        dataBase64,
      });
      form.attachments.push(res.attachment);
      uploadedCount += 1;
    }
    if (uploadedCount > 0) emit('toast', `📎 已成功上传 ${uploadedCount} 个附件`);
  } catch (err) {
    formError.value = `上传失败：${err instanceof Error ? err.message : String(err)}`;
    emit('toast', formError.value);
  } finally {
    uploading.value = false;
    if (fileInputRef.value) fileInputRef.value.value = '';
  }
}

function onFilePick(e: Event) {
  const input = e.target as HTMLInputElement;
  if (input.files?.length) uploadFiles(input.files);
}

function onDrop(e: DragEvent) {
  dragging.value = false;
  if (e.dataTransfer?.files?.length) uploadFiles(e.dataTransfer.files);
}

function onPaste(e: ClipboardEvent) {
  const items = e.clipboardData?.items;
  if (!items) return;
  const files: File[] = [];
  for (const it of Array.from(items)) {
    if (it.kind === 'file') {
      const f = it.getAsFile();
      if (f) files.push(f);
    }
  }
  if (files.length) {
    e.preventDefault();
    uploadFiles(files);
  }
}

function close() {
  dlgRef.value?.close();
}

function onClose() {
  if (dlgRef.value) dlgRef.value.returnValue = '';
  emit('close');
}

async function submit() {
  formError.value = '';
  if (!form.title.trim() || !form.originalPrompt.trim()) {
    formError.value = '请填写案例标题和原始提示词正文';
    return;
  }
  if (!form.tags.length) {
    formError.value = '请至少选择一个场景分类标签';
    emit('toast', formError.value);
    return;
  }
  saving.value = true;
  try {
    const highlights = highlightsText.value
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    let saved = await api.savePromptCase({
      id: form.id,
      tag: form.tags[0],
      tags: [...form.tags],
      repo: form.repo || 'general',
      isoWeek: form.isoWeek,
      anchorId: form.anchorId,
      time: form.time,
      title: form.title,
      summary: form.summary || form.title,
      highlights,
      originalPrompt: form.originalPrompt,
      outcome: form.outcome,
      // Explicitly allow empty improvedPrompt (NEVER auto-copy originalPrompt!)
      improvedPrompt: form.improvedPrompt.trim(),
      attachments: [...form.attachments],
    });
    // Record saved id immediately so retrying submit never creates a duplicate!
    form.id = saved.id;
    if (submitToHallAfterSave.value) {
      saved = await api.applyPromptToHall(saved.id);
      emit('toast', '🏆 已保存并提交团队黄金榜审核！管理员确认评星后全员可见');
    } else {
      emit('toast', form.id ? '✅ 已更新优秀提示词' : '✨ 已保存到我的优秀提示词');
    }
    emit('saved', saved);
    close();
  } catch (err) {
    formError.value = `保存失败：${err instanceof Error ? err.message : String(err)}`;
    emit('toast', formError.value);
  } finally {
    saving.value = false;
  }
}
</script>
