<template>
  <!-- 1. Auth Gate (Login / Register awaiting Admin Approval) -->
  <div v-if="!authChecked" class="empty-state" style="margin:60px auto;max-width:420px;">⏳ 正在校验登录状态...</div>
  <AuthGate v-else-if="!currentUser" @authenticated="onAuthenticated" />

  <!-- 2. Main Multi-User Learning & Sharing Platform -->
  <div v-else>
    <header class="topbar">
      <div class="brand">
        <span class="brand-dot"></span>
        <span>My AI Life</span>
        <select
          v-if="overview?.viewableUsers?.length && !isTeamTab && activeTab !== 'admin'"
          v-model="selectedOwnerId"
          class="ctrl"
          style="font-weight:700;max-width:220px;"
          title="切换查看自己或已向你分享的同事记录"
          @change="onOwnerChanged"
        >
          <option v-for="u in overview.viewableUsers" :key="u.id" :value="u.id">
            {{ u.isSelf ? `👤 我的记录 (${u.turnCount})` : `🤝 ${u.displayName} 分享 (${u.turnCount})` }}
          </option>
        </select>
        <span v-else-if="isTeamTab" class="brand-sub">🌐 团队空间 · 全员视图</span>
      </div>

      <nav class="nav-sections" aria-label="主导航">
        <div class="nav-section-group">
          <span class="nav-section-lbl" title="个人空间">个人</span>
          <div class="main-tabs">
            <button class="main-tab" :class="{ active: activeTab === 'review' }" @click="activeTab = 'review'">
              📊 工作复盘
            </button>
            <button class="main-tab" :class="{ active: activeTab === 'timeline' }" @click="activeTab = 'timeline'">
              📋 开发记录 <span class="tab-pill">{{ overview?.stats.humanTurns ?? '-' }}</span>
            </button>
            <button class="main-tab" :class="{ active: activeTab === 'efficiency' }" @click="activeTab = 'efficiency'">
              ⚡ 执行效率 <span class="tab-pill">5段</span>
            </button>
            <button class="main-tab" :class="{ active: activeTab === 'prompts' }" @click="activeTab = 'prompts'">
              ✨ 优秀提示词 <span class="tab-pill">{{ overview?.stats.promptCases ?? '-' }}</span>
            </button>
            <button class="main-tab" :class="{ active: activeTab === 'favorites' }" @click="activeTab = 'favorites'">
              ⭐ 我的收藏 <span class="tab-pill gold">{{ overview?.stats.favoriteCount ?? 0 }}</span>
            </button>
          </div>
        </div>

        <div class="nav-section-group team-group">
          <span class="nav-section-lbl team" title="团队空间">团队</span>
          <div class="main-tabs">
            <button class="main-tab" :class="{ active: activeTab === 'arena' }" @click="activeTab = 'arena'">
              ⚔️ AI Native 擂台
            </button>
            <button class="main-tab" :class="{ active: activeTab === 'hall' }" @click="activeTab = 'hall'">
              🏆 提示词黄金榜 <span class="tab-pill gold">{{ overview?.stats.teamHallCount ?? 0 }}</span>
            </button>
          </div>
        </div>

        <div v-if="currentUser.role === 'admin' && !trainingMode" class="main-tabs">
          <button
            class="main-tab"
            :class="{ active: activeTab === 'admin' }"
            @click="activeTab = 'admin'"
          >
            🛠️ 管理后台
            <span v-if="adminPendingCount > 0" class="tab-pill danger">{{ adminPendingCount }}</span>
          </button>
        </div>
      </nav>

      <div class="topbar-actions">
        <button v-if="!trainingMode" class="btn" @click="openShareModal">🤝 分享</button>
        <button v-if="!trainingMode" class="btn btn-sync" @click="openUploadModal">📤 上传数据</button>
        <button class="btn" :class="{ 'btn-primary': trainingMode }" @click="toggleTrainingMode">
          🎓 {{ trainingMode ? '退出培训' : '培训模式' }}
        </button>
        <button class="btn" @click="heroCollapsed = !heroCollapsed">
          {{ heroCollapsed ? '🔽 概览' : '🔼 概览' }}
        </button>
        <span class="badge b-muted">{{ currentUser.displayName }}</span>
        <button v-if="!trainingMode" class="btn btn-sm" @click="logout">退出</button>
      </div>
    </header>

    <!-- Shared Viewing Banner -->
    <div
      v-if="overview && !overview.ownerUser.isSelf && !isTeamTab && activeTab !== 'favorites' && activeTab !== 'admin'"
      style="background:#eff6ff;border-bottom:1px solid #bfdbfe;color:#1e40af;padding:8px 20px;font-size:12.5px;display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;"
    >
      <span>
        🤝 当前正在浏览 <strong>{{ overview.ownerUser.displayName }} (@{{ overview.ownerUser.username }})</strong> 分享给你的 AI 使用记录（只读）；遇到好提示词仍可点击 <strong>☆ 收藏</strong> 存入你自己的个人收藏夹。
      </span>
      <button class="btn btn-sm" @click="switchToSelf">返回我的记录</button>
    </div>

    <!-- Collapsible Hero -->
    <section v-if="!heroCollapsed && overview && !isTeamTab && activeTab !== 'admin'" class="hero-wrap">
      <div class="hero-inner">
        <div class="hero-top">
          <div>
            <h1 class="hero-title">
              {{ overview.ownerUser.isSelf ? '我的' : `${overview.ownerUser.displayName} 的` }} AI 研发复盘与学习空间 · {{ overview.window }}
            </h1>
            <p class="hero-desc">
              本地 SQLite 多用户隔离存储；每个成员均可下载零依赖 Node.js 客户端增量上传本机 AI 对话，自主勾选同事分享，并在个人收藏夹沉淀黄金提示词。
            </p>
          </div>
          <div style="text-align:right;font-size:12px;color:#94a3b8;">
            <div>最近同步：{{ overview.lastSyncAt || '尚未上传' }}</div>
            <div style="margin-top:3px;color:#6ee7b7;">
              🔒 {{ overview.stats.sealedWeeks }} 个历史周已封存 · 活跃周 {{ overview.activeWeek || '-' }}
            </div>
          </div>
        </div>

        <div class="hero-kpis">
          <div class="hero-kpi"><div class="hero-kpi-val">{{ overview.stats.repos }}</div><div class="hero-kpi-lbl">并行研发项目</div></div>
          <div class="hero-kpi"><div class="hero-kpi-val">{{ overview.stats.weeks }} 周</div><div class="hero-kpi-lbl">活跃自然周（周一~周日）</div></div>
          <div class="hero-kpi"><div class="hero-kpi-val">{{ overview.stats.humanTurns.toLocaleString() }}</div><div class="hero-kpi-lbl">人工指令节点</div></div>
          <div class="hero-kpi"><div class="hero-kpi-val">{{ overview.stats.orcaDispatches }}</div><div class="hero-kpi-lbl">Orca 跨 Harness 派单</div></div>
          <div class="hero-kpi"><div class="hero-kpi-val">{{ overview.stats.wechatMilestones }}</div><div class="hero-kpi-lbl">微信/人工大节点</div></div>
          <div class="hero-kpi"><div class="hero-kpi-val">{{ overview.stats.promptCases }}</div><div class="hero-kpi-lbl">优秀提示词案例</div></div>
          <div class="hero-kpi" style="border-color:rgba(251,191,36,0.45);"><div class="hero-kpi-val" style="color:#fde68a;">⭐ {{ overview.stats.favoriteCount }}</div><div class="hero-kpi-lbl">我的个人收藏</div></div>
        </div>

        <div v-if="overview.repos.length" class="hero-repos">
          <span
            v-for="r in overview.repos"
            :key="r.id"
            class="hero-repo-chip"
            @click="jumpToTimeline({ repo: r.id })"
          >
            📦 {{ r.id }} · {{ r.humanTurns }}轮<template v-if="r.orcaDispatches"> · {{ r.orcaDispatches }} Orca</template>
          </span>
        </div>
      </div>
    </section>

    <!-- Main Views (all owner-scoped props come from the same committed `overview` snapshot) -->
    <main v-if="overview">
      <WorkReviewView
        v-show="activeTab === 'review'"
        :owner-id="overview.ownerUser.id"
        :is-self="overview.ownerUser.isSelf"
        :can-view-coaching="overview.ownerUser.isSelf || currentUser.role === 'admin'"
        :refresh-tick="refreshTick"
        :active="activeTab === 'review'"
        @jump-repo="jumpToTimeline"
        @open-favorite-modal="openFavModal"
        @open-prompt-case-modal="openPromptCaseModal"
        @toast="showToast"
      />

      <DevTimelineView
        v-if="timelineLoaded || activeTab === 'timeline'"
        v-show="activeTab === 'timeline'"
        :owner-id="overview.ownerUser.id"
        :is-self="overview.ownerUser.isSelf"
        :weeks="overview.weeks"
        :repos="overview.repos"
        :default-week="overview.defaultWeek"
        :training-mode="trainingMode"
        :refresh-tick="refreshTick"
        :fav-tick="favTick"
        :active="activeTab === 'timeline'"
        :jump-request="jumpRequest"
        @open-reader="openReader"
        @open-favorite-modal="openFavModal"
        @open-prompt-case-modal="openPromptCaseModal"
        @remove-favorite="removeFavorite"
        @open-wechat-modal="openWechatModal"
        @toast="showToast"
      />

      <EfficiencyView
        v-if="effLoaded || activeTab === 'efficiency'"
        v-show="activeTab === 'efficiency'"
        :owner-id="overview.ownerUser.id"
        :refresh-tick="refreshTick"
        :active="activeTab === 'efficiency'"
        @toast="showToast"
      />

      <PromptClinicView
        v-if="promptsLoaded || activeTab === 'prompts'"
        v-show="activeTab === 'prompts'"
        :owner-id="overview.ownerUser.id"
        :is-self="overview.ownerUser.isSelf"
        :training-mode="trainingMode"
        :repos="overview.repos"
        :refresh-tick="refreshTick"
        :fav-tick="favTick"
        :active="activeTab === 'prompts'"
        :active-count-prop="overview.stats.promptCases"
        :draft-count-prop="overview.stats.draftPromptCases"
        :canceled-count-prop="overview.stats.canceledPromptCases"
        @open-reader="openReader"
        @open-favorite-modal="openFavModal"
        @open-prompt-case-modal="openPromptCaseModal"
        @remove-favorite="removeFavorite"
        @jump-anchor="jumpToTimeline"
        @mutated="onPromptCaseSaved"
        @toast="showToast"
      />

      <AiArenaView
        v-if="arenaLoaded || activeTab === 'arena'"
        v-show="activeTab === 'arena'"
        :refresh-tick="refreshTick"
        :active="activeTab === 'arena'"
        @toast="showToast"
      />

      <TeamHallView
        v-if="hallLoaded || activeTab === 'hall'"
        v-show="activeTab === 'hall'"
        :refresh-tick="refreshTick"
        :fav-tick="favTick"
        :active="activeTab === 'hall'"
        @open-reader="openReader"
        @open-favorite-modal="openFavModal"
        @remove-favorite="removeFavorite"
        @toast="showToast"
      />

      <FavoritesView
        v-if="favoritesLoaded || activeTab === 'favorites'"
        v-show="activeTab === 'favorites'"
        :repos="overview.repos"
        :training-mode="trainingMode"
        :refresh-tick="refreshTick"
        :fav-tick="favTick"
        :active="activeTab === 'favorites'"
        @open-reader="openReader"
        @open-favorite-modal="openFavModal"
        @open-prompt-case-modal="openPromptCaseModal"
        @remove-favorite="removeFavorite"
        @jump-anchor="jumpToTimeline"
        @toast="showToast"
      />

      <AdminDashboardView
        v-if="currentUser.role === 'admin' && activeTab === 'admin'"
        :current-user="currentUser"
        @synced="onAdminSynced"
        @toast="showToast"
      />
    </main>

    <!-- Native Dialogs (Code-split & mounted on-demand) -->
    <ReaderDialog
      v-if="readerLoaded || reader.open"
      :open="reader.open"
      :title="reader.title"
      :content="reader.content"
      @close="reader.open = false"
      @toast="showToast"
    />

    <FavoriteModal
      v-if="favModalLoaded || favModal.open"
      :open="favModal.open"
      :draft="favModal.draft"
      :repos="overview?.repos || []"
      @close="favModal.open = false"
      @saved="onFavoriteMutated"
      @toast="showToast"
    />

    <PromptCaseModal
      v-if="pcModalLoaded || pcModal.open"
      :open="pcModal.open"
      :draft="pcModal.draft"
      :repos="overview?.repos || []"
      @close="pcModal.open = false"
      @saved="onPromptCaseSaved"
      @toast="showToast"
    />

    <WechatModal
      v-if="wechatModalLoaded || wechatModalOpen"
      :open="wechatModalOpen"
      :repos="overview?.repos || []"
      @close="wechatModalOpen = false"
      @created="onWechatCreated"
      @toast="showToast"
    />

    <ShareModal
      v-if="shareModalLoaded || shareModalOpen"
      :open="shareModalOpen"
      @close="shareModalOpen = false"
      @updated="loadOverview"
      @toast="showToast"
    />

    <UploadGuideModal
      v-if="uploadModalLoaded || uploadModalOpen"
      :open="uploadModalOpen"
      @close="uploadModalOpen = false"
      @toast="showToast"
    />
  </div>

  <!-- Top-level Toast: persists across auth transitions (e.g. 401 session-expired notice) -->
  <div ref="toastRef" popover="manual" class="toast" :class="{ visible: Boolean(toastMsg) }">{{ toastMsg }}</div>
