<template>
  <div>
    <div class="subbar">
      <div class="subbar-row">
        <button class="btn" @click="navCollapsed = !navCollapsed">
          {{ navCollapsed ? '▶ 展开导航' : '◀ 收起导航' }}
        </button>
        <select v-model="repoFilter" class="ctrl">
          <option value="all">全部 {{ repos.length }} 个项目</option>
          <option v-for="r in repos" :key="r.id" :value="r.id">{{ r.label }} ({{ r.promptCases }}组)</option>
        </select>
        <select v-model="tagFilter" class="ctrl">
          <option value="all">全部场景分类</option>
          <option v-for="t in tags" :key="t" :value="t">{{ t }}</option>
        </select>
        <input v-model="searchText" class="ctrl ctrl-search" type="text" placeholder="搜索提示词 / 修正记录 / 黄金模板..." />
        <label class="toggle-lbl" style="background:#fffbeb;border-color:#fde68a;color:#92400e;">
          <input v-model="onlyFavorites" type="checkbox" />
          ⭐ 仅看已收藏
        </label>
        <span class="badge b-good" style="margin-left:auto;">🔒 增量叠加：已收录案例自动锁定不重算</span>
      </div>
    </div>

    <div class="split-shell">
      <aside class="left-nav" :class="{ collapsed: navCollapsed }">
        <div class="left-nav-head">
          <span>跨项目优秀提示词目录</span>
          <span>{{ filtered.length }} / {{ cases.length }} 组</span>
        </div>
        <div v-if="!filtered.length" style="padding:18px;font-size:12px;color:var(--subtle);text-align:center;">
          无匹配提示词案例
        </div>
        <button
          v-for="c in filtered"
          :key="c.id"
          class="nav-item"
          :class="{ active: activeId === c.id }"
          @click="scrollToCase(c.id)"
        >
          <div class="nav-meta">
            <span class="repo-badge" :class="`repo-${c.repo}`">📦 {{ c.repo }}</span>
            <span class="badge b-codex">{{ c.tag }}</span>
            <span v-if="c.favoriteId" class="badge b-gold">⭐ 已收藏</span>
          </div>
          <div style="font-size:13px;font-weight:700;color:var(--text);margin-bottom:3px;line-height:1.35;">{{ c.title }}</div>
          <div class="nav-text" style="font-size:12px;color:var(--muted);">{{ c.summary }}</div>
        </button>
      </aside>

      <section class="right-pane">
        <div v-if="loading" class="empty-state">⏳ 正在加载优秀提示词库...</div>
        <div v-else-if="!filtered.length" class="empty-state">当前筛选条件下暂无提示词案例。</div>

        <article
          v-for="c in filtered"
          :id="`pr-${c.id}`"
          :key="c.id"
          class="prompt-card"
          :class="{ flash: flashedId === c.id }"
        >
          <div class="prompt-card-head">
            <div>
              <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;margin-bottom:5px;">
                <span class="repo-badge" :class="`repo-${c.repo}`">📦 项目：{{ c.repo }}</span>
                <span class="badge b-codex">{{ c.tag }}</span>
                <span class="badge b-muted">🕒 {{ c.time }}</span>
                <span class="badge b-good">🔒 {{ c.curatedBatch === '2026-12-18-initial' ? '首期已锁定' : '全量增量收录' }}</span>
              </div>
              <h3 style="margin:0;font-size:16px;font-weight:800;color:var(--text);">{{ c.title }}</h3>
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              <button
                class="btn btn-sm btn-fav"
                :class="{ active: Boolean(c.favoriteId) }"
                @click="onFavoriteClick(c)"
              >
                {{ c.favoriteId ? '★ 已收藏' : '☆ 收藏到我的提示词库' }}
              </button>
              <button
                v-if="c.anchorId"
                class="btn btn-sm"
                @click="$emit('jump-anchor', { week: c.isoWeek || '2026-W51', anchorId: c.anchorId })"
              >
                📍 跳回开发记录 ({{ c.isoWeek }})
              </button>
            </div>
          </div>

          <div class="prompt-card-body">
            <div class="highlights-box">
              <strong>🌟 为什么这组提示词值得团队学习：</strong>
              <ul>
                <li v-for="(h, i) in c.highlights" :key="i">{{ h }}</li>
              </ul>
            </div>

            <div class="msg-box prompt-box">
              <div class="msg-head">
                <span>📝 人类原始提示词（Verbatim 原稿）</span>
                <div class="msg-actions">
                  <span>{{ fmtChars(c.originalPrompt.length) }}</span>
                  <button v-if="c.originalPrompt.length > 520" class="btn btn-sm" @click="expOrig[c.id] = !expOrig[c.id]">
                    {{ expOrig[c.id] ? '▲ 收起' : '▼ 展开全部' }}
                  </button>
                  <button class="btn btn-sm" @click="doCopy(c.originalPrompt)">📋 复制</button>
                  <button class="btn btn-sm" @click="$emit('open-reader', { title: `原稿：${c.title}`, content: c.originalPrompt })">⛶ 全屏</button>
                </div>
              </div>
              <div class="msg-content" :class="c.originalPrompt.length > 520 ? (expOrig[c.id] ? 'expanded' : 'clamped') : ''">
                {{ c.originalPrompt }}
              </div>
            </div>

            <div class="corrections-box">
              <strong>🔧 后续真实人工修正与踩坑演进：</strong>
              <div v-for="(cr, i) in c.corrections" :key="i" class="corr-item">
                <span style="font-weight:700;margin-right:6px;">[{{ cr.time }}]</span>{{ cr.text }}
              </div>
            </div>

            <div class="outcome-box"><strong>🎯 实效复盘：</strong>{{ c.outcome }}</div>

            <div class="msg-box gold-box">
              <div class="msg-head">
                <span>✨ 结合实效与修正沉淀的「改进版黄金提示词」（可直接复用）</span>
                <div class="msg-actions">
                  <span>{{ fmtChars(c.improvedPrompt.length) }}</span>
                  <button v-if="c.improvedPrompt.length > 680" class="btn btn-sm" @click="expImp[c.id] = !expImp[c.id]">
                    {{ expImp[c.id] ? '▲ 收起' : '▼ 展开全部' }}
                  </button>
                  <button class="btn btn-sm btn-primary" @click="doCopy(c.improvedPrompt)">📋 复制黄金模板</button>
                  <button class="btn btn-sm" @click="$emit('open-reader', { title: `黄金模板：${c.title}`, content: c.improvedPrompt })">⛶ 全屏</button>
                </div>
              </div>
              <div class="msg-content" :class="c.improvedPrompt.length > 680 ? (expImp[c.id] ? 'expanded' : 'clamped') : ''">
                {{ c.improvedPrompt }}
              </div>
              <div class="msg-foot">
                <span>{{ fmtChars(c.improvedPrompt.length) }} · 适用项目：{{ c.repo }}</span>
                <div class="msg-actions">
                  <button v-if="c.improvedPrompt.length > 680" class="btn btn-sm" @click="expImp[c.id] = !expImp[c.id]">
                    {{ expImp[c.id] ? '▲ 收起' : '▼ 展开全部' }}
                  </button>
                  <button class="btn btn-sm" @click="doCopy(c.improvedPrompt)">📋 复制</button>
                  <button class="btn btn-sm" @click="$emit('open-reader', { title: `黄金模板：${c.title}`, content: c.improvedPrompt })">⛶ 全屏</button>
                </div>
              </div>
            </div>
          </div>
        </article>
      </section>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue';
