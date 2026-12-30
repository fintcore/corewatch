import { describe, expect, it } from 'vitest';
import { DEFAULT_DENY_KEYS, sanitize, sanitizeEvent } from '../src/core/sanitize.js';
import { cleanUrl } from '../src/core/scrub.js';

describe('text scrubbing', () => {
  it.each([
    ['CLABE 032180000118359719 inválida', 'CLABE [Filtered] inválida'],
    ['card 4111 1111 1111 1111 declined', 'card [Filtered] declined'],
    ['card 4111-1111-1111-1111', 'card [Filtered]'],
    ['CURP GODE561231HDFRRN09', 'CURP [Filtered]'],
    ['RFC GODE561231GR8, retry', 'RFC [Filtered], retry'],
    ['user ana.lopez+x@example.com.mx', 'user [Filtered]'],
    ['call +52 55 1234 5678', 'call [Filtered]'],
    ['llamar al 5512345678.', 'llamar al [Filtered].'],
    ['tel:55 1234 5678', 'tel:[Filtered]'],
    ['(55) 1234-5678, casa', '[Filtered], casa'],
    ['222 123 4567 y 55-12-34-56-78', '[Filtered] y [Filtered]'],
    ['52 1 55 1234 5678 / 525512345678 / 044 55 1234 5678', '[Filtered] / [Filtered] / [Filtered]'],
    ['+52 (55) 1234-5678', '[Filtered]'],
    ['/clientes/5512345678/saldo', '/clientes/[Filtered]/saldo'],
    ['folio 7000123456', 'folio [Filtered]'], // same shape as a phone
    ['sent Bearer abc.def', 'sent [Filtered]'],
    ['jwt eyJhbGciOi.eyJzdWIi.c2ln', 'jwt [Filtered]'],
    ['password=hunter2, next', 'password=[Filtered], next'],
    ['<PASSWORD_IVR>abc</PASSWORD_IVR>', '<PASSWORD_IVR>[Filtered]</PASSWORD_IVR>'],
    ['at https://u:p@api.test/v1?token=1#x end', 'at https://[Filtered]@api.test/v1 end'],
    ['GET /api/x?curp=1&b=2 → 200', 'GET /api/x → 200'],
    ['Resource failed to load: IMG data:image/heic;base64,AAAAIGZ0+/=', 'Resource failed to load: IMG data:[omitted]'],
  ])('masks %j', (input, expected) => {
    expect(sanitize(input)).toBe(expected);
    expect(sanitize(expected)).toBe(expected); // a second pass changes nothing
  });

  it.each([
    "TypeError: Cannot read properties of undefined (reading 'id')",
    'Unexpected token < in JSON at position 0',
    'main.3f2a1b9c.chunk.js:1:12345',
    '2026-12-29T10:20:30.123Z',
    'took 1735500000000 ms, ratio 0.30000000000000004',
    'shipping: 3',
    'expires 1735500000, build 2026122901',
    'folio 123456789, order 70001234567',
    'chunk.a5512345678b.js, 5512345678ab',
    'ratio 0.5512345678, total $2500000000 or 2500000000.50',
    '2026-12-29 10:20:30, 192.168.100.1000, 12 1234 567',
  ])('keeps %j', (input) => {
    expect(sanitize(input)).toBe(input);
  });

  it('filters JSON inside strings by key and keeps it a string', () => {
    expect(sanitize('{"password":"x","id":7}')).toBe('{"password":"[Filtered]","id":7}');
    expect(sanitize('Failed {"email":"x","card":{"n":1},"id":7} end')).toBe('Failed {"email":"[Filtered]","card":"[Filtered]","id":7} end');
    expect(sanitize('{"id":7,"password":"cut he')).toBe('{"id":7,"password":"[Filtered]"');
    expect(sanitize('{\\"password\\":\\"x\\",\\"id\\":7}')).not.toContain('x');
  });

  it('stays fast on long hostile strings', () => {
    const start = Date.now();
    ['a://', '/a', '"password":{', 'eyJa.', 'x-', '1 ', 'a@'].forEach((part) => sanitize(part.repeat(20000)));
    expect(Date.now() - start).toBeLessThan(1000);
  });
});

