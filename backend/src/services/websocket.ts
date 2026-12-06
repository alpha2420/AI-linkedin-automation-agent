import { Server } from 'http';
import { WebSocket, WebSocketServer } from 'ws';
import url from 'url';
import * as vncProxy from './vncProxy';
import { validateWsSession } from './wsAuth';
import { isUpgradeOriginAllowed } from './corsOrigins';

// Map to store connected dashboard UI clients by userId
const userClients = new Map<string, Set<WebSocket>>();

export function initWebSocketServer(server: Server) {
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (request, socket, head) => {
    // Cross-site WebSocket hijacking guard: CORS never applies to WebSockets and browsers attach
    // the session cookie to same-site handshakes, so a browser-sent Origin must be one of the
    // same origins the HTTP CORS policy allows (see corsOrigins.ts).
    if (!isUpgradeOriginAllowed(request.headers.origin)) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }
    const parsedUrl = url.parse(request.url || '', true);
    // WebSocket upgrades bypass Express entirely, so the /linkedin-api reverse-proxy prefix
    // stripped in server.ts's HTTP middleware never applies here — strip it again explicitly.
    const PROXY_PREFIX = '/linkedin-api';
    let pathname = parsedUrl.pathname || '';
    if (pathname === PROXY_PREFIX || pathname.startsWith(PROXY_PREFIX + '/')) {
      pathname = pathname.slice(PROXY_PREFIX.length) || '/';
    }

    if (pathname === '/ws') {
      void validateWsSession(request).then((userId) => {
        if (!userId) {
          socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
          socket.destroy();
          return;
        }
        wss.handleUpgrade(request, socket, head, (ws) => {
          wss.emit('connection', ws, { userId, request });
        });
      }).catch(() => socket.destroy());
    } else if (pathname === '/api/automation/vnc-proxy') {
      vncProxy.handleUpgrade(request, socket, head);
    } else {
      socket.destroy();
    }
  });

  wss.on('connection', (ws: WebSocket, session: { userId: string; request: unknown }) => {
    const { userId, request } = session;
    console.log(`[WebSocket] User ${userId} connected.`);

    if (!userClients.has(userId)) {
      userClients.set(userId, new Set());
    }
    userClients.get(userId)!.add(ws);

    const recheck = setInterval(() => {
      void validateWsSession(request).then((currentUserId) => {
        if (currentUserId !== userId) ws.close(4401, 'Session ended');
      }).catch(() => ws.close(1011, 'Session check unavailable'));
    }, 30_000);
    recheck.unref();

    ws.on('close', () => {
      clearInterval(recheck);
      console.log(`[WebSocket] User ${userId} disconnected.`);
      const clients = userClients.get(userId);
      if (clients) {
        clients.delete(ws);
        if (clients.size === 0) {
          userClients.delete(userId);
        }
      }
    });

    ws.on('message', (data) => {
      try {
        const parsed = JSON.parse(data.toString());
        if (parsed.event === 'ping') {
          ws.send(JSON.stringify({ event: 'pong' }));
        }
      } catch (e) {}
    });

    ws.on('error', (err) => {
      console.error(`[WebSocket] Error for user ${userId}:`, err);
    });
  });

  console.log('[WebSocket] Server initialized and listening on /ws endpoint.');
}

/**
 * Send an event message to all active WebSocket connections for a user.
 */
export function broadcastToUser(userId: string, eventName: string, payload: any) {
  const clients = userClients.get(userId);
  if (!clients || clients.size === 0) {
    return;
  }

  const message = JSON.stringify({ event: eventName, data: payload });
  
  for (const client of clients) {
    if (client.readyState === WebSocket.OPEN) {
      try {
        client.send(message);
      } catch (e) {
        console.error('[WebSocket] Failed to send message to client:', e);
      }
    }
  }
}
