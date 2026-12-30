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
let unauthorizedHandler: (() => void) | null = null;

// Lightweight in-memory cache for prompt tags (invalidated on admin tag mutations or session reset)
const promptTagsCache = new Map<boolean, { items: PromptTagItem[] }>();
const promptTagsInflight = new Map<boolean, Promise<{ items: PromptTagItem[] }>>();

export function setUnauthorizedHandler(fn: (() => void) | null): void {
  unauthorizedHandler = fn;
}

export function invalidatePromptTagsCache(): void {
  promptTagsCache.clear();
  promptTagsInflight.clear();
}

/**
 * Automatically detect deployment subpath prefix:
 * - Uses build-time BASE_URL when explicitly set to an absolute subpath (e.g. `/ai-life/` -> `/ai-life`)
 * - Falls back to runtime `window.location.pathname` when built with `./` or `/` (e.g. `https://host/ai-life/` -> `/ai-life`)
 */
export function detectAppBasePath(): string {
  const envBase = (import.meta.env?.BASE_URL || '').trim();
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
  if (typeof localStorage === 'undefined') return '';
  return localStorage.getItem(TOKEN_KEY) || '';
}

export function setStoredToken(token: string): void {
  if (typeof localStorage === 'undefined') return;
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

/**
 * Attach `?token=` ONLY when the target points to a same-origin `${base}/api/attachments/...` endpoint.
 * Never leak session tokens to external hosts or unrelated paths.
 */
export function attachmentAuthUrl(url: string): string {
  if (!url) return '';
  const trimmed = url.trim();
  // Reject scheme-relative external URLs (e.g. `//evil.example/...`)
  if (trimmed.startsWith('//')) return trimmed;

  const base = detectAppBasePath();
  const attPrefix = `${base}/api/attachments/`;
  const token = getStoredToken();

  if (/^https?:\/\//i.test(trimmed)) {
    if (typeof window === 'undefined') return trimmed;
    try {
      const parsed = new URL(trimmed);
      if (parsed.origin !== window.location.origin || !parsed.pathname.startsWith(attPrefix)) {
        return trimmed;
      }
      if (!token) return trimmed;
      parsed.searchParams.set('token', token);
      return parsed.toString();
    } catch {
      return trimmed;
    }
  }

  const resolved = apiUrl(trimmed);
  try {
    const parsed = new URL(resolved, 'https://mal.invalid');
    if (!parsed.pathname.startsWith(attPrefix)) {
      return trimmed;
    }
    if (!token) return `${parsed.pathname}${parsed.search}${parsed.hash}`;
    parsed.searchParams.set('token', token);
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return trimmed;
  }
}

function buildQuery(params?: Record<string, string | number | boolean | undefined | null>): string {
  if (!params) return '';
  const sp = new URLSearchParams();
  for (const [key, val] of Object.entries(params)) {
    if (val === undefined || val === null || val === '') continue;
    sp.set(key, typeof val === 'boolean' ? (val ? '1' : '0') : String(val));
  }
  const qs = sp.toString();
  return qs ? `?${qs}` : '';
}

function jsonInit(method: 'POST' | 'PUT' | 'DELETE', body?: unknown, signal?: AbortSignal): RequestInit {
  const init: RequestInit = { method };
  if (body !== undefined) init.body = JSON.stringify(body);
  if (signal) init.signal = signal;
  return init;
}

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const reqToken = getStoredToken();
  const base = detectAppBasePath();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((init?.headers as Record<string, string>) || {}),
  };
  if (reqToken) headers.Authorization = `Bearer ${reqToken}`;
  if (base) headers['X-Forwarded-Prefix'] = base;

  const resolvedUrl = apiUrl(url);
  const res = await fetch(resolvedUrl, { ...init, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (
      res.status === 401 &&
      !url.replace(/^\/+/, '').startsWith('api/auth/login') &&
      Boolean(reqToken) &&
      reqToken === getStoredToken()
    ) {
      setStoredToken('');
      invalidatePromptTagsCache();
      unauthorizedHandler?.();
    }
    throw new Error((data as { error?: string; message?: string })?.error || (data as { message?: string })?.message || `HTTP ${res.status}`);
  }
  return data as T;
}

