<template>
  <div>
    <div class="subbar">
      <div class="subbar-row">
        <button class="btn" @click="navCollapsed = !navCollapsed">
          {{ navCollapsed ? '▶ 展开导航' : '◀ 收起导航' }}
        </button>

        <!-- Active vs AI Drafts vs Canceled (Trash) Segmented Switcher for Owner -->
        <div v-if="isSelf && !trainingMode" class="seg-switch">
          <button class="seg-btn" :class="{ active: listMode === 'active' }" @click="switchListMode('active')">
            ✨ 优秀提示词 ({{ activeCount }})
          </button>
          <button class="seg-btn" :class="{ active: listMode === 'draft' }" @click="switchListMode('draft')">
            🤖 AI 提炼草稿 ({{ draftCount }})
          </button>
          <button class="seg-btn" :class="{ active: listMode === 'canceled' }" @click="switchListMode('canceled')">
            🗑️ 已取消 ({{ canceledCount }})
          </button>
        </div>

        <select v-model="repoFilter" class="ctrl">
          <option value="all">全部项目</option>
          <option value="general">通用 / 无特定项目</option>
          <option v-for="r in repos" :key="r.id" :value="r.id">{{ r.label }} ({{ r.promptCases }}组)</option>
        </select>

        <select v-model="tagFilter" class="ctrl">
          <option value="all">全部标签（场景 / 平台）</option>
          <optgroup label="🎯 场景分类">
            <option v-for="t in scenarioTags" :key="t.id" :value="t.name">{{ t.name }}{{ !t.enabled ? ' (已禁用)' : '' }}</option>
          </optgroup>
          <optgroup label="🤖 平台 / Harness">
            <option v-for="t in harnessTags" :key="t.id" :value="t.name">{{ t.name }}{{ !t.enabled ? ' (已禁用)' : '' }}</option>
          </optgroup>
        </select>

        <input v-model="searchText" class="ctrl ctrl-search" type="text" placeholder="搜索标题 / 提示词 / 复盘..." />

        <label v-if="listMode === 'active'" class="toggle-lbl" style="background:#fffbeb;border-color:#fde68a;color:#92400e;">
          <input v-model="onlyFavorites" type="checkbox" />
          ⭐ 仅看已收藏
        </label>

        <button
          v-if="pendingRemoveCount > 0 && listMode === 'active'"
          class="btn btn-sm"
          style="background:#fffbeb;border-color:#f59e0b;color:#92400e;"
          @click="loadCases(true)"
        >
          🔄 刷新列表（移入已取消 {{ pendingRemoveCount }} 条）
        </button>

        <button
          v-if="isSelf && !trainingMode"
          class="btn btn-primary"
          style="margin-left:auto;"
          @click="openNewCase"
        >
          ✍️ 手动新建提示词
        </button>
      </div>
    </div>

    <div class="split-shell">
      <aside class="left-nav" :class="{ collapsed: navCollapsed }">
        <div class="left-nav-head">
          <span>{{ listMode === 'canceled' ? '🗑️ 已取消的优秀提示词' : '✨ 优秀提示词目录' }}</span>
          <span>{{ filtered.length }} / {{ cases.length }} 组</span>
        </div>
        <div v-if="!filtered.length" style="padding:18px;font-size:12px;color:var(--subtle);text-align:center;">
          {{
            listMode === 'canceled'
              ? '暂无已取消的优秀提示词。'
              : '暂无优秀提示词。可点击右上角「✍️ 手动新建提示词」，或在「📋 开发记录」「⭐ 我的收藏」中选入。'
          }}
        </div>
        <button
          v-for="c in filtered"
          :key="c.id"
          class="nav-item"
          :class="{ active: activeId === c.id, 'canceled-item': Boolean(pendingRemoved[c.id]) || listMode === 'canceled' }"
          @click="scrollToCase(c.id)"
        >
          <div class="nav-meta">
            <span class="repo-badge" :class="`repo-${c.repo}`">{{ c.repo === 'general' ? '通用' : c.repo }}</span>
            <span v-for="t in c.tags.slice(0, 2)" :key="t" class="badge b-codex">{{ t }}</span>
            <span v-if="c.tags.length > 2" class="badge b-muted">+{{ c.tags.length - 2 }}</span>
            <span v-if="pendingRemoved[c.id]" class="badge b-warn">已取消</span>
            <span v-else-if="c.hallStatus === 'approved'" class="badge b-gold">🏆 {{ c.hallStars }}★</span>
            <span v-else-if="c.hallStatus === 'pending'" class="badge b-warn">⏳ 审核中</span>
            <span v-else-if="c.favoriteId" class="badge b-gold">⭐</span>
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
          <div style="font-size:15px;font-weight:700;color:var(--text);margin-bottom:8px;">
            {{ listMode === 'canceled' ? '🗑️ 已取消列表为空' : '✨ 暂无优秀提示词案例' }}
          </div>
          <p v-if="listMode === 'active'" style="margin:0 0 12px;font-size:13px;">
            你可以直接手动编写一条全新提示词，或在「📋 开发记录」「⭐ 我的收藏」中挑选高价值提示词加入这里。
          </p>
          <button v-if="isSelf && !trainingMode && listMode === 'active'" class="btn btn-primary" @click="openNewCase">
            ✍️ 手动新建第一条提示词
          </button>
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
            <div style="min-width:0;flex:1;">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:6px;">
                <span class="repo-badge" :class="`repo-${c.repo}`">
                  📦 {{ c.repo === 'general' ? '通用 / 无特定项目' : c.repo }}
                </span>
                <span v-for="t in c.tags" :key="t" class="badge b-codex">{{ t }}</span>
                <span class="badge b-muted">🕒 {{ c.time }}</span>
                <span v-if="!c.anchorId" class="badge b-muted">✍️ 手动编写</span>
                <span v-else-if="c.curatedBatch !== 'user-curated'" class="badge b-agy">🤖 机器提取</span>
                <span v-if="pendingRemoved[c.id]" class="badge b-warn">⚠️ 已取消选入（刷新后移入「已取消」列表，可随时撤销）</span>
                <span v-else-if="listMode === 'canceled'" class="badge b-danger">🗑️ 已取消 · {{ c.canceledAt || '' }}</span>
                <span v-else-if="c.hallStatus === 'approved'" class="badge b-gold">
                  🏆 已上团队黄金榜 · {{ '★'.repeat(c.hallStars) }} ({{ c.hallStars }}星)
                </span>
                <span v-else-if="c.hallStatus === 'pending'" class="badge b-warn">⏳ 已申请上榜（待管理员审核）</span>
                <span v-else-if="c.hallStatus === 'rejected'" class="badge b-danger" :title="c.hallReviewNote">
                  ❌ 上榜未通过{{ c.hallReviewNote ? `：${c.hallReviewNote}` : '' }}
                </span>
              </div>
              <h3
                style="margin:0;font-size:16px;font-weight:800;color:var(--text);"
                :style="pendingRemoved[c.id] ? 'text-decoration:line-through;opacity:.7;' : ''"
              >
                {{ c.title }}
              </h3>
            </div>

            <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
              <!-- Canceled or Draft Tab Actions (strictly guarded by isSelf, !trainingMode, and actual record c.status) -->
              <template v-if="listMode === 'draft' && isSelf && !trainingMode && c.status === 'draft'">
                <button class="btn btn-sm btn-primary" :disabled="Boolean(busyIds[c.id])" @click="approveDraft(c)">✅ 确认收录为优秀提示词</button>
                <button class="btn btn-sm" :disabled="Boolean(busyIds[c.id])" @click="editCase(c)">✏️ 编辑后收录</button>
                <button class="btn btn-sm btn-danger" :disabled="Boolean(busyIds[c.id])" @click="askPurgeCase(c)">🗑️ 丢弃草稿</button>
              </template>

              <template v-else-if="listMode === 'canceled' && isSelf && !trainingMode && c.status === 'canceled'">
                <button class="btn btn-sm btn-primary" :disabled="Boolean(busyIds[c.id])" @click="restoreCanceled(c)">↩️ 恢复到优秀提示词</button>
                <button class="btn btn-sm btn-danger" :disabled="Boolean(busyIds[c.id])" @click="askPurgeCase(c)">🗑️ 彻底清除</button>
              </template>

              <!-- Soft-canceled in-place (before refresh) -->
              <template v-else-if="pendingRemoved[c.id] && isSelf && !trainingMode">
                <button class="btn btn-sm btn-primary" :disabled="Boolean(busyIds[c.id])" @click="undoCancel(c)">↩️ 撤销取消（重新选入）</button>
              </template>

              <!-- Active Tab Actions -->
              <template v-else-if="listMode === 'active'">
                <button
                  class="btn btn-sm btn-fav"
                  :class="{ active: Boolean(c.favoriteId) }"
                  @click="onFavoriteClick(c)"
                >
                  {{ c.favoriteId ? '★ 已收藏' : '☆ 收藏' }}
                </button>
                <button
                  v-if="c.anchorId"
                  class="btn btn-sm"
                  @click="$emit('jump-anchor', { week: c.isoWeek || undefined, anchorId: c.anchorId })"
                >
                  📍 跳回开发记录{{ c.isoWeek ? ` (${c.isoWeek})` : '' }}
                </button>
                <button
                  v-if="isSelf && !trainingMode && (c.hallStatus === 'none' || c.hallStatus === 'rejected')"
                  class="btn btn-sm btn-hall"
                  :disabled="Boolean(busyIds[c.id])"
                  @click="applyHall(c)"
                >
                  🏆 {{ c.hallStatus === 'rejected' ? '重新申请上榜' : '申请上榜' }}
                </button>
                <button v-if="isSelf && !trainingMode" class="btn btn-sm" :disabled="Boolean(busyIds[c.id])" @click="editCase(c)">✏️ 编辑</button>
                <button v-if="isSelf && !trainingMode" class="btn btn-sm btn-danger" :disabled="Boolean(busyIds[c.id])" @click="askCancelCase(c)">
                  取消选入
                </button>
              </template>
            </div>
          </div>

          <div class="prompt-card-body">
            <div v-if="c.hallStatus === 'approved' && c.hallReviewNote" class="callout callout-gold" style="margin:0;padding:8px 12px;font-size:12.5px;">
              🏅 <strong>管理员上榜评语（{{ c.hallReviewedBy || '管理员' }} · {{ '★'.repeat(c.hallStars) }}）：</strong>{{ c.hallReviewNote }}
            </div>

            <div v-if="c.highlights.length" class="highlights-box">
              <strong>🌟 推荐理由与亮点：</strong>
              <ul>
                <li v-for="(h, i) in c.highlights" :key="i">{{ h }}</li>
              </ul>
            </div>

            <!-- Original Prompt (Markdown rendered by default + Raw toggle) -->
            <div class="msg-box prompt-box">
              <div class="msg-head">
                <span>📝 原始提示词正文</span>
                <div class="msg-actions">
                  <span>{{ fmtChars(c.originalPrompt.length) }}</span>
                  <button class="btn btn-sm" @click="rawOrig[c.id] = !rawOrig[c.id]">
                    {{ rawOrig[c.id] ? '✨ MD 视图' : '📄 原文' }}
                  </button>
                  <button v-if="c.originalPrompt.length > 520" class="btn btn-sm" @click="expOrig[c.id] = !expOrig[c.id]">
                    {{ expOrig[c.id] ? '▲ 收起' : '▼ 展开全部' }}
                  </button>
                  <button class="btn btn-sm" @click="doCopy(c.originalPrompt)">📋 复制</button>
                  <button class="btn btn-sm" @click="$emit('open-reader', { title: `原稿：${c.title}`, content: c.originalPrompt })">⛶ 全屏</button>
                </div>
              </div>
              <div class="msg-content md-container" :class="c.originalPrompt.length > 520 ? (expOrig[c.id] ? 'expanded' : 'clamped') : ''">
                <MarkdownBlock :content="c.originalPrompt" :raw-mode="Boolean(rawOrig[c.id])" />
              </div>
            </div>

            <div v-if="c.corrections.length" class="corrections-box">
              <strong>🔧 后续人工修正与演进：</strong>
              <div v-for="(cr, i) in c.corrections" :key="i" class="corr-item">
                <span style="font-weight:700;margin-right:6px;">[{{ cr.time }}]</span>{{ cr.text }}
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
              <div class="msg-foot">
                <span>{{ fmtChars(c.improvedPrompt.length) }} · 适用项目：{{ c.repo === 'general' ? '通用' : c.repo }}</span>
              </div>
            </div>

            <!-- Inline Images & Downloadable Attachments -->
            <AttachmentGallery v-if="c.attachments?.length" :attachments="c.attachments" />
          </div>
        </article>
      </section>
    </div>

    <!-- Two-Step Confirmation Dialog: Cancel Selection -->
    <dialog ref="confirmDlgRef" class="native-dialog" style="width:min(480px,92vw);" closedby="any" aria-labelledby="cancel-pc-title" @close="confirmTarget = null">
      <div class="dlg-head">
        <h1 id="cancel-pc-title">⚠️ 二次确认：取消选入优秀提示词？</h1>
        <button type="button" class="btn btn-sm" @click="closeConfirm">✕</button>
      </div>
      <div class="dlg-body" style="font-size:13.5px;line-height:1.7;">
        <p style="margin:0 0 10px;">
          确定要将 <strong>「{{ confirmTarget?.title }}」</strong> 移出当前优秀提示词列表吗？
        </p>
        <div v-if="confirmTarget?.hallStatus === 'approved'" class="callout callout-gold" style="margin:0 0 10px;font-size:12.5px;">
          🏆 <strong>注意：</strong>该提示词目前已登上「团队黄金榜」，取消选入后将同步从团队黄金榜中下线（恢复后将重新展示）。
        </div>
        <div class="callout callout-blue" style="margin:0;font-size:12.5px;">
          💡 <strong>安全保护：</strong>确认后，当前页面仍会原地保留该卡片（刷新后才消失）；同时该条目会进入「🗑️ 已取消的优秀提示词」列表，你可以随时恢复或彻底清除。
        </div>
      </div>
      <div class="dlg-foot">
        <button type="button" class="btn" autofocus @click="closeConfirm">保留（不取消）</button>
        <button type="button" class="btn btn-danger" :disabled="removing" @click="confirmCancelNow">
          {{ removing ? '处理中...' : '确认取消选入' }}
        </button>
      </div>
    </dialog>

    <!-- Two-Step Confirmation Dialog: Permanent Purge from Canceled List -->
    <dialog ref="purgeDlgRef" class="native-dialog" style="width:min(460px,92vw);" closedby="any" aria-labelledby="purge-pc-title" @close="purgeTarget = null">
      <div class="dlg-head">
        <h1 id="purge-pc-title">🗑️ 彻底清除确认</h1>
        <button type="button" class="btn btn-sm" @click="closePurge">✕</button>
      </div>
      <div class="dlg-body" style="font-size:13.5px;line-height:1.7;">
        <p style="margin:0 0 8px;">
          确定要彻底清除 <strong>「{{ purgeTarget?.title }}」</strong> 吗？
        </p>
        <p style="margin:0;font-size:12.5px;color:#be123c;">彻底清除后将无法恢复，请谨慎确认。</p>
      </div>
      <div class="dlg-foot">
        <button type="button" class="btn" autofocus @click="closePurge">取消</button>
        <button type="button" class="btn btn-danger" :disabled="purging" @click="confirmPurgeNow">
          {{ purging ? '清除中...' : '确认彻底清除' }}
        </button>
      </div>
    </dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import type { ProjectMeta, PromptCaseItem, PromptCaseStatus, PromptTagItem } from '@my-ai-life/shared';
