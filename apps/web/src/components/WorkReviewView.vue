<template>
  <div class="page-container">
    <!-- Period & Granularity Controls -->
    <div class="panel">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:12px;">
        <div>
          <h2 style="margin:0;font-size:18px;font-weight:800;">📊 多周期个人工作复盘</h2>
          <p style="margin:4px 0 0;font-size:12.5px;color:var(--muted);">
            按周一~周日自然周、月、季、年或自选时间段汇总所有并行项目的主要业务进展、工作类型分布、下一步建议与资源消耗。
          </p>
        </div>
        <div class="main-tabs">
          <button
            v-for="g in granularities"
            :key="g.id"
            class="main-tab"
            :class="{ active: granularity === g.id }"
            @click="switchGranularity(g.id)"
          >
            {{ g.label }}
          </button>
        </div>
      </div>

      <!-- Period Selector -->
      <div v-if="granularity !== 'custom'" class="week-pills">
        <button
          v-for="p in review?.availablePeriods || []"
          :key="p.key"
          class="week-pill"
          :class="{ active: periodKey === p.key }"
          @click="selectPeriod(p.key)"
        >
          {{ p.label }}
          <span class="w-badge">{{ p.turns }}</span>
        </button>
      </div>
      <div v-else style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
        <span style="font-size:12.5px;font-weight:700;color:var(--muted);">自定义日期段：</span>
        <input v-model="customStart" type="date" class="ctrl" />
        <span>至</span>
        <input v-model="customEnd" type="date" class="ctrl" />
        <button class="btn btn-primary" @click="loadReview">查询复盘</button>
      </div>
    </div>

    <!-- Totals KPI Strip -->
    <div v-if="review" class="kpi-strip">
      <div class="kpi-box">
        <div class="kpi-box-v">{{ review.startDate }} ~ {{ review.endDate }}</div>
        <div class="kpi-box-l">当前复盘周期（{{ review.periodKey }}）</div>
      </div>
      <div class="kpi-box">
        <div class="kpi-box-v">{{ review.totals.activeRepos }} 个</div>
        <div class="kpi-box-l">本周期并行活跃项目</div>
      </div>
      <div class="kpi-box">
        <div class="kpi-box-v">{{ review.totals.humanTurns }} 轮</div>
        <div class="kpi-box-l">人工指令（含 {{ review.totals.majorTurns }} 核心里程碑）</div>
      </div>
      <div class="kpi-box">
        <div class="kpi-box-v">{{ review.totals.orcaDispatches }} 次</div>
        <div class="kpi-box-l">Orca 跨 Harness 派单</div>
      </div>
      <div class="kpi-box">
        <div class="kpi-box-v">{{ review.totals.activeHours }} h</div>
        <div class="kpi-box-l">估算活跃协同工时</div>
      </div>
      <div class="kpi-box">
        <div class="kpi-box-v">{{ review.totals.wechatMilestones }} 条</div>
        <div class="kpi-box-l">业务/微信协同大节点</div>
      </div>
    </div>

    <!-- Private AI Coach Feedback Card (Self or Admin Only) -->
    <div v-if="canViewCoaching && activeCoaching" class="panel coaching-card">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:10px;">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <h3 style="margin:0;font-size:15.5px;font-weight:800;">🧠 AI 教练点评</h3>
          <span class="arena-tier-badge sm" :class="`tier-${activeCoaching.tier.toLowerCase()}`">
            {{ activeCoaching.tier }} 级 · {{ activeCoaching.totalScore.toFixed(1) }} 分
          </span>
          <span v-if="activeCoaching.bonusScore > 0" class="badge b-good">
            ⚡ +{{ activeCoaching.bonusScore.toFixed(1) }} 加分
          </span>
          <span class="badge b-codex">{{ coachingPeriodLabel(activeCoaching.periodType) }} · {{ activeCoaching.periodKey }}</span>
          <span class="badge b-muted">{{ activeCoaching.ruleVersion }}</span>
        </div>

        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <select
            v-if="coachingItems.length > 1"
            v-model="selectedCoachingId"
            class="ctrl"
            style="font-size:12px;"
          >
            <option v-for="item in coachingItems" :key="item.id" :value="item.id">
              {{ coachingPeriodLabel(item.periodType) }} {{ item.periodKey }} ({{ item.totalScore.toFixed(1) }}分 · {{ item.tier }}级)
            </option>
          </select>
          <span style="font-size:11.5px;color:var(--subtle);">仅本人及管理员可见 · {{ activeCoaching.analyzedAt }}</span>
        </div>
      </div>

      <div v-if="activeCoaching.dimensions.length" class="arena-dim-grid" style="margin-bottom:12px;">
        <div
          v-for="dim in activeCoaching.dimensions"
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

      <div v-if="activeCoaching.privateCoaching" class="coaching-body md-container">
        <MarkdownBlock :content="activeCoaching.privateCoaching" />
      </div>
      <div v-else-if="activeCoaching.publicHighlight" class="coaching-body">
        {{ activeCoaching.publicHighlight }}
      </div>
    </div>

    <!-- Main Project Summary Table (User's Original Table Format!) -->
    <div class="panel">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:8px;flex-wrap:wrap;">
        <h3 style="margin:0;font-size:15px;font-weight:800;">📦 并行项目业务复盘总表</h3>
        <span style="font-size:12px;color:var(--subtle);">点击任意项目行「查看开发记录」可直接进入对应项目时间线</span>
      </div>

      <div v-if="loading" class="empty-state">⏳ 正在从 SQLite 实时聚合复盘数据...</div>
      <div v-else-if="!review || !review.projects.length" class="empty-state">该时间段内暂无项目活动记录，请切换其他周期。</div>
      <div v-else class="tbl-wrap">
        <table class="data-tbl">
          <thead>
            <tr>
              <th style="min-width:190px;">项目 & 本地仓库</th>
              <th style="min-width:340px;">近期主要工作内容（业务视角）</th>
              <th style="min-width:155px;">工作类型分布</th>
              <th style="min-width:250px;">下一步工作建议</th>
              <th style="min-width:165px;" class="num">资源与时间消耗</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="p in review.projects" :key="p.repo">
              <td>
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:4px;">
                  <span class="repo-badge" :class="`repo-${p.repo}`">{{ p.repo }}</span>
                </div>
                <div style="font-size:12px;font-weight:700;color:var(--text);">{{ p.label }}</div>
                <div v-if="p.localPath" style="font-size:11px;color:var(--subtle);word-break:break-all;margin-top:3px;">
                  <code>{{ p.localPath }}</code>
                </div>
                <button
                  class="btn btn-sm"
                  style="margin-top:8px;"
                  @click="$emit('jump-repo', { repo: p.repo, week: granularity === 'week' ? periodKey : undefined })"
                >
                  📋 查看开发记录
                </button>
              </td>
              <td>
                <ol style="margin:0;padding-left:18px;display:flex;flex-direction:column;gap:5px;font-size:12.5px;">
                  <li v-for="(item, idx) in p.mainWorkItems" :key="idx">{{ item }}</li>
                </ol>
              </td>
              <td>
                <div style="display:flex;flex-direction:column;gap:5px;">
                  <div v-for="wt in p.workTypes" :key="wt.name" style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
                    <span class="badge b-muted">{{ wt.name }}</span>
                    <span style="font-size:11.5px;color:var(--muted);font-weight:600;">{{ wt.pct }}% ({{ wt.count }})</span>
                  </div>
                </div>
              </td>
              <td>
                <ul style="margin:0;padding-left:16px;display:flex;flex-direction:column;gap:5px;font-size:12.5px;color:#0f172a;">
                  <li v-for="(s, idx) in p.nextSuggestions" :key="idx">{{ s }}</li>
                </ul>
              </td>
              <td class="num">
                <div style="font-weight:800;font-size:13.5px;color:var(--text);">{{ p.humanTurns }} 轮对话</div>
                <div style="font-size:11.5px;color:var(--muted);">核心里程碑 {{ p.majorTurns }} · 微信 {{ p.wechatMilestones }}</div>
                <div v-if="p.orcaDispatches" style="font-size:11.5px;color:#0f766e;font-weight:700;">Orca 派单 {{ p.orcaDispatches }} 次</div>
                <div style="font-size:11.5px;color:var(--muted);margin-top:4px;">活跃耗时约 <strong>{{ p.activeHours }}h</strong></div>
                <div style="font-size:11.5px;color:var(--subtle);">估算 Token ≈ <strong>{{ fmtTokM(p.estimatedTokensM) }}</strong></div>
                <div style="display:flex;gap:4px;justify-content:flex-end;flex-wrap:wrap;margin-top:5px;">
                  <span v-for="a in p.topAgents" :key="a.agent" class="badge b-codex">{{ a.agent }}:{{ a.turns }}</span>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import type { ArenaCoachingReport, ArenaPeriodType, WorkReviewResponse } from '@my-ai-life/shared';
import { api } from '../api/client';
import { fmtTokM } from '../utils/format';
import MarkdownBlock from './MarkdownBlock.vue';

const props = defineProps<{ ownerId: string; canViewCoaching?: boolean; refreshTick: number }>();

defineEmits<{
  (e: 'jump-repo', payload: { repo: string; week?: string }): void;
}>();

const granularities = [
  { id: 'week', label: '按周（周一~周日）' },
  { id: 'month', label: '按月' },
  { id: 'quarter', label: '按季度' },
  { id: 'year', label: '按年度' },
  { id: 'custom', label: '自选时间段' },
] as const;

const granularity = ref<'week' | 'month' | 'quarter' | 'year' | 'custom'>('week');
const periodKey = ref<string>('');
const customStart = ref('2026-12-01');
const customEnd = ref('2026-12-22');
const loading = ref(false);
const review = ref<WorkReviewResponse | null>(null);
const coachingItems = ref<ArenaCoachingReport[]>([]);
const selectedCoachingId = ref('');

const activeCoaching = computed<ArenaCoachingReport | null>(() => {
  if (!coachingItems.value.length) return null;
  if (selectedCoachingId.value) {
    const picked = coachingItems.value.find((x) => x.id === selectedCoachingId.value);
    if (picked) return picked;
  }
  return coachingItems.value[0];
});

function coachingPeriodLabel(pt: ArenaPeriodType): string {
  if (pt === 'day') return '日评';
  if (pt === 'week') return '周评';
  return '月评';
}

async function loadCoaching() {
  if (!props.canViewCoaching) {
    coachingItems.value = [];
    selectedCoachingId.value = '';
    return;
  }
  try {
    const res = await api.getMyArenaCoaching({ ownerUserId: props.ownerId });
    coachingItems.value = res.items;
    const matchByPeriod =
      (granularity.value === 'week' || granularity.value === 'month') && periodKey.value
        ? res.items.find((x) => x.periodType === granularity.value && x.periodKey === periodKey.value)
        : undefined;
    selectedCoachingId.value = matchByPeriod?.id || res.items[0]?.id || '';
  } catch {
    coachingItems.value = [];
    selectedCoachingId.value = '';
  }
}

async function loadReview() {
  loading.value = true;
  try {
    const data = await api.getWorkReview({
      ownerId: props.ownerId,
      granularity: granularity.value,
      period: granularity.value === 'custom' ? undefined : periodKey.value || undefined,
      start: granularity.value === 'custom' ? customStart.value : undefined,
      end: granularity.value === 'custom' ? customEnd.value : undefined,
    });
    review.value = data;
    if (granularity.value !== 'custom') {
      periodKey.value = data.periodKey;
    }
    if (coachingItems.value.length && (granularity.value === 'week' || granularity.value === 'month')) {
      const matched = coachingItems.value.find(
        (x) => x.periodType === granularity.value && x.periodKey === data.periodKey,
      );
      if (matched) selectedCoachingId.value = matched.id;
    }
  } finally {
    loading.value = false;
  }
}

function switchGranularity(g: typeof granularity.value) {
  granularity.value = g;
  periodKey.value = '';
  loadReview();
}

function selectPeriod(key: string) {
  periodKey.value = key;
  loadReview();
}

onMounted(() => {
  loadReview();
  loadCoaching();
});
watch(
  () => [props.refreshTick, props.ownerId, props.canViewCoaching],
  () => {
    periodKey.value = '';
    loadReview();
    loadCoaching();
  },
);
</script>
