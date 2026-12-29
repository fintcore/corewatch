/**
 * PII / secret scrubbing. Runs before an event leaves the app.
 * Keeps events useful while masking sensitive values, by key name (this file)
 * and by content (scrub.js).
 *
 * NOTE (project rule): never let real credentials or PII reach a transport.
 */

import {
  MASK, boundedId, cleanText, cleanUrl, normalizeKey,
} from './scrub.js';

/** Matched as fragments: 'token' also covers sessionToken and x-access-token. */
const DEFAULT_DENY_KEYS = [
  'password',
  'passwd',
  'pwd',
  'secret',
  'token',
  'access_token',
  'refresh_token',
  'authorization',
  'auth',
  'apikey',
  'api_key',
  'session',
  'cookie',
  'card',
  'cardnumber',
  'cvv',
  'cvc',
  'ssn',
  'curp',
  'rfc',
  'clabe',
  'email',
  'phone',
  'creditcard',
  'passcode',
  'passphrase',
  'contrasena',
  'credential',
  'signature',
  'privatekey',
  'accesskey',
  'encryptionkey',
  'csrf',
  'bearer',
  'jwt',
  'fullname',
  'firstname',
  'lastname',
  'surname',
  'birthdate',
  'dateofbirth',
  'tarjeta',
  'codigoseguridad',
  'codigoverificacion',
  'nombrecompleto',
  'nombretitular',
  'nombrecliente',
  'accountnumber',
  'numerocuenta',
  'numerodecuenta',
  'nombrebeneficiario',
  'nombreordenante',
  'cuentabeneficiario',
  'cuentaordenante',
  'apellido',
  'telefono',
  'celular',
  'correo',
  'nacimiento',
  'domicilio',
];

// Too short or too common to match as fragments ('pin' is inside 'shipping'): whole key only.
const EXACT_KEYS = new Set([
  'pin', 'pinoffline', 'pinonus', 'newpin', 'currentpin', 'nip', 'newnip', 'currentnip',
  'otp', 'pan', 'iv', 'aes', 'clave', 'expdate', 'expirationdate', 'expmonth', 'expyear',
  'address', 'street', 'direccion', 'calle', 'titular',
]);

// Matched as a word of the key: nuevoNip, otp_code, pin-confirm.
const WORDS_RE = /(?:^|[^a-z])(?:nip|pin|otp|cvv|cvc|iban)\d?(?![a-z])/;
// Names of fields that say what the value next to them is.
const LABEL_KEYS = ['key', 'name', 'field', 'clave', 'nombre', 'campo'];

const URL_KEY_RE = /url|uri|href|referrer|referer/i;

const MAX_DEPTH = 6;
const MAX_ITEMS = 100;
const MAX_NODES = 10000;
const MAX_JSON = 32768;

/** @returns {(key: string) => boolean} */
export function createKeyMatcher(denyKeys) {
  const list = (Array.isArray(denyKeys) ? denyKeys : DEFAULT_DENY_KEYS).map(normalizeKey).filter(Boolean);
  const known = new Map();
  return (key) => {
    const cached = known.get(key);
    if (cached !== undefined) return cached;
    const k = normalizeKey(key);
    const result = EXACT_KEYS.has(k) || list.some((deny) => k.indexOf(deny) !== -1)
      || WORDS_RE.test(String(key).slice(0, 256).replace(/([a-z\d])([A-Z])/g, '$1_$2').toLowerCase());
    if (known.size < 1000) known.set(key, result);
    return result;
  };
}

/** A form body: nip=1234&phone=... */
const isForm = (text) => text.length <= MAX_JSON && text.indexOf('&') > 0 && /^[^\s=&?/]{1,64}=[^\s]*$/.test(text);

const isIntegerLike = (value) => Math.floor(value) === value;

