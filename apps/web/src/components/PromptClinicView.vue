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
        <button
          v-if="pendingRemoveCount > 0"
          class="btn btn-sm"
          style="background:#fffbeb;border-color:#f59e0b;color:#92400e;"
          @click="loadCases"
        >
          🔄 刷新列表（清理 {{ pendingRemoveCount }} 条已取消项）
        </button>
        <button
          v-if="isSelf && !trainingMode"
          class="btn btn-primary"
          style="margin-left:auto;"
          @click="openNewCase"
        >
          + 新建优秀提示词
        </button>
      </div>
    </div>

    <div class="split-shell">
      <aside class="left-nav" :class="{ collapsed: navCollapsed }">
        <div class="left-nav-head">
          <span>优秀提示词目录</span>
          <span>{{ filtered.length }} / {{ cases.length }} 组</span>
        </div>
        <div v-if="!filtered.length" style="padding:18px;font-size:12px;color:var(--subtle);text-align:center;">
          暂无优秀提示词。你可以在「📋 开发记录」或「⭐ 我的收藏」点击「✨ 选入优秀提示词」添加。
        </div>
        <button
          v-for="c in filtered"
          :key="c.id"
          class="nav-item"
          :class="{ active: activeId === c.id, minor: Boolean(pendingRemoved[c.id]) }"
          @click="scrollToCase(c.id)"
        >
          <div class="nav-meta">
            <span class="repo-badge" :class="`repo-${c.repo}`">📦 {{ c.repo }}</span>
            <span class="badge b-codex">{{ c.tag }}</span>
            <span v-if="pendingRemoved[c.id]" class="badge b-warn">已取消（刷新消失）</span>
            <span v-else-if="c.favoriteId" class="badge b-gold">⭐ 已收藏</span>
          </div>
          <div
            style="font-size:13px;font-weight:700;color:var(--text);margin-bottom:3px;line-height:1.35;"
            :style="pendingRemoved[c.id] ? 'text-decoration:line-through;opacity:.65;' : ''"
          >
            {{ c.title }}
          </div>
          <div class="nav-text" style="font-size:12px;color:var(--muted);">{{ c.summary }}</div>
        </button>
      </aside>

      <section class="right-pane">
        <div v-if="loading" class="empty-state">⏳ 正在加载优秀提示词库...</div>
        <div v-else-if="!filtered.length" class="empty-state">
          <div style="font-size:15px;font-weight:700;color:var(--text);margin-bottom:8px;">✨ 暂无优秀提示词案例</div>
          <p style="margin:0 0 12px;font-size:13px;">
            你可以在「📋 开发记录」或「⭐ 我的收藏」挑选自己的高质量提示词加入这里，分享给同事共同学习。
          </p>
          <button v-if="isSelf && !trainingMode" class="btn btn-primary" @click="openNewCase">+ 立即新建第一条</button>
        </div>

        <article
          v-for="c in filtered"
          :id="`pr-${c.id}`"
          :key="c.id"
          class="prompt-card"
          :class="{ flash: flashedId === c.id, 'minor-card': Boolean(pendingRemoved[c.id]) }"
          :style="pendingRemoved[c.id] ? 'border-color:#f59e0b;background:#fffbeb;' : ''"
        >
          <div class="prompt-card-head">
            <div>
              <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;margin-bottom:5px;">
                <span class="repo-badge" :class="`repo-${c.repo}`">📦 项目：{{ c.repo }}</span>
                <span class="badge b-codex">{{ c.tag }}</span>
                <span class="badge b-muted">🕒 {{ c.time }}</span>
                <span v-if="pendingRemoved[c.id]" class="badge b-warn">⚠️ 已取消选入（刷新页面后消失，可随时撤销）</span>
                <span v-else class="badge b-good">✨ 已选入分享</span>
              </div>
              <h3
                style="margin:0;font-size:16px;font-weight:800;color:var(--text);"
                :style="pendingRemoved[c.id] ? 'text-decoration:line-through;opacity:.7;' : ''"
              >
                {{ c.title }}
              </h3>
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              <template v-if="pendingRemoved[c.id]">
                <button class="btn btn-sm btn-primary" @click="undoRemove(c)">↩️ 撤销取消（重新选入）</button>
              </template>
              <template v-else>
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
                <button v-if="isSelf && !trainingMode" class="btn btn-sm" @click="editCase(c)">✏️ 编辑</button>
                <button v-if="isSelf && !trainingMode" class="btn btn-sm btn-danger" @click="askCancelCase(c)">
                  取消选入
                </button>
              </template>
            </div>
          </div>

          <div class="prompt-card-body">
            <div v-if="c.highlights.length" class="highlights-box">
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

            <div v-if="c.corrections.length" class="corrections-box">
              <strong>🔧 后续真实人工修正与踩坑演进：</strong>
              <div v-for="(cr, i) in c.corrections" :key="i" class="corr-item">
                <span style="font-weight:700;margin-right:6px;">[{{ cr.time }}]</span>{{ cr.text }}
              </div>
            </div>

            <div v-if="c.outcome" class="outcome-box"><strong>🎯 实效复盘：</strong>{{ c.outcome }}</div>

            <div class="msg-box gold-box">
              <div class="msg-head">
                <span>✨ 改进版黄金提示词（可直接复用）</span>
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

    <!-- Two-Step Confirmation Dialog for Canceling Selection -->
    <dialog ref="confirmDlgRef" class="native-dialog" style="width:min(480px,92vw);" closedby="any" aria-labelledby="cancel-pc-title" @close="confirmTarget = null">
      <div class="dlg-head">
        <h1 id="cancel-pc-title">⚠️ 二次确认：取消选入优秀提示词？</h1>
        <button type="button" class="btn btn-sm" @click="closeConfirm">✕</button>
      </div>
      <div class="dlg-body" style="font-size:13.5px;line-height:1.7;">
        <p style="margin:0 0 10px;">
          确定要将 <strong>「{{ confirmTarget?.title }}」</strong> 移出你的优秀提示词列表吗？
        </p>
        <div class="callout callout-blue" style="margin:0;font-size:12.5px;">
          💡 <strong>防误操作保护：</strong>确认取消后，当前页面仍会原地保留该卡片（标注「已取消选入」），<strong>刷新页面后才会彻底消失</strong>；刷新前你随时可点击「↩️ 撤销取消」一键恢复。
        </div>
      </div>
      <div class="dlg-foot">
        <button type="button" class="btn" autofocus @click="closeConfirm">保留（不取消）</button>
        <button type="button" class="btn btn-danger" :disabled="removing" @click="confirmCancelNow">
          {{ removing ? '处理中...' : '确认取消选入' }}
        </button>
      </div>
    </dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import type { ProjectMeta, PromptCaseItem } from '@my-ai-life/shared';
