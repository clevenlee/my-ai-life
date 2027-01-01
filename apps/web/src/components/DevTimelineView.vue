<template>
  <div>
    <!-- Subbar: Week Pills + Filters -->
    <div class="subbar">
      <div class="subbar-row">
        <span style="font-size:12px;font-weight:700;color:var(--muted);">📅 按周切换（周一~周日）：</span>
        <div class="week-pills">
          <button
            v-for="w in weeks"
            :key="w.isoWeek"
            class="week-pill"
            :class="{ active: currentWeek === w.isoWeek }"
            :title="`${w.monday} ~ ${w.sunday}`"
            @click="selectWeek(w.isoWeek)"
          >
            {{ w.sealed ? '🔒' : '🟢' }} {{ w.isoWeek }}
            <span style="opacity:.78;font-weight:500;">{{ w.monday.slice(5) }}~{{ w.sunday.slice(5) }}</span>
            <span class="w-badge">{{ w.humanTurns + w.wechatMilestones }}</span>
          </button>
        </div>
      </div>

      <div class="subbar-row">
        <button class="btn" @click="navCollapsed = !navCollapsed">
          {{ navCollapsed ? '▶ 展开导航' : '◀ 收起导航' }}
        </button>
        <select v-model="repoFilter" class="ctrl" @change="loadTimeline()">
          <option value="all">全部 {{ repos.length }} 个项目</option>
          <option v-for="r in repos" :key="r.id" :value="r.id">{{ r.label }} ({{ r.humanTurns }})</option>
        </select>
        <select v-model="roleFilter" class="ctrl" @change="loadTimeline()">
          <option value="all">全部角色/模式</option>
          <option value="codex_subagent">Codex 子智能体 / Orca 协调</option>
          <option value="codex_direct">Codex 直出</option>
          <option value="antigravity">Antigravity / Swarm</option>
          <option value="wechat">仅看微信大节点</option>
          <option value="has_orca">仅看含 Orca 协同链</option>
        </select>
        <input
          v-model="searchText"
          class="ctrl ctrl-search"
          type="text"
          placeholder="搜索当前周指令 / 摘要 / 输出..."
          @input="debouncedLoad"
        />
        <label class="toggle-lbl">
          <input v-model="showMinor" type="checkbox" />
          显示常规小操作（缩进弱化）
        </label>
        <label class="toggle-lbl" style="background:#fffbeb;border-color:#fde68a;color:#92400e;">
          <input v-model="onlyFavorites" type="checkbox" @change="loadTimeline()" />
          ⭐ 仅看已收藏
        </label>
        <button class="btn" @click="setAllOrca(true)">展开 Orca</button>
        <button class="btn" @click="setAllOrca(false)">折叠 Orca</button>
        <button
          v-if="!trainingMode"
          class="btn"
          :class="{ 'btn-primary': selectMode }"
          title="勾选多条提示词，合并为 1 条提示词组进行优秀提示词选入、收藏或申请上榜"
          @click="toggleSelectMode"
        >
          {{ selectMode ? `☑️ 退出多选 (${selectedIds.length})` : '☑️ 多选合并提示词' }}
        </button>
        <button v-if="!trainingMode && isSelf" class="btn btn-primary" @click="$emit('open-wechat-modal')">+ 补录微信/人工节点</button>
        <span style="margin-left:auto;font-size:12px;color:var(--subtle);">
          {{ currentWeek }} · 右侧 {{ nodes.length }} 节点
        </span>
      </div>
    </div>

    <!-- Split Layout: 400px Collapsible Left Nav + Right Feed -->
    <div class="split-shell">
      <aside class="left-nav" :class="{ collapsed: navCollapsed }">
        <div class="left-nav-head">
          <span>人工决策与大节点导航</span>
          <span>{{ navNodes.length }} 条<template v-if="minorHiddenCount > 0">（隐藏 {{ minorHiddenCount }} 条常规）</template></span>
        </div>
        <div v-if="!navNodes.length" style="padding:18px;font-size:12px;color:var(--subtle);text-align:center;">
          当前筛选条件下无节点
        </div>
        <button
          v-for="n in navNodes"
          :key="n.id"
          class="nav-item"
          :class="{
            active: activeNodeId === n.id,
            minor: n.importance === 'minor',
            wechat: n.kind === 'human_external',
          }"
          @click="scrollToNode(n.id)"
        >
          <div class="nav-meta">
            <span>{{ n.time.slice(5, 16) }}</span>
            <span class="repo-badge" :class="`repo-${n.repo}`">{{ n.repo }}</span>
            <span v-if="n.kind === 'human_external'" class="badge b-wechat">💬 微信</span>
            <span v-else-if="n.agent === 'codex'" class="badge b-codex">
              {{ n.mode === 'orca_coordinator' ? 'Codex协调' : n.mode === 'subagent' ? 'Codex小队' : 'Codex直出' }}
            </span>
            <span v-else class="badge b-agy">{{ n.mode === 'swarm' ? 'Agy Swarm' : 'Agy' }}</span>
            <span v-if="n.orcaChildren.length" class="badge b-orca">🔗{{ n.orcaChildren.length }}</span>
            <span v-if="n.favoriteId" class="badge b-gold">⭐</span>
            <span v-if="n.duration">⏱{{ n.duration }}</span>
          </div>
          <div class="nav-text">{{ n.outlineText || n.title }}</div>
        </button>
      </aside>

      <section class="right-pane">
        <div v-if="loading" class="empty-state">⏳ 正在从 SQLite 加载 {{ currentWeek }} 开发记录...</div>
        <div v-else-if="!nodes.length" class="empty-state">当前周 / 筛选条件下暂无匹配记录。</div>

        <template v-else>
          <template v-for="(n, idx) in visibleNodes" :key="n.id">
            <div v-if="idx === 0 || n.time.slice(0, 10) !== visibleNodes[idx - 1].time.slice(0, 10)" class="day-divider">
              📅 {{ n.time.slice(0, 10) }}
            </div>

            <article
              :id="`card-${n.id}`"
              class="card"
              :class="{ 'minor-card': n.importance === 'minor', flash: flashedId === n.id, 'selected-card': isSelected(n.id) }"
            >
              <div
                class="card-head"
                :class="n.kind === 'human_external' ? 'wechat' : n.agent === 'codex' ? 'codex' : 'agy'"
              >
                <div class="card-title-row">
                  <label
                    v-if="selectMode && n.kind === 'human_ai'"
                    class="card-select-chk"
                    @click.stop
                  >
                    <input type="checkbox" :checked="isSelected(n.id)" @change="toggleSelectNode(n.id)" />
                    <span>选入合并</span>
                  </label>
                  <span v-if="n.kind === 'human_external'" class="badge b-wechat">💬 微信/人工里程碑</span>
                  <span v-else-if="n.agent === 'codex'" class="badge b-codex">
                    {{ n.mode === 'orca_coordinator' ? '🧠 Codex 协调决策' : n.mode === 'subagent' ? '👥 Codex 子智能体' : '⚡ Codex 直出' }}
                  </span>
                  <span v-else class="badge b-agy">{{ n.mode === 'swarm' ? '🐝 Antigravity Swarm' : '✦ Antigravity' }}</span>
                  <span class="repo-badge" :class="`repo-${n.repo}`">{{ n.repo }}</span>
                  <span v-if="n.importance === 'minor'" class="badge b-muted">常规</span>
                  <span v-if="n.isCorrection" class="badge b-warn" title="检测到连续追问/纠偏信号">🔧 纠偏</span>
                  <span v-if="n.redactedCount && n.redactedCount > 0" class="badge b-good" :title="`系统已自动脱敏保护 ${n.redactedCount} 处敏感密钥/隐私数据`">
                    🛡️ 已脱敏 {{ n.redactedCount }}
                  </span>
                  <span v-if="n.insightCards?.length" class="badge b-gold">💡 AI教练点评</span>
                  <span class="card-title">{{ n.title }}</span>
                </div>
                <div class="card-meta-right">
                  <span>🕒 {{ n.time.slice(5, 16) }}</span>
                  <span v-if="n.duration">⏱ {{ n.duration }}</span>
                </div>
              </div>

              <div class="card-body">
                <!-- User Prompt Box (Distinct warm background + Copy + ⭐ Favorite!) -->
                <div class="msg-box prompt-box">
                  <div class="msg-head">
                    <span>{{ n.kind === 'human_external' ? '📌 人工协同事实与背景' : '👤 人类提示词 (User Prompt)' }}</span>
                    <div class="msg-actions">
                      <span>{{ fmtChars(n.promptChars || n.prompt.length) }}</span>
                      <button
                        v-if="n.kind === 'human_ai' && isSelf && !trainingMode"
                        class="btn btn-sm"
                        :class="n.promptCaseId ? 'btn-primary' : ''"
                        :title="n.promptCaseId ? '已选入你的优秀提示词，点击可在优秀提示词页管理或取消' : '将这条提示词选入你的优秀提示词，方便分享给同事学习'"
                        @click="onSelectPromptCaseClick(n)"
                      >
                        {{ n.promptCaseId ? '✨ 已选入优秀' : '✨ 选入优秀提示词' }}
                      </button>
                      <button
                        v-if="n.kind === 'human_ai'"
                        class="btn btn-sm btn-fav"
                        :class="{ active: Boolean(n.favoriteId) }"
                        @click="onFavoriteClick(n)"
                      >
                        {{ n.favoriteId ? '★ 已收藏' : '☆ 收藏提示词' }}
                      </button>
                      <button class="btn btn-sm" @click="doCopy(n.prompt)">📋 复制</button>
                      <button class="btn btn-sm" @click="$emit('open-reader', { title: n.title, content: n.prompt })">⛶ 全屏</button>
                    </div>
                  </div>
                  <div class="msg-content">{{ n.prompt }}</div>
                  <div v-if="n.attachments?.length" class="msg-foot">
                    <span>📎 附件：{{ n.attachments.join(' · ') }}</span>
                  </div>
                </div>

                <!-- Anchored Private AI Coach Rewrite Card inline -->
                <div
                  v-for="ic in n.insightCards || []"
                  :key="ic.id"
                  class="msg-box gold-box"
                  style="border-left:4px solid #7c3aed;"
                >
                  <div class="msg-head">
                    <span>💡 AI 教练针对本轮的优化建议：{{ ic.title }}</span>
                    <div class="msg-actions">
                      <button
                        v-if="ic.suggestedPrompt"
                        class="btn btn-sm btn-primary"
                        @click="doCopy(ic.suggestedPrompt)"
                      >
                        📋 复制优化版 Prompt
                      </button>
                    </div>
                  </div>
                  <div class="msg-content" style="font-size:12.5px;">
                    <div v-if="ic.summary" style="margin-bottom:6px;color:#4c1d95;">{{ ic.summary }}</div>
                    <div v-if="ic.suggestedPrompt" style="white-space:pre-wrap;background:#fff;padding:8px 10px;border-radius:6px;border:1px solid #fde68a;">{{ ic.suggestedPrompt }}</div>
                  </div>
                </div>

                <!-- AI Output Box (Scroll cap + Top & Bottom synchronized Expand/Collapse + Fullscreen) -->
                <div v-if="n.output?.trim()" class="msg-box output-box">
                  <div class="msg-head">
                    <span>{{ n.kind === 'human_external' ? '🔗 工程闭环影响' : '🤖 AI 输出与执行结果' }}</span>
                    <div class="msg-actions">
                      <span>{{ fmtChars(n.outputChars || n.output.length) }}</span>
                      <button v-if="n.output.length > 520" class="btn btn-sm" @click="toggleExpand(n.id)">
                        {{ expandedOutputs[n.id] ? '▲ 收起' : '▼ 展开全部' }}
                      </button>
                      <button class="btn btn-sm" @click="$emit('open-reader', { title: `AI输出：${n.title}`, content: n.output })">⛶ 全屏</button>
                    </div>
                  </div>
                  <div class="msg-content" :class="n.output.length > 520 ? (expandedOutputs[n.id] ? 'expanded' : 'clamped') : ''">
                    {{ !expandedOutputs[n.id] && n.output.length > 520 ? `${n.output.slice(0, 560)}…` : n.output }}
                  </div>
                  <div class="msg-foot">
                    <span>{{ n.toolCalls ? `🔧 工具调用 ${n.toolCalls} 次 · ` : '' }}{{ fmtChars(n.outputChars || n.output.length) }}</span>
                    <div class="msg-actions">
                      <button v-if="n.output.length > 520" class="btn btn-sm" @click="toggleExpand(n.id)">
                        {{ expandedOutputs[n.id] ? '▲ 收起' : '▼ 展开全部' }}
                      </button>
                      <button class="btn btn-sm" @click="doCopy(n.output)">📋 复制</button>
                      <button class="btn btn-sm" @click="$emit('open-reader', { title: `AI输出：${n.title}`, content: n.output })">⛶ 全屏</button>
                    </div>
                  </div>
                </div>

                <!-- Nested Collapsible Indented Orca Sub-Tree -->
                <div v-if="n.orcaChildren.length" class="orca-subtree">
                  <div class="orca-toggle-bar" @click="toggleOrca(n.id)">
                    <span>
                      {{ openOrca[n.id] ? '▼' : '▶' }} 🔗 Orca 跨 Harness 协同链：Codex 协调 ➔ Antigravity 施工（{{ n.orcaChildren.length }} 次派单 · 累计 {{ totalOrcaMin(n) }} 分钟）
                    </span>
                    <span style="font-size:11px;font-weight:600;">点击展开 / 折叠</span>
                  </div>
                  <div v-if="openOrca[n.id]">
                    <div v-for="c in n.orcaChildren" :key="c.id" class="orca-card">
                      <div class="orca-card-head">
                        <span>↳ {{ c.title }}</span>
                        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                          <span class="badge" :class="c.verdict === 'agy_fit' ? 'b-good' : c.verdict === 'codex_direct' ? 'b-danger' : 'b-warn'">
                            {{ c.verdictLabel || c.verdict }}
                          </span>
                          <span class="badge b-muted">🕒 {{ c.time.slice(5, 16) }} · ⏱ {{ c.duration }}</span>
                        </div>
                      </div>
                      <div class="orca-card-body">
                        <div v-if="c.prompt" class="msg-box spec-box">
                          <div class="msg-head">
                            <span>📋 Codex 下发任务书 (Dispatch Spec)</span>
                            <div class="msg-actions">
                              <span>{{ fmtChars(c.promptChars) }}</span>
                              <button class="btn btn-sm" @click="doCopy(c.prompt)">📋 复制</button>
                              <button class="btn btn-sm" @click="$emit('open-reader', { title: `任务书：${c.title}`, content: c.prompt })">⛶ 全屏</button>
                            </div>
                          </div>
                          <div class="msg-content clamped">{{ c.prompt }}</div>
                        </div>
                        <div v-if="c.output" class="msg-box output-box">
                          <div class="msg-head">
                            <span>✅ Worker 交付回执 (Result)</span>
                            <div class="msg-actions">
                              <span>{{ fmtChars(c.outputChars) }}</span>
                              <button v-if="c.output.length > 420" class="btn btn-sm" @click="toggleExpand(c.id)">
                                {{ expandedOutputs[c.id] ? '▲ 收起' : '▼ 展开全部' }}
                              </button>
                              <button class="btn btn-sm" @click="$emit('open-reader', { title: `回执：${c.title}`, content: c.output })">⛶ 全屏</button>
                            </div>
                          </div>
                          <div class="msg-content" :class="c.output.length > 420 ? (expandedOutputs[c.id] ? 'expanded' : 'clamped') : ''">
                            {{ !expandedOutputs[c.id] && c.output.length > 420 ? `${c.output.slice(0, 460)}…` : c.output }}
                          </div>
                          <div class="msg-foot">
                            <span>{{ fmtChars(c.outputChars) }}</span>
                            <div class="msg-actions">
                              <button v-if="c.output.length > 420" class="btn btn-sm" @click="toggleExpand(c.id)">
                                {{ expandedOutputs[c.id] ? '▲ 收起' : '▼ 展开全部' }}
                              </button>
                              <button class="btn btn-sm" @click="$emit('open-reader', { title: `回执：${c.title}`, content: c.output })">⛶ 全屏</button>
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </article>
          </template>

          <div
            v-if="nodes.length > visibleLimit"
            ref="loadMoreSentinelRef"
            style="display:flex;align-items:center;justify-content:center;gap:12px;padding:16px;margin-top:8px;background:var(--surface);border:1px dashed var(--border-strong);border-radius:10px;"
          >
            <span style="font-size:12.5px;color:var(--muted);">
              已渲染 {{ visibleNodes.length }} / {{ nodes.length }} 条记录
            </span>
            <button class="btn btn-primary btn-sm" @click="loadMoreNodes">
              继续加载 {{ Math.min(PAGE_SIZE, nodes.length - visibleLimit) }} 条
            </button>
            <button class="btn btn-sm" @click="visibleLimit = nodes.length">
              全部展开 ({{ nodes.length }})
            </button>
          </div>
        </template>
      </section>
    </div>
    <!-- Sticky Floating Batch Merge Dock -->
    <div v-if="selectMode && selectedIds.length > 0 && !trainingMode" class="batch-dock">
      <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
        <span style="font-weight:800;font-size:13.5px;">🧩 已勾选 {{ selectedIds.length }} 条提示词</span>
        <span style="font-size:12px;color:#cbd5e1;">将按时间顺序合成为 1 条提示词组记录（可在弹窗中微调并申请上榜）</span>
      </div>
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
        <button v-if="isSelf" class="btn btn-primary" @click="mergeSelectedToPromptCase">
          ✨ 合并选入优秀提示词（1条）
        </button>
        <button class="btn btn-fav" @click="mergeSelectedToFavorite">
          ⭐ 合并收藏（1条）
        </button>
        <button class="btn" @click="clearSelection">清空</button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import type { ProjectMeta, TimelineNode, WeekMeta } from '@my-ai-life/shared';
