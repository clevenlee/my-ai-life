import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { PromptAttachment } from '@my-ai-life/shared';
import { getDb, nowCnStr, ROOT_DIR } from '../db/sqlite.ts';

const UPLOADS_DIR = path.join(ROOT_DIR, 'data', 'uploads');
const MAX_FILE_BYTES = 10 * 1024 * 1024; // 10MB per attachment

const IMAGE_MIME_PREFIXES = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif'];

function sanitizeExt(fileName: string, mimeType: string): string {
  const rawExt = path.extname(fileName).toLowerCase().replace(/[^a-z0-9.]/g, '');
  if (rawExt && rawExt.length <= 10) return rawExt;
  if (mimeType === 'image/png') return '.png';
  if (mimeType === 'image/jpeg' || mimeType === 'image/jpg') return '.jpg';
  if (mimeType === 'image/webp') return '.webp';
  if (mimeType === 'image/gif') return '.gif';
  if (mimeType === 'application/pdf') return '.pdf';
  return '.bin';
}

export function saveUploadedAttachment(
  ownerUserId: string,
  input: { fileName: string; mimeType?: string; dataBase64: string },
): PromptAttachment {
  const cleanName = path.basename((input.fileName || 'attachment').trim()) || 'attachment';
  const mimeType = (input.mimeType || 'application/octet-stream').trim().toLowerCase();

  let b64 = String(input.dataBase64 || '').trim();
  const commaIdx = b64.indexOf(',');
  if (b64.startsWith('data:') && commaIdx !== -1) {
    b64 = b64.slice(commaIdx + 1);
  }
  const buf = Buffer.from(b64, 'base64');
  if (!buf.length) throw new Error('上传文件内容为空');
  if (buf.length > MAX_FILE_BYTES) {
    throw new Error(`单个附件不能超过 ${Math.round(MAX_FILE_BYTES / 1024 / 1024)}MB`);
  }

  const id = `att_${crypto.randomBytes(8).toString('hex')}`;
  const ext = sanitizeExt(cleanName, mimeType);
  const storageName = `${id}${ext}`;
  const isImage = IMAGE_MIME_PREFIXES.includes(mimeType) || /\.(png|jpe?g|webp|gif)$/i.test(cleanName);

  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  fs.writeFileSync(path.join(UPLOADS_DIR, storageName), buf);

  const ts = nowCnStr();
  const db = getDb();
  db.prepare(
    `INSERT INTO prompt_attachments(
      id, owner_user_id, file_name, mime_type, size_bytes, is_image, storage_name, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, ownerUserId, cleanName, mimeType, buf.length, isImage ? 1 : 0, storageName, ts);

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

export function getAttachmentFile(id: string): {
  id: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  isImage: boolean;
  filePath: string;
} | null {
  const db = getDb();
  const row = db
    .prepare('SELECT id, file_name, mime_type, size_bytes, is_image, storage_name FROM prompt_attachments WHERE id = ?')
    .get(id) as
    | {
        id: string;
        file_name: string;
        mime_type: string;
        size_bytes: number;
        is_image: number;
        storage_name: string;
      }
    | undefined;
  if (!row) return null;
  const filePath = path.join(UPLOADS_DIR, row.storage_name);
  if (!fs.existsSync(filePath)) return null;
  return {
    id: row.id,
    fileName: row.file_name,
    mimeType: row.mime_type || 'application/octet-stream',
    sizeBytes: Number(row.size_bytes || 0),
    isImage: Boolean(row.is_image),
    filePath,
  };
}
