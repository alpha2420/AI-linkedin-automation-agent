import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'crypto';
import { JWT_SECRET } from '../routes/auth';

/**
 * AES-256-GCM encryption for secrets stored in the database (proxy passwords, platform
 * credentials). The key is derived from JWT_SECRET; `scopeId` (the owning row's id) is bound as
 * additional authenticated data, so a ciphertext copied onto another row does not decrypt.
 * The HKDF info string is unchanged from when this lived in accountProxy.ts, so existing
 * ciphertexts keep working.
 */
function key(): Buffer {
  return Buffer.from(hkdfSync('sha256', JWT_SECRET, 'linkedin-account-proxy', 'v1', 32));
}

export function encryptSecret(plain: string, scopeId: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  cipher.setAAD(Buffer.from(scopeId));
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
}

export function decryptSecret(stored: string, scopeId: string): string | null {
  try {
    const raw = Buffer.from(stored, 'base64');
    const decipher = createDecipheriv('aes-256-gcm', key(), raw.subarray(0, 12));
    decipher.setAAD(Buffer.from(scopeId));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
  } catch {
    return null; // wrong key (JWT_SECRET rotated) or tampered value
  }
}
