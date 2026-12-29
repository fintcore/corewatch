/**
 * HTTP transport: persists each event through the DynamiCore events
 * API: `POST {baseUrl}/marketplace/apps/tools/services/corewatch/events`.
 *
 *   transports: [createConsoleTransport(), createHttpTransport({ baseUrl: API_URL, context: API_CONTEXT })]
 *
 * Headers follow the DynamiCore apps' axios setup:
 *   Authorization: <accessToken>   (raw token, no "Bearer")
 *   context: <API context>         (only when the app has one)
 *
 * Reliability: events are queued, sent one POST per event, retried with
 * backoff on network/5xx errors, held while there is no valid session token, and
 * flushed with `keepalive` when the page is hidden/unloaded. An event leaves the
 * queue only when the API answered or its retries ran out. Never throws.
 *
 * Isolation: an event captured during one user's session is never sent with
 * another user's token.
 */

const DEFAULTS = {
  baseUrl: 'https://front.dynamicore.io',
  path: '/marketplace/apps/tools/services/corewatch/events',
  url: null, // full endpoint; overrides baseUrl + path
  authorization: null, // string | () => string. Default: read the session token from localStorage
  identity: null, // string | () => string. Who the token belongs to. Default: the token's `sub` claim
  context: null, // string | () => string. Sent as the `context` header when present
  platform: 'web',
  company: null, // number | () => number. Only used by the API when there is no user session
  client: null, // number | () => number
  flushIntervalMs: 2000,
  maxQueue: 100, // beyond this, the oldest non-error events are dropped first
  maxRetries: 3,
  retryBaseMs: 1000,
  debug: false,
};

// A rejected token is tried again after this long, in case the API was wrong.
const AUTH_PAUSE_MS = 600000;
// Browsers allow about 64 KB of keepalive bodies in flight.
const KEEPALIVE_BYTES = 60000;

const COGNITO_LAST_USER_RE = /^CognitoIdentityServiceProvider\.[^.]+\.LastAuthUser$/;

function resolve(value) {
  try {
    return typeof value === 'function' ? value() : value;
  } catch (_) {
    return null;
  }
}

/**
 * Same token the apps put in Authorization:
 *   - core-panel-v2: localStorage.accessToken
 *   - core-panel (Amplify/Cognito): CognitoIdentityServiceProvider.<clientId>.<user>.accessToken
 */
export function getSessionAuthorization() {
  try {
    if (typeof localStorage === 'undefined') return null;

    const direct = localStorage.getItem('accessToken');
    if (direct) return direct;

    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key && COGNITO_LAST_USER_RE.test(key)) {
        const user = localStorage.getItem(key);
        const prefix = key.slice(0, -'LastAuthUser'.length);
        const token = user && localStorage.getItem(`${prefix}${user}.accessToken`);
        if (token) return token;
      }
    }
  } catch (_) {
    /* storage blocked (private mode, sandboxed iframe...) */
  }
  return null;
}

/** Stable user id inside a JWT, or null when the token is opaque. Never verified: only compared. */
function tokenSubject(token) {
  try {
    const part = String(token).replace(/^Bearer\s+/i, '').split('.')[1];
    if (!part || typeof atob !== 'function') return null;
    const base64 = part.replace(/-/g, '+').replace(/_/g, '/');
    const claims = JSON.parse(atob(base64 + '==='.slice((base64.length + 3) % 4)));
    return claims && claims.sub ? String(claims.sub) : null;
  } catch (_) {
    return null;
  }
}

function byteLength(text) {
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : 3;
  }
  return bytes;
}

const userId = (user) => (user && typeof user === 'object' && user.id != null ? String(user.id) : null);