import { api } from '../api/client';
import { copyToClipboard, errMsg, fmtChars, isAbortError } from '../utils/format';
import { detectHarnessTags, mergeTimelineNodesToGroup } from '../utils/harness';
import type { FavoriteDraft } from './FavoriteModal.vue';
import type { PromptCaseDraft } from './PromptCaseModal.vue';

const props = defineProps<{
  ownerId: string;
  isSelf: boolean;
  weeks: WeekMeta[];
  repos: ProjectMeta[];
  defaultWeek: string;
  trainingMode: boolean;
  refreshTick: number;
  favTick: number;
  active: boolean;
  jumpRequest: { week?: string; repo?: string; anchorId?: string; seq: number } | null;
}>();

const emit = defineEmits<{
  (e: 'open-reader', payload: { title: string; content: string }): void;
  (e: 'open-favorite-modal', draft: FavoriteDraft): void;
  (e: 'open-prompt-case-modal', draft: PromptCaseDraft): void;
  (e: 'remove-favorite', favId: string): void;
  (e: 'open-wechat-modal'): void;
  (e: 'toast', msg: string): void;
}>();

const PAGE_SIZE = 50;

const currentWeek = ref(props.defaultWeek || props.weeks[0]?.isoWeek || '');
const repoFilter = ref('all');
const roleFilter = ref('all');
const searchText = ref('');
const showMinor = ref(false);
const onlyFavorites = ref(false);
const navCollapsed = ref(false);
const loading = ref(false);
const nodes = ref<TimelineNode[]>([]);
const visibleLimit = ref(PAGE_SIZE);
const loadMoreSentinelRef = ref<HTMLElement | null>(null);
const activeNodeId = ref('');
const flashedId = ref('');

