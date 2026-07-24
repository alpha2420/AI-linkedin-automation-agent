import path from 'path';

// Root directory for persisted per-account automation data (browser profiles, CDP reconnect
// files, VNC sidecar info). Defaults to the historical local-dev location (project root,
// sibling to backend/, reached by climbing 3 levels from this file's own src/services/
// location) — override with APP_DATA_ROOT in Docker, where /app IS the backend package root
// (Dockerfile copies package.json/src directly into /app) and there's no extra project-root
// nesting level above it the way there is locally, so the same 3-level climb from the
// compiled dist/services/ overshoots to the container filesystem root instead.
const DATA_ROOT = process.env.APP_DATA_ROOT || path.join(__dirname, '../../../user_data');

export function accountDataDir(accountId: string): string {
  return path.join(DATA_ROOT, 'accounts', accountId);
}

export function accountsRootDir(): string {
  return path.join(DATA_ROOT, 'accounts');
}
