import crypto from 'node:crypto';

/**
 * Hash a plaintext password with a random 16-byte salt using Node's native scrypt.
 */
export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

/**
 * Verify a plaintext password against a stored scrypt hash using timingSafeEqual.
 */
export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hexHash] = parts;
  if (!salt || !/^[0-9a-f]+$/i.test(hexHash) || hexHash.length !== 128) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hexHash, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

/**
 * Non-blocking async password verification using Node's libuv threadpool scrypt + timingSafeEqual.
 */
export function verifyPasswordAsync(password: string, stored: string): Promise<boolean> {
  const parts = stored.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return Promise.resolve(false);
  const [, salt, hexHash] = parts;
  if (!salt || !/^[0-9a-f]+$/i.test(hexHash) || hexHash.length !== 128) return Promise.resolve(false);
  const expected = Buffer.from(hexHash, 'hex');
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, 64, (err, derived) => {
      if (err) {
        reject(err);
        return;
      }
      if (derived.length !== expected.length) {
        resolve(false);
        return;
      }
      resolve(crypto.timingSafeEqual(derived, expected));
    });
  });
}

/**
 * Generate a URL-safe random token with prefix.
 */
export function generateToken(prefix: string, bytes = 24): string {
  return `${prefix}${crypto.randomBytes(bytes).toString('hex')}`;
}

/**
 * Generate a human-readable strong random password (e.g. for initial admin bootstrap).
 */
export function generateReadablePassword(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const bytes = crypto.randomBytes(12);
  let out = 'Mal@';
  for (let i = 0; i < 12; i += 1) {
    out += chars[bytes[i] % chars.length];
  }
  return out;
}
