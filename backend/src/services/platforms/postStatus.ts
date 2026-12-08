// A post's overall status, derived from its targets. Written to ScheduledPost.status after
// every target change so the existing list, calendar and stats code keeps working.

export type AggregateStatus = 'DRAFT' | 'SCHEDULED' | 'PROCESSING' | 'PUBLISHED' | 'FAILED' | 'PARTIAL';

const ENDED_BADLY = new Set(['FAILED', 'MISSED', 'CANCELLED']);

export function aggregateStatus(targets: Array<{ status: string }>): AggregateStatus {
  if (!targets.length) return 'DRAFT';
  const statuses = targets.map((t) => t.status);
  if (statuses.some((s) => s === 'PROCESSING')) return 'PROCESSING';
  if (statuses.some((s) => s === 'SCHEDULED')) return 'SCHEDULED';
  if (statuses.every((s) => s === 'PUBLISHED')) return 'PUBLISHED';
  const published = statuses.filter((s) => s === 'PUBLISHED').length;
  const bad = statuses.filter((s) => ENDED_BADLY.has(s)).length;
  if (published > 0 && bad > 0 && published + bad === statuses.length) return 'PARTIAL';
  if (bad === statuses.length) return 'FAILED';
  // Remaining mixes include DRAFT targets (e.g. one published, one still a draft).
  if (statuses.some((s) => s === 'DRAFT')) return published > 0 ? 'PARTIAL' : 'DRAFT';
  return 'FAILED';
}