import type { ProjectMeta, PromptCaseItem } from '@my-ai-life/shared';
import { api } from '../api/client';
import { copyToClipboard, fmtChars } from '../utils/format';
import type { FavoriteDraft } from './FavoriteModal.vue';

const props = defineProps<{
  ownerId: string;
  repos: ProjectMeta[];
  refreshTick: number;
}>();

const emit = defineEmits<{
  (e: 'open-reader', payload: { title: string; content: string }): void;
  (e: 'open-favorite-modal', draft: FavoriteDraft): void;
  (e: 'remove-favorite', favId: string): void;
  (e: 'jump-anchor', payload: { week: string; anchorId: string }): void;
  (e: 'toast', msg: string): void;
}>();

const loading = ref(false);
const cases = ref<PromptCaseItem[]>([]);
const navCollapsed = ref(false);
const repoFilter = ref('all');
const tagFilter = ref('all');
const searchText = ref('');
const onlyFavorites = ref(false);
const activeId = ref('');
const flashedId = ref('');
const expOrig = reactive<Record<string, boolean>>({});
const expImp = reactive<Record<string, boolean>>({});

const tags = computed(() => [...new Set(cases.value.map((c) => c.tag).filter(Boolean))]);

const filtered = computed(() => {
  const q = searchText.value.trim().toLowerCase();
  return cases.value.filter((c) => {
    if (repoFilter.value !== 'all' && c.repo !== repoFilter.value) return false;
    if (tagFilter.value !== 'all' && c.tag !== tagFilter.value) return false;
    if (onlyFavorites.value && !c.favoriteId) return false;
    if (q) {
      const hay = `${c.repo} ${c.tag} ${c.title} ${c.summary} ${c.originalPrompt} ${c.improvedPrompt} ${c.outcome}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
});

async function loadCases() {
  loading.value = true;
  try {
    const res = await api.getPromptCases(props.ownerId);
    cases.value = res.items;
    activeId.value = cases.value[0]?.id || '';
  } finally {
    loading.value = false;
  }
}

function scrollToCase(id: string) {
  activeId.value = id;
  const el = document.getElementById(`pr-${id}`);
  if (el) {
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    flashedId.value = id;
    setTimeout(() => {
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
    sourceOwnerId: props.ownerId,
    sourceType: 'prompt_case',
    sourceId: c.id,
    repo: c.repo,
    isoWeek: c.isoWeek,
    category: c.tag || '优秀提示词',
    tags: [c.repo, c.tag],
    title: c.title,
    promptText: c.originalPrompt,
    improvedText: c.improvedPrompt,
    note: c.outcome,
  });
}

onMounted(loadCases);
watch(() => [props.refreshTick, props.ownerId], loadCases);
</script>
