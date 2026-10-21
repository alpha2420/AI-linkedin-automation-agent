import fs from 'fs';
import path from 'path';

const uploadRoot = path.resolve(__dirname, '../../uploads');
const safePart = /^[a-zA-Z0-9._-]+$/;

export function uploadPath(ownerId: string, filename: string): string {
  if (!safePart.test(ownerId) || !safePart.test(filename) || filename === '.' || filename === '..') {
    throw new Error('Invalid upload path.');
  }
  return path.join(uploadRoot, ownerId, filename);
}

export function saveOwnedUpload(ownerId: string, filename: string, data: Buffer): string {
  const destination = uploadPath(ownerId, filename);
  fs.mkdirSync(path.dirname(destination), { recursive: true, mode: 0o700 });
  fs.writeFileSync(destination, data, { flag: 'wx', mode: 0o600 });
  return `/uploads/${encodeURIComponent(ownerId)}/${encodeURIComponent(filename)}`;
}

export function uploadUrlPath(value: string): { ownerId: string | null; filename: string } | null {
  try {
    const parsedUrl = new URL(value, 'https://upload.invalid');
    const allowedHosts = new Set(['upload.invalid', 'go4database.in', 'www.go4database.in', 'localhost', '127.0.0.1',
      ...(process.env.UPLOAD_ALLOWED_HOSTS || '').split(',').map(host => host.trim().toLowerCase()).filter(Boolean)]);
    if (!allowedHosts.has(parsedUrl.hostname.toLowerCase())) return null;
    const pathname = parsedUrl.pathname;
    const parts = pathname.split('/').filter(Boolean);
    const index = parts.indexOf('uploads');
    if (index < 0 || (parts.length !== index + 2 && parts.length !== index + 3)) return null;
    const filename = decodeURIComponent(parts[parts.length - 1]);
    const ownerId = parts.length === index + 3 ? decodeURIComponent(parts[index + 1]) : null;
    if (!safePart.test(filename) || filename === '.' || filename === '..' || (ownerId !== null && !safePart.test(ownerId))) return null;
    return { ownerId, filename };
  } catch {
    return null;
  }
}

export async function ownedUploadPath(value: string, userId: string): Promise<string | null> {
  const parsed = uploadUrlPath(value);
  if (!parsed) return null;
  return parsed.ownerId === userId ? uploadPath(userId, parsed.filename) : null;
}

export async function readOwnedUpload(value: string, userId: string): Promise<Buffer | null> {
  const file = await ownedUploadPath(value, userId);
  if (!file) return null;
  return fs.promises.readFile(file);
}
