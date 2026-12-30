import type {
  AdminDashboardResponse,
  AdminPurgeDataResult,
  AdminUserDataSummary,
  AiInsightCardItem,
  ArenaLeaderboardResponse,
  ArenaMyCoachingResponse,
  ArenaPeriodType,
  AuthUser,
  DatabaseSanitizeSummary,
  InsightCardStatus,
  OverviewResponse,
  PromptAttachment,
  PromptCaseItem,
  PromptCaseStatus,
  PromptFavoriteItem,
  PromptTagGroup,
  PromptTagItem,
  SharePeer,
  TimelineNode,
  UserIngestDevice,
  UserRole,
  UserStatus,
  WorkReviewResponse,
} from '@my-ai-life/shared';

const TOKEN_KEY = 'mal_session_token';

/**
 * Automatically detect deployment subpath prefix:
 * - Uses build-time BASE_URL when explicitly set to an absolute subpath (e.g. `/ai-life/` -> `/ai-life`)
 * - Falls back to runtime `window.location.pathname` when built with `./` or `/` (e.g. `https://host/ai-life/` -> `/ai-life`)
 */
export function detectAppBasePath(): string {
  const envBase = (import.meta.env.BASE_URL || '').trim();
  if (envBase && envBase !== '/' && envBase !== './' && envBase.startsWith('/')) {
    return `/${envBase.replace(/^\/+|\/+$/g, '')}`;
  }
  if (typeof window === 'undefined') return '';
  let p = window.location.pathname || '/';
  p = p.replace(/\/index\.html$/i, '').replace(/\/+$/, '');
  return p === '/' ? '' : p;
}

export function apiUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  const clean = path.replace(/^\/+/, '');
  const base = detectAppBasePath();
  if (base) {
    if (clean === base.slice(1) || clean.startsWith(`${base.slice(1)}/`)) return `/${clean}`;
    return `${base}/${clean}`;
  }
  return `/${clean}`;
}

/**
 * Automatically assemble device ingestUrl with the browser's actual origin + detected subpath
 * (e.g. `https://example.com/ai-life/api/ingest/push?token=...`) even if reverse proxy omits X-Forwarded-Prefix.
 */
export function resolvePublicIngestUrl(rawUrl: string): string {
  if (typeof window === 'undefined' || !rawUrl) return rawUrl;
  try {
    const u = new URL(rawUrl, window.location.origin);
    const base = detectAppBasePath();
    let pathname = u.pathname;
    if (base && !pathname.startsWith(`${base}/`) && pathname !== base) {
      pathname = `${base}${pathname.startsWith('/') ? pathname : `/${pathname}`}`;
    }
    return `${window.location.origin}${pathname}${u.search}`;
  } catch {
    return rawUrl;
  }
}

export function getStoredToken(): string {
  return localStorage.getItem(TOKEN_KEY) || '';
}

export function setStoredToken(token: string): void {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

export function attachmentAuthUrl(url: string): string {
  const resolved = /^https?:\/\//i.test(url) ? url : apiUrl(url);
  const token = getStoredToken();
  if (!token) return resolved;
  const sep = resolved.includes('?') ? '&' : '?';
  return `${resolved}${sep}token=${encodeURIComponent(token)}`;
}

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const token = getStoredToken();
  const base = detectAppBasePath();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((init?.headers as Record<string, string>) || {}),
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (base) headers['X-Forwarded-Prefix'] = base;

  const resolvedUrl = apiUrl(url);
  const res = await fetch(resolvedUrl, { ...init, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && !url.replace(/^\/+/, '').startsWith('api/auth/login')) {
      setStoredToken('');
    }
    throw new Error((data as { error?: string; message?: string })?.error || (data as { message?: string })?.message || `HTTP ${res.status}`);
  }
  return data as T;
}