const visibleNodes = computed(() => nodes.value.slice(0, visibleLimit.value));

const expandedOutputs = reactive<Record<string, boolean>>({});
const openOrca = reactive<Record<string, boolean>>({});
const selectMode = ref(false);
const selectedMap = reactive<Record<string, TimelineNode>>({});
const selectedIds = computed(() => Object.keys(selectedMap));

function isSelected(id: string): boolean {
  return Boolean(selectedMap[id]);
}

function toggleSelectMode() {
  selectMode.value = !selectMode.value;
  if (!selectMode.value) clearSelection();
}

function toggleSelectNode(id: string) {
  if (selectedMap[id]) {
    delete selectedMap[id];
  } else {
    const found = nodes.value.find((n) => n.id === id);
    if (found) selectedMap[id] = found;
  }
}

function clearSelection() {
  for (const k of Object.keys(selectedMap)) delete selectedMap[k];
}

function loadMoreNodes() {
  visibleLimit.value = Math.min(nodes.value.length, visibleLimit.value + PAGE_SIZE);
}

function mergeSelectedToPromptCase() {
  const list = Object.values(selectedMap);
  if (!list.length) return;
  const merged = mergeTimelineNodesToGroup(list);
  emit('open-prompt-case-modal', {
    tags: merged.tags,
    repo: merged.repo,
    isoWeek: merged.isoWeek,
    anchorId: merged.anchorId,
    time: merged.time,
    title: merged.title,
    summary: merged.summary,
    highlights: list.length > 1 ? [`由 ${list.length} 条连续提示词合并组成的实战提示词组`] : [],
    originalPrompt: merged.originalPrompt,
    outcome: '',
    improvedPrompt: '',
    attachments: [],
  });
  clearSelection();
  selectMode.value = false;
}

