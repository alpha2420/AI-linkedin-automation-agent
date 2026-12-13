import { useEffect, useRef, useState } from 'react';
import { Maximize2 } from 'lucide-react';
import RFB from '@novnc/novnc';
import { WS_BASE_URL } from '../config';

export interface BrowserLiveViewProps {
  token: string | null;
  active: boolean; // mount/connect only when status.status === 'RUNNING'
  size?: 'sm' | 'lg'; // sm = small embedded thumbnail (default), lg = big modal view
  onExpand?: () => void; // when provided (sm instances only), shows a click-to-expand affordance
  accountId?: string; // admin-only selection; server authorizes it before opening VNC
}

type ConnState = 'connecting' | 'connected' | 'unavailable';

/** Live, interactive view of the remote automation browser — connects noVNC's RFB client to
 * the backend's authenticated WebSocket VNC proxy (see backend/src/services/vncProxy.ts). */
export function BrowserLiveView({ token, active, size = 'sm', onExpand, accountId }: BrowserLiveViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<ConnState>('connecting');

  useEffect(() => {
    if (!active || !token || !containerRef.current) return;
    setState('connecting');

    // Authenticated by the httpOnly session cookie sent with the upgrade request; `token` only
    // gates connecting while logged in and is never placed in the URL.
    const query = new URLSearchParams();
    if (accountId) query.set('accountId', accountId);
    const qs = query.toString();
    const url = `${WS_BASE_URL}/api/automation/vnc-proxy${qs ? `?${qs}` : ''}`;
    const rfb = new RFB(containerRef.current, url);
    rfb.scaleViewport = true;
    rfb.resizeSession = false;
    rfb.addEventListener('connect', () => setState('connected'));
    rfb.addEventListener('disconnect', () => setState('unavailable'));

    return () => rfb.disconnect();
  }, [active, token, accountId]);

  if (!active) return null;

  return (
    <div
      onClick={onExpand}
      className={`group rounded-lg border border-border overflow-hidden bg-black relative ${size === 'sm' ? '' : 'h-[70vh]'} ${onExpand ? 'cursor-pointer' : ''}`}
      style={size === 'sm' ? { aspectRatio: '16/10' } : undefined}
    >
      {state !== 'connected' && (
        <div className={`absolute inset-0 flex items-center justify-center px-4 text-center text-white/80 z-10 ${size === 'lg' ? 'text-sm' : 'text-[11px]'}`}>
          {state === 'connecting' ? 'Connecting to your browser…' : 'The live view isn’t available right now.'}
        </div>
      )}
      {onExpand && (
        <div className="absolute inset-0 flex items-center justify-center gap-1.5 bg-black/60 opacity-0 group-hover:opacity-100 transition-opacity z-20 text-white text-[11px] font-semibold">
          <Maximize2 className="w-3.5 h-3.5" />
          <span>Click to expand</span>
        </div>
      )}
      <div ref={containerRef} className="w-full h-full" />
    </div>
  );
}