export const api = {
  // Auth
  register: (payload: { username: string; displayName?: string; password: string }) =>
    req<{ id: string; username: string; status: string; message: string }>('/api/auth/register', jsonInit('POST', payload)),

  login: (payload: { username: string; password: string }) =>
    req<{ token: string; user: AuthUser }>('/api/auth/login', jsonInit('POST', payload)),

  me: () => req<{ user: AuthUser }>('/api/auth/me'),

  logout: () => req<{ ok: boolean }>('/api/auth/logout', jsonInit('POST')),

  // Multi-machine upload devices
  getDevices: () => req<{ devices: UserIngestDevice[] }>('/api/devices'),

  createDevice: (payload: { machineCode: string; label?: string }) =>
    req<{ device: UserIngestDevice }>('/api/devices', jsonInit('POST', payload)),

  rotateDeviceToken: (deviceId: string) =>
    req<{ device: UserIngestDevice }>(`/api/devices/${encodeURIComponent(deviceId)}/rotate`, jsonInit('POST')),

  unbindDevice: (deviceId: string) =>
    req<{ device: UserIngestDevice }>(`/api/devices/${encodeURIComponent(deviceId)}/unbind`, jsonInit('POST')),

  deleteDevice: (deviceId: string) =>
    req<{ deleted: boolean }>(`/api/devices/${encodeURIComponent(deviceId)}`, jsonInit('DELETE')),

  // Shares
  getSharePeers: () => req<{ peers: SharePeer[] }>('/api/shares'),

  updateShares: (viewerIds: string[]) =>
    req<{ peers: SharePeer[] }>('/api/shares', jsonInit('PUT', { viewerIds })),

  // Multi-user scoped workspace data
  getOverview: (ownerId?: string, signal?: AbortSignal) =>
    req<OverviewResponse>(`/api/overview${buildQuery({ ownerId })}`, signal ? { signal } : undefined),

  getWorkReview: (
    params: { ownerId?: string; granularity: string; period?: string; start?: string; end?: string },
    signal?: AbortSignal,
  ) =>
    req<WorkReviewResponse>(
      `/api/reviews${buildQuery({
        granularity: params.granularity,
        ownerId: params.ownerId,
        period: params.period,
        start: params.start,
        end: params.end,
      })}`,
      signal ? { signal } : undefined,
    ),

  getTimeline: (
    params: {
      ownerId?: string;
      week?: string;
      repo?: string;
      role?: string;
      q?: string;
      onlyFavorites?: boolean;
    },
    signal?: AbortSignal,
  ) =>
    req<{ isoWeek: string; nodes: TimelineNode[] }>(
      `/api/timeline${buildQuery({
        ownerId: params.ownerId,
        week: params.week,
        repo: params.repo,
        role: params.role,
        q: params.q,
        onlyFavorites: params.onlyFavorites ? '1' : undefined,
      })}`,
      signal ? { signal } : undefined,
    ),

  addWechatMilestone: (payload: {
    repo: string;
    time: string;
    title: string;
    navSummary?: string;
    prompt: string;
    output?: string;
    attachments?: string[];
  }) => req<{ id: string; isoWeek: string }>('/api/wechat', jsonInit('POST', payload)),

  getEfficiency: (ownerId?: string, signal?: AbortSignal) =>
    req<Record<string, any>>(`/api/efficiency${buildQuery({ ownerId })}`, signal ? { signal } : undefined),

  uploadAttachment: (payload: { fileName: string; mimeType?: string; dataBase64: string }) =>
    req<{ attachment: PromptAttachment }>('/api/attachments', jsonInit('POST', payload)),

  getPromptTags: (includeDisabled = true, forceRefresh = false): Promise<{ items: PromptTagItem[] }> => {
    const key = Boolean(includeDisabled);
    if (!forceRefresh) {
      const cached = promptTagsCache.get(key);
      if (cached) return Promise.resolve({ items: [...cached.items] });
      const inflight = promptTagsInflight.get(key);
      if (inflight) return inflight.then((res) => ({ items: [...res.items] }));
    }
    let p!: Promise<{ items: PromptTagItem[] }>;
    p = req<{ items: PromptTagItem[] }>(`/api/prompt-tags${key ? '' : '?includeDisabled=0'}`)
      .then((res) => {
        if (promptTagsInflight.get(key) === p) {
          promptTagsCache.set(key, { items: [...res.items] });
        }
        return { items: [...res.items] };
      })
      .finally(() => {
        if (promptTagsInflight.get(key) === p) {
          promptTagsInflight.delete(key);
        }
      });
    promptTagsInflight.set(key, p);
    return p;
  },

  getTeamHallPrompts: (signal?: AbortSignal) =>
    req<{ items: PromptCaseItem[] }>('/api/prompts/hall', signal ? { signal } : undefined),

  getPromptCases: (ownerId?: string, status: PromptCaseStatus = 'active', signal?: AbortSignal) =>
    req<{ items: PromptCaseItem[] }>(
      `/api/prompts${buildQuery({
        ownerId,
        status: status === 'canceled' || status === 'draft' ? status : undefined,
      })}`,
      signal ? { signal } : undefined,
    ),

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
      ? req<PromptCaseItem>(`/api/prompts/${encodeURIComponent(payload.id)}`, jsonInit('PUT', payload))
      : req<PromptCaseItem>('/api/prompts', jsonInit('POST', payload)),

  cancelPromptCase: (id: string) =>
    req<{ canceled: boolean; id: string }>(`/api/prompts/${encodeURIComponent(id)}/cancel`, jsonInit('POST')),

  restorePromptCase: (id: string) =>
    req<{ restored: boolean; id: string }>(`/api/prompts/${encodeURIComponent(id)}/restore`, jsonInit('POST')),

  purgePromptCase: (id: string) =>
    req<{ deleted: boolean; hard: boolean; id: string }>(`/api/prompts/${encodeURIComponent(id)}?hard=1`, jsonInit('DELETE')),

  applyPromptToHall: (id: string) =>
    req<PromptCaseItem>(`/api/prompts/${encodeURIComponent(id)}/apply-hall`, jsonInit('POST')),

  // Strictly personal favorites
  getFavorites: (params?: { repo?: string; category?: string; q?: string }, signal?: AbortSignal) =>
    req<{ items: PromptFavoriteItem[] }>(
      `/api/favorites${buildQuery({
        repo: params?.repo,
        category: params?.category,
        q: params?.q,
      })}`,
      signal ? { signal } : undefined,
    ),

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
      ? req<PromptFavoriteItem>(`/api/favorites/${encodeURIComponent(payload.id)}`, jsonInit('PUT', payload))
      : req<PromptFavoriteItem>('/api/favorites', jsonInit('POST', payload)),

  deleteFavorite: (id: string) =>
    req<{ deleted: boolean; id: string }>(`/api/favorites/${encodeURIComponent(id)}`, jsonInit('DELETE')),

  // AI Native Arena & Private Coaching
  getArenaLeaderboard: (params?: { periodType?: ArenaPeriodType; periodKey?: string }, signal?: AbortSignal) =>
    req<ArenaLeaderboardResponse>(
      `/api/arena/leaderboard${buildQuery({
        period_type: params?.periodType,
        period_key: params?.periodKey,
      })}`,
      signal ? { signal } : undefined,
    ),

  getMyArenaCoaching: (
    params?: { ownerUserId?: string; periodType?: ArenaPeriodType; periodKey?: string },
    signal?: AbortSignal,
  ) =>
    req<ArenaMyCoachingResponse>(
      `/api/arena/my-coaching${buildQuery({
        owner_user_id: params?.ownerUserId,
        period_type: params?.periodType,
        period_key: params?.periodKey,
      })}`,
      signal ? { signal } : undefined,
    ),

  // Structured External-Agent Coaching & Insight Cards
  getInsightCards: (
    params?: {
      ownerUserId?: string;
      periodType?: ArenaPeriodType;
      periodKey?: string;
      includeDismissed?: boolean;
    },
    signal?: AbortSignal,
  ) =>
    req<{ items: AiInsightCardItem[] }>(
      `/api/insights/cards${buildQuery({
        owner_user_id: params?.ownerUserId,
        period_type: params?.periodType,
        period_key: params?.periodKey,
        include_dismissed: params?.includeDismissed ? '1' : undefined,
      })}`,
      signal ? { signal } : undefined,
    ),

  updateInsightCardStatus: (cardId: string, status: InsightCardStatus) =>
    req<{ card: AiInsightCardItem }>(`/api/insights/cards/${encodeURIComponent(cardId)}/status`, jsonInit('POST', { status })),

  adminSanitizeSecrets: () =>
    req<DatabaseSanitizeSummary>('/api/admin/sanitize-secrets', jsonInit('POST')),

  // Admin-only endpoints
  getAdminDashboard: (signal?: AbortSignal) =>
    req<AdminDashboardResponse>('/api/admin/dashboard', signal ? { signal } : undefined),

  adminSync: (rebuild = false) =>
    req<Record<string, any>>('/api/admin/sync', jsonInit('POST', { rebuild })),

  adminSetUserStatus: (userId: string, status: UserStatus) =>
    req<{ ok: boolean }>(`/api/admin/users/${encodeURIComponent(userId)}/status`, jsonInit('POST', { status })),

  adminSetUserRole: (userId: string, role: UserRole) =>
    req<{ ok: boolean }>(`/api/admin/users/${encodeURIComponent(userId)}/role`, jsonInit('POST', { role })),

  adminCreatePromptTag: async (payload: { name: string; groupType: PromptTagGroup }) => {
    const res = await req<{ item: PromptTagItem }>('/api/admin/prompt-tags', jsonInit('POST', payload));
    invalidatePromptTagsCache();
    return res;
  },

  adminUpdatePromptTag: async (id: string, payload: { name?: string; groupType?: PromptTagGroup; enabled?: boolean }) => {
    const res = await req<{ item: PromptTagItem }>(
      `/api/admin/prompt-tags/${encodeURIComponent(id)}`,
      jsonInit('PUT', payload),
    );
    invalidatePromptTagsCache();
    return res;
  },

  adminReviewPromptHall: (
    promptId: string,
    payload: { action: 'approve' | 'reject' | 'remove'; stars?: number; reviewNote?: string },
  ) =>
    req<{ item: PromptCaseItem }>(`/api/admin/prompts/${encodeURIComponent(promptId)}/review`, jsonInit('POST', payload)),

  adminResetPassword: (userId: string) =>
    req<{ ok: boolean; newPassword: string }>(`/api/admin/users/${encodeURIComponent(userId)}/reset-password`, jsonInit('POST')),

  adminGetUserDataSummary: (userId: string, signal?: AbortSignal) =>
    req<AdminUserDataSummary>(`/api/admin/users/${encodeURIComponent(userId)}/data-summary`, signal ? { signal } : undefined),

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
    req<AdminPurgeDataResult>(`/api/admin/users/${encodeURIComponent(userId)}/purge-data`, jsonInit('POST', payload)),
};