import { api } from '../api/client';
import { attachDialogLightDismissFallback, copyToClipboard, errMsg, fmtChars, isAbortError } from '../utils/format';
import AttachmentGallery from './AttachmentGallery.vue';
import type { FavoriteDraft } from './FavoriteModal.vue';
import MarkdownBlock from './MarkdownBlock.vue';
import type { PromptCaseDraft } from './PromptCaseModal.vue';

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
  ownerId: string;
  isSelf: boolean;
  trainingMode: boolean;
  repos: ProjectMeta[];
  refreshTick: number;
  favTick: number;
  active: boolean;
  activeCountProp?: number;
  draftCountProp?: number;
  canceledCountProp?: number;
}>();

const emit = defineEmits<{
  (e: 'open-reader', payload: { title: string; content: string }): void;
  (e: 'open-favorite-modal', draft: FavoriteDraft): void;
  (e: 'open-prompt-case-modal', draft: PromptCaseDraft): void;
  (e: 'remove-favorite', favId: string): void;
  (e: 'jump-anchor', payload: { week?: string; anchorId: string }): void;
  (e: 'mutated'): void;
  (e: 'toast', msg: string): void;
}>();

const loading = ref(false);
const listMode = ref<PromptCaseStatus>('active');
const cases = ref<PromptCaseItem[]>([]);
const navCollapsed = ref(typeof window !== 'undefined' && window.innerWidth <= 960);
const repoFilter = ref('all');
const tagFilter = ref('all');
const searchText = ref('');
const onlyFavorites = ref(false);
const activeId = ref('');
const flashedId = ref('');
const expOrig = reactive<Record<string, boolean>>({});
const expImp = reactive<Record<string, boolean>>({});
const rawOrig = reactive<Record<string, boolean>>({});
const rawImp = reactive<Record<string, boolean>>({});
const busyIds = reactive<Record<string, boolean>>({});

