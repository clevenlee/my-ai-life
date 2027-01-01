import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PromptAttachment, UserRole } from '@my-ai-life/shared';
import { getAppConfig } from '../config/env.ts';
import { getDb, HttpError, nowCnStr, parseJsonSafe, ROOT_DIR } from '../db/sqlite.ts';

const MAX_FILE_BYTES = 10 * 1024 * 1024; // 10MB per attachment
const MAX_BASE64_CHARS = Math.ceil((MAX_FILE_BYTES * 4) / 3) + 16;

const SAFE_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const SAFE_DOWNLOAD_MIMES = new Set([
  'application/pdf',
  'text/plain',
  'text/markdown',
  'application/json',
  'text/csv',
  'application/zip',
  'application/octet-stream',
]);

function isPathUnderTempDir(targetPath: string): boolean {
  const candidates = [path.resolve(targetPath)];
  try {
    candidates.push(fs.realpathSync(path.dirname(targetPath)));
  } catch {
    // dirname may not exist yet
  }
  const tmpRoots = [path.resolve(os.tmpdir())];
  try {
    tmpRoots.push(fs.realpathSync(os.tmpdir()));
  } catch {
    // ignore
  }
  for (const cand of candidates) {
    for (const root of tmpRoots) {
      const rel = path.relative(root, cand);
      if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) {
        return true;
      }
    }
  }
  return false;
}

export function getUploadsDir(): string {
  const envDir = (process.env.MY_AI_LIFE_UPLOADS_DIR || '').trim();
  if (envDir) {
    return path.isAbsolute(envDir) ? envDir : path.resolve(ROOT_DIR, envDir);
  }
  const dbPath = getAppConfig().dbPath;
  const dbDir = path.resolve(path.dirname(dbPath));
  const defaultDataDir = path.resolve(ROOT_DIR, 'data');
  if (dbDir !== defaultDataDir) {
    return path.join(dbDir, 'uploads');
  }
  return path.join(defaultDataDir, 'uploads');
}

/**
 * Strictly identify safe raster image formats via binary magic bytes.
 * SVG, HTML, or spoofed extensions are NEVER classified as inline images.
 */
function detectBitmapMagic(buf: Buffer): { mimeType: string; ext: string } | null {
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return { mimeType: 'image/png', ext: '.png' };
  }
  // JPEG: FF D8 FF
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { mimeType: 'image/jpeg', ext: '.jpg' };
  }
  // GIF: 47 49 46 38 (37|39) 61
  if (
    buf.length >= 6 &&
    buf[0] === 0x47 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x38 &&
    (buf[4] === 0x37 || buf[4] === 0x39) &&
    buf[5] === 0x61
  ) {
    return { mimeType: 'image/gif', ext: '.gif' };
  }
  // WEBP: 52 49 46 46 .... 57 45 42 50
  if (
    buf.length >= 12 &&
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return { mimeType: 'image/webp', ext: '.webp' };
  }
  return null;
}

function sanitizeDownloadExt(fileName: string, mimeType: string): string {
  const rawExt = path.extname(fileName).toLowerCase().replace(/[^a-z0-9.]/g, '');
  if (rawExt && rawExt.length <= 10 && !['.html', '.htm', '.xhtml', '.svg', '.js', '.mjs'].includes(rawExt)) {
    return rawExt;
  }
  if (mimeType === 'application/pdf') return '.pdf';
  if (mimeType === 'text/plain') return '.txt';
  if (mimeType === 'text/markdown') return '.md';
  if (mimeType === 'application/json') return '.json';
  return '.bin';
}

