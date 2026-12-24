<template>
  <!-- eslint-disable-next-line vue/no-v-html -->
  <div v-if="!rawMode" class="md-body" v-html="rendered"></div>
  <div v-else class="md-raw">{{ content }}</div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { renderMarkdown } from '../utils/markdown';

const props = defineProps<{
  content: string;
  rawMode?: boolean;
}>();

const rendered = computed(() => renderMarkdown(props.content || ''));
</script>
