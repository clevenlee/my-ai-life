<template>
  <div>
    <div class="subbar">
      <div class="subbar-row">
        <button class="btn" @click="navCollapsed = !navCollapsed">
          {{ navCollapsed ? '▶ 展开导航' : '◀ 收起导航' }}
        </button>
        <select v-model="repoFilter" class="ctrl">
          <option value="all">全部项目</option>
          <option value="general">通用 / 跨项目</option>
          <option v-for="r in repos" :key="r.id" :value="r.id">{{ r.label }}</option>
        </select>
        <select v-model="categoryFilter" class="ctrl">
          <option value="all">全部分类</option>
          <option v-for="cat in categories" :key="cat" :value="cat">{{ cat }}</option>
        </select>
        <select v-model="sourceFilter" class="ctrl">
          <option value="all">全部来源</option>
          <option value="timeline">来自开发记录</option>
          <option value="prompt_case">来自优秀提示词</option>
          <option value="custom">手动新建</option>
        </select>
        <input v-model="searchText" class="ctrl ctrl-search" type="text" placeholder="搜索收藏标题 / 标签 / 备注 / 正文..." />
        <button v-if="!trainingMode" class="btn btn-primary" style="margin-left:auto;" @click="openNewCustom">
          + 新建收藏提示词
        </button>
      </div>
    </div>

    <div class="split-shell">
      <aside class="left-nav" :class="{ collapsed: navCollapsed }">
        <div class="left-nav-head">
          <span>⭐ 我的提示词收藏夹</span>
          <span>{{ filtered.length }} / {{ items.length }} 条</span>
        </div>
        <div v-if="!filtered.length" style="padding:20px;font-size:12px;color:var(--subtle);text-align:center;">
          暂无收藏。你可以在「📋 开发记录」或「✨ 优秀提示词」点击 ☆ 收藏，或直接新建。
        </div>
        <button
          v-for="item in filtered"
          :key="item.id"
          class="nav-item"
          :class="{ active: activeId === item.id }"
          @click="scrollToFav(item.id)"
        >
          <div class="nav-meta">
            <span class="repo-badge" :class="`repo-${item.repo}`">{{ item.repo }}</span>
            <span class="badge b-gold">{{ item.category }}</span>
            <span class="badge b-muted">{{ sourceLabel(item.sourceType) }}</span>
          </div>
          <div style="font-size:13px;font-weight:700;color:var(--text);margin-bottom:3px;line-height:1.35;">{{ item.title }}</div>
          <div class="nav-text" style="font-size:12px;color:var(--muted);">
            {{ item.note || item.improvedText || item.promptText }}
          </div>
        </button>
      </aside>

      <section class="right-pane">
        <div v-if="loading" class="empty-state">⏳ 正在从 SQLite 读取个人提示词收藏...</div>
        <div v-else-if="!filtered.length" class="empty-state">
          <div style="font-size:16px;font-weight:700;color:var(--text);margin-bottom:8px;">⭐ 提示词收藏夹还是空的</div>
          <p style="margin:0 0 14px;font-size:13px;">
            浏览「📋 开发记录」或「✨ 优秀提示词」时，点击任意提示词右上角的 <strong>「☆ 收藏」</strong> 即可永久保存到本机 SQLite 数据库；也可以直接沉淀自己的日常模板。
          </p>
          <button v-if="!trainingMode" class="btn btn-primary" @click="openNewCustom">+ 立即新建第一条收藏</button>
        </div>

        <article
          v-for="item in filtered"
          :id="`fav-${item.id}`"
          :key="item.id"
          class="prompt-card"
          :class="{ flash: flashedId === item.id }"
        >
          <div class="prompt-card-head fav-head">
            <div>
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:5px;">
                <span class="repo-badge" :class="`repo-${item.repo}`">📦 {{ item.repo }}</span>
                <span class="badge b-gold">⭐ {{ item.category }}</span>
                <span class="badge b-muted">{{ sourceLabel(item.sourceType) }}</span>
                <span v-for="t in item.tags" :key="t" class="badge b-codex">#{{ t }}</span>
                <span style="font-size:11px;color:var(--subtle);">更新于 {{ item.updatedAt }}</span>
              </div>
              <h3 style="margin:0;font-size:16px;font-weight:800;color:var(--text);">{{ item.title }}</h3>
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              <button
                v-if="item.sourceType === 'timeline' && item.sourceId"
                class="btn btn-sm"
                @click="$emit('jump-anchor', { week: item.isoWeek || undefined, anchorId: item.sourceId })"
              >
                📍 跳回原对话
              </button>
              <button v-if="!trainingMode" class="btn btn-sm" @click="promoteToPromptCase(item)">✨ 选入优秀提示词</button>
              <button v-if="!trainingMode" class="btn btn-sm" @click="editItem(item)">✏️ 编辑备注/优化版</button>
              <button v-if="!trainingMode" class="btn btn-sm btn-danger" @click="$emit('remove-favorite', item.id)">🗑️ 取消收藏</button>
            </div>
          </div>

          <div class="prompt-card-body">
            <div v-if="item.note" class="outcome-box">
              <strong>📝 个人心得与备注：</strong>{{ item.note }}
            </div>

            <div v-if="item.improvedText" class="msg-box gold-box">
              <div class="msg-head">
                <span>✨ 精炼 / 黄金复用版（推荐直接复制）</span>
                <div class="msg-actions">
                  <span>{{ fmtChars(item.improvedText.length) }}</span>
                  <button class="btn btn-sm btn-primary" @click="doCopy(item.improvedText)">📋 复制复用版</button>
                  <button class="btn btn-sm" @click="$emit('open-reader', { title: `复用版：${item.title}`, content: item.improvedText })">⛶ 全屏</button>
                </div>
              </div>
              <div class="msg-content clamped">{{ item.improvedText }}</div>
            </div>

            <div class="msg-box prompt-box">
              <div class="msg-head">
                <span>📄 原始提示词正文</span>
                <div class="msg-actions">
                  <span>{{ fmtChars(item.promptText.length) }}</span>
                  <button class="btn btn-sm" @click="doCopy(item.promptText)">📋 复制原稿</button>
                  <button class="btn btn-sm" @click="$emit('open-reader', { title: item.title, content: item.promptText })">⛶ 全屏</button>
                </div>
              </div>
              <div class="msg-content clamped">{{ item.promptText }}</div>
            </div>
          </div>
        </article>
      </section>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { ProjectMeta, PromptFavoriteItem } from '@my-ai-life/shared';