describe('cleanUrl', () => {
  it('drops credentials, query and fragment but keeps hash routes', () => {
    expect(cleanUrl('https://u:p@app.test/a?b=1#access_token=2')).toBe('https://[Filtered]@app.test/a');
    expect(cleanUrl('https://app.test/#/clients/12?tab=1')).toBe('https://app.test/#/clients/12');
    expect(cleanUrl('/login?next=1')).toBe('/login');
    expect(cleanUrl('data:text/plain,secret')).toBe('data:[omitted]');
    expect(cleanUrl('https://app.test/c/ana%40example.com')).toBe('https://app.test/c/[Filtered]');
  });
});

describe('sanitize values', () => {
  it('masks card-length numbers, sensitive map keys and labelled pairs', () => {
    expect(sanitize({ n: 32180000118359719, at: 1735500000000 })).toEqual({ n: '[Filtered]', at: 1735500000000 });
    expect(sanitize({ 'ana@example.com': 1 })).toEqual({ '[Filtered:1]': 1 });
    expect(sanitize([{ name: 'Authorization', value: 'x' }])).toEqual([{ name: 'Authorization', value: '[Filtered]' }]);
    expect(sanitize({ headers: { user: 'x', accept: 'json' } })).toEqual({ headers: { user: '[Filtered]', accept: 'json' } });
  });

  it('matches keys without accents or separators, and short words only as a whole', () => {
    expect(sanitize({ 'X-Api-Key': 'x', contraseña: 'x', pin: 1, shipping: 2 })).toEqual({
      'X-Api-Key': '[Filtered]', contraseña: '[Filtered]', pin: '[Filtered]', shipping: 2,
    });
    expect(sanitize({ nssNumber: 'x' }, ['NSS'])).toEqual({ nssNumber: '[Filtered]' });
  });

  it('keeps dates and errors readable and drops functions', () => {
    const out = sanitize({ at: new Date(0), error: new TypeError('bad'), toJSON: () => 'raw', big: BigInt(5) });
    expect(out).toMatchObject({ at: '1970-01-01T00:00:00.000Z', error: { name: 'TypeError', message: 'bad' }, big: '5' });
    expect(out.toJSON).toBeUndefined();
  });

  it('matches denyKeys whatever their case, and masks short keys that are data', () => {
    expect(sanitize({ accountNumber: 'x', a: 1 }, ['accountNumber'])).toEqual({ accountNumber: '[Filtered]', a: 1 });
    expect(Object.keys(sanitize({ 'a@b.co': 1 }))).toEqual(['[Filtered:1]']);
  });

  it('masks compound keys, form bodies, JSON inside JSON and labelled pairs', () => {
    expect(sanitize({ nuevoNip: '1', otp_code: '1', numeroCuenta: '1', shippingId: 3, pinned: true }))
      .toEqual({ nuevoNip: '[Filtered]', otp_code: '[Filtered]', numeroCuenta: '[Filtered]', shippingId: 3, pinned: true });
    expect(sanitize('nuevoNip=1234&telefono=5500000000&page=2')).toBe('nuevoNip=[Filtered]&telefono=[Filtered]&page=2');
    expect(sanitize(JSON.stringify(JSON.stringify({ password: 'abc', id: 1 })))).not.toContain('abc');
    expect(sanitize([['Authorization', 'Basic abc'], ['accept', 'json']])).toEqual([['Authorization', '[Filtered]'], ['accept', 'json']]);
    expect(sanitize({ campo: 'nip', valor: '1234' })).toEqual({ campo: 'nip', valor: '[Filtered]' });
  });

  it('stays fast with hostile text', () => {
    const start = Date.now();
    ['eyJ-', 'eyJa.', '1 ', '52 ', '(55)', '55 1234 567 ', '+5(', 'a@', '<a>', '"a":', 'data:a/', 'http://a@', 'a=b&'].forEach((part) => sanitize(part.repeat(8192)));
    expect(Date.now() - start).toBeLessThan(1000);
  });

  it('keeps the event id of a repeat report, whatever digits it has', () => {
    const firstEventId = '1a2c37e5f2c98af12a64190082500000';
    const scrub = (extra) => sanitizeEvent({ extra }, DEFAULT_DENY_KEYS).extra;
    expect(scrub({ repeated: { occurrences: 2, firstEventId } })).toEqual({ repeated: { occurrences: 2, firstEventId } });
    expect(scrub({ repeated: { firstEventId: '032180000118359719' } }).repeated.firstEventId).toBe('[Filtered]');
  });
});