/** Flattens a CoreWatch event into the CRUD payload (payloadVar names of the map). */
export function toCrudPayload(event, cfg) {
  const ex = event.exception || {};
  const ctx = event.context || {};
  const payload = {
    event_id: event.eventId,
    level: event.level,
    message: event.message,
    exception_type: ex.type,
    exception_value: ex.value,
    stacktrace: ex.stack && ex.stack.length ? ex.stack : undefined,
    mechanism: event.mechanism,
    project: event.project,
    platform: cfg.platform,
    release: event.release,
    environment: event.environment,
    url: ctx.url,
    context: ctx,
    user_data: event.user,
    tags: event.tags,
    extra: event.extra,
    breadcrumbs: event.breadcrumbs,
    sdk_name: event.sdk && event.sdk.name,
    sdk_version: event.sdk && event.sdk.version,
    occurred_at: ctx.timestamp,
    client: resolve(cfg.client),
    company: resolve(cfg.company),
  };

  // Empty values are left out so the API applies its "" defaults.
  Object.keys(payload).forEach((key) => {
    const v = payload[key];
    if (v === undefined || v === null || v === '') delete payload[key];
    else if (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length) delete payload[key];
  });

  return payload;
}

export function createHttpTransport(options = {}) {
  const cfg = { ...DEFAULTS };
  Object.keys(options || {}).forEach((key) => {
    if (options[key] !== undefined) cfg[key] = options[key];
  });
  // Without a valid limit the queue would grow for as long as there is no session.
  if (!(cfg.maxQueue >= 0)) cfg.maxQueue = DEFAULTS.maxQueue;
  const endpoint = cfg.url || `${String(cfg.baseUrl || '').replace(/\/+$/, '')}${cfg.path}`;

  // Keep the native fetch: the breadcrumbs integration patches window.fetch after this runs.
  const nativeFetch = typeof fetch === 'function' ? fetch.bind(typeof window !== 'undefined' ? window : undefined) : null;

  // { id, body, critical, attempts, owner, user, sending, leaving }
  const queue = [];
  let timer = null;
  let sending = false;
  let rejected = null; // { token, until }: the API answered 401/403 to this token
  let lastOwner = null; // last known session identity and user; kept after a logout
  let lastUser = null;

  function log(...args) {
    if (cfg.debug && typeof console !== 'undefined') {
      // console.log is not patched by the breadcrumbs integration.
      // eslint-disable-next-line no-console
      console.log('[CoreWatch:http]', ...args);
    }
  }

  function currentToken() {
    const token = cfg.authorization != null ? resolve(cfg.authorization) : getSessionAuthorization();
    // A promise would be sent as "[object Promise]": wait for a real token.
    return typeof token === 'string' && token ? token : null;
  }

  function identityOf(token) {
    if (!token) return null;
    const explicit = resolve(cfg.identity);
    return explicit != null && explicit !== '' ? String(explicit) : tokenSubject(token);
  }

  function headers(token) {
    const out = { 'Content-Type': 'application/json', Authorization: token };
    const context = resolve(cfg.context);
    if (context) out.context = String(context);
    return out;
  }

  function schedule(delay = cfg.flushIntervalMs) {
    if (timer || typeof setTimeout === 'undefined') return;
    timer = setTimeout(() => {
      timer = null;
      flush();
    }, delay);
  }

  function remove(item) {
    const at = queue.indexOf(item);
    if (at !== -1) queue.splice(at, 1);
  }

  function post(item, token, keepalive) {
    try {
      return nativeFetch(endpoint, {
        method: 'POST',
        headers: headers(token),
        body: item.body,
        keepalive: !!keepalive,
        credentials: 'omit',
      }).then((res) => {
        if (res.ok) return 'ok';
        if (res.status === 401 || res.status === 403) return 'auth';
        // Any other 4xx except timeout/rate limit will never succeed: drop.
        if (res.status === 408 || res.status === 429 || res.status >= 500) return 'retry';
        return 'drop';
      }, () => 'retry');
    } catch (_) {
      return Promise.resolve('retry');
    }
  }

  /** The token to send with, or null when events have to wait for another one. */
  function usableToken() {
    const token = currentToken();
    // Private endpoint: without a session token the POST would only 401.
    if (!token) return null;
    if (rejected && rejected.token === token && Date.now() < rejected.until) return null;
    rejected = null;
    return token;
  }

  /** Drops what was captured during another user's session: it must not travel with this token. */
  function dropForeign(token) {
    const owner = identityOf(token);
    queue.slice().forEach((item) => {
      const otherOwner = item.owner !== null && owner !== null && item.owner !== owner;
      const otherUser = item.user !== null && lastUser !== null && item.user !== lastUser;
      if (otherOwner || otherUser) {
        remove(item);
        log('dropped: captured in another session', item.id);
      }
    });
  }

  /** Applies the API's answer. The item may be gone already (sent twice, or evicted). */
  function settle(item, status, token) {
    if (status === 'ok' || status === 'drop') {
      remove(item);
      if (status === 'drop') log('dropped by API', item.id);
    } else if (status === 'auth') {
      rejected = { token, until: Date.now() + AUTH_PAUSE_MS };
      log('token rejected; holding', queue.length, 'event(s) until it changes');
    }
  }

  /** Page or app going away: sends everything at once. What fails stays queued. */
  function flushNow(token) {
    let budget = KEEPALIVE_BYTES;
    // Errors first: they are the ones that must fit in the keepalive quota.
    const pending = queue.filter((item) => !item.leaving);
    const ordered = pending.filter((item) => item.critical).concat(pending.filter((item) => !item.critical));

    return Promise.all(ordered.map((item) => {
      const bytes = byteLength(item.body);
      const keepalive = bytes <= budget;
      if (keepalive) budget -= bytes;
      item.leaving = true;
      return post(item, token, keepalive).then((status) => {
        item.leaving = false;
        settle(item, status, token);
      });
    })).then(() => {
      if (queue.length) schedule();
    });
  }

  /**
   * Sends queued events one by one.
   * @param {boolean} [immediate] page is going away: fire everything without waiting.
   */
  function flush(immediate = false) {
    if (!nativeFetch || !queue.length) return undefined;

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      schedule();
      return undefined;
    }

    const token = usableToken();
    if (!token) {
      log('no valid session token yet; holding', queue.length, 'event(s)');
      schedule();
      return undefined;
    }

    dropForeign(token);
    if (immediate) return flushNow(token);
    if (sending) return undefined;

    const item = queue.find((candidate) => !candidate.leaving);
    if (!item) return undefined;

    sending = true;
    item.sending = true;
    post(item, token, false).then((status) => {
      sending = false;
      item.sending = false;
      settle(item, status, token);

      if (status === 'auth') {
        schedule();
        return;
      }
      if (status === 'retry' && queue.indexOf(item) !== -1) {
        item.attempts += 1;
        if (item.attempts <= cfg.maxRetries) {
          schedule(cfg.retryBaseMs * 2 ** (item.attempts - 1));
          return;
        }
        remove(item);
        log('gave up after retries', item.id);
      }
      if (queue.length) flush();
    });
    return undefined;
  }

  /** Makes room without touching what is being sent: oldest non-error first, then the oldest. */
  function trim() {
    while (queue.length > cfg.maxQueue) {
      const idle = queue.filter((item) => !item.sending && !item.leaving);
      const victim = idle.find((item) => !item.critical) || idle[0];
      if (!victim) return;
      remove(victim);
      log('queue full; dropped', victim.id);
    }
  }

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('pagehide', () => flush(true));
    if (typeof document !== 'undefined') {
      window.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') flush(true);
      });
    }
  }

  return {
    name: 'http',
    send(event) {
      if (!nativeFetch) return;
      const payload = toCrudPayload(event, cfg);
      lastOwner = identityOf(currentToken()) || lastOwner;
      lastUser = userId(event.user) || lastUser;
      queue.push({
        id: payload.event_id,
        body: JSON.stringify(payload),
        critical: event.level === 'error' || event.level === 'fatal',
        attempts: 0,
        // Null only before the first login of this page: those go with whoever signs in.
        owner: lastOwner,
        user: lastUser,
        sending: false,
        leaving: false,
      });
      trim();
      schedule();
    },
    /** Called by the client on setUser(). */
    setUser(user) {
      lastUser = userId(user) || lastUser;
    },
    flush,
  };
}
