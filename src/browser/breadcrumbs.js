/**
 * Auto-breadcrumbs: the trail of events that happened before an error.
 * Each installer monkey-patches a browser API defensively and records a
 * breadcrumb. Breadcrumbs never become events themselves, so there's no
 * capture loop.
 */

import { createKeyMatcher, sanitize } from '../core/sanitize.js';
import { MASK, cleanText, cleanUrl, maskDigits } from '../core/scrub.js';

const flags = {
  console: false,
  fetch: false,
  xhr: false,
  dom: false,
  history: false,
};

/* ------------------------------------------------------------------ console */
export function installConsoleBreadcrumbs(client) {
  if (flags.console || typeof console === 'undefined') return;
  flags.console = true;

  /* eslint-disable no-console */
  ['warn', 'error'].forEach((level) => {
    const original = console[level];
    if (typeof original !== 'function') return;
    console[level] = function patched(...args) {
      try {
        client.addBreadcrumb({
          category: 'console',
          level: level === 'warn' ? 'warning' : 'error',
          message: describeArgs(client, args).slice(0, 500),
        });
      } catch (_) {
        /* noop */
      }
      return original.apply(this, args);
    };
  });
  /* eslint-enable no-console */
}

const scrubs = (client) => !(client.config && client.config.sanitize === false);

/** Objects are scrubbed while they still have keys; as text they would only have values. */
function describeArgs(client, args) {
  if (!scrubs(client)) return args.map(safeString).join(' ');

  const denyKeys = client.config && client.config.denyKeys;
  const isSensitive = createKeyMatcher(denyKeys);
  const text = args.map((arg, i) => {
    // console.error('password', value)
    const label = args[i - 1];
    if (typeof label === 'string' && /^\s*[\w-]{1,40}\s*[:=]?\s*$/.test(label) && isSensitive(label)) return MASK;
    if (arg instanceof Error) return safeString(arg);
    return safeString(sanitize(arg, denyKeys));
  }).join(' ');
  return cleanText(text, isSensitive);
}

/** What fetch() and XHR accept as a URL: string, URL or Request. */
function describeUrl(client, input) {
  try {
    const url = typeof input === 'string' ? input : String((input && (input.url || input.href)) || input || '');
    return scrubs(client) ? cleanUrl(url) : url;
  } catch (_) {
    return '';
  }
}

/* -------------------------------------------------------------------- fetch */
export function installFetchBreadcrumbs(client) {
  if (flags.fetch || typeof window === 'undefined' || !window.fetch) return;
  flags.fetch = true;

  const original = window.fetch;
  window.fetch = function patched(input, init) {
    const method = (init && init.method) || (input && input.method) || 'GET';
    const url = describeUrl(client, input);
    const start = Date.now();

    return original.apply(this, arguments).then(
      (res) => {
        record(client, method, url, res.status, Date.now() - start);
        return res;
      },
      (err) => {
        record(client, method, url, 0, Date.now() - start, true);
        throw err;
      },
    );
  };
}

/* ---------------------------------------------------------------------- xhr */
export function installXhrBreadcrumbs(client) {
  if (flags.xhr || typeof XMLHttpRequest === 'undefined') return;
  flags.xhr = true;

  const proto = XMLHttpRequest.prototype;
  const { open } = proto;
  const { send } = proto;

  proto.open = function patchedOpen(method, url) {
    this.__et = {
      method,
      url,
      start: 0, 
    };
    return open.apply(this, arguments);
  };

  proto.send = function patchedSend() {
    const meta = this.__et;
    if (meta) {
      meta.start = Date.now();
      this.addEventListener('loadend', () => {
        record(client, meta.method, describeUrl(client, meta.url), this.status, Date.now() - meta.start, this.status === 0);
      });
    }
    return send.apply(this, arguments);
  };
}

function record(client, method, url, status, durationMs, failed) {
  try {
    client.addBreadcrumb({
      category: 'http',
      level: failed || status >= 500 ? 'error' : status >= 400 ? 'warning' : 'info',
      message: `${String(method).toUpperCase()} ${url} → ${failed ? 'failed' : status}`,
      data: {
        method,
        url,
        status,
        durationMs, 
      },
    });
  } catch (_) {
    /* noop */
  }
}

/* ---------------------------------------------------------------------- dom */
export function installDomBreadcrumbs(client) {
  if (flags.dom || typeof document === 'undefined') return;
  flags.dom = true;

  document.addEventListener(
    'click',
    (e) => {
      try {
        client.addBreadcrumb({
          category: 'ui.click',
          level: 'info',
          message: describeElement(e.target),
        });
      } catch (_) {
        /* noop */
      }
    },
    true,
  );
}

/**
 * Developer-written attributes only. The visible text is never recorded: in a
 * table or a list it is customer data. Add `data-corewatch="Pay"` to name an element.
 */
function describeElement(el) {
  if (!el || !el.tagName) return 'unknown';
  const tag = el.tagName.toLowerCase();
  const id = el.id && typeof el.id === 'string' ? `#${maskDigits(el.id.slice(0, 80))}` : '';
  const cls = el.className && typeof el.className === 'string'
    ? `.${maskDigits(el.className.trim().split(/\s+/).slice(0, 2).join('.').slice(0, 80))}`
    : '';
  const named = typeof el.closest === 'function' ? el.closest('[data-corewatch]') : null;
  const label = named ? String(named.getAttribute('data-corewatch') || '').slice(0, 40) : '';
  return `${tag}${id}${cls}${label ? ` "${label}"` : ''}`;
}

/* ------------------------------------------------------------------ history */
export function installHistoryBreadcrumbs(client) {
  if (flags.history || typeof window === 'undefined' || !window.history) return;
  flags.history = true;

  const push = window.history.pushState;
  const replace = window.history.replaceState;

  function crumb(target) {
    try {
      const to = describeUrl(client, target);
      client.addBreadcrumb({
        category: 'navigation',
        level: 'info',
        message: `→ ${to}`,
        data: {
          to, 
        },
      });
    } catch (_) {
      /* noop */
    }
  }

  if (typeof push === 'function') {
    window.history.pushState = function patched(state, title, url) {
      if (url) crumb(url);
      return push.apply(this, arguments);
    };
  }
  if (typeof replace === 'function') {
    window.history.replaceState = function patched(state, title, url) {
      if (url) crumb(url);
      return replace.apply(this, arguments);
    };
  }
  window.addEventListener('popstate', () => crumb(window.location ? window.location.href : ''));
}

function safeString(v) {
  try {
    if (typeof v === 'string') return v;
    // JSON.stringify(new Error('x')) is "{}": keep what identifies the error.
    if (v instanceof Error) return `${v.name || 'Error'}: ${v.message}`;
    return JSON.stringify(v);
  } catch (_) {
    return String(v);
  }
}

/** Install all enabled breadcrumb integrations. */
export function installBreadcrumbs(client, opts = {}) {
  if (opts.console !== false) installConsoleBreadcrumbs(client);
  if (opts.fetch !== false) installFetchBreadcrumbs(client);
  if (opts.xhr !== false) installXhrBreadcrumbs(client);
  if (opts.dom !== false) installDomBreadcrumbs(client);
  if (opts.history !== false) installHistoryBreadcrumbs(client);
}