function mergeSelectedToFavorite() {
  const list = Object.values(selectedMap);
  if (!list.length) return;
  const merged = mergeTimelineNodesToGroup(list);
  emit('open-favorite-modal', {
    sourceOwnerId: props.ownerId,
    sourceType: 'custom',
    sourceId: null,
    repo: merged.repo,
    isoWeek: merged.isoWeek || null,
    category: '提示词组模板',
    tags: merged.tags,
    title: merged.title,
    promptText: merged.originalPrompt,
    improvedText: '',
    note: merged.summary,
  });
  clearSelection();
  selectMode.value = false;
}

const navNodes = computed(() => nodes.value.filter((n) => showMinor.value || n.importance === 'major'));
const minorHiddenCount = computed(() => nodes.value.length - navNodes.value.length);

let searchTimer: ReturnType<typeof setTimeout> | null = null;
let flashTimer: ReturnType<typeof setTimeout> | null = null;
let reqSeq = 0;
let abortCtrl: AbortController | null = null;
let dirty = false;
let lastHandledJumpSeq = 0;
let sentinelObserver: IntersectionObserver | null = null;

function markDirty(clearData = false) {
  reqSeq += 1;
  abortCtrl?.abort();
  if (searchTimer) {
    clearTimeout(searchTimer);
    searchTimer = null;
  }
  loading.value = false;
  dirty = true;
  if (clearData) {
    nodes.value = [];
    activeNodeId.value = '';
  }
}

