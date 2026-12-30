import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { URL } from 'node:url';
import type { InsightCardStatus, PromptAttachment, PromptCaseStatus, PromptTagGroup, UserRole, UserStatus } from '@my-ai-life/shared';
import { getDb, HttpError, ROOT_DIR } from '../db/sqlite.ts';
import { sanitizeDatabaseSecrets } from '../utils/privacy.ts';
import {
  getAdminDashboard,
  getAdminUserDataSummary,
  purgeUserData,
  resetUserPassword,
  setUserRole,
  setUserStatus,
} from '../services/admin.service.ts';
import { getAttachmentFile, saveUploadedAttachment } from '../services/attachment.service.ts';
import {
  getArenaLeaderboard,
  getArenaPending,
  getArenaSourceDigest,
  getMyArenaCoaching,
  upsertArenaReports,
} from '../services/arena.service.ts';
import {
  authenticateRequest,
  changeOwnPassword,
  getBaseUrl,
  loginUserAsync,
  logoutSession,
  recordUsage,
  registerUser,
  resolveAuthorizedOwnerId,
  rotateIngestToken,
} from '../services/auth.service.ts';
import {
  createUserDevice,
  deleteUserDevice,
  listUserDevices,
  rotateDeviceToken,
  unbindDeviceFingerprint,
} from '../services/device.service.ts';
import { getEfficiencyData } from '../services/efficiency.service.ts';
import {
  getIngestWatermark,
  MachineMismatchError,
  pushIncrementalIngest,
  resolveUserByIngestToken,
  validateIngestTokenReadOnly,
  type IngestPushPayload,
} from '../services/ingest.service.ts';
import {
  getInsightsEvidencePack,
  getInsightsPending,
  listInsightCards,
  submitInsightsReport,
  updateInsightCardStatus,
} from '../services/insights.service.ts';
import { getOverview } from '../services/overview.service.ts';
import {
  applyPromptCaseToHall,
  cancelPromptCase,
  createOrUpdateFavorite,
  createOrUpdatePromptCase,
  createPromptTag,
  deleteFavorite,
  deletePromptCase,
  listFavorites,
  listPromptCases,
  listPromptTags,
  listTeamHallPromptCases,
  restorePromptCase,
  reviewPromptCaseHall,
  updatePromptTag,
} from '../services/prompts.service.ts';
import { getWorkReview } from '../services/review.service.ts';
import { listSharePeers, updateMyShares } from '../services/share.service.ts';
import { getSyncStatus, triggerSync } from '../services/sync.service.ts';
import { createWechatMilestone, getTimelineByWeek } from '../services/timeline.service.ts';

export { HttpError };

const DEFAULT_MAX_BODY_BYTES = 1 * 1024 * 1024; // 1MB for regular JSON endpoints
const ATTACHMENT_MAX_BODY_BYTES = 16 * 1024 * 1024; // 16MB for base64 attachment upload
const INGEST_MAX_BODY_BYTES = 64 * 1024 * 1024; // 64MB for batch incremental ingest

function asStr(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function asOptStr(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

function asStrArray(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  return v.filter((x): x is string => typeof x === 'string');
}

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

/**
 * Safely stream a local file to an HTTP response without unhandled read errors or fd leaks.
 */
export function streamFileSafely(
  res: ServerResponse,
  filePath: string,
  headers: Record<string, string>,
  statusCode = 200,
): void {
  const rs = fs.createReadStream(filePath);
  let headersSent = false;
  const cleanup = () => {
    if (!rs.destroyed) rs.destroy();
  };
  res.on('close', cleanup);
  res.on('error', cleanup);
  rs.on('open', () => {
    if (res.writableEnded || res.destroyed) {
      cleanup();
      return;
    }
    headersSent = true;
    res.writeHead(statusCode, headers);
    rs.pipe(res);
  });
  rs.on('error', (err) => {
    console.error('[streamFileSafely] file stream error:', err);
    cleanup();
    if (!headersSent && !res.headersSent) {
      const code = (err as NodeJS.ErrnoException).code === 'ENOENT' ? 404 : 500;
      sendJson(res, code, { error: code === 404 ? '文件不存在' : '文件读取失败' });
    } else if (!res.writableEnded) {
      res.destroy();
    }
  });
}

async function readJsonBody<T = Record<string, unknown>>(
  req: IncomingMessage,
  maxBytes = DEFAULT_MAX_BODY_BYTES,
): Promise<T> {
  const contentLengthHeader = req.headers['content-length'];
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      req.resume();
      throw new HttpError(413, `请求体超过 ${Math.max(1, Math.round(maxBytes / 1024 / 1024))}MB 上限`);
    }
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new HttpError(413, `请求体超过 ${Math.max(1, Math.round(maxBytes / 1024 / 1024))}MB 上限`);
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {} as T;
  try {
    const parsed = JSON.parse(raw);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new HttpError(400, '请求体必须为 JSON 对象');
    }
    return parsed as T;
  } catch (err) {
    if (err instanceof HttpError) throw err;
    if (err instanceof SyntaxError) {
      throw new HttpError(400, '请求体 JSON 格式无效');
    }
    throw err;
  }
}

