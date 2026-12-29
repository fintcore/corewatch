/**
 * Text and URL scrubbing: masks sensitive values wherever they appear, not only
 * under a sensitive key. Same rules as @dynamicore/react-native-corewatch.
 *
 * Every pattern has bounded quantifiers (long inputs must stay cheap) and none
 * uses lookbehind, which older Safari versions cannot parse.
 */

export const MASK = '[Filtered]';

const MAX_TEXT = 8192;
const MAX_ID = 256;
// Read past the limit so a value that crosses it is masked before the cut.
const TEXT_MARGIN = 512;

const BEARER_RE = /\bBearer\s+[^\s"',;]+/gi;
const JWT_RE = /(^|[^A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{1,4096}\.[A-Za-z0-9_-]{1,8192}(?:\.[A-Za-z0-9_-]*)?/g;
const EMAIL_RE = /[A-Z0-9._%+-]{1,64}(?:@|%40)[A-Z0-9.-]{1,255}\.[A-Z]{2,}/gi;
const DATE = '\\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\\d|3[01])';
const CURP_RE = new RegExp(`(^|[^A-Z0-9])[A-Z]{4}${DATE}[HMX][A-Z]{5}[A-Z0-9]\\d(?![A-Z0-9])`, 'gi');
const RFC_RE = new RegExp(`(^|[^A-Z0-9Ñ&])[A-ZÑ&]{3,4}${DATE}[A-Z0-9]{3}(?![A-Z0-9])`, 'gi');
// Cards, CLABE and account numbers, with or without spaces or dashes.
const LONG_NUMBER_RE = /\d(?:[ -]?\d){12,}/g;
const PHONE_RE = /\+\d(?:[ .-]?\(?\d\)?){9,13}(?!\d)/g;
// Phones without '+': 10 digits together or grouped, with an optional Mexican prefix (52, 01, 044).
const LOCAL_PHONE_RE = new RegExp(
  '(^|[^A-Za-z0-9$])((?:(?:52|0?1|04[45])[ .-]?)?(?:1[ .-]?)?(?:'
  + '(?:\\([2-9]\\d\\)|[2-9]\\d)[ .-]?\\d{4}[ .-]?\\d{4}'
  + '|(?:\\([2-9]\\d\\d\\)|[2-9]\\d\\d)[ .-]?\\d{3}[ .-]?\\d{4}'
  + '|[2-9]\\d(?:[ .-]\\d{2}){4}))(?![A-Za-z0-9]|\\.\\d)',
  'g',
);
// Dates used as build numbers: 2026122901.
const DATED_ID_RE = /^20[2-9]\d(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{2}$/;

// Files embedded in a URL (a photo in <img src>), in any text.
const DATA_URI_RE = /\bdata:[a-z0-9.+-]{1,64}\/[a-z0-9.+-]{1,64}[^,\s"'<>]{0,128},[^\s"'<>]*/gi;
const URL_USERINFO_RE = /([a-z][a-z0-9+.-]{1,15}:\/\/)[^\s/?#@"'<>]{1,512}@/gi;
const URL_QUERY_RE = /([a-z][a-z0-9+.-]{1,15}:\/\/[^\s"'<>?#]{0,2048})([?#][^\s"'<>]*)/gi;
const PATH_QUERY_RE = /(\/[^\s"'<>?#]{0,2048})\?[^\s"'<>]*=[^\s"'<>]*/g;

// key=value and key: value, where the key looks like a credential.
const ASSIGNED_RE = /\b((?:[\w-]{0,40}(?:passw|pwd|contrase[nñ]|secret|token|api[_-]?key|signature|credential)[\w-]{0,40})|authorization|clave|cvv2?|cvc|pin|nip|otp)(\\*["']?\s*[:=]\s*)(?:(\\*["']?\[Filtered\]\\*["']?)|\\*"(?:[^"\\]|\\[^"]){0,512}\\*"|'(?:[^'\\]|\\.){0,512}'|[^\r\n,;&]{1,256})/gi;
const XML_RE = /<([A-Za-z_][\w:.-]{0,63})(\s[^<>]{0,256})?>([^<]{1,512})<\/\1\s*>/g;
// "key": <value> inside a longer (or cut) text; the key decides, as in an object.
const JSON_PAIR_RE = /(\\{0,8})"([^"\\]{1,64})\1"\s*:\s*/g;

/** Lower case, no accents or separators: 'X-Api-Key' and 'x_api_key' compare equal. */
export function normalizeKey(key) {
  const text = String(key);
  return (typeof text.normalize === 'function' ? text.normalize('NFD') : text)
    .replace(/[^a-z0-9]/gi, '')
    .toLowerCase();
}

function maskLongNumber(match, offset, text) {
  // The decimals of a number (0.30000000000000004) are not an identifier.
  if (offset > 1 && text[offset - 1] === '.' && /(?:^|[^\d.])\d$/.test(text.slice(Math.max(0, offset - 3), offset - 1))) return match;
  const digits = match.replace(/\D/g, '');
  // 13 digits starting with 1 are timestamps in milliseconds (2001-2033).
  if (digits.length === 13 && digits[0] === '1' && match.length === 13) return match;
  return MASK;
}

/**
 * A 10-digit id looks the same as a phone, so it is masked too. Kept: decimals, amounts
 * with '$', dated build numbers and what starts with 0 or 1 (no Mexican phone does;
 * timestamps in seconds do).
 */
function maskLocalPhone(match, before, number, offset, text) {
  if ((before === '.' && /\d/.test(text[offset - 1] || '')) || DATED_ID_RE.test(number)) return match;
  return `${before}${MASK}`;
}

/** End of the JSON value that starts at `from` (the end of the text when it is cut). */
function jsonValueEnd(text, from, escape) {
  const quote = `${escape}"`;
  if (text.startsWith(quote, from)) {
    let at = from + quote.length;
    for (;;) {
      at = text.indexOf(quote, at);
      if (at === -1) return text.length;
      // Skip quotes escaped one level deeper than this one.
      let slashes = 0;
      while (text[at - 1 - slashes] === '\\') slashes += 1;
      if (slashes % 2 === 0) return at + quote.length;
      at += quote.length;
    }
  }
  if (text[from] === '{' || text[from] === '[') {
    let depth = 0;
    let quoted = false;
    for (let i = from; i < text.length; i += 1) {
      const char = text[i];
      if (char === '\\' && !escape) i += 1;
      else if (char === '"') quoted = !quoted;
      else if (!quoted && (char === '{' || char === '[')) depth += 1;
      else if (!quoted && (char === '}' || char === ']')) {
        depth -= 1;
        if (depth === 0) return i + 1;
      }
    }
    return text.length;
  }
  const rest = /[,}\]\s]/.exec(text.slice(from));
  return rest ? from + rest.index : text.length;
}

function maskJsonPairs(text, isSensitive) {
  if (text.indexOf('"') === -1) return text;
  let out = '';
  let last = 0;
  JSON_PAIR_RE.lastIndex = 0;
  for (let m = JSON_PAIR_RE.exec(text); m; m = JSON_PAIR_RE.exec(text)) {
    if (isSensitive(m[2])) {
      const start = m.index + m[0].length;
      const end = jsonValueEnd(text, start, m[1]);
      out += `${text.slice(last, start)}${m[1]}"${MASK}${m[1]}"`;
      last = end;
      JSON_PAIR_RE.lastIndex = end;
    }
  }
  return last ? out + text.slice(last) : text;
}

/** Keeps the route of a hash router (#/clients) and drops any other fragment. */
function keepRoute(suffix) {
  const hash = suffix.indexOf('#');
  const fragment = hash === -1 ? '' : suffix.slice(hash);
  return /^#!?\//.test(fragment) ? fragment.split('?')[0] : '';
}

/**
 * Masks credentials, card/bank numbers, CURP, RFC, e-mails and URL queries in free text.
 * @param {string} value
 * @param {(key: string) => boolean} [isSensitive] decides on `"key": value` pairs and XML tags
 */
export function cleanText(value, isSensitive = () => false) {
  const input = value.length > MAX_TEXT + TEXT_MARGIN ? value.slice(0, MAX_TEXT + TEXT_MARGIN) : value;
  let text = maskJsonPairs(input, isSensitive)
    .replace(DATA_URI_RE, 'data:[omitted]')
    .replace(URL_USERINFO_RE, `$1${MASK}@`)
    .replace(URL_QUERY_RE, (_, base, suffix) => `${base}${keepRoute(suffix)}`)
    .replace(PATH_QUERY_RE, '$1')
    .replace(XML_RE, (match, tag) => (isSensitive(tag.split(':').pop()) ? `<${tag}>${MASK}</${tag}>` : match))
    .replace(ASSIGNED_RE, (match, key, separator, masked) => (masked ? match : `${key}${separator}${MASK}`))
    .replace(BEARER_RE, MASK)
    .replace(JWT_RE, `$1${MASK}`)
    .replace(EMAIL_RE, MASK)
    .replace(CURP_RE, `$1${MASK}`)
    .replace(RFC_RE, `$1${MASK}`)
    .replace(PHONE_RE, MASK)
    .replace(LONG_NUMBER_RE, maskLongNumber)
    .replace(LOCAL_PHONE_RE, maskLocalPhone);
  if (value.length > MAX_TEXT) text = `${text.slice(0, MAX_TEXT)}… [truncated]`;
  return text;
}

/** URL without credentials, query or fragment: they can hold tokens, codes and signatures. */
export function cleanUrl(value, isSensitive) {
  const url = String(value);
  if (/^\s*(?:data|blob|javascript):/i.test(url)) return `${url.trim().split(':', 1)[0].toLowerCase()}:[omitted]`;
  const cut = url.search(/[?#]/);
  const clean = cut === -1 ? url : `${url.slice(0, cut)}${keepRoute(url.slice(cut))}`;
  return cleanText(clean.replace(/^(\s*(?:[a-z][a-z0-9+.-]*:)?\/\/)[^/@]+@/i, `$1${MASK}@`), isSensitive);
}

/** Element names: 'key-4' would spell out what is typed on a PIN pad. */
export const maskDigits = (value) => String(value).replace(/\d/g, '*');

/** Identifiers the app chose to send are kept; only their size is limited. */
export function boundedId(value) {
  return typeof value === 'string' ? value.slice(0, MAX_ID) : value;
}