</template>

<script setup lang="ts">
import { type Component, computed, defineAsyncComponent, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import type { AuthUser, OverviewResponse } from '@my-ai-life/shared';
import {
  api,
  getStoredToken,
  invalidatePromptTagsCache,
  setStoredToken,
  setUnauthorizedHandler,
} from './api/client';
import AuthGate from './components/AuthGate.vue';
import type { FavoriteDraft } from './components/FavoriteModal.vue';
import type { PromptCaseDraft } from './components/PromptCaseModal.vue';
import WorkReviewView from './components/WorkReviewView.vue';
import { errMsg, isAbortError } from './utils/format';

function lazyComponent<T extends Component>(loader: () => Promise<T>) {
  return defineAsyncComponent({
    loader,
    onError(_err, retry, fail, attempts) {
      if (attempts <= 2) retry();
      else fail();
    },
  });
}

// Non-default views & modals loaded on-demand via Vite code splitting
const AdminDashboardView = lazyComponent(() => import('./components/AdminDashboardView.vue'));
const DevTimelineView = lazyComponent(() => import('./components/DevTimelineView.vue'));
const EfficiencyView = lazyComponent(() => import('./components/EfficiencyView.vue'));
const PromptClinicView = lazyComponent(() => import('./components/PromptClinicView.vue'));
const AiArenaView = lazyComponent(() => import('./views/AiArenaView.vue'));
const TeamHallView = lazyComponent(() => import('./components/TeamHallView.vue'));
const FavoritesView = lazyComponent(() => import('./components/FavoritesView.vue'));

const ReaderDialog = lazyComponent(() => import('./components/ReaderDialog.vue'));
const FavoriteModal = lazyComponent(() => import('./components/FavoriteModal.vue'));
const PromptCaseModal = lazyComponent(() => import('./components/PromptCaseModal.vue'));
const WechatModal = lazyComponent(() => import('./components/WechatModal.vue'));
const ShareModal = lazyComponent(() => import('./components/ShareModal.vue'));
const UploadGuideModal = lazyComponent(() => import('./components/UploadGuideModal.vue'));

const authChecked = ref(false);
const currentUser = ref<AuthUser | null>(null);
const selectedOwnerId = ref('');

const activeTab = ref<'review' | 'timeline' | 'efficiency' | 'prompts' | 'arena' | 'hall' | 'favorites' | 'admin'>('review');
const isTeamTab = computed(() => activeTab.value === 'arena' || activeTab.value === 'hall');

const timelineLoaded = ref(false);
const effLoaded = ref(false);
const promptsLoaded = ref(false);
const arenaLoaded = ref(false);
const hallLoaded = ref(false);
const favoritesLoaded = ref(false);

const readerLoaded = ref(false);
const favModalLoaded = ref(false);
const pcModalLoaded = ref(false);
const wechatModalLoaded = ref(false);
const shareModalLoaded = ref(false);
const uploadModalLoaded = ref(false);

const heroCollapsed = ref(false);
const trainingMode = ref(false);
const refreshTick = ref(0);
const favTick = ref(0);
const overview = ref<OverviewResponse | null>(null);
const adminPendingCount = computed(
  () => (overview.value?.stats.pendingUsersCount ?? 0) + (overview.value?.stats.pendingHallCount ?? 0),
);
const toastMsg = ref('');
const toastRef = ref<HTMLElement | null>(null);
let toastTimer: ReturnType<typeof setTimeout> | null = null;
let overviewSeq = 0;
let overviewAbort: AbortController | null = null;

const reader = reactive({ open: false, title: '', content: '' });
const favModal = reactive<{ open: boolean; draft: FavoriteDraft | null }>({ open: false, draft: null });
const pcModal = reactive<{ open: boolean; draft: PromptCaseDraft | null }>({ open: false, draft: null });
const wechatModalOpen = ref(false);
const shareModalOpen = ref(false);
const uploadModalOpen = ref(false);
const jumpRequest = ref<{ week?: string; repo?: string; anchorId?: string; seq: number } | null>(null);
let jumpSeq = 0;
const removingFavIds = new Set<string>();

watch(activeTab, (t) => {
  if (t === 'timeline') timelineLoaded.value = true;
  if (t === 'efficiency') effLoaded.value = true;
  if (t === 'prompts') promptsLoaded.value = true;
  if (t === 'arena') arenaLoaded.value = true;
  if (t === 'hall') hallLoaded.value = true;
  if (t === 'favorites') favoritesLoaded.value = true;
});

function showToast(msg: string) {
  toastMsg.value = msg;
  try {
    const el = toastRef.value as (HTMLElement & { showPopover?: () => void; hidePopover?: () => void }) | null;
    if (el?.showPopover) {
      try {
        el.hidePopover?.();
      } catch {
        // ignore if not open
      }
      el.showPopover();
    }
  } catch {
    // fallback to fixed positioning
  }
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastMsg.value = '';
    try {
      const el = toastRef.value as (HTMLElement & { hidePopover?: () => void }) | null;
      el?.hidePopover?.();
    } catch {
      // ignore
    }
  }, 3600);
}

