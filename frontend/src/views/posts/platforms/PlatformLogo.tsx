// Small inline-SVG brand marks (simplified, recognisable at 14–40 px). No icon dependency.
// `mono` draws the mark in currentColor for disabled or quiet contexts.

import { useId } from 'react';
import { PLATFORM_META, type PlatformId } from './platformModel';

export function PlatformLogo({ platform, size = 20, mono = false, className, title }: {
  platform: PlatformId;
  size?: number;
  mono?: boolean;
  className?: string;
  /** Accessible name; defaults to the platform name. Pass "" when a visible label sits next to it. */
  title?: string;
}) {
  const gid = useId().replace(/:/g, '');
  const label = title ?? PLATFORM_META[platform].name;
  const bg = mono ? 'currentColor' : PLATFORM_META[platform].color;
  const fg = mono ? 'hsl(var(--card))' : '#fff';
  const a11y = label ? { role: 'img' as const, 'aria-label': label } : { 'aria-hidden': true as const };

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" className={className} {...a11y}>
      {platform === 'LINKEDIN' && <>
        <rect width="24" height="24" rx="5" fill={bg} />
        <circle cx="7.2" cy="7.2" r="1.7" fill={fg} />
        <rect x="5.7" y="9.6" width="3" height="8.6" rx=".4" fill={fg} />
        <path d="M10.7 9.6h2.8v1.3c.5-.9 1.6-1.6 3.1-1.6 2.6 0 3.4 1.7 3.4 4.2v4.7h-2.9v-4.2c0-1.1-.3-2-1.5-2s-2 .9-2 2.1v4.1h-2.9z" fill={fg} />
      </>}

      {platform === 'X' && <>
        <rect width="24" height="24" rx="5" fill={bg} />
        <path d="M6.3 6.2h3.6l8 11.6h-3.6z" fill={fg} />
        <path d="M17.3 6.2 7 17.8" stroke={fg} strokeWidth="1.5" strokeLinecap="round" />
      </>}

      {platform === 'INSTAGRAM' && <>
        {!mono && (
          <defs>
            <radialGradient id={`ig${gid}`} cx="30%" cy="107%" r="150%">
              <stop offset="0" stopColor="#FEDA75" />
              <stop offset=".25" stopColor="#FA7E1E" />
              <stop offset=".5" stopColor="#D62976" />
              <stop offset=".75" stopColor="#962FBF" />
              <stop offset="1" stopColor="#4F5BD5" />
            </radialGradient>
          </defs>
        )}
        <rect width="24" height="24" rx="6" fill={mono ? bg : `url(#ig${gid})`} />
        <rect x="5.6" y="5.6" width="12.8" height="12.8" rx="3.8" fill="none" stroke={fg} strokeWidth="1.8" />
        <circle cx="12" cy="12" r="3" fill="none" stroke={fg} strokeWidth="1.8" />
        <circle cx="15.9" cy="8.1" r="1" fill={fg} />
      </>}

      {platform === 'FACEBOOK' && <>
        <circle cx="12" cy="12" r="12" fill={bg} />
        <path d="M13.5 20v-6.1h2l.3-2.4h-2.3V10c0-.7.2-1.2 1.2-1.2h1.2V6.6c-.2 0-1-.1-1.8-.1-1.8 0-3.1 1.1-3.1 3.2v1.8H9v2.4h2v6.1z" fill={fg} />
      </>}

      {platform === 'TELEGRAM' && <>
        <circle cx="12" cy="12" r="12" fill={bg} />
        <path d="m5.6 11.6 11.3-4.4c.5-.2 1 .1.8.9l-1.9 9c-.1.6-.5.8-1.1.5l-3-2.2-1.4 1.4c-.2.2-.3.3-.6.3l.2-3.1 5.6-5c.2-.2 0-.3-.4-.1l-6.9 4.3-3-.9c-.6-.2-.6-.6.4-.7z" fill={fg} />
      </>}

      {platform === 'DISCORD' && <>
        <rect width="24" height="24" rx="6" fill={bg} />
        <path d="M17 7.6a12.4 12.4 0 0 0-3.1-1l-.4.8a11.5 11.5 0 0 0-3.4 0l-.4-.8a12.4 12.4 0 0 0-3.1 1c-2 2.9-2.5 5.8-2.3 8.6a12.5 12.5 0 0 0 3.8 1.9l.8-1.3a8 8 0 0 1-1.3-.6l.3-.2a8.9 8.9 0 0 0 7.6 0l.3.2c-.4.2-.8.4-1.3.6l.8 1.3a12.5 12.5 0 0 0 3.8-1.9c.3-3.3-.6-6.1-2.1-8.6zM9.7 14.5c-.7 0-1.3-.7-1.3-1.5s.6-1.5 1.3-1.5S11 12.2 11 13s-.6 1.5-1.3 1.5zm4.6 0c-.7 0-1.3-.7-1.3-1.5s.6-1.5 1.3-1.5 1.3.7 1.3 1.5-.6 1.5-1.3 1.5z" fill={fg} />
      </>}
    </svg>
  );
}
