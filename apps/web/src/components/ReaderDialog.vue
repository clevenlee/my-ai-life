<template>
  <dialog ref="dlgRef" class="native-dialog reader-wide" closedby="any" aria-labelledby="reader-dlg-title" @close="onClose">
    <div class="dlg-head">
      <h1 id="reader-dlg-title">{{ title }}</h1>
      <div style="display:flex;gap:8px;">
        <button type="button" class="btn btn-sm" @click="rawMode = !rawMode">
          {{ rawMode ? '✨ Markdown 视图' : '📄 原文视图' }}
        </button>
        <button type="button" class="btn btn-sm btn-primary" @click="doCopy">📋 复制全文</button>
        <button type="button" class="btn btn-sm" autofocus @click="close">✕ 关闭</button>
      </div>
    </div>
    <div class="dlg-body" :class="rawMode ? 'pre-text' : 'md-container'">
      <MarkdownBlock v-if="open" :content="content" :raw-mode="rawMode" />
    </div>
  </dialog>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { attachDialogLightDismissFallback, copyToClipboard } from '../utils/format';
import MarkdownBlock from './MarkdownBlock.vue';

const props = defineProps<{
  open: boolean;
  title: string;
  content: string;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'toast', msg: string): void;
}>();

const dlgRef = ref<HTMLDialogElement | null>(null);
const rawMode = ref(false);
let cleanupFallback = () => {};

function syncOpen(isOpen: boolean) {
  const el = dlgRef.value;
  if (!el) return;
  if (isOpen && !el.open) {
    rawMode.value = false;
    el.showModal();
  } else if (!isOpen && el.open) {
    el.close();
  }
}

onMounted(() => {
  if (dlgRef.value) {
    cleanupFallback = attachDialogLightDismissFallback(dlgRef.value);
  }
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

async function doCopy() {
  const ok = await copyToClipboard(props.content);
  emit('toast', ok ? '已复制全文到剪贴板' : '复制失败，请手动选取');
}
</script>
