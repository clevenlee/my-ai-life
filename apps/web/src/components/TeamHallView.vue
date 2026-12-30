<template>
  <div>
    <div class="subbar">
      <div class="subbar-row">
        <button class="btn" @click="navCollapsed = !navCollapsed">
          {{ navCollapsed ? '▶ 展开导航' : '◀ 收起导航' }}
        </button>

        <select v-model="tagFilter" class="ctrl">
          <option value="all">全部标签（场景 / 平台）</option>
          <optgroup label="🎯 场景分类">
            <option v-for="t in scenarioTags" :key="t.id" :value="t.name">{{ t.name }}{{ !t.enabled ? ' (已禁用)' : '' }}</option>
          </optgroup>
          <optgroup label="🤖 平台 / Harness">
            <option v-for="t in harnessTags" :key="t.id" :value="t.name">{{ t.name }}{{ !t.enabled ? ' (已禁用)' : '' }}</option>
          </optgroup>
        </select>

        <select v-model="starFilter" class="ctrl">
          <option :value="0">全部星级</option>
          <option :value="5">★★★★★ 5星精选</option>
          <option :value="4">★★★★☆ 4星及以上</option>
          <option :value="3">★★★☆☆ 3星及以上</option>
        </select>

        <select v-model="authorFilter" class="ctrl">
          <option value="all">全部提交人</option>
          <option v-for="a in authors" :key="a" :value="a">👤 {{ a }}</option>
        </select>

        <input v-model="searchText" class="ctrl ctrl-search" type="text" placeholder="搜索团队黄金提示词 / 场景 / 提交人..." />

        <label class="toggle-lbl" style="background:#fffbeb;border-color:#fde68a;color:#92400e;">
          <input v-model="onlyFavorites" type="checkbox" />
          ⭐ 仅看已收藏
        </label>

        <span style="margin-left:auto;font-size:12px;color:var(--subtle);">
          🏆 全员共享 · 共 {{ filtered.length }} 条上榜
        </span>
      </div>
    </div>

    <div class="split-shell">
      <aside class="left-nav" :class="{ collapsed: navCollapsed }">
        <div class="left-nav-head">
          <span>🏆 团队黄金提示词榜</span>
          <span>{{ filtered.length }} / {{ cases.length }} 条</span>
        </div>
        <div v-if="!filtered.length" style="padding:18px;font-size:12px;color:var(--subtle);text-align:center;">
          暂无上榜提示词。可在「✨ 优秀提示词」中点击「🏆 申请上榜」，经管理员评星确认后全员可见。
        </div>
        <button
          v-for="c in filtered"
          :key="c.id"
          class="nav-item"
          :class="{ active: activeId === c.id }"
          @click="scrollToCase(c.id)"
        >
          <div class="nav-meta">
            <span class="star-badge">{{ '★'.repeat(c.hallStars) }}</span>
            <span class="badge b-muted">👤 {{ c.ownerDisplayName || c.ownerUsername || '成员' }}</span>
            <span v-for="t in c.tags.slice(0, 1)" :key="t" class="badge b-codex">{{ t }}</span>
            <span v-if="c.favoriteId" class="badge b-gold">⭐</span>
          </div>
          <div style="font-size:13px;font-weight:700;color:var(--text);margin-bottom:3px;line-height:1.35;">
            {{ c.title }}
          </div>
          <div class="nav-text" style="font-size:12px;color:var(--muted);">{{ c.summary }}</div>
        </button>
      </aside>

      <section class="right-pane">
        <div v-if="loading" class="empty-state">⏳ 正在加载团队黄金提示词榜...</div>
        <div v-else-if="!filtered.length" class="empty-state">
          <div style="font-size:16px;font-weight:800;color:var(--text);margin-bottom:8px;">🏆 团队黄金提示词榜虚位以待</div>
          <p style="margin:0;font-size:13px;">
            每位成员都可以在自己的「✨ 优秀提示词」页面中点击 <strong>「🏆 申请上榜」</strong>（支持来自开发记录或纯手动编写），管理员确认并评星级后将在此全员共享。
          </p>
        </div>

        <article
          v-for="c in filtered"
          :id="`hall-${c.id}`"
          :key="c.id"
          class="prompt-card hall-card"
          :class="{ flash: flashedId === c.id }"
        >
          <div class="prompt-card-head hall-head">
            <div style="min-width:0;flex:1;">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:6px;">
                <span class="star-badge-lg" :title="`${c.hallStars} 星推荐`">
                  {{ '★'.repeat(c.hallStars) }}{{ '☆'.repeat(Math.max(0, 5 - c.hallStars)) }} {{ c.hallStars }}星
                </span>
                <span class="badge b-good">👤 提交人：{{ c.ownerDisplayName || c.ownerUsername || '团队成员' }}</span>
                <span class="repo-badge" :class="`repo-${c.repo}`">
                  📦 {{ c.repo === 'general' ? '通用场景' : c.repo }}
                </span>
                <span v-for="t in c.tags" :key="t" class="badge b-codex">{{ t }}</span>
                <span class="badge b-muted">📅 上榜于 {{ (c.hallReviewedAt || c.time).slice(0, 16) }}</span>
              </div>
              <h3 style="margin:0;font-size:16.5px;font-weight:800;color:var(--text);">{{ c.title }}</h3>
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              <button
                class="btn btn-sm btn-fav"
                :class="{ active: Boolean(c.favoriteId) }"
                @click="onFavoriteClick(c)"
              >
                {{ c.favoriteId ? '★ 已收藏' : '☆ 收藏到我的提示词库' }}
              </button>
            </div>
          </div>

          <div class="prompt-card-body">
            <div v-if="c.hallReviewNote" class="callout callout-gold" style="margin:0;padding:8px 12px;font-size:12.5px;">
              🏅 <strong>管理员推荐评语（{{ c.hallReviewedBy || '管理员' }}）：</strong>{{ c.hallReviewNote }}
            </div>

            <div v-if="c.highlights.length" class="highlights-box">
              <strong>🌟 核心亮点：</strong>
              <ul>
                <li v-for="(h, i) in c.highlights" :key="i">{{ h }}</li>
              </ul>
            </div>

            <!-- Original Prompt (Markdown) -->
            <div class="msg-box prompt-box">
              <div class="msg-head">
                <span>📝 提示词正文</span>
                <div class="msg-actions">
                  <span>{{ fmtChars(c.originalPrompt.length) }}</span>
                  <button class="btn btn-sm" @click="rawOrig[c.id] = !rawOrig[c.id]">
                    {{ rawOrig[c.id] ? '✨ MD 视图' : '📄 原文' }}
                  </button>
                  <button v-if="c.originalPrompt.length > 520" class="btn btn-sm" @click="expOrig[c.id] = !expOrig[c.id]">
                    {{ expOrig[c.id] ? '▲ 收起' : '▼ 展开全部' }}
                  </button>
                  <button class="btn btn-sm btn-primary" @click="doCopy(c.originalPrompt)">📋 复制</button>
                  <button class="btn btn-sm" @click="$emit('open-reader', { title: c.title, content: c.originalPrompt })">⛶ 全屏</button>
                </div>
              </div>
              <div class="msg-content md-container" :class="c.originalPrompt.length > 520 ? (expOrig[c.id] ? 'expanded' : 'clamped') : ''">
                <MarkdownBlock :content="c.originalPrompt" :raw-mode="Boolean(rawOrig[c.id])" />
              </div>
            </div>

            <div v-if="c.outcome" class="outcome-box"><strong>🎯 实效复盘：</strong>{{ c.outcome }}</div>

            <!-- Improved Prompt: ONLY shown when non-empty! -->
            <div v-if="c.improvedPrompt && c.improvedPrompt.trim()" class="msg-box gold-box">
              <div class="msg-head">
                <span>✨ 改进版黄金提示词（可直接复用）</span>
                <div class="msg-actions">
                  <span>{{ fmtChars(c.improvedPrompt.length) }}</span>
                  <button class="btn btn-sm" @click="rawImp[c.id] = !rawImp[c.id]">
                    {{ rawImp[c.id] ? '✨ MD 视图' : '📄 原文' }}
                  </button>
                  <button v-if="c.improvedPrompt.length > 680" class="btn btn-sm" @click="expImp[c.id] = !expImp[c.id]">
                    {{ expImp[c.id] ? '▲ 收起' : '▼ 展开全部' }}
                  </button>
                  <button class="btn btn-sm btn-primary" @click="doCopy(c.improvedPrompt)">📋 复制黄金模板</button>
                  <button class="btn btn-sm" @click="$emit('open-reader', { title: `黄金模板：${c.title}`, content: c.improvedPrompt })">⛶ 全屏</button>
                </div>
              </div>
              <div class="msg-content md-container" :class="c.improvedPrompt.length > 680 ? (expImp[c.id] ? 'expanded' : 'clamped') : ''">
                <MarkdownBlock :content="c.improvedPrompt" :raw-mode="Boolean(rawImp[c.id])" />
              </div>
            </div>

            <!-- Inline Images & Downloadable Attachments -->
            <AttachmentGallery v-if="c.attachments?.length" :attachments="c.attachments" />
          </div>
        </article>
      </section>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import type { PromptCaseItem, PromptTagItem } from '@my-ai-life/shared';
