import { describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/core/client.js';

function setup(config = {}, options) {
  const sent = [];
  const client = createClient(config, [{ name: 'memory', send: (e) => sent.push(e) }], options);
  return { client, sent };
}

describe('createClient', () => {
  it('sends captured exceptions and messages to every transport', () => {
    const other = [];
    const sent = [];
    const client = createClient({}, [
      { name: 'a', send: (e) => sent.push(e) },
      { name: 'b', send: (e) => other.push(e) },
    ]);

    const id = client.captureException(new Error('boom'));
    client.captureMessage('hello', 'warning');

    expect(id).toBe(sent[0].eventId);
    expect(sent.map((e) => e.level)).toEqual(['error', 'warning']);
    expect(other).toHaveLength(2);
  });

  it('does nothing when disabled', () => {
    const { client, sent } = setup({ enabled: false });
    expect(client.captureException(new Error('x'))).toBeNull();
    expect(sent).toHaveLength(0);
  });

  it('applies ignoreErrors strings and regular expressions', () => {
    const { client, sent } = setup({ ignoreErrors: ['ResizeObserver loop', /^ChunkLoadError/] });
    client.captureMessage('ResizeObserver loop limit exceeded');
    client.captureException(Object.assign(new Error('Loading chunk 70 failed.'), { name: 'ChunkLoadError' }));
    client.captureMessage('kept');

    expect(sent.map((e) => e.message)).toEqual(['kept']);
  });

  it('keeps the capture mechanism out of extra', () => {
    const { client, sent } = setup();
    client.captureException(new Error('x'), { mechanism: 'react.errorBoundary', react: { componentStack: 'in App' } });

    expect(sent[0].mechanism).toBe('react.errorBoundary');
    expect(sent[0].extra).toEqual({ react: { componentStack: 'in App' } });
  });

  it('drops duplicates', () => {
    const { client, sent } = setup();
    const err = new Error('same');
    client.captureException(err);
    client.captureException(err);
    expect(sent).toHaveLength(1);
  });

  it('respects sampleRate', () => {
    const { client, sent } = setup({ sampleRate: 0.5 });
    vi.spyOn(Math, 'random').mockReturnValue(0.9);
    client.captureMessage('dropped');
    expect(sent).toHaveLength(0);
  });

  it('scrubs user, extra, tags and breadcrumbs', () => {
    const { client, sent } = setup({ user: { id: '1', email: 'a@b.c' } });
    client.setTag('authToken', 'x');
    client.addBreadcrumb({ message: 'login', data: { password: 'p' } });
    client.captureMessage('m', 'info', { cardNumber: '4111' });

    const [event] = sent;
    expect(event.user).toEqual({ id: '1', email: '[Filtered]' });
    expect(event.tags.authToken).toBe('[Filtered]');
    expect(event.extra.cardNumber).toBe('[Filtered]');
    expect(event.breadcrumbs[0].data.password).toBe('[Filtered]');
  });

  it('can turn scrubbing off', () => {
    const { client, sent } = setup({ sanitize: false });
    client.captureMessage('m', 'info', { password: 'p' });
    expect(sent[0].extra.password).toBe('p');
  });

  it('lets beforeSend modify or drop events', () => {
    const { client, sent } = setup({
      beforeSend: (event) => (event.level === 'debug' ? null : { ...event, tags: { ...event.tags, edited: true } }),
    });
    client.captureMessage('drop me', 'debug');
    client.captureMessage('keep me');

    expect(sent).toHaveLength(1);
    expect(sent[0].tags.edited).toBe(true);
  });

  it('uses the platform context and survives a failing getContext', () => {
    const ok = setup({}, { getContext: () => ({ url: 'https://app.io' }) });
    ok.client.captureMessage('a');
    expect(ok.sent[0].context.url).toBe('https://app.io');

    const broken = setup({}, { getContext: () => { throw new Error('no window'); } });
    broken.client.captureMessage('b');
    expect(broken.sent[0].context).toHaveProperty('timestamp');
  });

  it('flushes every transport and never rejects', async () => {
    const calls = [];
    const client = createClient({}, [
      { name: 'async', send() {}, flush: (now) => { calls.push(['async', now]); return Promise.resolve(); } },
      { name: 'sync', send() {}, flush: (now) => { calls.push(['sync', now]); } },
      { name: 'broken', send() {}, flush: () => { throw new Error('down'); } },
      { name: 'no-flush', send() {} },
    ]);

    await expect(client.flush()).resolves.toBeUndefined();
    expect(calls).toEqual([['async', true], ['sync', true]]);
  });

  it('never throws when a transport or beforeSend fails', () => {
    const client = createClient({ beforeSend: () => { throw new Error('bad hook'); } }, [
      { name: 'broken', send: () => { throw new Error('down'); } },
    ]);
    expect(() => client.captureMessage('x')).not.toThrow();
    expect(client.captureMessage('y')).toBeNull();
  });

  it('scrubs message, exception, context and breadcrumb text', () => {
    const { client, sent } = setup({}, {
      getContext: () => ({ url: 'https://app.io/reset?code=123', referrer: 'https://app.io/?token=1' }),
    });
    client.addBreadcrumb({ message: 'GET /x?token=1', data: { url: 'https://api.io/x?token=1' } });
    client.captureException(new Error('CLABE 032180000118359719 rejected'), { body: '{"password":"p","id":1}' });

    const [event] = sent;
    expect(event.message).toBe('Error: CLABE [Filtered] rejected');
    expect(event.exception).toMatchObject({ type: 'Error', value: 'CLABE [Filtered] rejected' });
    expect(event.context).toEqual({ url: 'https://app.io/reset', referrer: 'https://app.io/' });
    expect(event.extra.body).toBe('{"password":"[Filtered]","id":1}');
    expect(event.breadcrumbs[0]).toMatchObject({ message: 'GET /x', data: { url: 'https://api.io/x' } });
  });

  it('scrubs what beforeSend adds but keeps user.id and user.username', () => {
    const { client, sent } = setup({
      beforeSend: (event) => ({
        ...event,
        user: { id: 32180000118359719, username: 'ana@example.com', email: 'ana@example.com' },
        extra: { note: 'card 4111111111111111' },
      }),
    });
    client.captureMessage('m');

    expect(sent[0].user).toEqual({ id: 32180000118359719, username: 'ana@example.com', email: '[Filtered]' });
    expect(sent[0].extra.note).toBe('card [Filtered]');
  });

  it('never samples out errors or fatals', () => {
    const { client, sent } = setup({ sampleRate: 0 });
    client.captureException(new Error('kept'));
    client.captureMessage('kept too', 'fatal');
    client.captureMessage('sampled', 'warning');
    expect(sent.map((e) => e.level)).toEqual(['error', 'fatal']);
  });

  it('keeps equal messages with different extra, whatever their ids', () => {
    const { client, sent } = setup();
    client.captureMessage('Payment failed', 'error', { order: 1 });
    client.captureMessage('Payment failed', 'error', { order: 2 });
    client.captureMessage('Payment failed', 'error', { order: 2, step: 'confirm' });
    expect(sent.map((e) => e.extra)).toEqual([{ order: 1 }, { order: 2, step: 'confirm' }]);
  });

  it('reports how many times an event was repeated', async () => {
    const { client, sent } = setup();
    for (let i = 0; i < 4; i += 1) client.captureMessage('loop', 'error');
    await client.flush();

    expect(sent).toHaveLength(2);
    expect(sent[1].message).toBe('loop');
    expect(sent[1].extra.repeated).toMatchObject({ occurrences: 4, firstEventId: sent[0].eventId });
  });

  it('starts a clean breadcrumb trail when the user changes', () => {
    const { client, sent } = setup();
    client.addBreadcrumb({ message: 'before login' });
    client.setTag('area', 'panel');
    client.setUser({ id: 1 });
    client.setExtra('order', 7);
    client.setTag('tenant', 'a');
    client.captureMessage('a');
    client.setUser(null);
    client.captureMessage('b');

    expect(sent[0].breadcrumbs).toHaveLength(1);
    expect(sent[1].breadcrumbs).toHaveLength(0);
    expect(sent[0].extra).toEqual({ order: 7 });
    expect(sent[1].extra).toEqual({});
    expect(sent[1].tags).toEqual({ area: 'panel' });
  });

  it('keeps scrubbing on unless sanitize is false', () => {
    [undefined, null].forEach((value) => {
      const { client, sent } = setup({ sanitize: value });
      client.captureMessage('a', 'info', { password: 'x' });
      expect(sent[0].extra.password).toBe('[Filtered]');
    });
  });

  it('keeps the breadcrumbs bounded when maxBreadcrumbs is not a valid number', () => {
    [NaN, -1, null].forEach((maxBreadcrumbs) => {
      const { client, sent } = setup({ maxBreadcrumbs });
      for (let i = 0; i < 60; i += 1) client.addBreadcrumb({ message: `b${i}` });
      client.captureMessage('a');
      expect(sent[0].breadcrumbs.length).toBeLessThanOrEqual(50);
    });
  });
});