function debouncedLoad() {
  if (searchTimer) clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    searchTimer = null;
    loadTimeline();
  }, 180);
}

async function loadTimeline(resetLimit = true) {
  if (!currentWeek.value && props.weeks.length) {
    currentWeek.value = props.defaultWeek || props.weeks[0].isoWeek;
  }
  if (!currentWeek.value) {
    reqSeq += 1;
    abortCtrl?.abort();
    loading.value = false;
    nodes.value = [];
    dirty = false;
    return;
  }
  abortCtrl?.abort();
  abortCtrl = new AbortController();
  const seq = ++reqSeq;
  dirty = false;
  loading.value = true;
  try {
    const res = await api.getTimeline(
      {
        ownerId: props.ownerId,
        week: currentWeek.value,
        repo: repoFilter.value,
        role: roleFilter.value,
        q: searchText.value,
        onlyFavorites: onlyFavorites.value,
      },
      abortCtrl.signal,
    );
    if (seq !== reqSeq) return;
    nodes.value = res.nodes;
    if (resetLimit) visibleLimit.value = PAGE_SIZE;
  } catch (err) {
    if (isAbortError(err) || seq !== reqSeq) return;
    dirty = true;
    emit('toast', `加载开发记录失败：${errMsg(err)}`);
  } finally {
    if (seq === reqSeq) loading.value = false;
  }
}

