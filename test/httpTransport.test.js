import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHttpTransport, getSessionAuthorization, toCrudPayload } from '../src/transports/httpTransport.js';
import { buildEvent } from '../src/core/event.js';

const scope = { user: { id: 'u1' }, tags: {}, extra: {}, breadcrumbs: [] };
const makeEvent = (message = 'boom') => buildEvent(
  { error: new Error(message), mechanism: 'onerror' },
  { project: 'core-panel', release: '1.0.0', environment: 'production' },
  scope,
  undefined,
  { url: 'https://app.io/dashboard', timestamp: '2026-10-02T23:04:17.903Z' },
);

function memoryStorage(entries) {
  const map = new Map(Object.entries(entries));
  return {
    get length() { return map.size; },
    key: (i) => [...map.keys()][i] ?? null,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
  };
}

describe('toCrudPayload', () => {
  it('flattens the event into the CRUD payload and drops empty values', () => {
    const payload = toCrudPayload(makeEvent(), { platform: 'web', company: () => 4174, client: null });

    expect(payload).toMatchObject({
      level: 'error',
      exception_type: 'Error',
      exception_value: 'boom',
      mechanism: 'onerror',
      project: 'core-panel',
      platform: 'web',
      release: '1.0.0',
      environment: 'production',
      url: 'https://app.io/dashboard',
      occurred_at: '2026-10-02T23:04:17.903Z',
      user_data: { id: 'u1' },
      sdk_name: 'corewatch',
      company: 4174,
    });
    expect(payload.event_id).toHaveLength(32);
    expect(payload).not.toHaveProperty('client');
    expect(payload).not.toHaveProperty('tags');
  });
});

describe('getSessionAuthorization', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reads localStorage.accessToken first', () => {
    vi.stubGlobal('localStorage', memoryStorage({ accessToken: 'v2-token' }));
    expect(getSessionAuthorization()).toBe('v2-token');
  });

  it('falls back to the Amplify/Cognito keys', () => {
    vi.stubGlobal('localStorage', memoryStorage({
      'CognitoIdentityServiceProvider.abc.LastAuthUser': 'ana',
      'CognitoIdentityServiceProvider.abc.ana.accessToken': 'cognito-token',
    }));
    expect(getSessionAuthorization()).toBe('cognito-token');
  });

  it('returns null without storage', () => {
    expect(getSessionAuthorization()).toBeNull();
  });
});