function resetSessionState() {
  overviewAbort?.abort();
  overviewSeq += 1;
  removingFavIds.clear();
  invalidatePromptTagsCache();

  currentUser.value = null;
  overview.value = null;
  selectedOwnerId.value = '';
  activeTab.value = 'review';

  reader.open = false;
  reader.title = '';
  reader.content = '';
  favModal.open = false;
  favModal.draft = null;
  pcModal.open = false;
  pcModal.draft = null;
  wechatModalOpen.value = false;
  shareModalOpen.value = false;
  uploadModalOpen.value = false;

  timelineLoaded.value = false;
  effLoaded.value = false;
  promptsLoaded.value = false;
  arenaLoaded.value = false;
  hallLoaded.value = false;
  favoritesLoaded.value = false;

  readerLoaded.value = false;
  favModalLoaded.value = false;
  pcModalLoaded.value = false;
  wechatModalLoaded.value = false;
  shareModalLoaded.value = false;
  uploadModalLoaded.value = false;

  jumpRequest.value = null;
  trainingMode.value = false;
  heroCollapsed.value = false;
  if (typeof document !== 'undefined') {
    document.body.classList.remove('training-mode');
  }
}

async function initAuth() {
  const tok = getStoredToken();
  if (!tok) {
    authChecked.value = true;
    return;
  }
  try {
    const res = await api.me();
    currentUser.value = res.user;
    selectedOwnerId.value = res.user.id;
    await loadOverview();
  } catch {
    setStoredToken('');
    resetSessionState();
  } finally {
    authChecked.value = true;
  }
}

