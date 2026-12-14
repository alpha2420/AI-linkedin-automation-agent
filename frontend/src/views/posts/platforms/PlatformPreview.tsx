// Approximate look-alike previews per platform (avatar, name, truncation, media crop). They are
// drawn, never screenshots, and are meant to show length and shape, not exact pixels.

import { Film, Heart, MessageCircle, Repeat2, Send } from 'lucide-react';
import { cn } from '../../../lib/cn';
import { PlatformLogo } from './PlatformLogo';
import { PhotoGrid, SwipeSlides } from './FeedMedia';
import { PLATFORM_META, parseRatio, type Capabilities, type PlatformId, type SlideLayout } from './platformModel';

/** Where each platform cuts the text with "…more" in the feed (roughly). */
const FOLD: Record<PlatformId, number> = { LINKEDIN: 210, INSTAGRAM: 125, FACEBOOK: 480, X: 280, TELEGRAM: 4096, DISCORD: 2000 };

export function PlatformPreview({ platform, caps, text, images = [], aspect, layout, videoUrl, name, account }: {
  platform: PlatformId;
  caps: Capabilities;
  text: string;
  /** The pictures in order. */
  images?: string[];
  /** Width ÷ height of the first picture or the video, when known. */
  aspect?: number | null;
  /** LinkedIn with several pictures. */
  layout?: SlideLayout;
  videoUrl?: string | null;
  name: string;
  account?: string;
}) {
  const fold = FOLD[platform];
  const shown = text.length > fold ? text.slice(0, fold).trimEnd() : text;
  const cut = text.length > fold;
  const preferred = caps.aspectRatios[0] ? parseRatio(caps.aspectRatios[0]) : NaN;
  // The real shape, kept within what feeds show without cropping (4:5 tall to 1.91:1 wide).
  const ratio = aspect ? Math.min(1.91, Math.max(videoUrl ? 9 / 16 : 4 / 5, aspect)) : preferred || 1;
  const chat = platform === 'TELEGRAM' || platform === 'DISCORD';
  const swipe = platform === 'INSTAGRAM' || (platform === 'LINKEDIN' && layout !== 'GRID');
  const media = !videoUrl && images.length > 1 ? (
    <div className={cn('mt-2', chat && 'overflow-hidden rounded-lg')}>
      {swipe ? <SwipeSlides images={images} aspect={ratio} label={`${PLATFORM_META[platform].name} slides`} /> : <PhotoGrid images={images} />}
    </div>
  ) : (videoUrl || images[0]) && (
    <div className={cn('overflow-hidden bg-muted', chat ? 'mt-2 rounded-lg' : 'mt-2')} style={{ aspectRatio: String(ratio) }}>
      {videoUrl
        ? <div className="flex h-full min-h-24 w-full items-center justify-center gap-2 bg-foreground/80 text-xs font-semibold text-white"><Film className="h-4 w-4" /> Video</div>
        : <img src={images[0]} alt="" className="h-full w-full object-cover" />}
    </div>
  );

  const body = (
    <p className="whitespace-pre-wrap break-words text-[13px] leading-relaxed text-[#1f2328]">
      {shown || <span className="text-[#8b8f96]">Your text appears here.</span>}
      {cut && <span className="text-[#8b8f96]">…more</span>}
    </p>
  );

  return (
    <figure className={cn('overflow-hidden rounded-xl border border-border bg-white shadow-sm', platform === 'DISCORD' && 'bg-[#f2f3f5]')} aria-label={`${PLATFORM_META[platform].name} preview (approximate)`}>
      <div className="flex items-center gap-2 px-3 pt-3">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#d5eeeb] text-xs font-bold text-[#0f766e]">{name.charAt(0).toUpperCase() || 'Y'}</span>
        <div className="min-w-0 flex-1 leading-tight">
          <p className="truncate text-[13px] font-semibold text-[#1f2328]">{account || name}</p>
          <p className="text-[11px] text-[#8b8f96]">{platform === 'X' ? '@you · now' : chat ? 'today' : 'Just now'}</p>
        </div>
        <PlatformLogo platform={platform} size={16} title="" />
      </div>
      {platform === 'INSTAGRAM' ? (
        <>
          {media || <div className="mt-2 flex aspect-[4/5] items-center justify-center bg-muted text-xs text-muted-foreground">Image or video needed</div>}
          <div className="flex gap-3 px-3 pt-2 text-[#1f2328]"><Heart className="h-4 w-4" /><MessageCircle className="h-4 w-4" /><Send className="h-4 w-4" /></div>
          <div className="px-3 pb-3 pt-1">{body}</div>
        </>
      ) : (
        <div className="px-3 pb-3 pt-2">
          {body}
          {media}
          {!chat && (
            <div className="mt-2 flex justify-around border-t border-[#e3e6e8] pt-2 text-[#8b8f96]">
              <Heart className="h-3.5 w-3.5" /><MessageCircle className="h-3.5 w-3.5" /><Repeat2 className="h-3.5 w-3.5" /><Send className="h-3.5 w-3.5" />
            </div>
          )}
        </div>
      )}
    </figure>
  );
}