export const api = {
  // Auth
  register: (payload: { username: string; displayName?: string; password: string }) =>
    req<{ id: string; username: string; status: string; message: string }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  login: (payload: { username: string; password: string }) =>
    req<{ token: string; user: AuthUser }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  me: () => req<{ user: AuthUser }>('/api/auth/me'),

  logout: () => req<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),

  rotateIngestToken: () => req<{ user: AuthUser }>('/api/auth/rotate-token', { method: 'POST' }),

  // Multi-machine upload devices
  getDevices: () => req<{ devices: UserIngestDevice[] }>('/api/devices'),

  createDevice: (payload: { machineCode: string; label?: string }) =>
    req<{ device: UserIngestDevice }>('/api/devices', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  rotateDeviceToken: (deviceId: string) =>
    req<{ device: UserIngestDevice }>(`/api/devices/${encodeURIComponent(deviceId)}/rotate`, {
      method: 'POST',
    }),

  unbindDevice: (deviceId: string) =>
    req<{ device: UserIngestDevice }>(`/api/devices/${encodeURIComponent(deviceId)}/unbind`, {
      method: 'POST',
    }),

  deleteDevice: (deviceId: string) =>
    req<{ deleted: boolean }>(`/api/devices/${encodeURIComponent(deviceId)}`, {
      method: 'DELETE',
    }),

  changePassword: (oldPassword: string, newPassword: string) =>
    req<{ ok: boolean; message: string }>('/api/auth/password', {
      method: 'POST',
      body: JSON.stringify({ oldPassword, newPassword }),
    }),

  // Shares
  getSharePeers: () => req<{ peers: SharePeer[] }>('/api/shares'),

  updateShares: (viewerIds: string[]) =>
    req<{ peers: SharePeer[] }>('/api/shares', {
      method: 'PUT',
      body: JSON.stringify({ viewerIds }),
    }),

  // Multi-user scoped workspace data
  getOverview: (ownerId?: string) => {
    const sp = new URLSearchParams();
    if (ownerId) sp.set('ownerId', ownerId);
    const qs = sp.toString();
    return req<OverviewResponse>(`/api/overview${qs ? `?${qs}` : ''}`);
  },

  getWorkReview: (params: { ownerId?: string; granularity: string; period?: string; start?: string; end?: string }) => {
    const sp = new URLSearchParams({ granularity: params.granularity });
    if (params.ownerId) sp.set('ownerId', params.ownerId);
    if (params.period) sp.set('period', params.period);
    if (params.start) sp.set('start', params.start);
    if (params.end) sp.set('end', params.end);
    return req<WorkReviewResponse>(`/api/reviews?${sp.toString()}`);
  },

  getTimeline: (params: {
    ownerId?: string;
    week?: string;
    repo?: string;
    role?: string;
    q?: string;
    onlyFavorites?: boolean;
  }) => {
    const sp = new URLSearchParams();
    if (params.ownerId) sp.set('ownerId', params.ownerId);
    if (params.week) sp.set('week', params.week);
    if (params.repo) sp.set('repo', params.repo);
    if (params.role) sp.set('role', params.role);
    if (params.q) sp.set('q', params.q);
    if (params.onlyFavorites) sp.set('onlyFavorites', '1');
    return req<{ isoWeek: string; nodes: TimelineNode[] }>(`/api/timeline?${sp.toString()}`);
  },

  addWechatMilestone: (payload: {
    repo: string;
    time: string;
    title: string;
    navSummary?: string;
    prompt: string;
    output?: string;
    attachments?: string[];
  }) => req<{ id: string; isoWeek: string }>('/api/wechat', { method: 'POST', body: JSON.stringify(payload) }),

  getEfficiency: (ownerId?: string) => {
    const sp = new URLSearchParams();
    if (ownerId) sp.set('ownerId', ownerId);
    const qs = sp.toString();
    return req<Record<string, any>>(`/api/efficiency${qs ? `?${qs}` : ''}`);
  },

  uploadAttachment: (payload: { fileName: string; mimeType?: string; dataBase64: string }) =>
    req<{ attachment: PromptAttachment }>('/api/attachments', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getPromptTags: (includeDisabled = true) =>
    req<{ items: PromptTagItem[] }>(`/api/prompt-tags${includeDisabled ? '' : '?includeDisabled=0'}`),

  getTeamHallPrompts: () => req<{ items: PromptCaseItem[] }>('/api/prompts/hall'),

  getPromptCases: (ownerId?: string, status: PromptCaseStatus = 'active') => {
    const sp = new URLSearchParams();
    if (ownerId) sp.set('ownerId', ownerId);
    if (status === 'canceled' || status === 'draft') sp.set('status', status);
    const qs = sp.toString();
    return req<{ items: PromptCaseItem[] }>(`/api/prompts${qs ? `?${qs}` : ''}`);
  },

  savePromptCase: (payload: {
    id?: string;
    tag?: string;
    tags?: string[];
    repo?: string;
    isoWeek?: string;
    anchorId?: string;
    time?: string;
    title: string;
    summary?: string;
    highlights?: string[];
    originalPrompt: string;
    corrections?: { time: string; text: string }[];
    outcome?: string;
    improvedPrompt?: string;
    attachments?: PromptAttachment[];
    curatedBatch?: string;
  }) =>
    payload.id && !payload.curatedBatch
      ? req<PromptCaseItem>(`/api/prompts/${encodeURIComponent(payload.id)}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        })
      : req<PromptCaseItem>('/api/prompts', {
          method: 'POST',
          body: JSON.stringify(payload),
        }),

  cancelPromptCase: (id: string) =>
    req<{ canceled: boolean; id: string }>(`/api/prompts/${encodeURIComponent(id)}/cancel`, { method: 'POST' }),

  restorePromptCase: (id: string) =>
    req<{ restored: boolean; id: string }>(`/api/prompts/${encodeURIComponent(id)}/restore`, { method: 'POST' }),

  purgePromptCase: (id: string) =>
    req<{ deleted: boolean; hard: boolean; id: string }>(`/api/prompts/${encodeURIComponent(id)}?hard=1`, {
      method: 'DELETE',
    }),

  applyPromptToHall: (id: string) =>
    req<PromptCaseItem>(`/api/prompts/${encodeURIComponent(id)}/apply-hall`, { method: 'POST' }),

  deletePromptCase: (id: string) =>
    req<{ deleted: boolean; id: string }>(`/api/prompts/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  // Strictly personal favorites
  getFavorites: (params?: { repo?: string; category?: string; q?: string }) => {
    const sp = new URLSearchParams();
    if (params?.repo) sp.set('repo', params.repo);
    if (params?.category) sp.set('category', params.category);
    if (params?.q) sp.set('q', params.q);
    return req<{ items: PromptFavoriteItem[] }>(`/api/favorites?${sp.toString()}`);
  },

  saveFavorite: (payload: {
    id?: string;
    sourceOwnerId?: string | null;
    sourceType?: 'timeline' | 'prompt_case' | 'custom';
    sourceId?: string | null;
    repo?: string;
    isoWeek?: string | null;
    category?: string;
    tags?: string[];
    title: string;
    promptText: string;
    improvedText?: string;
    note?: string;
  }) =>
    payload.id
      ? req<PromptFavoriteItem>(`/api/favorites/${encodeURIComponent(payload.id)}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        })
      : req<PromptFavoriteItem>('/api/favorites', {
          method: 'POST',
          body: JSON.stringify(payload),
        }),

  deleteFavorite: (id: string) =>
    req<{ deleted: boolean; id: string }>(`/api/favorites/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  // AI Native Arena & Private Coaching
  getArenaLeaderboard: (params?: { periodType?: ArenaPeriodType; periodKey?: string }) => {
    const sp = new URLSearchParams();
    if (params?.periodType) sp.set('period_type', params.periodType);
    if (params?.periodKey) sp.set('period_key', params.periodKey);
    const qs = sp.toString();
    return req<ArenaLeaderboardResponse>(`/api/arena/leaderboard${qs ? `?${qs}` : ''}`);
  },

  getMyArenaCoaching: (params?: { ownerUserId?: string; periodType?: ArenaPeriodType; periodKey?: string }) => {
    const sp = new URLSearchParams();
    if (params?.ownerUserId) sp.set('owner_user_id', params.ownerUserId);
    if (params?.periodType) sp.set('period_type', params.periodType);
    if (params?.periodKey) sp.set('period_key', params.periodKey);
    const qs = sp.toString();
    return req<ArenaMyCoachingResponse>(`/api/arena/my-coaching${qs ? `?${qs}` : ''}`);
  },

  // Structured External-Agent Coaching & Insight Cards
  getInsightCards: (params?: {
    ownerUserId?: string;
    periodType?: ArenaPeriodType;
    periodKey?: string;
    includeDismissed?: boolean;
  }) => {
    const sp = new URLSearchParams();
    if (params?.ownerUserId) sp.set('owner_user_id', params.ownerUserId);
    if (params?.periodType) sp.set('period_type', params.periodType);
    if (params?.periodKey) sp.set('period_key', params.periodKey);
    if (params?.includeDismissed) sp.set('include_dismissed', '1');
    const qs = sp.toString();
    return req<{ items: AiInsightCardItem[] }>(`/api/insights/cards${qs ? `?${qs}` : ''}`);
  },

  updateInsightCardStatus: (cardId: string, status: InsightCardStatus) =>
    req<{ card: AiInsightCardItem }>(`/api/insights/cards/${encodeURIComponent(cardId)}/status`, {
      method: 'POST',
      body: JSON.stringify({ status }),
    }),

  adminSanitizeSecrets: () =>
    req<DatabaseSanitizeSummary>('/api/admin/sanitize-secrets', {
      method: 'POST',
    }),

  // Admin-only endpoints
  getAdminDashboard: () => req<AdminDashboardResponse>('/api/admin/dashboard'),

  adminSync: (rebuild = false) =>
    req<Record<string, any>>('/api/admin/sync', { method: 'POST', body: JSON.stringify({ rebuild }) }),

  adminSetUserStatus: (userId: string, status: UserStatus) =>
    req<{ ok: boolean }>(`/api/admin/users/${encodeURIComponent(userId)}/status`, {
      method: 'POST',
      body: JSON.stringify({ status }),
    }),

  adminSetUserRole: (userId: string, role: UserRole) =>
    req<{ ok: boolean }>(`/api/admin/users/${encodeURIComponent(userId)}/role`, {
      method: 'POST',
      body: JSON.stringify({ role }),
    }),

  adminCreatePromptTag: (payload: { name: string; groupType: PromptTagGroup }) =>
    req<{ item: PromptTagItem }>('/api/admin/prompt-tags', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  adminUpdatePromptTag: (id: string, payload: { name?: string; groupType?: PromptTagGroup; enabled?: boolean }) =>
    req<{ item: PromptTagItem }>(`/api/admin/prompt-tags/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  adminReviewPromptHall: (
    promptId: string,
    payload: { action: 'approve' | 'reject' | 'remove'; stars?: number; reviewNote?: string },
  ) =>
    req<{ item: PromptCaseItem }>(`/api/admin/prompts/${encodeURIComponent(promptId)}/review`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  adminResetPassword: (userId: string) =>
    req<{ ok: boolean; newPassword: string }>(`/api/admin/users/${encodeURIComponent(userId)}/reset-password`, {
      method: 'POST',
    }),

  adminGetUserDataSummary: (userId: string) =>
    req<AdminUserDataSummary>(`/api/admin/users/${encodeURIComponent(userId)}/data-summary`),

  adminPurgeUserData: (
    userId: string,
    payload: {
      mode: 'all' | 'range' | 'upload';
      startDate?: string;
      endDate?: string;
      uploadLogId?: number;
      includePrompts?: boolean;
    },
  ) =>
    req<AdminPurgeDataResult>(`/api/admin/users/${encodeURIComponent(userId)}/purge-data`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
};
