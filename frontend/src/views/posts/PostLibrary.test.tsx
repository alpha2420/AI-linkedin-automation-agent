import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { PostLibrary } from './PostLibrary';
import { CalendarBoard } from './CalendarBoard';
import type { Post } from './postModel';

vi.mock('../../lib/apiClient', () => ({ apiRequest: vi.fn(() => Promise.resolve({})) }));

const post = (id: string, over: Partial<Post> = {}): Post => ({
  id, title: `Post ${id}`, content: `Body ${id}`, scheduledTime: new Date(Date.now() + 86_400_000).toISOString(), status: 'DRAFT',
  createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', impressions: 0, likes: 0, comments: 0, shares: 0, ...over,
});
const actions = () => ({ open: vi.fn(), remove: vi.fn(), publish: vi.fn(), reschedule: vi.fn(() => Promise.resolve()) });

describe('PostLibrary', () => {
  afterEach(cleanup);

  it('selects all deletable posts and bulk-deletes them', () => {
    const a = actions();
    const posts = [post('1'), post('2'), post('3', { status: 'PROCESSING' })];
    render(<PostLibrary posts={posts} mode="all" workspace={false} actions={a} onCreate={() => {}} />);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all' }));
    fireEvent.click(screen.getByRole('button', { name: /Delete 2/ }));
    expect(a.remove).toHaveBeenCalledWith([posts[0], posts[1]]);
  });

  it('shows only drafts in drafts mode and filters by search', () => {
    render(<PostLibrary posts={[post('1'), post('2', { status: 'SCHEDULED' }), post('3', { title: 'Data tips' })]} mode="drafts" workspace={false} actions={actions()} onCreate={() => {}} />);
    expect(screen.queryByText('Post 2')).toBeNull();
    fireEvent.change(screen.getByLabelText('Search posts'), { target: { value: 'data' } });
    expect(screen.getByText('Data tips')).toBeTruthy();
    expect(screen.queryByText('Post 1')).toBeNull();
  });

  it('deletes one post from its row', () => {
    const a = actions();
    render(<PostLibrary posts={[post('1')]} mode="drafts" workspace={false} actions={a} onCreate={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(a.remove).toHaveBeenCalledTimes(1);
    expect(a.open).not.toHaveBeenCalled();
  });
});

describe('CalendarBoard', () => {
  afterEach(cleanup);
  it('renders scheduled posts and the up-next list', () => {
    render(<CalendarBoard posts={[post('9', { status: 'SCHEDULED', title: 'Launch day' })]} workspace={false} actions={actions()} schedulerBase="/api/scheduler" onCreate={() => {}} />);
    expect(screen.getAllByText(/Launch day/).length).toBeGreaterThan(0);
    expect(screen.getByText('Up next')).toBeTruthy();
  });
});
