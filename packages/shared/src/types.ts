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
}

export interface PromptCorrection {
  time: string;
  text: string;
}

export interface PromptCaseItem {
  id: string;
  curatedBatch: string;
  locked: boolean;
  tag: string;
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
  };
  users: AdminUserItem[];
  loginLogs: LoginLogItem[];
  uploadLogs: UploadLogItem[];
  recentSyncRuns: SyncRunRecord[];
  usageByModule: { module: string; count: number }[];
}