async function onAuthenticated(user: AuthUser) {
  resetSessionState();
  currentUser.value = user;
  selectedOwnerId.value = user.id;
  activeTab.value = 'review';
  await loadOverview();
  showToast(`欢迎回来，${user.displayName}`);
}

async function logout() {
  const logoutToken = getStoredToken();
  try {
    await api.logout();
  } catch {
    // ignore
  }
  if (!logoutToken || getStoredToken() === logoutToken) {
    setStoredToken('');
    resetSessionState();
  }
}

async function loadOverview(onApplied?: () => void): Promise<boolean> {
  if (!currentUser.value) return false;
  overviewAbort?.abort();
  overviewAbort = new AbortController();
  const seq = ++overviewSeq;
  const targetOwnerId = selectedOwnerId.value || currentUser.value.id;
  try {
    const res = await api.getOverview(targetOwnerId, overviewAbort.signal);
    if (seq !== overviewSeq || !currentUser.value) return false;
    overview.value = res;
    selectedOwnerId.value = res.ownerUser.id;
    onApplied?.();
    return true;
  } catch (err) {
    if (isAbortError(err) || seq !== overviewSeq) return false;
    showToast(`加载数据失败：${errMsg(err)}`);
    return false;
  }
}

async function onOwnerChanged() {
  const ok = await loadOverview(() => {
    refreshTick.value += 1;
  });
  if (!ok && overview.value) {
    selectedOwnerId.value = overview.value.ownerUser.id;
  }
}

