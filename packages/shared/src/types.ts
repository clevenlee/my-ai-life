export type UserRole = 'admin' | 'member';
export type UserStatus = 'pending' | 'active' | 'disabled';

export interface UserIngestDevice {
  id: string;
  userId: string;
  machineCode: string;
  label: string;
  ingestToken: string;
  ingestUrl: string;
  boundFingerprint: string | null;
  boundHostname: string | null;
  boundPlatform: string | null;
  boundOsUser: string | null;
  status: 'active' | 'revoked';
  uploadCount: number;
  lastUploadAt: string | null;
  createdAt: string;
}

export interface AuthUser {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
  status: UserStatus;
  ingestToken: string;
  ingestUrl: string;
  createdAt: string;
  lastLoginAt: string | null;
}

export interface SharePeer {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
  sharedByMe: boolean;
  sharedWithMe: boolean;
  turnCount: number;
}

export interface ProjectMeta {
  id: string;
  label: string;
  localPath: string;
  humanTurns: number;
  majorTurns: number;
  orcaDispatches: number;
  wechatMilestones: number;
  promptCases: number;
  favoriteCount: number;
}

export interface WeekMeta {
  isoWeek: string;
  monday: string;
  sunday: string;
  sealed: boolean;
  humanTurns: number;
  majorTurns: number;
  orcaDispatches: number;
  wechatMilestones: number;
  repos: string[];
}

export interface SyncRunRecord {
  id: number;
  mode: string;
  status: 'running' | 'completed' | 'failed';
  startedAt: string;
  finishedAt: string | null;
  durationSec: number | null;
  addedTurns: number;
  updatedTurns: number;
  addedOrca: number;
  sealedWeeksSkipped: number;
  message: string;
}

export interface OverviewResponse {
  ownerUser: {
    id: string;
    username: string;
    displayName: string;
    isSelf: boolean;
  };
  viewableUsers: {
    id: string;
    username: string;
    displayName: string;
    isSelf: boolean;
    turnCount: number;
  }[];
  window: string;
  lastSyncAt: string;
  activeWeek: string;
  defaultWeek: string;
  stats: {
    repos: number;
    weeks: number;
    sealedWeeks: number;
    humanTurns: number;
    majorTurns: number;
    orcaDispatches: number;
    wechatMilestones: number;
    promptCases: number;
    draftPromptCases: number;
    canceledPromptCases: number;
    teamHallCount: number;
    pendingHallCount: number;
    pendingUsersCount: number;
    favoriteCount: number;
  };
  repos: ProjectMeta[];
  weeks: WeekMeta[];
  recentSyncRuns: SyncRunRecord[];
}

export interface OrcaDispatchItem {
  id: string;
  parentTurnId: string | null;
  repo: string;
  runId: string;
  time: string;
  endTime: string;
  duration: string;
  durationMin: number;
  title: string;
  status: string;
  assigneeHandle: string;
  prompt: string;
  output: string;
  promptChars: number;
  outputChars: number;
  verdict: string;
  verdictLabel: string;
  reason: string;
}

export interface TimelineNode {
  id: string;
  kind: 'human_ai' | 'human_external';
  repo: string;
  agent: string;
  mode: string;
  isoWeek: string;
  time: string;
  endTime: string;
  duration: string;
  durationSec: number;
  importance: 'major' | 'minor';
  isRawPromptNav: boolean;
  outlineText: string;
  title: string;
  prompt: string;
  output: string;
  promptChars: number;
  outputChars: number;
  toolCalls: number;
  attachments?: string[];
  orcaChildren: OrcaDispatchItem[];
  favoriteId: string | null;
  promptCaseId: string | null;
  turnIndex?: number;
  isCorrection?: boolean;
  redactedCount?: number;
  insightCards?: AiInsightCardItem[];
}

export const PROMPT_SCENARIO_TAGS = [
  '架构设计和优化',
  '功能开发',
  'Bug 修复',
  '自动化测试',
  '安全相关',
  '性能相关',
  '全栈开发',
  'Java后端开发',
  '前端开发',
  '方案编写',
  'PPT 制作',
  '图片制作',
  '视频制作',
] as const;

export const PROMPT_HARNESS_TAGS = [
  'Codex',
  'Antigravity',
  'Orca',
  'Claude Code',
  'Cursor',
  'Trae',
  'WorkBuddy',
  'DeepSeek Harness',
  '豆包工作',
] as const;

