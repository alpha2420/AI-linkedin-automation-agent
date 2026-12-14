import { FileText, ImageIcon } from 'lucide-react';
import { cn } from '../../lib/cn';
import { STATUS_META, isPdf, type Post, type StatusKey } from './postModel';

export function StatusPill({ status, className }: { status: StatusKey; className?: string }) {
  const m = STATUS_META[status];
  return (
    <span className={cn('inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset', m.pill, className)}>
      <span className={cn('h-1.5 w-1.5 rounded-full', m.dot, status === 'PROCESSING' && 'animate-pulse')} />
      {m.label}
    </span>
  );
}

/** Image, PDF badge or an empty placeholder, at a fixed size. */
export function PostThumb({ post, className }: { post: Pick<Post, 'imageUrl' | 'imageUrls'>; className?: string }) {
  return (
    <div className={cn('relative flex shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border bg-muted/50', className)}>
      {post.imageUrl
        ? isPdf(post.imageUrl)
          ? <span className="flex flex-col items-center text-primary"><FileText className="h-4 w-4" /><span className="text-[9px] font-bold">PDF</span></span>
          : <img src={post.imageUrl} alt="" loading="lazy" className="h-full w-full object-cover" />
        : <ImageIcon className="h-4 w-4 text-muted-foreground/50" />}
      {(post.imageUrls?.length || 0) > 1 && <span className="absolute bottom-0.5 right-0.5 rounded bg-black/65 px-1 text-[10px] font-bold leading-4 text-white" aria-label={`${post.imageUrls!.length} pictures`}>{post.imageUrls!.length}</span>}
    </div>
  );
}

/** Everything the lists and the calendar can do to a post; ContentView owns the API calls. */
export interface PostActions {
  open: (post: Post) => void;
  remove: (posts: Post[]) => void;
  publish: (post: Post) => void;
  reschedule: (post: Post, when: Date) => Promise<void>;
}