async function switchToSelf() {
  if (!currentUser.value) return;
  selectedOwnerId.value = currentUser.value.id;
  await onOwnerChanged();
}

async function onAdminSynced() {
  await loadOverview(() => {
    refreshTick.value += 1;
  });
}

function toggleTrainingMode() {
  trainingMode.value = !trainingMode.value;
  document.body.classList.toggle('training-mode', trainingMode.value);
  if (trainingMode.value) {
    heroCollapsed.value = true;
    if (activeTab.value === 'admin') activeTab.value = 'review';
    showToast('🎓 已进入培训演示模式');
  } else {
    showToast('已退出培训模式');
  }
}

function openReader(payload: { title: string; content: string }) {
  readerLoaded.value = true;
  reader.title = payload.title;
  reader.content = payload.content;
  reader.open = true;
}

function openFavModal(draft: FavoriteDraft) {
  favModalLoaded.value = true;
  favModal.draft = draft;
  favModal.open = true;
}

function openPromptCaseModal(draft: PromptCaseDraft) {
  pcModalLoaded.value = true;
  pcModal.draft = draft;
  pcModal.open = true;
}

function openWechatModal() {
  wechatModalLoaded.value = true;
  wechatModalOpen.value = true;
}

function openShareModal() {
  shareModalLoaded.value = true;
  shareModalOpen.value = true;
}

