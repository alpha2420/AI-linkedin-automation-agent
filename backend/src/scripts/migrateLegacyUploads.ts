import fs from 'fs';
import path from 'path';
import { createHash } from 'crypto';
import prisma from '../db';
import { uploadPath, uploadUrlPath } from '../services/uploadMedia';

function fingerprint(file: string): string {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

export async function migrateLegacyUploads() {
  const posts = await prisma.scheduledPost.findMany({
    where: { imageUrl: { contains: '/uploads/' } },
    select: { id: true, userId: true, imageUrl: true }
  });
  const legacy = posts.flatMap(post => {
    const parsed = post.imageUrl ? uploadUrlPath(post.imageUrl) : null;
    return parsed && !parsed.ownerId ? [{ ...post, filename: parsed.filename }] : [];
  });
  const owners = new Map<string, string>();
  for (const post of legacy) {
    const previous = owners.get(post.filename);
    if (previous && previous !== post.userId) {
      throw new Error(`Legacy media ${post.filename} is referenced by multiple owners. Resolve this conflict before rollout.`);
    }
    owners.set(post.filename, post.userId);
  }

  // Preflight all source files before changing any database rows.
  const uploadRoot = path.resolve(__dirname, '../../uploads');
  for (const filename of owners.keys()) {
    if (!fs.existsSync(path.join(uploadRoot, filename))) {
      throw new Error(`Legacy media ${filename} is missing. Restore it from backup before rollout.`);
    }
  }

  let migrated = 0;
  for (const post of legacy) {
    const source = path.join(uploadRoot, post.filename);
    const destination = uploadPath(post.userId, post.filename);
    fs.mkdirSync(path.dirname(destination), { recursive: true, mode: 0o700 });
    if (!fs.existsSync(destination)) fs.copyFileSync(source, destination, fs.constants.COPYFILE_EXCL);
    if (fingerprint(source) !== fingerprint(destination)) throw new Error(`Media copy differs: ${post.filename}`);
    fs.chmodSync(destination, 0o600);
    const oldPath = `/uploads/${post.filename}`;
    const newPath = `/uploads/${post.userId}/${post.filename}`;
    const newUrl = post.imageUrl!.replace(oldPath, newPath);
    if (newUrl === post.imageUrl) throw new Error(`Could not rewrite URL for post ${post.id}`);
    const saved = await prisma.scheduledPost.updateMany({
      where: { id: post.id, userId: post.userId, imageUrl: post.imageUrl },
      data: { imageUrl: newUrl }
    });
    if (saved.count !== 1) throw new Error(`Post ${post.id} changed during migration; retry after pausing edits.`);
    migrated++;
  }
  console.log(`Migrated ${migrated} post media reference(s) into owner directories. Legacy files remain on disk but are no longer served.`);
}

if (require.main === module) {
  migrateLegacyUploads().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());
}