import { api } from '../api/client';
import { copyToClipboard, errMsg, fmtChars, isAbortError } from '../utils/format';
import AttachmentGallery from './AttachmentGallery.vue';
import type { FavoriteDraft } from './FavoriteModal.vue';
import MarkdownBlock from './MarkdownBlock.vue';

const allTags = ref<PromptTagItem[]>([]);
const scenarioTags = computed(() => allTags.value.filter((t) => t.groupType === 'scenario'));
const harnessTags = computed(() => allTags.value.filter((t) => t.groupType === 'harness'));

async function loadTags() {
  try {
    const res = await api.getPromptTags(true);
    allTags.value = res.items;
  } catch {
    // ignore
  }
}

const props = defineProps<{
  refreshTick: number;
  favTick: number;
  active: boolean;
}>();

const emit = defineEmits<{
  (e: 'open-reader', payload: { title: string; content: string }): void;
  (e: 'open-favorite-modal', draft: FavoriteDraft): void;
  (e: 'remove-favorite', favId: string): void;
  (e: 'toast', msg: string): void;
}>();

const loading = ref(false);
const cases = ref<PromptCaseItem[]>([]);
const navCollapsed = ref(typeof window !== 'undefined' && window.innerWidth <= 960);
const tagFilter = ref('all');
const starFilter = ref(0);
const authorFilter = ref('all');
const searchText = ref('');
const onlyFavorites = ref(false);
const activeId = ref('');
const flashedId = ref('');
const expOrig = reactive<Record<string, boolean>>({});
const expImp = reactive<Record<string, boolean>>({});
const rawOrig = reactive<Record<string, boolean>>({});
const rawImp = reactive<Record<string, boolean>>({});

