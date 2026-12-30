<template>
  <div class="page-container">
    <!-- Top Header & Period Granularity Controls -->
    <div class="panel">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
        <div>
          <h2 style="margin:0;font-size:19px;font-weight:800;">⚔️ AI Native 擂台</h2>
          <p style="margin:4px 0 0;font-size:12.5px;color:var(--muted);">
            团队级公开榜单，按日 / 周 / 月呈现各梯队 AI 研发实战表现、动态多维评分与亮点总结（个人私密教练点评仅在「📊 工作复盘」中对自己可见）。
          </p>
        </div>

        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
          <div class="main-tabs">
            <button
              v-for="g in periodTabs"
              :key="g.id"
              class="main-tab"
              :class="{ active: periodType === g.id }"
              @click="switchPeriodType(g.id)"
            >
              {{ g.label }}
            </button>
          </div>

          <select
            v-if="leaderboard?.availablePeriods.length"
            v-model="selectedPeriodKey"
            class="ctrl"
            style="min-width:165px;font-weight:700;"
            @change="loadLeaderboard"
          >
            <option v-for="p in leaderboard.availablePeriods" :key="p.periodKey" :value="p.periodKey">
              {{ p.periodKey }} ({{ p.count }} 人上榜)
            </option>
          </select>
        </div>
      </div>
    </div>

    <!-- Star of the Month Showcase Banner -->
    <section v-if="leaderboard?.starsOfMonth.length" class="arena-star-banner">
      <div class="arena-star-head">
        <div>
          <div class="arena-star-title">🌟 本月之星 · AI Native 标杆</div>
          <div class="arena-star-sub">
            周期 {{ leaderboard.starsOfMonth[0].periodKey }} · 规则版本 {{ leaderboard.starsOfMonth[0].ruleVersion }}
          </div>
        </div>
        <span class="badge b-gold" style="font-size:12px;">🏆 荣誉殿堂</span>
      </div>

      <div class="arena-star-grid">
        <div v-for="star in leaderboard.starsOfMonth" :key="star.id" class="arena-star-card">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
            <div>
              <strong style="font-size:15.5px;color:#fff;">{{ star.displayName }}</strong>
              <span style="font-size:12px;color:#cbd5e1;margin-left:6px;">@{{ star.username }}</span>
            </div>
            <div style="display:flex;align-items:center;gap:6px;">
              <span class="arena-score-pill star">{{ star.totalScore.toFixed(1) }} 分</span>
              <span v-if="star.bonusScore > 0" class="badge b-gold">+{{ star.bonusScore.toFixed(1) }} 加分</span>
            </div>
          </div>
          <p v-if="star.publicHighlight" class="arena-star-highlight">{{ star.publicHighlight }}</p>
        </div>
      </div>
    </section>

    <!-- Period Markdown Summary -->
    <div v-if="leaderboard?.periodSummary?.summaryMarkdown" class="panel" style="border-left:4px solid #2563eb;">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
        <h3 style="margin:0;font-size:15px;font-weight:800;">📝 本期团队复盘综述（{{ leaderboard.periodSummary.periodKey }}）</h3>
        <div style="display:flex;align-items:center;gap:6px;">
          <span class="badge b-codex">{{ leaderboard.periodSummary.ruleVersion }}</span>
          <span style="font-size:11.5px;color:var(--subtle);">分析于 {{ leaderboard.periodSummary.analyzedAt }}</span>
        </div>
      </div>
      <div class="md-container" style="font-size:13px;">
        <MarkdownBlock :content="leaderboard.periodSummary.summaryMarkdown" />
      </div>
    </div>

    <!-- Loading / Empty State -->
    <div v-if="loading" class="empty-state">⏳ 正在加载 AI Native 擂台榜单...</div>
    <div v-else-if="!hasAnyEntries" class="empty-state">
      <div style="font-size:16px;font-weight:800;color:var(--text);margin-bottom:8px;">⚔️ 当前周期暂无擂台评估报告</div>
      <p style="margin:0;font-size:13px;color:var(--muted);">
        切换其他周期粒度（日 / 周 / 月），或等待管理员完成本周期 AI Native 评估并发布榜单。
      </p>
    </div>

    <!-- Tiered Leaderboard Sections: S / A / B / C -->
    <template v-else>
      <section v-for="tMeta in visibleTiers" :key="tMeta.tier" class="panel arena-tier-section" :class="`tier-${tMeta.tier.toLowerCase()}`">
        <div class="arena-tier-head">
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
            <span class="arena-tier-badge" :class="`tier-${tMeta.tier.toLowerCase()}`">{{ tMeta.label }}</span>
            <span style="font-size:12.5px;color:var(--muted);font-weight:600;">{{ tMeta.range }}</span>
          </div>
          <span class="badge b-muted">{{ leaderboard!.tiers[tMeta.tier].length }} 人</span>
        </div>

        <div class="arena-cards">
          <article
            v-for="(entry, idx) in leaderboard!.tiers[tMeta.tier]"
            :key="entry.id"
            class="arena-card"
          >
            <div class="arena-card-head">
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <span class="arena-rank">#{{ idx + 1 }}</span>
                <strong style="font-size:15px;">{{ entry.displayName }}</strong>
                <span style="font-size:12px;color:var(--subtle);">@{{ entry.username }}</span>
                <span v-if="entry.isStarOfMonth" class="badge b-gold">🌟 本月之星</span>
                <span class="badge b-muted">{{ entry.ruleVersion }}</span>
                <span v-if="entry.bonusScore > 0" class="badge b-good">⚡ +{{ entry.bonusScore.toFixed(1) }} 加分</span>
              </div>
              <div style="display:flex;align-items:center;gap:8px;">
                <span class="arena-score-pill" :class="`tier-${entry.tier.toLowerCase()}`">
                  {{ entry.totalScore.toFixed(1) }} / 10.0
                </span>
              </div>
            </div>

            <div v-if="entry.publicHighlight" class="arena-highlight">
              <strong>✨ 亮点评价：</strong>{{ entry.publicHighlight }}
            </div>

            <!-- Dynamic Dimensions Grid -->
            <div v-if="entry.dimensions.length" class="arena-dim-grid">
              <div
                v-for="dim in entry.dimensions"
                :key="dim.key"
                class="arena-dim-chip"
                :class="{ bonus: dim.isBonus }"
              >
                <div class="arena-dim-top">
                  <span class="arena-dim-label">
                    <template v-if="dim.isBonus">⚡ </template>{{ dim.label }}
                  </span>
                  <span class="arena-dim-score">
                    {{ dim.isBonus && dim.score > 0 ? `+${dim.score.toFixed(1)}` : dim.score.toFixed(1) }}
                    <span v-if="!dim.isBonus && dim.weight > 0" class="arena-dim-weight">
                      ({{ Math.round(dim.weight * 100) }}%)
                    </span>
                  </span>
                </div>
                <div v-if="dim.note" class="arena-dim-note">{{ dim.note }}</div>
              </div>
            </div>
          </article>
        </div>
      </section>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { ArenaLeaderboardResponse, ArenaPeriodType, ArenaTier } from '@my-ai-life/shared';