export function saveUploadedAttachment(
  ownerUserId: string,
  input: { fileName: string; mimeType?: string; dataBase64: string },
): PromptAttachment {
  const cleanName = path.basename((input.fileName || 'attachment').trim()) || 'attachment';
  const requestedMime = (input.mimeType || 'application/octet-stream').trim().toLowerCase().split(';')[0].trim();

  let b64 = String(input.dataBase64 || '').trim();
  const commaIdx = b64.indexOf(',');
  if (b64.startsWith('data:') && commaIdx !== -1) {
    b64 = b64.slice(commaIdx + 1);
  }
  // Guard memory peak BEFORE decoding base64 into a Buffer
  if (b64.length > MAX_BASE64_CHARS) {
    throw new HttpError(413, `单个附件不能超过 ${Math.round(MAX_FILE_BYTES / 1024 / 1024)}MB`);
  }
  const buf = Buffer.from(b64, 'base64');
  if (!buf.length) throw new HttpError(400, '上传文件内容为空');
  if (buf.length > MAX_FILE_BYTES) {
    throw new HttpError(413, `单个附件不能超过 ${Math.round(MAX_FILE_BYTES / 1024 / 1024)}MB`);
  }

  const detectedBitmap = detectBitmapMagic(buf);
  const isImage = Boolean(detectedBitmap);
  const mimeType = detectedBitmap
    ? detectedBitmap.mimeType
    : SAFE_DOWNLOAD_MIMES.has(requestedMime)
      ? requestedMime
      : 'application/octet-stream';

  const id = `att_${crypto.randomBytes(8).toString('hex')}`;
  const ext = detectedBitmap ? detectedBitmap.ext : sanitizeDownloadExt(cleanName, mimeType);
  const storageName = `${id}${ext}`;

  const uploadsDir = getUploadsDir();
  const targetPath = path.join(uploadsDir, storageName);
  fs.mkdirSync(uploadsDir, { recursive: true });
  fs.writeFileSync(targetPath, buf);

  const ts = nowCnStr();
  const db = getDb();
  try {
    db.prepare(
      `INSERT INTO prompt_attachments(
        id, owner_user_id, file_name, mime_type, size_bytes, is_image, storage_name, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, ownerUserId, cleanName, mimeType, buf.length, isImage ? 1 : 0, storageName, ts);
  } catch (err) {
    try {
      if (fs.existsSync(targetPath)) fs.unlinkSync(targetPath);
    } catch (unlinkErr) {
      console.warn(`[attachment] failed to cleanup orphan upload ${storageName}:`, unlinkErr);
    }
    throw err;
  }

  return {
    id,
    name: cleanName,
    mimeType,
    size: buf.length,
    isImage,
    url: `/api/attachments/${id}`,
    uploadedAt: ts,
  };
}

function canViewerAccessAttachment(
  attachmentId: string,
  ownerUserId: string,
  viewerUserId: string,
  viewerRole?: UserRole,
): boolean {
  // (a) Owner always has access to their own uploaded attachments
  if (ownerUserId === viewerUserId) return true;

  const db = getDb();
  // Locate prompt_cases referencing this attachment id (exact match after JSON parse to avoid substring collisions)
  const escapedId = attachmentId.replace(/[\\%_]/g, '\\$&');
  const candidateCases = db
    .prepare(
      `SELECT owner_user_id, status, hall_status, attachments_json
       FROM prompt_cases
       WHERE attachments_json LIKE ? ESCAPE '\\'`,
    )
    .all(`%${escapedId}%`) as {
    owner_user_id: string;
    status: string;
    hall_status: string;
    attachments_json: string;
  }[];

  const matchedCases = candidateCases.filter((c) => {
    const list = parseJsonSafe<{ id?: string }[]>(c.attachments_json, []);
    return Array.isArray(list) && list.some((a) => a && String(a.id) === attachmentId);
  });

  if (matchedCases.length === 0) return false;

  // (c) Publicly approved Team Hall of Fame active prompt case owned by attachment owner
  if (
    matchedCases.some(
      (c) => c.owner_user_id === ownerUserId && (c.status || 'active') === 'active' && c.hall_status === 'approved',
    )
  ) {
    return true;
  }

  // (d) Admin inspecting pending, approved, or rejected Hall of Fame cases owned by attachment owner
  if (
    viewerRole === 'admin' &&
    matchedCases.some(
      (c) =>
        c.owner_user_id === ownerUserId &&
        (c.status || 'active') === 'active' &&
        (c.hall_status === 'pending' || c.hall_status === 'approved' || c.hall_status === 'rejected'),
    )
  ) {
    return true;
  }

  // (b) Owner explicitly shared with viewer AND attachment belongs to an active prompt case of that owner
  const hasOwnerActiveCase = matchedCases.some(
    (c) => c.owner_user_id === ownerUserId && (c.status || 'active') === 'active',
  );
  if (hasOwnerActiveCase) {
    const shared = db
      .prepare(
        `SELECT 1 as ok FROM user_shares s
         JOIN users u ON u.id = s.owner_user_id
         WHERE s.owner_user_id = ? AND s.viewer_user_id = ? AND u.status = 'active'`,
      )
      .get(ownerUserId, viewerUserId) as { ok?: number } | undefined;
    if (shared?.ok) return true;
  }

  return false;
}

export function getAttachmentFile(
  id: string,
  viewerUserId?: string,
  viewerRole?: UserRole,
): {
  id: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  isImage: boolean;
  filePath: string;
} | null {
  const db = getDb();
  const row = db
    .prepare(
      'SELECT id, owner_user_id, file_name, mime_type, size_bytes, is_image, storage_name FROM prompt_attachments WHERE id = ?',
    )
    .get(id) as
    | {
        id: string;
        owner_user_id: string;
        file_name: string;
        mime_type: string;
        size_bytes: number;
        is_image: number;
        storage_name: string;
      }
    | undefined;
  if (!row) return null;

  if (viewerUserId !== undefined) {
    const allowed = canViewerAccessAttachment(row.id, row.owner_user_id, viewerUserId, viewerRole);
    if (!allowed) {
      throw new HttpError(403, '无权访问该附件');
    }
  }

  const safeStorageName = path.basename(row.storage_name);
  const uploadsDir = path.resolve(getUploadsDir());
  let filePath = path.resolve(uploadsDir, safeStorageName);
  const rel = path.relative(uploadsDir, filePath);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;

  if (!fs.existsSync(filePath)) {
    // Read-only fallback to legacy ROOT_DIR/data/uploads for custom non-temp production MY_AI_LIFE_DB paths
    const explicitUploadsDir = (process.env.MY_AI_LIFE_UPLOADS_DIR || '').trim();
    const dbPath = getAppConfig().dbPath;
    const legacyUploadsDir = path.resolve(ROOT_DIR, 'data', 'uploads');
    if (!explicitUploadsDir && uploadsDir !== legacyUploadsDir && !isPathUnderTempDir(dbPath)) {
      const legacyPath = path.resolve(legacyUploadsDir, safeStorageName);
      const legacyRel = path.relative(legacyUploadsDir, legacyPath);
      if (!legacyRel.startsWith('..') && !path.isAbsolute(legacyRel) && fs.existsSync(legacyPath)) {
        filePath = legacyPath;
      } else {
        return null;
      }
    } else {
      return null;
    }
  }

  const rawMime = (row.mime_type || 'application/octet-stream').trim().toLowerCase();
  const safeIsImage = Boolean(row.is_image) && SAFE_IMAGE_MIMES.has(rawMime);
  const safeMime = safeIsImage
    ? rawMime
    : SAFE_DOWNLOAD_MIMES.has(rawMime)
      ? rawMime
      : 'application/octet-stream';

  return {
    id: row.id,
    fileName: row.file_name,
    mimeType: safeMime,
    sizeBytes: Number(row.size_bytes || 0),
    isImage: safeIsImage,
    filePath,
  };
}