function createVisitor(denyKeys) {
  const isSensitive = createKeyMatcher(denyKeys);
  // `seen` holds the current ancestors only, so an object referenced twice
  // (but not inside itself) is kept instead of being reported as circular.
  const seen = new WeakSet();
  let nodes = 0;

  function maskForm(text) {
    return text.split('&').map((pair) => {
      const at = pair.indexOf('=');
      return at > 0 && isSensitive(pair.slice(0, at)) ? `${pair.slice(0, at)}=${MASK}` : pair;
    }).join('&');
  }

  function visitText(text, depth) {
    if (/^\s*(?:[[{]|"[^"]{0,8}[[{])/.test(text)) {
      if (text.length > MAX_JSON) return '[Oversized JSON omitted]';
      try {
        // A JSON body is filtered as an object, then goes back to text: the field keeps its type.
        return JSON.stringify(visit(JSON.parse(text), depth + 1));
      } catch (_) {
        /* not JSON, or cut: treat it as text */
      }
    }
    return cleanText(isForm(text) ? maskForm(text) : text, isSensitive);
  }

  function visitObject(input, depth, inHeaders) {
    if (typeof ArrayBuffer !== 'undefined' && (input instanceof ArrayBuffer || ArrayBuffer.isView(input))) return '[Binary omitted]';
    if (typeof URL !== 'undefined' && input instanceof URL) return cleanUrl(input.href, isSensitive);
    if (input instanceof Date) return Number.isNaN(input.getTime()) ? null : input.toISOString();
    if (Array.isArray(input)) {
      // ['Authorization', '...'], as in [...headers.entries()].
      if (input.length === 2 && typeof input[0] === 'string' && input[0].length <= 64 && isSensitive(input[0])) return [input[0], MASK];
      return input.slice(0, MAX_ITEMS).map((v) => visit(v, depth + 1, inHeaders));
    }

    const out = {};
    if (input instanceof Error) {
      // name, message and stack are not enumerable: Object.keys() alone would lose them.
      out.name = cleanText(String(input.name), isSensitive);
      out.message = visitText(String(input.message), depth);
      if (input.stack) out.stack = cleanText(String(input.stack), isSensitive);
    }

    // Pairs: [{ name: 'Authorization', value: '...' }] or { field: 'password', value: '...' }.
    const sensitiveLabel = LABEL_KEYS.map((name) => input[name])
      .some((label) => typeof label === 'string' && label.length <= 64 && isSensitive(label));
    let maskedKeys = 0;

    for (const key of Object.keys(input)) {
      if (key === '__proto__') continue; // assigning it would change the copy, not add a key
      // A key can be data too (a map indexed by e-mail or card number). Short ones are not checked: it costs time.
      let safeKey = key;
      if (key.length > 256 || ((key.length > 11 || key.indexOf('@') !== -1) && cleanText(key) !== key)) {
        maskedKeys += 1;
        safeKey = `[Filtered:${maskedKeys}]`;
      }
      if (isSensitive(key) || (sensitiveLabel && (key === 'value' || key === 'valor'))) {
        out[safeKey] = MASK;
        continue;
      }
      try {
        const value = input[key];
        if (typeof value === 'string' && inHeaders && key.toLowerCase() === 'user') out[safeKey] = MASK;
        else if (typeof value === 'string' && URL_KEY_RE.test(key) && !/^\s*[[{]/.test(value)) out[safeKey] = cleanUrl(value, isSensitive);
        else out[safeKey] = visit(value, depth + 1, /headers$/i.test(key));
      } catch (_) {
        out[safeKey] = '[Unserializable]';
      }
    }
    return out;
  }

  function visit(input, depth, inHeaders) {
    if (typeof input === 'string') return visitText(input, depth);
    if (typeof input === 'number') {
      // Cards and CLABE also arrive as numbers (15 digits or more). Timestamps have 13.
      return isIntegerLike(input) && Math.abs(input) >= 1e14 && Math.abs(input) < Infinity ? MASK : input;
    }
    // JSON.stringify() throws on BigInt, and a copied toJSON() could bring raw data back.
    if (typeof input === 'bigint') return visitText(String(input), depth);
    if (typeof input === 'function' || typeof input === 'symbol') return undefined;
    if (input === null || typeof input !== 'object') return input;

    if (depth > MAX_DEPTH) return '[MaxDepth]';
    if (seen.has(input)) return '[Circular]';
    nodes += 1;
    if (nodes > MAX_NODES) return '[Truncated]';

    seen.add(input);
    try {
      return visitObject(input, depth, inHeaders);
    } finally {
      seen.delete(input);
    }
  }

  return visit;
}

/**
 * Copy of `input` with sensitive keys and values masked and cycles cut.
 * @param {*} input
 * @param {string[]} [denyKeys]
 */
export function sanitize(input, denyKeys = DEFAULT_DENY_KEYS) {
  return createVisitor(denyKeys)(input, 0, false);
}

/** Like sanitize(), but keeps `id` and `username`: they are how the app chose to identify the user. */
function sanitizeUser(user, denyKeys) {
  const out = sanitize(user, denyKeys);
  if (!user || typeof user !== 'object' || !out || typeof out !== 'object') return out;
  ['id', 'username'].forEach((key) => {
    const value = user[key];
    if (typeof value === 'string' || typeof value === 'number') out[key] = boundedId(value);
  });
  return out;
}

function sanitizeException(exception, denyKeys) {
  if (!exception || typeof exception !== 'object') return exception;
  const isSensitive = createKeyMatcher(denyKeys);
  const text = (value) => (typeof value === 'string' ? sanitize(value, denyKeys) : value);
  return {
    ...exception,
    type: text(exception.type),
    value: text(exception.value),
    stack: Array.isArray(exception.stack)
      ? exception.stack.map((frame) => (frame && typeof frame === 'object' ? {
        ...frame,
        function: text(frame.function),
        filename: typeof frame.filename === 'string' ? cleanUrl(frame.filename, isSensitive) : frame.filename,
      } : frame))
      : exception.stack,
  };
}

const EVENT_ID_RE = /^[0-9a-f]{32}$/;

/** The id the SDK gave to the first repeated event can look like a long number: keep it. */
function sanitizeExtra(extra, denyKeys) {
  const out = sanitize(extra, denyKeys);
  const id = extra && extra.repeated && extra.repeated.firstEventId;
  if (typeof id === 'string' && EVENT_ID_RE.test(id) && out.repeated && typeof out.repeated === 'object') {
    out.repeated.firstEventId = id;
  }
  return out;
}

/** Scrubs every part of an event that can hold user data. Field names never change. */
export function sanitizeEvent(event, denyKeys) {
  return {
    ...event,
    message: typeof event.message === 'string' ? sanitize(event.message, denyKeys) : event.message,
    exception: sanitizeException(event.exception, denyKeys),
    context: sanitize(event.context, denyKeys),
    user: sanitizeUser(event.user, denyKeys),
    tags: sanitize(event.tags, denyKeys),
    extra: sanitizeExtra(event.extra, denyKeys),
    breadcrumbs: sanitize(event.breadcrumbs, denyKeys),
  };
}

export { DEFAULT_DENY_KEYS };