export async function handleApiRequest(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  const pathname = url.pathname;
  if (!pathname.startsWith('/api/')) return false;
  const method = (req.method || 'GET').toUpperCase();

  try {
    // =========================================================================
    // 1. Public Endpoints (Health, Auth, Agent Download, Token-Based Ingest)
    // =========================================================================
    if (method === 'GET' && pathname === '/api/health') {
      sendJson(res, 200, { ok: true, time: new Date().toISOString() });
      return true;
    }

    if (method === 'POST' && pathname === '/api/auth/register') {
      const body = await readJsonBody<{ username?: unknown; displayName?: unknown; password?: unknown }>(req);
      const username = asStr(body.username);
      const password = asStr(body.password);
      if (!username.trim() || !password) {
        sendJson(res, 400, { error: '请填写用户名和密码' });
        return true;
      }
      const created = registerUser({
        username,
        displayName: asOptStr(body.displayName),
        password,
      });
      sendJson(res, 201, {
        ...created,
        message: '注册申请已提交，请联系管理员审批通过后再登录',
      });
      return true;
    }

    if (method === 'POST' && pathname === '/api/auth/login') {
      const body = await readJsonBody<{ username?: unknown; password?: unknown }>(req);
      const username = asStr(body.username);
      const password = asStr(body.password);
      if (!username.trim() || !password) {
        sendJson(res, 400, { error: '请输入用户名和密码' });
        return true;
      }
      const result = await loginUserAsync({ username, password }, req);
      sendJson(res, 200, result);
      return true;
    }

    // Downloadable zero-dependency Node.js incremental sync client
    if (method === 'GET' && pathname === '/api/agent/download') {
      const agentPath = path.join(ROOT_DIR, 'packages', 'sync-agent', 'sync-agent.mjs');
      if (!fs.existsSync(agentPath)) {
        sendJson(res, 404, { error: '未找到同步客户端脚本' });
        return true;
      }
      streamFileSafely(res, agentPath, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Content-Disposition': 'attachment; filename="my-ai-life-sync-agent.mjs"',
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
      });
      return true;
    }

    // Per-user Token-Authenticated Remote Incremental Ingest API (with machine fingerprint guard!)
    if (method === 'GET' && pathname === '/api/ingest/watermark') {
      const token =
        url.searchParams.get('token') ||
        (req.headers['x-ingest-token'] ? String(req.headers['x-ingest-token']) : '');
      try {
        const resData = getIngestWatermark(token, {
          machineParam: url.searchParams.get('machine') || undefined,
          machineFingerprint:
            url.searchParams.get('fingerprint') ||
            (req.headers['x-machine-fingerprint'] ? String(req.headers['x-machine-fingerprint']) : undefined),
          sourceHost:
            url.searchParams.get('host') ||
            (req.headers['x-machine-host'] ? String(req.headers['x-machine-host']) : undefined),
          platform:
            url.searchParams.get('platform') ||
            (req.headers['x-machine-platform'] ? String(req.headers['x-machine-platform']) : undefined),
          osUser: url.searchParams.get('osUser') || undefined,
        });
        sendJson(res, 200, resData);
      } catch (e) {
        if (e instanceof MachineMismatchError) {
          sendJson(res, 409, { error: e.message, code: e.code, details: e.details });
        } else {
          sendJson(res, 401, { error: e instanceof Error ? e.message : '授权失败' });
        }
      }
      return true;
    }

    if (method === 'POST' && pathname === '/api/ingest/push') {
      const token =
        url.searchParams.get('token') ||
        (req.headers['x-ingest-token'] ? String(req.headers['x-ingest-token']) : '');
      const machineParam = url.searchParams.get('machine') || undefined;
      // Validate token with ZERO DB side effects BEFORE accepting a large 64MB request body
      validateIngestTokenReadOnly(token);
      const body = await readJsonBody<IngestPushPayload>(req, INGEST_MAX_BODY_BYTES);
      try {
        const result = pushIncrementalIngest(token, body, machineParam);
        sendJson(res, 200, result);
      } catch (e) {
        if (e instanceof MachineMismatchError) {
          sendJson(res, 409, { error: e.message, code: e.code, details: e.details });
        } else {
          throw e;
        }
      }
      return true;
    }

    // =========================================================================
    // 1b. Pluggable External-Agent Insights Open Protocol (Supports BOTH Bearer Session & Ingest Token!)
    // =========================================================================
    if (pathname === '/api/insights/pending' || pathname === '/api/insights/evidence-pack' || pathname === '/api/insights/submit') {
      const sessionAuth = authenticateRequest(req);
      const rawIngestTok =
        url.searchParams.get('token') ||
        (req.headers['x-ingest-token'] ? String(req.headers['x-ingest-token']) : '');
      let actor: { id: string; username: string; displayName: string; role: UserRole } | null = sessionAuth
        ? sessionAuth.user
        : null;
      if (!actor && rawIngestTok) {
        try {
          actor = resolveUserByIngestToken(rawIngestTok);
        } catch (e) {
          sendJson(res, 401, { error: e instanceof Error ? e.message : 'Token 授权失败' });
          return true;
        }
      }
      if (!actor) {
        sendJson(res, 401, { error: '请提供有效的登录凭证或 ?token=mal_xxx 授权码' });
        return true;
      }

      if (method === 'GET' && pathname === '/api/insights/pending') {
        const lookbackRaw = url.searchParams.get('lookback_days');
        const forceRaw = url.searchParams.get('force');
        sendJson(
          res,
          200,
          getInsightsPending({
            requesterId: actor.id,
            requesterRole: actor.role,
            scope: url.searchParams.get('scope') || 'self',
            periodType: url.searchParams.get('period_type') || 'week',
            lookbackDays: lookbackRaw ? Number(lookbackRaw) : 14,
            ruleVersion: url.searchParams.get('rule_version') || 'v1.0',
            periodKey: url.searchParams.get('period_key') || undefined,
            force: forceRaw === '1' || forceRaw === 'true',
          }),
        );
        return true;
      }

      if (method === 'GET' && pathname === '/api/insights/evidence-pack') {
        const periodKey = url.searchParams.get('period_key') || '';
        if (!periodKey) {
          sendJson(res, 400, { error: '请提供 period_key 参数（如 2026-W52 或 2026-12-30）' });
          return true;
        }
        sendJson(
          res,
          200,
          getInsightsEvidencePack({
            requesterId: actor.id,
            requesterRole: actor.role,
            targetUserId: url.searchParams.get('user_id') || undefined,
            periodType: url.searchParams.get('period_type') || 'week',
            periodKey,
          }),
        );
        return true;
      }

      if (method === 'POST' && pathname === '/api/insights/submit') {
        const body = await readJsonBody<Record<string, unknown>>(req);
        sendJson(
          res,
          200,
          submitInsightsReport({
            requesterId: actor.id,
            requesterRole: actor.role,
            payload: body,
          }),
        );
        return true;
      }
    }

    // =========================================================================
    // 2. Authenticated Workspace Endpoints (Require Valid Session Bearer Token)
    // =========================================================================
    const querySessionToken =
      method === 'GET' && pathname.startsWith('/api/attachments/') ? url.searchParams.get('token') || undefined : undefined;
    const auth = authenticateRequest(req, querySessionToken);
    if (!auth) {
      sendJson(res, 401, { error: '请先登录系统' });
      return true;
    }
    const { user, token: sessionToken } = auth;

    // Prompt Attachments Upload & Authenticated Media Serving
    if (method === 'POST' && pathname === '/api/attachments') {
      const body = await readJsonBody<{ fileName?: unknown; mimeType?: unknown; dataBase64?: unknown }>(
        req,
        ATTACHMENT_MAX_BODY_BYTES,
      );
      const fileName = asStr(body.fileName);
      const dataBase64 = asStr(body.dataBase64);
      if (!fileName.trim() || !dataBase64.trim()) {
        sendJson(res, 400, { error: '请提供文件名与文件内容' });
        return true;
      }
      const saved = saveUploadedAttachment(user.id, {
        fileName,
        mimeType: asOptStr(body.mimeType),
        dataBase64,
      });
      sendJson(res, 201, { attachment: saved });
      return true;
    }

    if (method === 'GET' && pathname.startsWith('/api/attachments/')) {
      const id = decodeURIComponent(pathname.slice('/api/attachments/'.length));
      const file = getAttachmentFile(id, user.id, user.role);
      if (!file) {
        sendJson(res, 404, { error: '附件不存在' });
        return true;
      }
      const disp = file.isImage ? 'inline' : 'attachment';
      streamFileSafely(res, file.filePath, {
        'Content-Type': file.mimeType,
        'Content-Length': String(file.sizeBytes),
        'Content-Disposition': `${disp}; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
        'Cache-Control': 'private, max-age=86400',
      });
      return true;
    }

    if (method === 'GET' && pathname === '/api/auth/me') {
      sendJson(res, 200, { user });
      return true;
    }

    if (method === 'POST' && pathname === '/api/auth/logout') {
      logoutSession(sessionToken);
      sendJson(res, 200, { ok: true });
      return true;
    }

    if (method === 'POST' && pathname === '/api/auth/rotate-token') {
      const updated = rotateIngestToken(user.id, req);
      sendJson(res, 200, { user: updated });
      return true;
    }

    // Multi-machine Upload Credentials (Devices) CRUD
    if (method === 'GET' && pathname === '/api/devices') {
      sendJson(res, 200, { devices: listUserDevices(user.id, getBaseUrl(req)) });
      return true;
    }

    if (method === 'POST' && pathname === '/api/devices') {
      const body = await readJsonBody<{ machineCode?: unknown; label?: unknown }>(req);
      const machineCode = asStr(body.machineCode);
      if (!machineCode.trim()) {
        sendJson(res, 400, { error: '请填写机器识别码（如 office-mac）' });
        return true;
      }
      const created = createUserDevice(user.id, { machineCode, label: asOptStr(body.label) }, getBaseUrl(req));
      sendJson(res, 201, { device: created });
      return true;
    }

    const devRotateMatch = pathname.match(/^\/api\/devices\/([^/]+)\/rotate$/);
    if (method === 'POST' && devRotateMatch) {
      const device = rotateDeviceToken(user.id, decodeURIComponent(devRotateMatch[1]), getBaseUrl(req));
      sendJson(res, 200, { device });
      return true;
    }

    const devUnbindMatch = pathname.match(/^\/api\/devices\/([^/]+)\/unbind$/);
    if (method === 'POST' && devUnbindMatch) {
      const device = unbindDeviceFingerprint(user.id, decodeURIComponent(devUnbindMatch[1]), getBaseUrl(req));
      sendJson(res, 200, { device });
      return true;
    }

    const devDelMatch = pathname.match(/^\/api\/devices\/([^/]+)$/);
    if (method === 'DELETE' && devDelMatch) {
      const ok = deleteUserDevice(user.id, decodeURIComponent(devDelMatch[1]));
      sendJson(res, ok ? 200 : 404, { deleted: ok });
      return true;
    }

    if (method === 'POST' && pathname === '/api/auth/password') {
      const body = await readJsonBody<{ oldPassword?: unknown; newPassword?: unknown }>(req);
      const oldPassword = asStr(body.oldPassword);
      const newPassword = asStr(body.newPassword);
      if (!oldPassword || !newPassword) {
        sendJson(res, 400, { error: '请填写原密码和新密码' });
        return true;
      }
      changeOwnPassword(user.id, oldPassword, newPassword, sessionToken);
      sendJson(res, 200, { ok: true, message: '密码已更新' });
      return true;
    }

    // Sharing settings (explicit per-user sharing matrix)
    if (method === 'GET' && pathname === '/api/shares') {
      sendJson(res, 200, { peers: listSharePeers(user.id) });
      return true;
    }

    if (method === 'PUT' && pathname === '/api/shares') {
      const body = await readJsonBody<{ viewerIds?: string[] }>(req);
      const peers = updateMyShares(user.id, Array.isArray(body.viewerIds) ? body.viewerIds : []);
      recordUsage(user.id, 'shares', pathname);
      sendJson(res, 200, { peers });
      return true;
    }

    // Helper: resolve ownerUserId with strict explicit sharing check
    const resolveOwner = (): string => {
      const reqOwner = url.searchParams.get('ownerId');
      return resolveAuthorizedOwnerId(user.id, reqOwner);
    };

    if (method === 'GET' && pathname === '/api/overview') {
      const ownerId = resolveOwner();
      recordUsage(user.id, 'overview', pathname);
      sendJson(res, 200, getOverview(user.id, ownerId, user.role));
      return true;
    }

    if (method === 'GET' && pathname === '/api/reviews') {
      const ownerId = resolveOwner();
      recordUsage(user.id, 'reviews', pathname);
      sendJson(
        res,
        200,
        getWorkReview({
          viewerUserId: user.id,
          ownerUserId: ownerId,
          granularity: url.searchParams.get('granularity') || 'week',
          period: url.searchParams.get('period') || undefined,
          start: url.searchParams.get('start') || undefined,
          end: url.searchParams.get('end') || undefined,
        }),
      );
      return true;
    }

    if (method === 'GET' && pathname === '/api/timeline') {
      const ownerId = resolveOwner();
      recordUsage(user.id, 'timeline', pathname);
      sendJson(
        res,
        200,
        getTimelineByWeek({
          viewerUserId: user.id,
          ownerUserId: ownerId,
          week: url.searchParams.get('week') || undefined,
          repo: url.searchParams.get('repo') || 'all',
          role: url.searchParams.get('role') || 'all',
          q: url.searchParams.get('q') || '',
          onlyFavorites: url.searchParams.get('onlyFavorites') === '1',
        }),
      );
      return true;
    }

    if (method === 'POST' && pathname === '/api/wechat') {
      const body = await readJsonBody<Record<string, unknown>>(req);
      const title = asStr(body.title);
      const prompt = asStr(body.prompt);
      const time = asStr(body.time);
      if (!title.trim() || !prompt.trim() || !time.trim()) {
        sendJson(res, 400, { error: '请填写时间、标题与内容' });
        return true;
      }
      const created = createWechatMilestone(user.id, {
        repo: asOptStr(body.repo) || 'general',
        time,
        title,
        navSummary: asOptStr(body.navSummary),
        prompt,
        output: asOptStr(body.output),
        attachments: asStrArray(body.attachments),
      });
      recordUsage(user.id, 'wechat', pathname);
      sendJson(res, 201, created);
      return true;
    }

    if (method === 'GET' && pathname === '/api/efficiency') {
      const ownerId = resolveOwner();
      recordUsage(user.id, 'efficiency', pathname);
      sendJson(res, 200, getEfficiencyData(ownerId));
      return true;
    }

    // Managed Prompt Tags (all authenticated users can read; admins can create/edit/disable, NEVER delete)
    if (method === 'GET' && pathname === '/api/prompt-tags') {
      const includeDisabled = url.searchParams.get('includeDisabled') !== '0';
      sendJson(res, 200, { items: listPromptTags(includeDisabled) });
      return true;
    }

    // Team Hall of Fame (ALL authenticated users can view!)
    if (method === 'GET' && pathname === '/api/prompts/hall') {
      recordUsage(user.id, 'team_hall', pathname);
      sendJson(res, 200, { items: listTeamHallPromptCases(user.id) });
      return true;
    }

    if (method === 'GET' && pathname === '/api/prompts') {
      const ownerId = resolveOwner();
      const rawSt = url.searchParams.get('status');
      const statusParam: PromptCaseStatus =
        rawSt === 'canceled' ? 'canceled' : rawSt === 'draft' ? 'draft' : 'active';
      recordUsage(user.id, 'prompts', pathname);
      sendJson(res, 200, { items: listPromptCases(user.id, ownerId, statusParam) });
      return true;
    }

    if (method === 'POST' && pathname === '/api/prompts') {
      const body = await readJsonBody<Record<string, unknown>>(req);
      const title = asStr(body.title);
      const originalPrompt = asStr(body.originalPrompt);
      if (!title.trim() || !originalPrompt.trim()) {
        sendJson(res, 400, { error: '标题和原始提示词不能为空' });
        return true;
      }
      const saved = createOrUpdatePromptCase(user.id, {
        id: asOptStr(body.id),
        tag: asOptStr(body.tag),
        tags: asStrArray(body.tags),
        repo: asOptStr(body.repo),
        isoWeek: asOptStr(body.isoWeek),
        anchorId: asOptStr(body.anchorId),
        time: asOptStr(body.time),
        title,
        summary: asOptStr(body.summary),
        highlights: asStrArray(body.highlights),
        originalPrompt,
        corrections: Array.isArray(body.corrections)
          ? (body.corrections as { time: string; text: string }[])
          : undefined,
        outcome: asOptStr(body.outcome),
        improvedPrompt: asOptStr(body.improvedPrompt),
        attachments: Array.isArray(body.attachments) ? (body.attachments as PromptAttachment[]) : undefined,
        curatedBatch: asOptStr(body.curatedBatch),
      });
      recordUsage(user.id, 'prompts', pathname);
      sendJson(res, 200, saved);
      return true;
    }

    const promptCancelMatch = pathname.match(/^\/api\/prompts\/([^/]+)\/cancel$/);
    if (method === 'POST' && promptCancelMatch) {
      const id = decodeURIComponent(promptCancelMatch[1]);
      const ok = cancelPromptCase(user.id, id);
      sendJson(res, ok ? 200 : 404, { canceled: ok, id });
      return true;
    }

    const promptRestoreMatch = pathname.match(/^\/api\/prompts\/([^/]+)\/restore$/);
    if (method === 'POST' && promptRestoreMatch) {
      const id = decodeURIComponent(promptRestoreMatch[1]);
      const ok = restorePromptCase(user.id, id);
      sendJson(res, ok ? 200 : 404, { restored: ok, id });
      return true;
    }

    const promptApplyHallMatch = pathname.match(/^\/api\/prompts\/([^/]+)\/apply-hall$/);
    if (method === 'POST' && promptApplyHallMatch) {
      const id = decodeURIComponent(promptApplyHallMatch[1]);
      const updated = applyPromptCaseToHall(user.id, id);
      sendJson(res, 200, updated);
      return true;
    }

    if (method === 'PUT' && pathname.startsWith('/api/prompts/')) {
      const id = decodeURIComponent(pathname.slice('/api/prompts/'.length));
      const body = await readJsonBody<Record<string, unknown>>(req);
      const title = asStr(body.title);
      const originalPrompt = asStr(body.originalPrompt);
      if (!title.trim() || !originalPrompt.trim()) {
        sendJson(res, 400, { error: '标题和原始提示词不能为空' });
        return true;
      }
      const saved = createOrUpdatePromptCase(user.id, {
        id,
        tag: asOptStr(body.tag),
        tags: asStrArray(body.tags),
        repo: asOptStr(body.repo),
        isoWeek: asOptStr(body.isoWeek),
        anchorId: asOptStr(body.anchorId),
        time: asOptStr(body.time),
        title,
        summary: asOptStr(body.summary),
        highlights: asStrArray(body.highlights),
        originalPrompt,
        corrections: Array.isArray(body.corrections)
          ? (body.corrections as { time: string; text: string }[])
          : undefined,
        outcome: asOptStr(body.outcome),
        improvedPrompt: asOptStr(body.improvedPrompt),
        attachments: Array.isArray(body.attachments) ? (body.attachments as PromptAttachment[]) : undefined,
      });
      sendJson(res, 200, saved);
      return true;
    }

    if (method === 'DELETE' && pathname.startsWith('/api/prompts/')) {
      const id = decodeURIComponent(pathname.slice('/api/prompts/'.length));
      const hard = url.searchParams.get('hard') === '1';
      const ok = hard ? deletePromptCase(user.id, id) : cancelPromptCase(user.id, id);
      sendJson(res, ok ? 200 : 404, { deleted: ok, hard, id });
      return true;
    }

    // Personal-level Prompt Favorites CRUD (strictly private to user.id!)
    if (method === 'GET' && pathname === '/api/favorites') {
      recordUsage(user.id, 'favorites', pathname);
      const items = listFavorites(user.id, {
        repo: url.searchParams.get('repo') || 'all',
        category: url.searchParams.get('category') || 'all',
        q: url.searchParams.get('q') || '',
      });
      sendJson(res, 200, { items });
      return true;
    }

    if (method === 'POST' && pathname === '/api/favorites') {
      const body = await readJsonBody<Record<string, unknown>>(req);
      const title = asStr(body.title);
      const promptText = asStr(body.promptText);
      if (!title.trim() || !promptText.trim()) {
        sendJson(res, 400, { error: '标题和提示词正文不能为空' });
        return true;
      }
      const rawSourceType = asOptStr(body.sourceType);
      const sourceType =
        rawSourceType === 'timeline' || rawSourceType === 'prompt_case' || rawSourceType === 'custom'
          ? rawSourceType
          : undefined;
      const saved = createOrUpdateFavorite(user.id, {
        id: asOptStr(body.id),
        sourceOwnerId: body.sourceOwnerId === null ? null : asOptStr(body.sourceOwnerId),
        sourceType,
        sourceId: body.sourceId === null ? null : asOptStr(body.sourceId),
        repo: asOptStr(body.repo),
        isoWeek: body.isoWeek === null ? null : asOptStr(body.isoWeek),
        category: asOptStr(body.category),
        tags: asStrArray(body.tags),
        title,
        promptText,
        improvedText: asOptStr(body.improvedText),
        note: asOptStr(body.note),
      });
      recordUsage(user.id, 'favorites', pathname);
      sendJson(res, 200, saved);
      return true;
    }

    if (method === 'PUT' && pathname.startsWith('/api/favorites/')) {
      const id = decodeURIComponent(pathname.slice('/api/favorites/'.length));
      const body = await readJsonBody<Record<string, unknown>>(req);
      const title = asStr(body.title);
      const promptText = asStr(body.promptText);
      if (!title.trim() || !promptText.trim()) {
        sendJson(res, 400, { error: '标题和提示词正文不能为空' });
        return true;
      }
      const saved = createOrUpdateFavorite(user.id, {
        id,
        repo: asOptStr(body.repo),
        category: asOptStr(body.category),
        tags: asStrArray(body.tags),
        title,
        promptText,
        improvedText: asOptStr(body.improvedText),
        note: asOptStr(body.note),
      });
      sendJson(res, 200, saved);
      return true;
    }

    if (method === 'DELETE' && pathname.startsWith('/api/favorites/')) {
      const id = decodeURIComponent(pathname.slice('/api/favorites/'.length));
      const ok = deleteFavorite(user.id, id);
      sendJson(res, ok ? 200 : 404, { deleted: ok, id });
      return true;
    }

    // =========================================================================
    // 2b. AI Native Arena & Private Coaching Endpoints
    // =========================================================================
    if (method === 'GET' && pathname === '/api/arena/leaderboard') {
      recordUsage(user.id, 'arena', pathname);
      sendJson(
        res,
        200,
        getArenaLeaderboard({
          periodType: url.searchParams.get('period_type') || 'week',
          periodKey: url.searchParams.get('period_key') || undefined,
        }),
      );
      return true;
    }

    if (method === 'GET' && pathname === '/api/arena/my-coaching') {
      recordUsage(user.id, 'arena_coaching', pathname);
      sendJson(
        res,
        200,
        getMyArenaCoaching({
          requesterId: user.id,
          requesterRole: user.role,
          ownerUserId: url.searchParams.get('owner_user_id') || undefined,
          periodType: url.searchParams.get('period_type') || undefined,
          periodKey: url.searchParams.get('period_key') || undefined,
        }),
      );
      return true;
    }

    if (method === 'GET' && pathname === '/api/arena/pending') {
      if (user.role !== 'admin') {
        sendJson(res, 403, { error: '仅管理员可查询待评估队列' });
        return true;
      }
      const lookbackRaw = url.searchParams.get('lookback_days');
      const forceRaw = url.searchParams.get('force');
      sendJson(
        res,
        200,
        getArenaPending({
          periodType: url.searchParams.get('period_type') || 'day',
          lookbackDays: lookbackRaw ? Number(lookbackRaw) : 7,
          ruleVersion: url.searchParams.get('rule_version') || 'v1.0',
          periodKey: url.searchParams.get('period_key') || undefined,
          force: forceRaw === '1' || forceRaw === 'true',
        }),
      );
      return true;
    }

    if (method === 'GET' && pathname === '/api/arena/source-digest') {
      if (user.role !== 'admin') {
        sendJson(res, 403, { error: '仅管理员可读取原始活动摘要' });
        return true;
      }
      const periodType = url.searchParams.get('period_type') || 'day';
      const periodKey = url.searchParams.get('period_key') || '';
      if (!periodKey) {
        sendJson(res, 400, { error: '请提供 period_key 参数' });
        return true;
      }
      sendJson(
        res,
        200,
        getArenaSourceDigest({
          periodType,
          periodKey,
          userId: url.searchParams.get('user_id') || undefined,
        }),
      );
      return true;
    }

    if (method === 'POST' && pathname === '/api/arena/reports') {
      if (user.role !== 'admin') {
        sendJson(res, 403, { error: '仅管理员可提交评估报告' });
        return true;
      }
      const body = await readJsonBody<{
        reports?: Record<string, unknown>[];
        periodSummary?: Record<string, unknown> | null;
      }>(req);
      sendJson(res, 200, upsertArenaReports(body));
      return true;
    }

    // Structured AI Insight Cards for Web UI (Strictly private to self or admin!)
    if (method === 'GET' && pathname === '/api/insights/cards') {
      recordUsage(user.id, 'insights_cards', pathname);
      sendJson(
        res,
        200,
        listInsightCards({
          requesterId: user.id,
          requesterRole: user.role,
          ownerUserId: url.searchParams.get('owner_user_id') || undefined,
          periodType: url.searchParams.get('period_type') || undefined,
          periodKey: url.searchParams.get('period_key') || undefined,
          includeDismissed: url.searchParams.get('include_dismissed') === '1',
        }),
      );
      return true;
    }

    const insightStatusMatch = pathname.match(/^\/api\/insights\/cards\/([^/]+)\/status$/);
    if (method === 'POST' && insightStatusMatch) {
      const cardId = decodeURIComponent(insightStatusMatch[1]);
      const body = await readJsonBody<{ status?: InsightCardStatus }>(req);
      if (!body.status || !['open', 'adopted', 'dismissed'].includes(body.status)) {
        sendJson(res, 400, { error: '无效的卡片状态' });
        return true;
      }
      const updated = updateInsightCardStatus(user.id, cardId, body.status);
      sendJson(res, 200, { card: updated });
      return true;
    }

    // =========================================================================
    // 3. Admin-Only Management Endpoints (Approval, Stats, Local Sync Refresh)
    // =========================================================================
    if (pathname.startsWith('/api/admin/')) {
      if (user.role !== 'admin') {
        sendJson(res, 403, { error: '仅管理员可执行此操作' });
        return true;
      }

      if (method === 'GET' && pathname === '/api/admin/dashboard') {
        sendJson(res, 200, getAdminDashboard());
        return true;
      }

      if (method === 'POST' && pathname === '/api/admin/sync') {
        const body = await readJsonBody<{ rebuild?: boolean }>(req);
        const result = await triggerSync({ rebuild: Boolean(body.rebuild) });
        sendJson(res, result.status === 'failed' ? 500 : 200, result);
        return true;
      }

      if (method === 'GET' && pathname === '/api/admin/sync/status') {
        sendJson(res, 200, getSyncStatus());
        return true;
      }

      if (method === 'POST' && pathname === '/api/admin/sanitize-secrets') {
        const report = sanitizeDatabaseSecrets(getDb());
        sendJson(res, 200, report);
        return true;
      }

      const statusMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/status$/);
      if (method === 'POST' && statusMatch) {
        const targetId = decodeURIComponent(statusMatch[1]);
        const body = await readJsonBody<{ status?: UserStatus }>(req);
        if (!body.status || !['active', 'pending', 'disabled'].includes(body.status)) {
          sendJson(res, 400, { error: '无效的用户状态' });
          return true;
        }
        setUserStatus(targetId, body.status);
        sendJson(res, 200, { ok: true, id: targetId, status: body.status });
        return true;
      }

      const roleMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/role$/);
      if (method === 'POST' && roleMatch) {
        const targetId = decodeURIComponent(roleMatch[1]);
        const body = await readJsonBody<{ role?: UserRole }>(req);
        if (!body.role || !['admin', 'member'].includes(body.role)) {
          sendJson(res, 400, { error: '无效的角色类型' });
          return true;
        }
        setUserRole(targetId, body.role);
        sendJson(res, 200, { ok: true, id: targetId, role: body.role });
        return true;
      }

      if (method === 'POST' && pathname === '/api/admin/prompt-tags') {
        const body = await readJsonBody<{ name?: unknown; groupType?: unknown }>(req);
        const name = asStr(body.name);
        if (!name.trim()) {
          sendJson(res, 400, { error: '请填写标签名称' });
          return true;
        }
        const groupType = body.groupType === 'harness' || body.groupType === 'scenario' ? body.groupType : undefined;
        const created = createPromptTag({ name, groupType });
        sendJson(res, 201, { item: created });
        return true;
      }

      const tagPutMatch = pathname.match(/^\/api\/admin\/prompt-tags\/([^/]+)$/);
      if (method === 'PUT' && tagPutMatch) {
        const tagId = decodeURIComponent(tagPutMatch[1]);
        const body = await readJsonBody<{ name?: unknown; groupType?: unknown; enabled?: unknown }>(req);
        if (body.name !== undefined && typeof body.name !== 'string') {
          sendJson(res, 400, { error: '标签名称必须为字符串' });
          return true;
        }
        const groupType = body.groupType === 'harness' || body.groupType === 'scenario' ? body.groupType : undefined;
        const updated = updatePromptTag(tagId, {
          name: asOptStr(body.name),
          groupType,
          enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
        });
        sendJson(res, 200, { item: updated });
        return true;
      }

      const hallReviewMatch = pathname.match(/^\/api\/admin\/prompts\/([^/]+)\/review$/);
      if (method === 'POST' && hallReviewMatch) {
        const targetId = decodeURIComponent(hallReviewMatch[1]);
        const body = await readJsonBody<{
          action?: unknown;
          stars?: unknown;
          reviewNote?: unknown;
        }>(req);
        const action = asStr(body.action);
        if (!action || !['approve', 'reject', 'remove'].includes(action)) {
          sendJson(res, 400, { error: '无效的审核动作' });
          return true;
        }
        const reviewed = reviewPromptCaseHall(user.displayName || user.username, targetId, {
          action: action as 'approve' | 'reject' | 'remove',
          stars: body.stars as number | undefined,
          reviewNote: asOptStr(body.reviewNote),
        });
        sendJson(res, 200, { item: reviewed });
        return true;
      }

      const dataSummaryMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/data-summary$/);
      if (method === 'GET' && dataSummaryMatch) {
        const targetId = decodeURIComponent(dataSummaryMatch[1]);
        sendJson(res, 200, getAdminUserDataSummary(targetId));
        return true;
      }

      const purgeDataMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/purge-data$/);
      if (method === 'POST' && purgeDataMatch) {
        const targetId = decodeURIComponent(purgeDataMatch[1]);
        const body = await readJsonBody<{
          mode?: unknown;
          startDate?: unknown;
          endDate?: unknown;
          uploadLogId?: unknown;
          includePrompts?: unknown;
        }>(req);
        const mode = asStr(body.mode);
        if (!mode || !['all', 'range', 'upload'].includes(mode)) {
          sendJson(res, 400, { error: '请指定有效的清理模式（all / range / upload）' });
          return true;
        }
        const result = purgeUserData(targetId, {
          mode: mode as 'all' | 'range' | 'upload',
          startDate: asOptStr(body.startDate),
          endDate: asOptStr(body.endDate),
          uploadLogId: typeof body.uploadLogId === 'number' ? body.uploadLogId : Number(body.uploadLogId || 0),
          includePrompts: Boolean(body.includePrompts),
        });
        sendJson(res, 200, result);
        return true;
      }

      const resetPwMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/reset-password$/);
      if (method === 'POST' && resetPwMatch) {
        const targetId = decodeURIComponent(resetPwMatch[1]);
        const newPassword = resetUserPassword(targetId);
        sendJson(res, 200, { ok: true, id: targetId, newPassword });
        return true;
      }
    }

    sendJson(res, 404, { error: `Unknown API route: ${method} ${pathname}` });
    return true;
  } catch (err) {
    if (err instanceof HttpError) {
      sendJson(res, err.statusCode, { error: err.message });
      return true;
    }
    const explicitCode = (err as { statusCode?: number })?.statusCode;
    if (typeof explicitCode === 'number' && explicitCode >= 400 && explicitCode < 600) {
      const msg = err instanceof Error ? err.message : String(err);
      sendJson(res, explicitCode, { error: msg });
      return true;
    }
    if (err instanceof URIError) {
      sendJson(res, 400, { error: '请求路径编码无效' });
      return true;
    }
    if (err instanceof SyntaxError) {
      sendJson(res, 400, { error: '请求体 JSON 格式无效' });
      return true;
    }
    console.error('[api.router] unhandled internal error:', err);
    if (!res.headersSent) {
      sendJson(res, 500, { error: '服务器内部错误' });
    }
    return true;
  }
}