// Soft-removed map: stays visible in DOM until page/list refresh!
const pendingRemoved = reactive<Record<string, boolean>>({});
const pendingRemoveCount = computed(() => Object.values(pendingRemoved).filter(Boolean).length);

const activeCount = computed(() => (listMode.value === 'active' ? cases.value.length - pendingRemoveCount.value : props.activeCountProp ?? 0));
const draftCount = computed(() => (listMode.value === 'draft' ? cases.value.length : props.draftCountProp ?? 0));
const canceledCount = computed(() =>
  listMode.value === 'canceled' ? cases.value.length : (props.canceledCountProp ?? 0) + pendingRemoveCount.value,
);

const confirmDlgRef = ref<HTMLDialogElement | null>(null);
const confirmTarget = ref<PromptCaseItem | null>(null);
const removing = ref(false);

const purgeDlgRef = ref<HTMLDialogElement | null>(null);
const purgeTarget = ref<PromptCaseItem | null>(null);
const purging = ref(false);

let cleanupConfirm = () => {};
let cleanupPurge = () => {};
let flashTimer: ReturnType<typeof setTimeout> | null = null;
let reqSeq = 0;
let abortCtrl: AbortController | null = null;
let dirty = false;
let dirtyClearPending = true;

function markDirty(clearData = false) {
  reqSeq += 1;
  abortCtrl?.abort();
  loading.value = false;
  dirty = true;
  if (clearData) {
    cases.value = [];
    activeId.value = '';
  }
}