function openUploadModal() {
  uploadModalLoaded.value = true;
  uploadModalOpen.value = true;
}

async function onPromptCaseSaved() {
  await loadOverview(() => {
    refreshTick.value += 1;
  });
}

function onFavoriteMutated() {
  // Reconcile authoritative favoriteCount via overview without broadcasting refreshTick to unrelated tabs
  favTick.value += 1;
  void loadOverview();
}

async function removeFavorite(favId: string) {
  if (!favId || removingFavIds.has(favId)) return;
  removingFavIds.add(favId);
  try {
    await api.deleteFavorite(favId);
    favTick.value += 1;
    void loadOverview();
    showToast('已取消收藏');
  } catch (err) {
    showToast(`取消收藏失败：${errMsg(err)}`);
  } finally {
    removingFavIds.delete(favId);
  }
}

async function onWechatCreated(payload: { id: string; isoWeek: string }) {
  const ok = await loadOverview(() => {
    jumpToTimeline({ week: payload.isoWeek, anchorId: payload.id });
    refreshTick.value += 1;
  });
  if (!ok) {
    jumpToTimeline({ week: payload.isoWeek, anchorId: payload.id });
    refreshTick.value += 1;
  }
}

function jumpToTimeline(payload: { week?: string; repo?: string; anchorId?: string }) {
  timelineLoaded.value = true;
  activeTab.value = 'timeline';
  jumpRequest.value = { ...payload, seq: ++jumpSeq };
}

onMounted(() => {
  setUnauthorizedHandler(() => {
    const wasLoggedIn = Boolean(currentUser.value);
    resetSessionState();
    if (wasLoggedIn) {
      showToast('登录已过期，请重新登录');
    }
  });
  initAuth();
});

onBeforeUnmount(() => {
  setUnauthorizedHandler(null);
  overviewAbort?.abort();
  if (toastTimer) clearTimeout(toastTimer);
});
</script>