function selectWeek(wk: string) {
  if (currentWeek.value !== wk) {
    clearSelection();
  }
  currentWeek.value = wk;
  loadTimeline();
}

function toggleExpand(id: string) {
  expandedOutputs[id] = !expandedOutputs[id];
}

function toggleOrca(id: string) {
  openOrca[id] = !openOrca[id];
}

function setAllOrca(val: boolean) {
  for (const n of nodes.value) {
    if (n.orcaChildren.length) openOrca[n.id] = val;
  }
}

function totalOrcaMin(n: TimelineNode): string {
  return n.orcaChildren.reduce((s, c) => s + (c.durationMin || 0), 0).toFixed(0);
}

async function scrollToNode(id: string) {
  activeNodeId.value = id;
  const idx = nodes.value.findIndex((n) => n.id === id);
  if (idx >= visibleLimit.value) {
    visibleLimit.value = Math.min(nodes.value.length, idx + 15);
    await nextTick();
  }
  const el = document.getElementById(`card-${id}`);
  if (el) {
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    flashedId.value = id;
    if (flashTimer) clearTimeout(flashTimer);
    flashTimer = setTimeout(() => {
      if (flashedId.value === id) flashedId.value = '';
    }, 1400);
  }
}

async function doCopy(text: string) {
  const ok = await copyToClipboard(text);
  emit('toast', ok ? '已复制到剪贴板' : '复制失败');
}