export type PromptScenarioTag = (typeof PROMPT_SCENARIO_TAGS)[number];
export type PromptHarnessTag = (typeof PROMPT_HARNESS_TAGS)[number];
export type PromptTagGroup = 'scenario' | 'harness';

export interface PromptTagItem {
  id: string;
  name: string;
  groupType: PromptTagGroup;
  enabled: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface PromptAttachment {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  isImage: boolean;
  url: string;
  uploadedAt: string;
}

export type PromptCaseStatus = 'active' | 'draft' | 'canceled';
export type HallOfFameStatus = 'none' | 'pending' | 'approved' | 'rejected';

export interface PromptCorrection {
  time: string;
  text: string;
}

export interface PromptCaseItem {
  id: string;
  ownerUserId: string;
  ownerUsername?: string;
  ownerDisplayName?: string;
  curatedBatch: string;
  locked: boolean;
  tag: string;
  tags: string[];
  repo: string;
  isoWeek: string;
  anchorId: string;
  time: string;
  title: string;
  summary: string;
  highlights: string[];
  originalPrompt: string;
  corrections: PromptCorrection[];
  outcome: string;
  improvedPrompt: string;
  attachments: PromptAttachment[];
  status: PromptCaseStatus;
  canceledAt: string | null;
  hallStatus: HallOfFameStatus;
  hallStars: number;
  hallReviewNote: string;
  hallSubmittedAt: string | null;
  hallReviewedAt: string | null;
  hallReviewedBy: string | null;
  favoriteId: string | null;
}

export interface PromptFavoriteItem {
  id: string;
  userId: string;
  sourceOwnerId: string | null;
  sourceOwnerName: string | null;
  sourceType: 'timeline' | 'prompt_case' | 'custom';
  sourceId: string | null;
  repo: string;
  isoWeek: string | null;
  category: string;
  tags: string[];
  title: string;
  promptText: string;
  improvedText: string;
  note: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectReviewRow {
  repo: string;
  label: string;
  localPath: string;
  humanTurns: number;
  majorTurns: number;
  orcaDispatches: number;
  wechatMilestones: number;
  activeHours: number;
  estimatedTokensM: number;
  workTypes: { name: string; count: number; pct: number }[];
  mainWorkItems: string[];
  nextSuggestions: string[];
  topAgents: { agent: string; turns: number }[];
}

export interface WorkReviewResponse {
  granularity: 'week' | 'month' | 'quarter' | 'year' | 'custom';
  periodKey: string;
  startDate: string;
  endDate: string;
  availablePeriods: { key: string; label: string; startDate: string; endDate: string; turns: number }[];
  totals: {
    activeRepos: number;
    humanTurns: number;
    majorTurns: number;
    orcaDispatches: number;
    wechatMilestones: number;
    activeHours: number;
    favoriteCount: number;
  };
  projects: ProjectReviewRow[];
}

export interface AdminUserItem {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
  status: UserStatus;
  createdAt: string;
  approvedAt: string | null;
  lastLoginAt: string | null;
  loginCount: number;
  uploadCount: number;
  usageCount: number;
  turnCount: number;
  favoriteCount: number;
}

export interface LoginLogItem {
  id: number;
  userId: string | null;
  username: string;
  success: boolean;
  reason: string;
  ip: string;
  userAgent: string;
  createdAt: string;
}

export interface UploadLogItem {
  id: number;
  userId: string;
  username: string;
  displayName: string;
  machineCode: string;
  sourceHost: string;
  mode: string;
  status: string;
  addedTurns: number;
  updatedTurns: number;
  addedOrca: number;
  sealedWeeksSkipped: number;
  durationSec: number;
  message: string;
  createdAt: string;
}

export interface AdminUserUploadBatch {
  id: number;
  machineCode: string;
  sourceHost: string;
  mode: string;
  status: string;
  addedTurns: number;
  updatedTurns: number;
  addedOrca: number;
  batchTurnsRemaining: number;
  batchOrcaRemaining: number;
  message: string;
  createdAt: string;
}

export interface AdminUserDataSummary {
  user: {
    id: string;
    username: string;
    displayName: string;
    role: UserRole;
    status: UserStatus;
  };
  stats: {
    turns: number;
    orcaDispatches: number;
    wechatMilestones: number;
    projects: number;
    weeks: number;
    promptCases: number;
    favorites: number;
    minDate: string;
    maxDate: string;
  };
  uploads: AdminUserUploadBatch[];
}

export interface AdminPurgeDataResult {
  ok: boolean;
  mode: 'all' | 'range' | 'upload';
  deletedTurns: number;
  deletedOrca: number;
  deletedWechat: number;
  deletedPrompts: number;
  deletedFavorites: number;
  message: string;
}

export interface AdminDashboardResponse {
  summary: {
    totalUsers: number;
    activeUsers: number;
    pendingUsers: number;
    totalLogins: number;
    totalUploads: number;
    totalUsageCalls: number;
    totalTurns: number;
    totalFavorites: number;
    pendingHallCount: number;
    approvedHallCount: number;
  };
  users: AdminUserItem[];
  hallApplications: PromptCaseItem[];
  loginLogs: LoginLogItem[];
  uploadLogs: UploadLogItem[];
  recentSyncRuns: SyncRunRecord[];
  usageByModule: { module: string; count: number }[];
}

// ============================================================================
// AI Native Arena & Coaching Types
// ============================================================================

export type ArenaPeriodType = 'day' | 'week' | 'month';
export type ArenaTier = 'S' | 'A' | 'B' | 'C';

export interface ArenaDimensionScore {
  key: string;
  label: string;
  score: number;
  weight: number;
  isBonus?: boolean;
  note?: string;
}

export interface ArenaPendingItem {
  periodType: ArenaPeriodType;
  periodKey: string;
  userId: string;
  username: string;
  displayName: string;
  turnCount: number;
  sourceHash: string;
  reason: 'missing' | 'source_changed' | 'rule_version_changed' | 'forced';
  existingRuleVersion: string | null;
  existingSourceHash: string | null;
}

export interface ArenaPendingResponse {
  periodType: ArenaPeriodType;
  lookbackDays: number;
  ruleVersion: string;
  force: boolean;
  items: ArenaPendingItem[];
}

export interface ArenaSourceDigestTurn {
  id: string;
  time: string;
  endTime: string;
  repo: string;
  agent: string;
  mode: string;
  durationSec: number;
  toolCalls: number;
  workType: string;
  title: string;
  promptSummary: string;
  outcomeSummary: string;
}

export interface ArenaOffHoursTurn {
  id: string;
  time: string;
  endTime: string;
  dayOfWeek: number; // 0=Sun .. 6=Sat
  repo: string;
  title: string;
  durationSec: number;
}

export interface ArenaUserSourceDigest {
  userId: string;
  username: string;
  displayName: string;
  turnCount: number;
  sourceHash: string;
  projects: { repo: string; turns: number; majorTurns: number; activeMin: number }[];
  workTypes: { name: string; count: number; pct: number }[];
  majorTurns: ArenaSourceDigestTurn[];
  offHoursTurns: ArenaOffHoursTurn[];
  orcaDispatchCount: number;
  efficiencySummary: {
    totalActiveMin: number;
    avgTurnSec: number;
    majorTurnCount: number;
    totalToolCalls: number;
    totalPromptChars: number;
    totalOutputChars: number;
    agentBreakdown: { agent: string; turns: number }[];
    modeBreakdown: { mode: string; turns: number }[];
  };
  promptCaseCount: number;
}

export interface ArenaSourceDigestResponse {
  periodType: ArenaPeriodType;
  periodKey: string;
  startDate: string;
  endDate: string;
  users: ArenaUserSourceDigest[];
}

export interface ArenaReportInput {
  id?: string;
  periodType?: ArenaPeriodType;
  periodKey?: string;
  userId?: string;
  ruleVersion?: string;
  sourceHash?: string;
  dimensions?: ArenaDimensionScore[];
  bonusScore?: number;
  totalScore?: number;
  tier?: ArenaTier;
  isStarOfMonth?: boolean | number;
  publicHighlight?: string;
  privateCoaching?: string;
  analyzedAt?: string;
}

export interface ArenaPeriodSummaryInput {
  periodType?: ArenaPeriodType;
  periodKey?: string;
  ruleVersion?: string;
  summaryMarkdown?: string;
  analyzedAt?: string;
}

export interface ArenaReportsSubmitResponse {
  ok: boolean;
  upsertedReports: number;
  summaryUpdated: boolean;
}

export interface ArenaLeaderboardEntry {
  id: string;
  periodType: ArenaPeriodType;
  periodKey: string;
  userId: string;
  username: string;
  displayName: string;
  ruleVersion: string;
  dimensions: ArenaDimensionScore[];
  bonusScore: number;
  totalScore: number;
  tier: ArenaTier;
  isStarOfMonth: boolean;
  publicHighlight: string;
  analyzedAt: string;
}

export interface ArenaPeriodSummary {
  periodType: ArenaPeriodType;
  periodKey: string;
  ruleVersion: string;
  summaryMarkdown: string;
  analyzedAt: string;
}

export interface ArenaLeaderboardResponse {
  periodType: ArenaPeriodType;
  periodKey: string;
  availablePeriods: { periodKey: string; count: number }[];
  periodSummary: ArenaPeriodSummary | null;
  starsOfMonth: ArenaLeaderboardEntry[];
  tiers: Record<ArenaTier, ArenaLeaderboardEntry[]>;
}

export interface ArenaCoachingReport {
  id: string;
  periodType: ArenaPeriodType;
  periodKey: string;
  userId: string;
  ruleVersion: string;
  sourceHash: string;
  dimensions: ArenaDimensionScore[];
  bonusScore: number;
  totalScore: number;
  tier: ArenaTier;
  isStarOfMonth: boolean;
  publicHighlight: string;
  privateCoaching: string;
  analyzedAt: string;
}

export interface ArenaMyCoachingResponse {
  userId: string;
  items: ArenaCoachingReport[];
}

// ============================================================================
// Pluggable Agent Insights & Structured Coaching Protocol Types
// ============================================================================

export type InsightCategory = 'prompt_rewrite' | 'workflow' | 'skill_rule' | 'security';
export type InsightSeverity = 'high' | 'medium' | 'praise';
export type InsightCardStatus = 'open' | 'adopted' | 'dismissed';

export interface AiInsightCardItem {
  id: string;
  ownerUserId: string;
  periodType: ArenaPeriodType;
  periodKey: string;
  ruleVersion: string;
  sourceHash: string;
  category: InsightCategory;
  severity: InsightSeverity;
  title: string;
  summary: string;
  repo: string;
  anchorTurnId: string;
  originalPrompt: string;
  suggestedPrompt: string;
  ruleSnippet: string;
  actions: string[];
  status: InsightCardStatus;
  createdAt: string;
  updatedAt: string;
}

export interface FrictionChainTurn {
  id: string;
  time: string;
  turnIndex: number;
  isCorrection: boolean;
  durationSec: number;
  toolCalls: number;
  prompt: string;
  outputPreview: string;
}

export interface FrictionChainItem {
  sessionId: string;
  repo: string;
  agent: string;
  mode: string;
  anchorTurnId: string;
  correctionCount: number;
  totalDurationSec: number;
  turns: FrictionChainTurn[];
}

export interface OneShotWinItem {
  id: string;
  sessionId: string;
  repo: string;
  agent: string;
  mode: string;
  isoWeek: string;
  time: string;
  durationSec: number;
  toolCalls: number;
  workType: string;
  title: string;
  prompt: string;
  outcomePreview: string;
}

export interface InsightsEvidencePackResponse {
  periodType: ArenaPeriodType;
  periodKey: string;
  startDate: string;
  endDate: string;
  sourceHash: string;
  user: {
    id: string;
    username: string;
    displayName: string;
  };
  metrics: {
    totalTurns: number;
    sessionCount: number;
    majorTurns: number;
    correctionTurns: number;
    correctionRatePct: number;
    bloatedSessions: number;
    orcaDispatches: number;
    activeHours: number;
    redactedSecretsCount: number;
    workTypes: { name: string; count: number; pct: number }[];
    agents: { agent: string; turns: number }[];
  };
  frictionChains: FrictionChainItem[];
  oneShotWins: OneShotWinItem[];
  routingAnomalies: {
    kind: 'orca_too_short' | 'bloated_single_session';
    repo: string;
    refId: string;
    time: string;
    detail: string;
  }[];
  repeatedPromptPatterns: {
    repo: string;
    sample: string;
    occurrences: number;
  }[];
}

export interface DatabaseSanitizeSummary {
  rulesVersion: string;
  scannedRows: number;
  updatedRows: number;
  redactedHits: number;
  byTable: Record<string, { updatedRows: number; redactedHits: number }>;
}
