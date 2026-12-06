import { WebSocket, WebSocketServer, RawData } from 'ws';
import net from 'net';
import prisma from '../db';
import { readVncSidecar } from './displayPool';
import { validateWsSession } from './wsAuth';
import { isAdminEmail } from './adminAccess';
import { isUpgradeOriginAllowed } from './corsOrigins';

const wss = new WebSocketServer({ noServer: true });

export async function handleUpgrade(request: any, socket: any, head: any) {
  // Also checked by websocket.ts before dispatching here; repeated so this entry point is safe
  // on its own (the VNC tunnel gives full keyboard/mouse control of a LinkedIn session).
  if (!isUpgradeOriginAllowed(request.headers?.origin)) {
    socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
    socket.destroy();
    return;
  }
  const userId = await validateWsSession(request).catch(() => null);

  if (!userId) {
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
    socket.destroy();
    return;
  }

  const requestUrl = new URL(request.url || '/', 'http://localhost');
  const accountId = requestUrl.searchParams.get('accountId') || undefined;
  wss.handleUpgrade(request, socket, head, (ws) => wss.emit('connection', ws, { userId, accountId, request }));
}

wss.on('connection', async (ws: WebSocket, session: { userId: string; accountId?: string; request: any }) => {
  const { userId, accountId, request } = session;
  // Buffer any message the client sends the instant the socket opens — e.g. noVNC's RFB
  // handshake — since it can arrive before the DB lookup below resolves and the TCP tunnel
  // is wired up. Registered synchronously, before any await, so nothing is missed; replaced
  // with the real forwarding listener once the tunnel is ready.
  const earlyMessages: RawData[] = [];
  const bufferEarlyMessages = (data: RawData) => earlyMessages.push(data);
  ws.on('message', bufferEarlyMessages);

  try {
    // The normal user view continues to derive the first account from their own session. The
    // admin console may request a specific account, but only after its server-side allow-list
    // check succeeds. That preserves the original no-IDOR behaviour for normal users while
    // making each managed account's login screen available to the administrator.
    const [viewer, account] = await Promise.all([
      prisma.user.findUnique({ where: { id: userId }, select: { email: true } }),
      accountId ? prisma.linkedInAccount.findUnique({ where: { id: accountId } }) : prisma.linkedInAccount.findFirst({ where: { userId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })
    ]);
    const allowed = !!account && (account.userId === userId || (!!viewer && isAdminEmail(viewer.email)));
    if (!allowed) {
      ws.off('message', bufferEarlyMessages);
      ws.close(4403, 'Not allowed to view this browser');
      return;
    }
    const vncInfo = account ? readVncSidecar(account.id) : null;
    if (!vncInfo) {
      ws.off('message', bufferEarlyMessages);
      ws.close(4404, 'No live browser view available');
      return;
    }

    const tcp = net.connect({ host: vncInfo.vncHost, port: vncInfo.vncPort });
    const recheck = setInterval(() => {
      void validateWsSession(request).then((currentUserId) => {
        if (currentUserId !== userId) ws.close(4401, 'Session ended');
      }).catch(() => ws.close(1011, 'Session check unavailable'));
    }, 30_000);
    recheck.unref();

    tcp.on('connect', () => console.log(`[VNC Proxy] user=${userId} account=${account!.id} -> ${vncInfo.vncHost}:${vncInfo.vncPort}`));
    tcp.on('data', (chunk) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(chunk);
    });

    ws.off('message', bufferEarlyMessages);
    ws.on('message', (data: RawData) => {
      if (tcp.writable) tcp.write(data as Buffer);
    });
    // net.Socket.write() buffers internally until the connection actually completes, so it's
    // safe to flush these before 'connect' fires.
    for (const data of earlyMessages) {
      if (tcp.writable) tcp.write(data as Buffer);
    }

    const cleanup = () => {
      clearInterval(recheck);
      tcp.destroy();
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.close();
    };
    tcp.on('error', (err) => {
      console.error('[VNC Proxy] TCP error:', err.message);
      cleanup();
    });
    tcp.on('close', cleanup);
    ws.on('close', cleanup);
    ws.on('error', cleanup);
  } catch (err: any) {
    console.error('[VNC Proxy] setup failed:', err.message);
    try {
      ws.close(1011, 'Internal error');
    } catch {}
  }
});