function onSelectPromptCaseClick(n: TimelineNode) {
  const harnessTags = detectHarnessTags(n);
  emit('open-prompt-case-modal', {
    id: n.promptCaseId || undefined,
    tags: [...harnessTags],
    repo: n.repo,
    isoWeek: n.isoWeek,
    anchorId: n.id,
    time: n.time.slice(0, 16),
    title: n.title,
    summary: n.outlineText || n.title,
    highlights: [],
    originalPrompt: n.prompt,
    outcome: '',
    // Keep improvedPrompt empty by default (never auto-copy originalPrompt)
    improvedPrompt: '',
    attachments: [],
  });
}

function onFavoriteClick(n: TimelineNode) {
  if (n.favoriteId) {
    emit('remove-favorite', n.favoriteId);
    return;
  }
  emit('open-favorite-modal', {
    sourceOwnerId: props.ownerId,
    sourceType: 'timeline',
    sourceId: n.id,
    repo: n.repo,
    isoWeek: n.isoWeek,
    category: n.orcaChildren.length ? '多智能体编排' : '开发实战提示词',
    tags: [n.repo, n.agent],
    title: n.title,
    promptText: n.prompt,
    improvedText: '',
    note: `收藏自开发记录 ${n.time.slice(0, 16)}（${n.agent}/${n.mode}）`,
  });
}