import { api } from '../api/client';
import MarkdownBlock from '../components/MarkdownBlock.vue';
import { errMsg, isAbortError } from '../utils/format';

const props = defineProps<{ refreshTick: number; active: boolean }>();
const emit = defineEmits<{ (e: 'toast', msg: string): void }>();

const periodTabs: { id: ArenaPeriodType; label: string }[] = [
  { id: 'day', label: '日榜' },
  { id: 'week', label: '周榜' },
  { id: 'month', label: '月榜' },
];

const tierMetaList: { tier: ArenaTier; label: string; range: string }[] = [
  { tier: 'S', label: 'S 级', range: '9.0 – 10.0 分 · 卓越领跑' },
  { tier: 'A', label: 'A 级', range: '7.0 – 8.9 分 · 优秀稳健' },
  { tier: 'B', label: 'B 级', range: '5.0 – 6.9 分 · 持续成长' },
  { tier: 'C', label: 'C 级', range: '< 5.0 分 · 起步探索' },
];

const periodType = ref<ArenaPeriodType>('week');
const selectedPeriodKey = ref('');
const loading = ref(false);
const leaderboard = ref<ArenaLeaderboardResponse | null>(null);

const visibleTiers = computed(() => {
  if (!leaderboard.value) return [];
  return tierMetaList.filter((m) => (leaderboard.value?.tiers[m.tier]?.length || 0) > 0);
});

const hasAnyEntries = computed(() => visibleTiers.value.length > 0);

let reqSeq = 0;
let abortCtrl: AbortController | null = null;
let dirty = false;

function markDirty() {
  reqSeq += 1;
  abortCtrl?.abort();
  loading.value = false;
  dirty = true;
}

async function loadLeaderboard() {
  abortCtrl?.abort();
  abortCtrl = new AbortController();
  const seq = ++reqSeq;
  dirty = false;
  loading.value = true;
  try {
    const res = await api.getArenaLeaderboard(
      {
        periodType: periodType.value,
        periodKey: selectedPeriodKey.value || undefined,
      },
      abortCtrl.signal,
    );
    if (seq !== reqSeq) return;
    leaderboard.value = res;
    selectedPeriodKey.value = res.periodKey;
  } catch (err) {
    if (isAbortError(err) || seq !== reqSeq) return;
    dirty = true;
    emit('toast', `加载擂台榜单失败：${errMsg(err)}`);
  } finally {
    if (seq === reqSeq) loading.value = false;
  }
}

function switchPeriodType(next: ArenaPeriodType) {
  if (periodType.value === next) return;
  periodType.value = next;
  selectedPeriodKey.value = '';
  loadLeaderboard();
}

onMounted(() => {
  if (props.active) loadLeaderboard();
  else dirty = true;
});

onBeforeUnmount(() => {
  abortCtrl?.abort();
});

watch(
  () => props.refreshTick,
  () => {
    if (props.active) loadLeaderboard();
    else markDirty();
  },
);

watch(
  () => props.active,
  (isActive) => {
    if (isActive && dirty) loadLeaderboard();
  },
);
</script>