import { api } from '../api/client';
import { attachDialogLightDismissFallback, copyToClipboard, fmtChars } from '../utils/format';
import type { FavoriteDraft } from './FavoriteModal.vue';
import type { PromptCaseDraft } from './PromptCaseModal.vue';

const props = defineProps<{
  ownerId: string;
  isSelf: boolean;
  trainingMode: boolean;
  repos: ProjectMeta[];
  refreshTick: number;
}>();

const emit = defineEmits<{
  (e: 'open-reader', payload: { title: string; content: string }): void;
  (e: 'open-favorite-modal', draft: FavoriteDraft): void;
  (e: 'open-prompt-case-modal', draft: PromptCaseDraft): void;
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

// Soft-removed map: stays visible in DOM until page/list refresh!
const pendingRemoved = reactive<Record<string, boolean>>({});
const pendingRemoveCount = computed(() => Object.values(pendingRemoved).filter(Boolean).length);

const confirmDlgRef = ref<HTMLDialogElement | null>(null);
const confirmTarget = ref<PromptCaseItem | null>(null);
const removing = ref(false);
let cleanupConfirm = () => {};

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
    for (const k of Object.keys(pendingRemoved)) delete pendingRemoved[k];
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

function openNewCase() {
  emit('open-prompt-case-modal', {
    tag: '实战精选',
    repo: props.repos[0]?.id || 'general',
    isoWeek: '',
    anchorId: '',
    time: new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 16).replace('T', ' '),
    title: '',
    summary: '',
    highlights: [],
    originalPrompt: '',
    outcome: '',
    improvedPrompt: '',
  });
}

function editCase(c: PromptCaseItem) {
  emit('open-prompt-case-modal', {
    id: c.id,
    tag: c.tag,
    repo: c.repo,
    isoWeek: c.isoWeek,
    anchorId: c.anchorId,
    time: c.time,
    title: c.title,
    summary: c.summary,
    highlights: [...c.highlights],
    originalPrompt: c.originalPrompt,
    outcome: c.outcome,
    improvedPrompt: c.improvedPrompt,
  });
}

function askCancelCase(c: PromptCaseItem) {
  confirmTarget.value = c;
  confirmDlgRef.value?.showModal();
}

function closeConfirm() {
  confirmDlgRef.value?.close();
}

async function confirmCancelNow() {
  const target = confirmTarget.value;
  if (!target) return;
  removing.value = true;
  try {
    await api.deletePromptCase(target.id);
    // Keep card visible until page refresh so user can undo accidental clicks!
    pendingRemoved[target.id] = true;
    emit('toast', '⚠️ 已取消选入（刷新后将消失，刷新前可点击「撤销取消」恢复）');
    closeConfirm();
  } catch (err) {
    emit('toast', `取消选入失败：${err instanceof Error ? err.message : String(err)}`);
  } finally {
    removing.value = false;
  }
}

async function undoRemove(c: PromptCaseItem) {
  try {
    await api.savePromptCase({
      id: c.id,
      curatedBatch: c.curatedBatch || 'user-curated',
      tag: c.tag,
      repo: c.repo,
      isoWeek: c.isoWeek,
      anchorId: c.anchorId,
      time: c.time,
      title: c.title,
      summary: c.summary,
      highlights: c.highlights,
      originalPrompt: c.originalPrompt,
      corrections: c.corrections,
      outcome: c.outcome,
      improvedPrompt: c.improvedPrompt,
    });
    delete pendingRemoved[c.id];
    emit('toast', '↩️ 已撤销取消，重新选入优秀提示词');
  } catch (err) {
    emit('toast', `恢复失败：${err instanceof Error ? err.message : String(err)}`);
  }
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

onMounted(() => {
  if (confirmDlgRef.value) cleanupConfirm = attachDialogLightDismissFallback(confirmDlgRef.value);
  loadCases();
});
onBeforeUnmount(() => cleanupConfirm());
watch(() => [props.refreshTick, props.ownerId], loadCases);
</script>