import { api } from '../api/client';
import { copyToClipboard, errMsg, fmtChars, isAbortError } from '../utils/format';
import type { FavoriteDraft } from './FavoriteModal.vue';
import type { PromptCaseDraft } from './PromptCaseModal.vue';

const props = defineProps<{
  repos: ProjectMeta[];
  trainingMode: boolean;
  refreshTick: number;
  favTick: number;
  active: boolean;
}>();

const emit = defineEmits<{
  (e: 'open-reader', payload: { title: string; content: string }): void;
  (e: 'open-favorite-modal', draft: FavoriteDraft): void;
  (e: 'open-prompt-case-modal', draft: PromptCaseDraft): void;
  (e: 'remove-favorite', favId: string): void;
  (e: 'jump-anchor', payload: { week?: string; anchorId: string }): void;
  (e: 'toast', msg: string): void;
}>();

const loading = ref(false);
const items = ref<PromptFavoriteItem[]>([]);
const navCollapsed = ref(false);
const repoFilter = ref('all');
const categoryFilter = ref('all');
const sourceFilter = ref('all');
const searchText = ref('');
const activeId = ref('');
const flashedId = ref('');

const categories = computed(() => [...new Set(items.value.map((i) => i.category).filter(Boolean))]);

const filtered = computed(() => {
  const q = searchText.value.trim().toLowerCase();
  return items.value.filter((i) => {
    if (repoFilter.value !== 'all' && i.repo !== repoFilter.value) return false;
    if (categoryFilter.value !== 'all' && i.category !== categoryFilter.value) return false;
    if (sourceFilter.value !== 'all' && i.sourceType !== sourceFilter.value) return false;
    if (q) {
      const hay = `${i.title} ${i.repo} ${i.category} ${i.tags.join(' ')} ${i.promptText} ${i.improvedText} ${i.note}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
});

function sourceLabel(t: PromptFavoriteItem['sourceType']) {
  if (t === 'timeline') return '开发记录';
  if (t === 'prompt_case') return '优秀提示词';
  return '手动新建';
}

let reqSeq = 0;
let abortCtrl: AbortController | null = null;
let flashTimer: ReturnType<typeof setTimeout> | null = null;
let dirty = false;

function markDirty() {
  reqSeq += 1;
  abortCtrl?.abort();
  loading.value = false;
  dirty = true;
}

async function loadFavorites() {
  abortCtrl?.abort();
  abortCtrl = new AbortController();
  const seq = ++reqSeq;
  dirty = false;
  loading.value = true;
  try {
    const res = await api.getFavorites(undefined, abortCtrl.signal);
    if (seq !== reqSeq) return;
    items.value = res.items;
    if (!activeId.value && items.value.length) activeId.value = items.value[0].id;
  } catch (err) {
    if (isAbortError(err) || seq !== reqSeq) return;
    dirty = true;
    emit('toast', `加载个人收藏失败：${errMsg(err)}`);
  } finally {
    if (seq === reqSeq) loading.value = false;
  }
}

function scrollToFav(id: string) {
  activeId.value = id;
  const el = document.getElementById(`fav-${id}`);
  if (el) {
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    flashedId.value = id;
    if (flashTimer) clearTimeout(flashTimer);
    flashTimer = setTimeout(() => {
      if (flashedId.value === id) flashedId.value = '';
    }, 1200);
  }
}

function openNewCustom() {
  emit('open-favorite-modal', {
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
}

function promoteToPromptCase(item: PromptFavoriteItem) {
  emit('open-prompt-case-modal', {
    tags: [],
    repo: item.repo || 'general',
    isoWeek: item.isoWeek || '',
    anchorId: item.sourceType === 'timeline' && item.sourceId ? item.sourceId : '',
    time: item.updatedAt.slice(0, 16),
    title: item.title,
    summary: item.note || item.title,
    highlights: item.tags.length ? [`标签：${item.tags.join(' / ')}`] : [],
    originalPrompt: item.promptText,
    outcome: item.note || '',
    // Never auto-copy original prompt when improvedText is empty
    improvedPrompt: item.improvedText || '',
    attachments: [],
  });
}

function editItem(item: PromptFavoriteItem) {
  emit('open-favorite-modal', {
    id: item.id,
    sourceType: item.sourceType,
    sourceId: item.sourceId,
    repo: item.repo,
    isoWeek: item.isoWeek,
    category: item.category,
    tags: [...item.tags],
    title: item.title,
    promptText: item.promptText,
    improvedText: item.improvedText,
    note: item.note,
  });
}

async function doCopy(text: string) {
  const ok = await copyToClipboard(text);
  emit('toast', ok ? '已复制到剪贴板' : '复制失败');
}

onMounted(() => {
  if (props.active) loadFavorites();
  else dirty = true;
});

onBeforeUnmount(() => {
  abortCtrl?.abort();
  if (flashTimer) clearTimeout(flashTimer);
});

watch(
  () => [props.refreshTick, props.favTick],
  () => {
    if (props.active) loadFavorites();
    else markDirty();
  },
);

watch(
  () => props.active,
  (isActive) => {
    if (isActive && dirty) loadFavorites();
  },
);
</script>