function clearPendingRemoved() {
  for (const k of Object.keys(pendingRemoved)) delete pendingRemoved[k];
}

const filtered = computed(() => {
  const q = searchText.value.trim().toLowerCase();
  return cases.value.filter((c) => {
    if (repoFilter.value !== 'all' && c.repo !== repoFilter.value) return false;
    if (tagFilter.value !== 'all' && !c.tags.includes(tagFilter.value) && c.tag !== tagFilter.value) return false;
    if (listMode.value === 'active' && onlyFavorites.value && !c.favoriteId) return false;
    if (q) {
      const hay = `${c.repo} ${c.tags.join(' ')} ${c.tag} ${c.title} ${c.summary} ${c.originalPrompt} ${c.improvedPrompt} ${c.outcome}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
});

async function loadCases(clearPending = true) {
  abortCtrl?.abort();
  abortCtrl = new AbortController();
  const seq = ++reqSeq;
  const reqOwnerId = props.ownerId;
  const reqMode: PromptCaseStatus = props.isSelf && !props.trainingMode ? listMode.value : 'active';
  listMode.value = reqMode;
  dirty = false;
  loading.value = true;
  try {
    const prevRemovedItems =
      !clearPending && reqMode === 'active'
        ? cases.value.filter((c) => Boolean(pendingRemoved[c.id]))
        : [];
    const res = await api.getPromptCases(reqOwnerId, reqMode, abortCtrl.signal);
    if (seq !== reqSeq || reqOwnerId !== props.ownerId || reqMode !== listMode.value) return;
    if (clearPending) {
      clearPendingRemoved();
      cases.value = res.items;
    } else {
      const existingIds = new Set(res.items.map((x) => x.id));
      cases.value = [...res.items, ...prevRemovedItems.filter((x) => !existingIds.has(x.id))];
    }
    if (!activeId.value || !cases.value.some((x) => x.id === activeId.value)) {
      activeId.value = cases.value[0]?.id || '';
    }
  } catch (err) {
    if (isAbortError(err) || seq !== reqSeq) return;
    dirty = true;
    emit('toast', `加载优秀提示词失败：${errMsg(err)}`);
  } finally {
    if (seq === reqSeq) loading.value = false;
  }
}

function switchListMode(mode: PromptCaseStatus) {
  if (listMode.value === mode) return;
  listMode.value = mode;
  cases.value = [];
  loadCases(true);
}

function scrollToCase(id: string) {
  activeId.value = id;
  if (typeof window !== 'undefined' && window.innerWidth <= 960) {
    navCollapsed.value = true;
  }
  const el = document.getElementById(`pr-${id}`);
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

function openNewCase() {
  emit('open-prompt-case-modal', {
    tags: [],
    repo: 'general',
    isoWeek: '',
    anchorId: '',
    time: new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 16).replace('T', ' '),
    title: '',
    summary: '',
    highlights: [],
    originalPrompt: '',
    outcome: '',
    improvedPrompt: '',
    attachments: [],
    hallStatus: 'none',
  });
}

function editCase(c: PromptCaseItem) {
  emit('open-prompt-case-modal', {
    id: c.id,
    tag: c.tag,
    tags: [...c.tags],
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
    attachments: [...(c.attachments || [])],
    hallStatus: c.hallStatus,
  });
}

function askCancelCase(c: PromptCaseItem) {
  if (busyIds[c.id]) return;
  confirmTarget.value = c;
  confirmDlgRef.value?.showModal();
}

function closeConfirm() {
  confirmDlgRef.value?.close();
}

async function confirmCancelNow() {
  const target = confirmTarget.value;
  if (!target || removing.value || busyIds[target.id]) return;
  removing.value = true;
  busyIds[target.id] = true;
  try {
    await api.cancelPromptCase(target.id);
    // Keep card visible until page refresh so user can undo accidental clicks!
    pendingRemoved[target.id] = true;
    emit('toast', '⚠️ 已取消选入（刷新后将移入「已取消」列表，刷新前可点击「撤销取消」恢复）');
    closeConfirm();
  } catch (err) {
    emit('toast', `取消选入失败：${errMsg(err)}`);
  } finally {
    removing.value = false;
    delete busyIds[target.id];
  }
}

async function undoCancel(c: PromptCaseItem) {
  if (busyIds[c.id]) return;
  busyIds[c.id] = true;
  try {
    await api.restorePromptCase(c.id);
    delete pendingRemoved[c.id];
    emit('toast', '↩️ 已撤销取消，恢复到优秀提示词列表');
  } catch (err) {
    emit('toast', `恢复失败：${errMsg(err)}`);
  } finally {
    delete busyIds[c.id];
  }
}

async function approveDraft(c: PromptCaseItem) {
  if (busyIds[c.id]) return;
  busyIds[c.id] = true;
  try {
    await api.restorePromptCase(c.id);
    cases.value = cases.value.filter((x) => x.id !== c.id);
    emit('mutated');
    emit('toast', `✨ 已将 AI 草稿「${c.title}」正式收录到优秀提示词库！`);
  } catch (err) {
    emit('toast', `收录失败：${errMsg(err)}`);
  } finally {
    delete busyIds[c.id];
  }
}

async function restoreCanceled(c: PromptCaseItem) {
  if (busyIds[c.id]) return;
  busyIds[c.id] = true;
  try {
    await api.restorePromptCase(c.id);
    cases.value = cases.value.filter((x) => x.id !== c.id);
    emit('mutated');
    emit('toast', `↩️ 已恢复「${c.title}」到优秀提示词列表`);
  } catch (err) {
    emit('toast', `恢复失败：${errMsg(err)}`);
  } finally {
    delete busyIds[c.id];
  }
}

function askPurgeCase(c: PromptCaseItem) {
  if (busyIds[c.id]) return;
  purgeTarget.value = c;
  purgeDlgRef.value?.showModal();
}

function closePurge() {
  purgeDlgRef.value?.close();
}

async function confirmPurgeNow() {
  const target = purgeTarget.value;
  if (!target || purging.value || busyIds[target.id]) return;
  purging.value = true;
  busyIds[target.id] = true;
  try {
    await api.purgePromptCase(target.id);
    cases.value = cases.value.filter((x) => x.id !== target.id);
    emit('mutated');
    emit('toast', `🗑️ 已彻底清除「${target.title}」`);
    closePurge();
  } catch (err) {
    emit('toast', `清除失败：${errMsg(err)}`);
  } finally {
    purging.value = false;
    delete busyIds[target.id];
  }
}

async function applyHall(c: PromptCaseItem) {
  if (busyIds[c.id]) return;
  busyIds[c.id] = true;
  try {
    const updated = await api.applyPromptToHall(c.id);
    const idx = cases.value.findIndex((x) => x.id === c.id);
    if (idx >= 0) cases.value[idx] = updated;
    emit('mutated');
    emit('toast', '🏆 已提交上榜申请！等待管理员确认并评星级后即可登上团队黄金榜');
  } catch (err) {
    emit('toast', `申请上榜失败：${errMsg(err)}`);
  } finally {
    delete busyIds[c.id];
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
    category: c.tags[0] || c.tag || '优秀提示词',
    tags: c.tags.length ? [...c.tags] : [c.repo],
    title: c.title,
    promptText: c.originalPrompt,
    improvedText: c.improvedPrompt,
    note: c.outcome,
  });
}

onMounted(() => {
  if (confirmDlgRef.value) cleanupConfirm = attachDialogLightDismissFallback(confirmDlgRef.value);
  if (purgeDlgRef.value) cleanupPurge = attachDialogLightDismissFallback(purgeDlgRef.value);
  loadTags();
  if (props.active) loadCases(true);
  else {
    dirty = true;
    dirtyClearPending = true;
  }
});

onBeforeUnmount(() => {
  cleanupConfirm();
  cleanupPurge();
  abortCtrl?.abort();
  if (flashTimer) clearTimeout(flashTimer);
});

watch(
  () => [props.ownerId, props.refreshTick, props.favTick] as const,
  ([newOwner], [oldOwner]) => {
    const ownerChanged = newOwner !== oldOwner;
    if (ownerChanged) {
      listMode.value = 'active';
      clearPendingRemoved();
      cases.value = [];
      activeId.value = '';
    }
    if (props.active) {
      loadCases(ownerChanged);
    } else {
      markDirty(ownerChanged);
      if (ownerChanged) dirtyClearPending = true;
    }
  },
);

watch(
  () => props.active,
  (isActive) => {
    if (isActive && dirty) {
      const clear = dirtyClearPending;
      dirtyClearPending = false;
      loadCases(clear);
    }
  },
);

watch(
  () => props.trainingMode,
  (tm) => {
    if (tm && (listMode.value === 'canceled' || listMode.value === 'draft')) {
      listMode.value = 'active';
      if (props.active) loadCases(true);
      else {
        markDirty(true);
        dirtyClearPending = true;
      }
    }
  },
);
</script>
