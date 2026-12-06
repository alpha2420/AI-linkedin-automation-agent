import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import http from 'http';
import { AddressInfo } from 'net';
import WebSocket from 'ws';

const db = vi.hoisted(() => ({
  user: { findUnique: vi.fn(async () => ({ sessionVersion: 0, disabledAt: null, email: 'customer@example.test' })) },
  linkedInAccount: { findFirst: vi.fn(async () => null), findUnique: vi.fn(async () => null) }
}));
vi.mock('../db', () => ({ default: db }));

import { initWebSocketServer } from '../services/websocket';
import { signSessionToken } from '../routes/auth';
import { AUTH_COOKIE_NAME } from '../services/authCookies';

let server: http.Server;
let base: string;
const previousOrigin = process.env.FRONTEND_ORIGIN;

beforeAll(async () => {
  process.env.FRONTEND_ORIGIN = 'https://app.example.test';
  vi.spyOn(console, 'log').mockImplementation(() => {});
  server = http.createServer();
  initWebSocketServer(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  if (previousOrigin === undefined) delete process.env.FRONTEND_ORIGIN; else process.env.FRONTEND_ORIGIN = previousOrigin;
  server.closeAllConnections?.();
  await new Promise<void>((r) => server.close(() => r()));
});

function connect(path: string, headers: Record<string, string>) {
  return new Promise<{ outcome: 'open' | 'rejected' | 'closed'; status?: number; code?: number }>((resolve) => {
    const ws = new WebSocket(`${base}${path}`, { headers });
    ws.on('unexpected-response', (_req, res) => { resolve({ outcome: 'rejected', status: res.statusCode }); ws.terminate(); });
    ws.on('open', () => {
      if (path.startsWith('/ws')) { resolve({ outcome: 'open' }); ws.close(); }
    });
    ws.on('close', (code) => resolve({ outcome: 'closed', code }));
    ws.on('error', () => { /* surfaced via unexpected-response/close */ });
  });
}

const cookie = `${AUTH_COOKIE_NAME}=${signSessionToken({ id: 'customer-a', sessionVersion: 0 })}`;

describe('WebSocket upgrade hardening', () => {
  it('rejects a cross-site Origin even with a valid session cookie', async () => {
    expect(await connect('/ws', { cookie, origin: 'https://evil.example' })).toEqual({ outcome: 'rejected', status: 403 });
    expect(await connect('/api/automation/vnc-proxy', { cookie, origin: 'https://evil.example' })).toEqual({ outcome: 'rejected', status: 403 });
  });

  it('authenticates /ws with the session cookie alone from an allowed origin', async () => {
    expect((await connect('/ws', { cookie, origin: 'https://app.example.test' })).outcome).toBe('open');
  });

  it('no longer accepts a ?token= query parameter', async () => {
    const token = signSessionToken({ id: 'customer-a', sessionVersion: 0 });
    expect(await connect(`/ws?token=${token}`, { origin: 'https://app.example.test' })).toEqual({ outcome: 'rejected', status: 401 });
    expect(await connect(`/api/automation/vnc-proxy?token=${token}`, { origin: 'https://app.example.test' })).toEqual({ outcome: 'rejected', status: 401 });
  });

  it('authenticates the VNC proxy with the cookie (then closes: no browser for this account)', async () => {
    const result = await connect('/api/automation/vnc-proxy', { cookie, origin: 'https://app.example.test' });
    expect(result.outcome).toBe('closed');
    expect(result.code).toBe(4403);
  });
});