const authors = computed(() =>
  [...new Set(cases.value.map((c) => c.ownerDisplayName || c.ownerUsername || '').filter(Boolean))].sort(),
);

const filtered = computed(() => {
  const q = searchText.value.trim().toLowerCase();
  return cases.value.filter((c) => {
    if (tagFilter.value !== 'all' && !c.tags.includes(tagFilter.value) && c.tag !== tagFilter.value) return false;
    if (starFilter.value > 0 && c.hallStars < starFilter.value) return false;
    const authorName = c.ownerDisplayName || c.ownerUsername || '';
    if (authorFilter.value !== 'all' && authorName !== authorFilter.value) return false;
    if (onlyFavorites.value && !c.favoriteId) return false;
    if (q) {
      const hay = `${authorName} ${c.repo} ${c.tags.join(' ')} ${c.title} ${c.summary} ${c.originalPrompt} ${c.improvedPrompt} ${c.hallReviewNote}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
});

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

async function loadHall() {
  abortCtrl?.abort();
  abortCtrl = new AbortController();
  const seq = ++reqSeq;
  dirty = false;
  loading.value = true;
  try {
    const res = await api.getTeamHallPrompts(abortCtrl.signal);
    if (seq !== reqSeq) return;
    cases.value = res.items;
    activeId.value = cases.value[0]?.id || '';
  } catch (err) {
    if (isAbortError(err) || seq !== reqSeq) return;
    dirty = true;
    emit('toast', `加载团队黄金榜失败：${errMsg(err)}`);
  } finally {
    if (seq === reqSeq) loading.value = false;
  }
}

function scrollToCase(id: string) {
  activeId.value = id;
  if (typeof window !== 'undefined' && window.innerWidth <= 960) {
    navCollapsed.value = true;
  }
  const el = document.getElementById(`hall-${id}`);
  if (el) {
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    flashedId.value = id;
    if (flashTimer) clearTimeout(flashTimer);
    flashTimer = setTimeout(() => {
      if (flashedId.value === id) flashedId.value = '';
    }, 1200);
  }
}

async function doCopy(text: string) {
  const ok = await copyToClipboard(text);
  emit('toast', ok ? '已复制到剪贴板' : '复制失败');
}

function onFavoriteClick(c: PromptCaseItem) {
  if (c.favoriteId) {
    emit('remove-favorite', c.favoriteId);
    return;
  }
  emit('open-favorite-modal', {
    sourceOwnerId: c.ownerUserId,
    sourceType: 'prompt_case',
    sourceId: c.id,
    repo: c.repo,
    isoWeek: null,
    category: c.tags[0] || '团队黄金榜',
    tags: c.tags.length ? [...c.tags] : ['团队黄金榜'],
    title: c.title,
    promptText: c.originalPrompt,
    improvedText: c.improvedPrompt,
    note: c.hallReviewNote || c.outcome || `收藏自团队黄金榜（${c.ownerDisplayName || '同事'} · ${c.hallStars}★）`,
  });
}

onMounted(() => {
  loadTags();
  if (props.active) loadHall();
  else dirty = true;
});

onBeforeUnmount(() => {
  abortCtrl?.abort();
  if (flashTimer) clearTimeout(flashTimer);
});

watch(
  () => [props.refreshTick, props.favTick],
  () => {
    if (props.active) loadHall();
    else markDirty();
  },
);

watch(
  () => props.active,
  (isActive) => {
    if (isActive && dirty) loadHall();
  },
);
</script>
