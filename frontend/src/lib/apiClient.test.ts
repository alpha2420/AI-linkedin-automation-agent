import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { apiRequest, setUnauthorizedHandler, UnauthorizedError } from './apiClient';

function mockResponse(opts: { status?: number; body?: unknown; ok?: boolean }) {
  const status = opts.status ?? 200;
  const hasBody = opts.body !== undefined;
  return {
    status,
    ok: opts.ok ?? (status >= 200 && status < 300),
    headers: { get: (name: string) => (name === 'content-type' && hasBody ? 'application/json' : null) },
    json: async () => opts.body
  } as unknown as Response;
}

describe('apiRequest', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('resolves to the parsed JSON body on a successful response', async () => {
    (fetch as any).mockResolvedValue(mockResponse({ status: 200, body: { hello: 'world' } }));
    const result = await apiRequest<{ hello: string }>('/api/thing');
    expect(result).toEqual({ hello: 'world' });
  });

  it('sends credentials: include on every request — this is what actually carries the auth cookie', async () => {
    (fetch as any).mockResolvedValue(mockResponse({ status: 200, body: {} }));
    await apiRequest('/api/thing');

    expect(fetch).toHaveBeenCalledTimes(1);
    const [, init] = (fetch as any).mock.calls[0];
    expect(init.credentials).toBe('include');
  });

  it('sends the X-Requested-With header required by the backend CSRF check, on every request', async () => {
    (fetch as any).mockResolvedValue(mockResponse({ status: 200, body: {} }));
    await apiRequest('/api/thing');

    const [, init] = (fetch as any).mock.calls[0];
    expect(init.headers['X-Requested-With']).toBe('XMLHttpRequest');
  });

  it('JSON-stringifies a POST body and sets Content-Type, but omits Content-Type when there is no body', async () => {
    (fetch as any).mockResolvedValue(mockResponse({ status: 200, body: {} }));
    await apiRequest('/api/thing', { method: 'POST', body: { a: 1 } });

    const [, postInit] = (fetch as any).mock.calls[0];
    expect(postInit.method).toBe('POST');
    expect(postInit.body).toBe(JSON.stringify({ a: 1 }));
    expect(postInit.headers['Content-Type']).toBe('application/json');

    (fetch as any).mockClear();
    (fetch as any).mockResolvedValue(mockResponse({ status: 200, body: {} }));
    await apiRequest('/api/thing');
    const [, getInit] = (fetch as any).mock.calls[0];
    expect(getInit.headers['Content-Type']).toBeUndefined();
  });

  it('throws an Error whose message is the backend\'s {error} body on a non-2xx response', async () => {
    (fetch as any).mockResolvedValue(mockResponse({ status: 400, body: { error: 'Bad request, actually' } }));
    await expect(apiRequest('/api/thing')).rejects.toThrow('Bad request, actually');
  });

  it('throws UnauthorizedError specifically on 401 (when auth is not false)', async () => {
    (fetch as any).mockResolvedValue(mockResponse({ status: 401, body: { error: 'nope' } }));
    await expect(apiRequest('/api/thing')).rejects.toBeInstanceOf(UnauthorizedError);
  });

  it('treats a 403 as a normal error carrying the server message, not a session expiry', async () => {
    const handler = vi.fn();
    const unregister = setUnauthorizedHandler(handler);
    (fetch as any).mockResolvedValue(mockResponse({ status: 403, body: { error: 'Admins only' } }));
    const err: Error = await apiRequest('/api/thing').catch((e: Error) => e);
    expect(err).not.toBeInstanceOf(UnauthorizedError);
    expect(err.message).toBe('Admins only');
    expect(handler).not.toHaveBeenCalled();
    unregister();
  });

  it('calls the registered unauthorized handler on a 401, but not for auth: false requests', async () => {
    const handler = vi.fn();
    const unregister = setUnauthorizedHandler(handler);
    (fetch as any).mockResolvedValue(mockResponse({ status: 401, body: { error: 'nope' } }));
    await expect(apiRequest('/api/thing')).rejects.toBeInstanceOf(UnauthorizedError);
    expect(handler).toHaveBeenCalledTimes(1);

    await apiRequest('/api/auth/login', { auth: false }).catch(() => undefined);
    expect(handler).toHaveBeenCalledTimes(1);

    unregister();
    await apiRequest('/api/thing').catch(() => undefined);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('does NOT throw UnauthorizedError on a 401 when auth: false is passed (e.g. login itself)', async () => {
    (fetch as any).mockResolvedValue(mockResponse({ status: 401, body: { error: 'Invalid email or password' } }));
    const err: Error = await apiRequest('/api/auth/login', { auth: false }).catch((e: Error) => e);
    expect(err).not.toBeInstanceOf(UnauthorizedError);
    expect(err.message).toBe('Invalid email or password');
  });
});
