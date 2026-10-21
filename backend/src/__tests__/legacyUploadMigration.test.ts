import { afterAll, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import path from 'path';

const db = vi.hoisted(() => ({
  scheduledPost: { findMany: vi.fn(), updateMany: vi.fn() },
  $disconnect: vi.fn()
}));
vi.mock('../db', () => ({ default: db }));

import { migrateLegacyUploads } from '../scripts/migrateLegacyUploads';
import { uploadPath } from '../services/uploadMedia';

describe('legacy customer media migration', () => {
  const filename = `legacy-${process.pid}.png`;
  const owner = `customer-test-${process.pid}`;
  const source = path.resolve(__dirname, '../../uploads', filename);
  const destination = uploadPath(owner, filename);
  const originalUrl = `https://go4database.in/linkedin-api/uploads/${filename}`;

  afterAll(() => {
    fs.rmSync(source, { force: true });
    fs.rmSync(destination, { force: true });
    fs.rmSync(path.dirname(destination), { recursive: true, force: true });
  });

  it('copies the file and updates only the owning post URL', async () => {
    fs.mkdirSync(path.dirname(source), { recursive: true });
    fs.writeFileSync(source, 'legacy-image');
    db.scheduledPost.findMany.mockResolvedValue([{ id: 'post-a', userId: owner, imageUrl: originalUrl }]);
    db.scheduledPost.updateMany.mockResolvedValue({ count: 1 });
    await migrateLegacyUploads();
    expect(fs.readFileSync(destination, 'utf8')).toBe('legacy-image');
    expect(db.scheduledPost.updateMany).toHaveBeenCalledWith({
      where: { id: 'post-a', userId: owner, imageUrl: originalUrl },
      data: { imageUrl: `https://go4database.in/linkedin-api/uploads/${owner}/${filename}` }
    });
  });

  it('refuses an ambiguous file referenced by two customers', async () => {
    db.scheduledPost.updateMany.mockClear();
    db.scheduledPost.findMany.mockResolvedValue([
      { id: 'post-a', userId: owner, imageUrl: originalUrl },
      { id: 'post-b', userId: 'customer-b', imageUrl: originalUrl }
    ]);
    await expect(migrateLegacyUploads()).rejects.toThrow(/multiple owners/);
    expect(db.scheduledPost.updateMany).not.toHaveBeenCalled();
  });
});
