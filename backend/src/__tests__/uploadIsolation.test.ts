import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import jwt from 'jsonwebtoken';

const db = vi.hoisted(() => ({
  user: { findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
    ({ email: where.id === 'admin' ? 'admin@example.test' : `${where.id}@example.test` })) }
}));
vi.mock('../db', () => ({ default: db }));

import uploadsRouter from '../routes/uploads';
import { JWT_SECRET } from '../routes/auth';
import { ownedUploadPath, saveOwnedUpload, uploadPath, uploadUrlPath } from '../services/uploadMedia';

describe('customer upload isolation', () => {
  const filename = `isolation-test-${process.pid}.png`;
  const owner = `tenant-a-${process.pid}`;
  const other = 'tenant-b';

  // Exercise the real Express router without a network listener.
  const get = (url: string, userId?: string) => new Promise<{ status: number; body?: Buffer }>((resolve, reject) => {
    const token = userId ? jwt.sign({ userId }, JWT_SECRET) : null;
    const req = {
      method: 'GET', url, originalUrl: `/uploads${url}`, headers: token ? { authorization: `Bearer ${token}` } : {},
      query: {}, cookies: {}
    } as any;
    const result = { status: 200, body: undefined as Buffer | undefined };
    const res = {
      headersSent: false,
      status(value: number) { result.status = value; return this; },
      json() { resolve(result); return this; },
      sendStatus(value: number) { result.status = value; resolve(result); return this; },
      setHeader() { return this; },
      sendFile(file: string, callback: (error?: Error) => void) {
        try { result.body = fs.readFileSync(file); callback(); resolve(result); }
        catch (error) { callback(error as Error); reject(error); }
        return this;
      }
    } as any;
    (uploadsRouter as any).handle(req, res, () => resolve({ status: 404 }));
  });

  beforeAll(() => {
    process.env.ADMIN_EMAILS = 'admin@example.test';
    saveOwnedUpload(owner, filename, Buffer.from('owner-a-media'));
  });
  afterAll(() => {
    fs.rmSync(path.dirname(uploadPath(owner, filename)), { recursive: true, force: true });
    delete process.env.ADMIN_EMAILS;
  });

  it('requires login and serves only the owning customer', async () => {
    expect((await get(`/${owner}/${filename}`)).status).toBe(401);
    const own = await get(`/${owner}/${filename}`, owner);
    expect(own.status).toBe(200);
    expect(own.body?.toString()).toBe('owner-a-media');
    expect((await get(`/${owner}/${filename}`, other)).status).toBe(404);
  });

  it('allows an explicitly configured admin to inspect a customer file', async () => {
    expect((await get(`/${owner}/${filename}`, 'admin')).status).toBe(200);
  });

  it('does not expose another tenant through traversal or legacy filenames', async () => {
    expect((await get(`/${filename}`, other)).status).toBe(404);
    expect((await get(`/${owner}/..%2F..%2Fsecret`, other)).status).toBe(404);
    expect(await ownedUploadPath(`/uploads/${owner}/${filename}`, other)).toBeNull();
    expect(uploadUrlPath(`https://untrusted.example/uploads/${owner}/${filename}`)).toBeNull();
  });
});