async function handleJumpRequest(req: NonNullable<typeof props.jumpRequest>) {
  lastHandledJumpSeq = req.seq;
  if (req.week && req.week !== currentWeek.value) {
    clearSelection();
    currentWeek.value = req.week;
  } else if (!currentWeek.value) {
    currentWeek.value = props.defaultWeek || props.weeks[0]?.isoWeek || '';
  }
  repoFilter.value = req.repo || 'all';
  roleFilter.value = 'all';
  searchText.value = '';
  onlyFavorites.value = false;
  await loadTimeline();
  if (req.anchorId) {
    await nextTick();
    await scrollToNode(req.anchorId);
  }
}

watch(loadMoreSentinelRef, (el) => {
  sentinelObserver?.disconnect();
  sentinelObserver = null;
  if (!el || typeof IntersectionObserver === 'undefined') return;
  sentinelObserver = new IntersectionObserver(
    (entries) => {
      if (entries.some((e) => e.isIntersecting) && visibleLimit.value < nodes.value.length) {
        loadMoreNodes();
      }
    },
    { rootMargin: '240px' },
  );
  sentinelObserver.observe(el);
});

onMounted(() => {
  // Prioritize pending jumpRequest on first lazy mount to avoid double-fetching defaultWeek!
  if (props.jumpRequest && props.jumpRequest.seq !== lastHandledJumpSeq) {
    handleJumpRequest(props.jumpRequest);
  } else if (props.active) {
    loadTimeline();
  } else {
    dirty = true;
  }
});

onBeforeUnmount(() => {
  if (searchTimer) clearTimeout(searchTimer);
  if (flashTimer) clearTimeout(flashTimer);
  abortCtrl?.abort();
  sentinelObserver?.disconnect();
});

watch(
  () => [props.ownerId, props.defaultWeek, props.refreshTick, props.favTick, props.active, props.jumpRequest] as const,
  ([newOwner, newDefaultWeek, newRefresh, newFav, isActive, jumpReq], [oldOwner, oldDefaultWeek, oldRefresh, oldFav]) => {
    const ownerChanged = newOwner !== oldOwner;
    const defaultWeekChanged = newDefaultWeek !== oldDefaultWeek;
    const currentWeekInvalid = Boolean(currentWeek.value && !props.weeks.some((w) => w.isoWeek === currentWeek.value));
    const dataChanged = ownerChanged || defaultWeekChanged || newRefresh !== oldRefresh || newFav !== oldFav;
    const onlyFavChanged = !ownerChanged && !defaultWeekChanged && newRefresh === oldRefresh && newFav !== oldFav;

    if (ownerChanged) {
      clearSelection();
      selectMode.value = false;
      repoFilter.value = 'all';
      nodes.value = [];
      activeNodeId.value = '';
    }

    if (ownerChanged || defaultWeekChanged || currentWeekInvalid || !currentWeek.value) {
      const nextWeek = newDefaultWeek || props.weeks[0]?.isoWeek || '';
      if (nextWeek !== currentWeek.value) {
        clearSelection();
        currentWeek.value = nextWeek;
      }
    }

    // Always prioritize an unhandled jumpRequest before generic active/dirty refresh to prevent double-fetch!
    if (isActive && jumpReq && jumpReq.seq !== lastHandledJumpSeq) {
      handleJumpRequest(jumpReq);
      return;
    }

    if (!isActive) {
      if (dataChanged || currentWeekInvalid) {
        markDirty(ownerChanged);
      }
      return;
    }

    if (!currentWeek.value) {
      reqSeq += 1;
      abortCtrl?.abort();
      loading.value = false;
      nodes.value = [];
      dirty = false;
      return;
    }

    if (dataChanged || currentWeekInvalid || dirty) {
      loadTimeline(!onlyFavChanged);
    }
  },
);
</script>
