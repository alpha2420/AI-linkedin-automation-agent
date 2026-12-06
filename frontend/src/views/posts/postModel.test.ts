import { describe, expect, it } from 'vitest';
import { canDelete, countByStatus, dayKey, filterPosts, monthGrid, moveToDay, postsByDay, sortPosts, statusOf, toLocalInput, whenLabel, type Post } from './postModel';

const post = (over: Partial<Post>): Post => ({
  id: 'p', title: 'Title', content: 'Body', scheduledTime: '2026-12-10T09:00:00', status: 'DRAFT',
  createdAt: '2026-12-01T00:00:00', updatedAt: '2026-12-01T00:00:00', impressions: 0, likes: 0, comments: 0, shares: 0, ...over,
});

describe('postModel', () => {
  it('shows account drafts waiting for approval as their own status', () => {
    expect(statusOf(post({ reviewStatus: 'PENDING' }), true)).toBe('REVIEW');
    expect(statusOf(post({ reviewStatus: 'PENDING' }), false)).toBe('DRAFT');
    expect(statusOf(post({ status: 'WEIRD' }))).toBe('DRAFT');
  });

  it('protects posts being published, and published account posts', () => {
    expect(canDelete(post({ status: 'PROCESSING' }))).toBe(false);
    expect(canDelete(post({ status: 'PUBLISHED' }))).toBe(true);
    expect(canDelete(post({ status: 'PUBLISHED' }), true)).toBe(false);
  });

  it('filters by status and search text, and counts', () => {
    const list = [post({ id: '1', title: 'Data tips' }), post({ id: '2', status: 'SCHEDULED', content: 'About DATA' }), post({ id: '3', status: 'PUBLISHED' })];
    expect(filterPosts(list, { query: 'data' }).map((p) => p.id)).toEqual(['1', '2']);
    expect(filterPosts(list, { status: 'SCHEDULED' }).map((p) => p.id)).toEqual(['2']);
    expect(countByStatus(list)).toMatchObject({ DRAFT: 1, SCHEDULED: 1, PUBLISHED: 1, FAILED: 0 });
  });

  it('sorts', () => {
    const list = [post({ id: 'a', title: 'B', scheduledTime: '2026-12-12T09:00:00', updatedAt: '2026-12-02T00:00:00' }), post({ id: 'b', title: 'A', scheduledTime: '2026-12-11T09:00:00', updatedAt: '2026-12-03T00:00:00' })];
    expect(sortPosts(list, 'recent').map((p) => p.id)).toEqual(['b', 'a']);
    expect(sortPosts(list, 'date').map((p) => p.id)).toEqual(['b', 'a']);
    expect(sortPosts(list, 'title').map((p) => p.id)).toEqual(['b', 'a']);
  });

  it('groups by local day, sorted by time', () => {
    const map = postsByDay([post({ id: 'late', scheduledTime: '2026-12-10T15:00:00' }), post({ id: 'early', scheduledTime: '2026-12-10T08:00:00' })]);
    expect(map.get('2026-12-10')!.map((p) => p.id)).toEqual(['early', 'late']);
  });

  it('builds a Monday-first 6-week grid', () => {
    const grid = monthGrid(new Date(2026, 11, 15)); // December 2026 starts on a Tuesday
    expect(grid).toHaveLength(42);
    expect(dayKey(grid[0])).toBe('2026-11-30');
    expect(grid[0].getDay()).toBe(1);
  });

  it('moves a post to another day at the same time', () => {
    const d = moveToDay('2026-12-10T09:30:00', new Date(2026, 11, 20));
    expect(toLocalInput(d)).toBe('2026-12-20T09:30');
  });

  it('labels today and tomorrow', () => {
    const now = new Date(2026, 11, 10, 8, 0);
    expect(whenLabel('2026-12-10T09:00:00', now)).toMatch(/^Today, /);
    expect(whenLabel('2026-12-11T09:00:00', now)).toMatch(/^Tomorrow, /);
  });
});