describe('createHttpTransport', () => {
  let fetchMock;

  beforeEach(() => {
    vi.useFakeTimers();
    fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('posts each event with the auth and context headers', async () => {
    const transport = createHttpTransport({ baseUrl: 'https://api.test/', authorization: 'tkn', context: 'ctx' });
    transport.send(makeEvent());
    await vi.advanceTimersByTimeAsync(2000);

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.test/marketplace/apps/tools/services/corewatch/events');
    expect(init).toMatchObject({ method: 'POST', credentials: 'omit', keepalive: false });
    expect(init.headers).toEqual({ 'Content-Type': 'application/json', Authorization: 'tkn', context: 'ctx' });
    expect(JSON.parse(init.body).project).toBe('core-panel');
  });

  it('holds events until there is a session token', async () => {
    let token = null;
    const transport = createHttpTransport({ authorization: () => token });
    transport.send(makeEvent());
    await vi.advanceTimersByTimeAsync(6000);
    expect(fetchMock).not.toHaveBeenCalled();

    token = 'late-login';
    await vi.advanceTimersByTimeAsync(2000);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('retries with backoff on 5xx and gives up after maxRetries', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 503 });
    const transport = createHttpTransport({ authorization: 't', maxRetries: 2, retryBaseMs: 100 });
    transport.send(makeEvent());

    await vi.advanceTimersByTimeAsync(2000); // first attempt
    await vi.advanceTimersByTimeAsync(100); // retry 1
    await vi.advanceTimersByTimeAsync(200); // retry 2
    await vi.advanceTimersByTimeAsync(10000);

    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('drops events the API rejects with a non-retryable 4xx', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 400 }).mockResolvedValue({ ok: true, status: 200 });
    const transport = createHttpTransport({ authorization: 't' });
    transport.send(makeEvent('first'));
    transport.send(makeEvent('second'));
    await vi.advanceTimersByTimeAsync(2000);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).exception_value).toBe('second');
  });

  it('keeps only the newest maxQueue events', async () => {
    const transport = createHttpTransport({ authorization: 't', maxQueue: 2 });
    ['a', 'b', 'c'].forEach((m) => transport.send(makeEvent(m)));
    await vi.advanceTimersByTimeAsync(2000);

    expect(fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body).exception_value)).toEqual(['b', 'c']);
  });

  it('flushes everything with keepalive when the page goes away', async () => {
    const transport = createHttpTransport({ authorization: 't' });
    transport.send(makeEvent('a'));
    transport.send(makeEvent('b'));
    await expect(transport.flush(true)).resolves.toBeUndefined();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.every(([, init]) => init.keepalive)).toBe(true);
  });

  const sentValues = () => fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body).exception_value);
  const jwt = (sub, exp = 1) => `h.${btoa(JSON.stringify({ sub, exp })).replace(/=+$/, '')}.s`;

  it('does not lose another event when the queue overflows during a request', async () => {
    let respond;
    fetchMock.mockImplementationOnce(() => new Promise((resolve) => { respond = resolve; }));
    const transport = createHttpTransport({ authorization: 't', maxQueue: 2 });
    transport.send(makeEvent('a'));
    await vi.advanceTimersByTimeAsync(2000); // 'a' is in flight
    ['b', 'c'].forEach((m) => transport.send(makeEvent(m)));
    respond({ ok: true, status: 200 });
    await vi.advanceTimersByTimeAsync(5000);

    expect(sentValues()).toEqual(['a', 'c']);
  });

  it('does not lose another event when flush(true) runs during a request', async () => {
    let respond;
    fetchMock.mockImplementationOnce(() => new Promise((resolve) => { respond = resolve; }));
    const transport = createHttpTransport({ authorization: 't' });
    transport.send(makeEvent('a'));
    await vi.advanceTimersByTimeAsync(2000);
    await transport.flush(true);
    transport.send(makeEvent('b'));
    respond({ ok: true, status: 200 });
    await vi.advanceTimersByTimeAsync(5000);

    expect(sentValues()).toEqual(['a', 'a', 'b']); // the API deduplicates by event_id
  });

  it('keeps events queued when flush(true) fails and sends them later', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('offline')).mockRejectedValueOnce(new TypeError('offline'));
    const transport = createHttpTransport({ authorization: 't' });
    transport.send(makeEvent('a'));
    transport.send(makeEvent('b'));
    await transport.flush(true);
    await vi.advanceTimersByTimeAsync(5000);

    expect(sentValues()).toEqual(['a', 'b', 'a', 'b']);
  });

  it('evicts info events before errors', async () => {
    const transport = createHttpTransport({ authorization: 't', maxQueue: 2 });
    transport.send(makeEvent('error'));
    transport.send({ ...makeEvent('info'), level: 'info' });
    transport.send(makeEvent('error 2'));
    await vi.advanceTimersByTimeAsync(2000);

    expect(sentValues()).toEqual(['error', 'error 2']);
  });

  it('waits for a new token after a 401 without spending retries', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 401 });
    let token = 'expired';
    const transport = createHttpTransport({ authorization: () => token });
    transport.send(makeEvent());
    await vi.advanceTimersByTimeAsync(60000);
    expect(fetchMock).toHaveBeenCalledOnce();

    token = 'fresh';
    await vi.advanceTimersByTimeAsync(2000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][1].headers.Authorization).toBe('fresh');
  });

  it('never sends events of one session with the token of another', async () => {
    let token = jwt('ana');
    const transport = createHttpTransport({ authorization: () => token });
    const anonymous = (m) => ({ ...makeEvent(m), user: null });
    transport.send(anonymous('ana'));
    token = null;
    transport.send(anonymous('after logout'));
    await vi.advanceTimersByTimeAsync(4000);
    token = jwt('beto');
    transport.send(anonymous('beto'));
    await vi.advanceTimersByTimeAsync(4000);

    expect(sentValues()).toEqual(['beto']);
  });

  it('keeps queued events when the same user gets a new token', async () => {
    let token = jwt('ana', 1);
    const transport = createHttpTransport({ authorization: () => token });
    transport.send(makeEvent('a'));
    token = jwt('ana', 2);
    await vi.advanceTimersByTimeAsync(2000);
    expect(sentValues()).toEqual(['a']);
  });

  it('uses setUser() to tell sessions apart when the token is opaque', async () => {
    const transport = createHttpTransport({ authorization: 'opaque' });
    transport.send(makeEvent('from u1'));
    transport.setUser({ id: 'u2' });
    await vi.advanceTimersByTimeAsync(4000);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('holds events while the browser is offline', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    const transport = createHttpTransport({ authorization: 't' });
    transport.send(makeEvent());
    await vi.advanceTimersByTimeAsync(60000);
    expect(fetchMock).not.toHaveBeenCalled();

    vi.stubGlobal('navigator', { onLine: true });
    await vi.advanceTimersByTimeAsync(2000);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('keeps the queue bounded when maxQueue is not a valid number', async () => {
    for (const maxQueue of [undefined, NaN, 'many', -1]) {
      fetchMock.mockClear();
      let token = null;
      const transport = createHttpTransport({ authorization: () => token, maxQueue });
      for (let i = 0; i < 120; i += 1) transport.send(makeEvent(`e${i}`));
      token = 't';
      await vi.advanceTimersByTimeAsync(4000);
      expect(fetchMock).toHaveBeenCalledTimes(100);
    }
  });
});
