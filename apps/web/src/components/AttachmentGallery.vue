<template>
  <div v-if="attachments.length" class="att-section">
    <!-- Inline Image Grid -->
    <div v-if="images.length" class="att-img-grid">
      <figure v-for="img in images" :key="img.id" class="att-img-card" @click="openLightbox(img)">
        <img :src="attachmentAuthUrl(img.url)" :alt="img.name" loading="lazy" />
        <figcaption :title="img.name">{{ img.name }}</figcaption>
      </figure>
    </div>

    <!-- Non-Image File Chips -->
    <div v-if="files.length" class="att-file-list">
      <a
        v-for="f in files"
        :key="f.id"
        class="att-file-chip"
        :href="attachmentAuthUrl(f.url)"
        :download="f.name"
      >
        <span>📎 {{ f.name }}</span>
        <span class="att-size">{{ fmtSize(f.size) }}</span>
      </a>
    </div>

    <!-- Lightbox Native Dialog (content rendered on-demand when activeImg is set) -->
    <dialog ref="lbRef" class="native-dialog lightbox-dlg" closedby="any" @close="activeImg = null">
      <template v-if="activeImg">
        <div class="dlg-head">
          <h1 style="font-size:14px;">🖼️ {{ activeImg.name }}</h1>
          <div style="display:flex;gap:6px;">
            <a class="btn btn-sm" :href="attachmentAuthUrl(activeImg.url)" :download="activeImg.name">⬇️ 下载原图</a>
            <button type="button" class="btn btn-sm" @click="lbRef?.close()">✕ 关闭</button>
          </div>
        </div>
        <div class="dlg-body" style="display:flex;align-items:center;justify-content:center;background:#0f172a;padding:14px;">
          <img
            :src="attachmentAuthUrl(activeImg.url)"
            :alt="activeImg.name"
            style="max-width:100%;max-height:76vh;border-radius:8px;object-fit:contain;"
          />
        </div>
      </template>
    </dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import type { PromptAttachment } from '@my-ai-life/shared';
import { attachmentAuthUrl } from '../api/client';
import { attachDialogLightDismissFallback, fmtSize } from '../utils/format';

const props = defineProps<{
  attachments: PromptAttachment[];
}>();

const images = computed(() => props.attachments.filter((a) => a.isImage));
const files = computed(() => props.attachments.filter((a) => !a.isImage));

const lbRef = ref<HTMLDialogElement | null>(null);
const activeImg = ref<PromptAttachment | null>(null);
let cleanup = () => {};

function openLightbox(img: PromptAttachment) {
  activeImg.value = img;
  lbRef.value?.showModal();
}

onMounted(() => {
  if (lbRef.value) cleanup = attachDialogLightDismissFallback(lbRef.value);
});
onBeforeUnmount(() => cleanup());
</script>
