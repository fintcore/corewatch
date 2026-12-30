/**
 * Collapses repeated events (an error thrown inside a render loop, or the same
 * rejection bubbling twice). The first one is sent; the rest of the window is
 * counted and reported once through `onRepeat`, so nothing disappears silently.
 * While the same event keeps coming back, each window lasts twice as long as the last.
 */

const RING_SIZE = 30;
const WINDOW_MS = 60000;
const MAX_WINDOW_MS = 600000;
// The same event with ever-changing extra data (a counter, a date) must not flood the transports.
const MAX_VARIANTS = 5;
// A word with a digit is an id, a date, an amount or a token: it does not make another event.
const ID_RE = /[A-Za-z0-9_-]*\d[A-Za-z0-9_-]*/g;
// Fields whose number says what failed: a 403 and a 500 are different events.
const RESULT_KEY_RE = /^(?:(?:http|response)?status(?:code)?|(?:error|err)?code)$/i;

/** Short hash of the capture's own extra data, without its ids; bounded so big objects stay cheap. */
function hashExtra(extra) {
  let hash = 5381;
  let nodes = 0;
  const add = (text) => {
    for (let i = 0; i < text.length && i < 256; i += 1) hash = (hash * 33 + text.charCodeAt(i)) % 4294967296;
  };
  const walk = (value, depth, key) => {
    nodes += 1;
    if (nodes > 200) return;
    if (value === null || typeof value !== 'object') {
      const text = String(value).slice(0, 256);
      const isResult = key !== undefined && RESULT_KEY_RE.test(key.slice(0, 32).replace(/[_-]/g, ''));
      // Same text for 403 and "403".
      if (isResult) add(`result:${text};`);
      else add(`${typeof value}:${typeof value === 'number' ? '#' : text.replace(ID_RE, '#')};`);
      return;
    }
    if (depth > 3) return;
    Object.keys(value).forEach((name) => {
      add(`${name.slice(0, 256).replace(ID_RE, '#')}=`);
      walk(value[name], depth + 1, name);
    });
  };
  try {
    if (extra) walk(extra, 0);
  } catch (_) {
    /* hostile getter: what was read so far is enough */
  }
  return hash.toString(36);
}

/**
 * @param {object} [options]
 * @param {number} [options.windowMs]  first window
 * @param {number} [options.maxWindowMs]  limit when the event keeps repeating
 * @param {(event: object, repeated: object) => void} [options.onRepeat] gets the last
 *   repeated event and { occurrences, firstEventId, firstSeen, lastSeen } when a window closes
 */
export function createDeduper({ windowMs = WINDOW_MS, maxWindowMs = MAX_WINDOW_MS, onRepeat } = {}) {
  const entries = new Map(); // key -> { base, windowMs, firstEventId, firstAt, lastAt, count, last }
  const streaks = new Map(); // base -> { windowMs, lastAt }: its last closed window
  const reported = new WeakMap(); // Error object -> key
  let timer = null;

  function signature(event) {
    const ex = event.exception || {};
    const topFrames = (ex.stack || [])
      .slice(0, 3)
      .map((f) => `${f.function}@${f.filename}:${f.lineno}`)
      .join('|');
    return JSON.stringify([event.level, ex.type, ex.value, event.message, topFrames]);
  }

  const expired = (entry, now) => now < entry.firstAt || now - entry.firstAt >= entry.windowMs;

  /** Longer each time the event comes back; the first one again after `maxWindowMs` without it. */
  function nextWindow(base, now) {
    const streak = streaks.get(base);
    if (!streak) return windowMs;
    if (now >= streak.lastAt && now - streak.lastAt < maxWindowMs) return Math.min(streak.windowMs * 2, Math.max(windowMs, maxWindowMs));
    streaks.delete(base);
    return windowMs;
  }

  function close(key) {
    const entry = entries.get(key);
    entries.delete(key);
    if (!entry) return;
    if (expired(entry, Date.now())) {
      streaks.delete(entry.base);
      streaks.set(entry.base, { windowMs: entry.windowMs, lastAt: entry.lastAt });
      if (streaks.size > RING_SIZE) streaks.delete(streaks.keys().next().value);
    }
    if (!entry.count) return;
    if (typeof onRepeat !== 'function') return;
    onRepeat(entry.last, {
      occurrences: entry.count + 1,
      firstEventId: entry.firstEventId,
      firstSeen: new Date(entry.firstAt).toISOString(),
      lastSeen: new Date(entry.lastAt).toISOString(),
    });
  }

  function arm() {
    if (timer || typeof onRepeat !== 'function' || typeof setTimeout === 'undefined') return;
    const now = Date.now();
    let next = Infinity;
    entries.forEach((entry) => {
      if (entry.count) next = Math.min(next, Math.min(entry.firstAt, now) + entry.windowMs);
    });
    if (next === Infinity) return;
    timer = setTimeout(() => {
      timer = null;
      const at = Date.now();
      Array.from(entries.keys()).forEach((key) => {
        if (expired(entries.get(key), at)) close(key);
      });
      arm();
    }, Math.max(0, next - now));
    // Node: a pending count must not keep the process alive.
    if (timer && typeof timer.unref === 'function') timer.unref();
  }

  function repeat(entry, event, now) {
    entry.count += 1;
    entry.lastAt = now;
    entry.last = event;
    arm();
    return true;
  }

  return {
    /**
     * @param {object} event
     * @param {object} [source]
     * @param {*} [source.error]  original thrown value: the same object is the same occurrence
     * @param {object} [source.extra]  extra data given to this capture (not the scope's)
     */
    isDuplicate(event, { error, extra } = {}) {
      const now = Date.now();
      const isObject = error !== null && typeof error === 'object';

      const known = isObject ? entries.get(reported.get(error)) : null;
      if (known && !expired(known, now)) return repeat(known, event, now);

      const base = signature(event);
      const key = `${base}#${hashExtra(extra)}`;
      const same = entries.get(key);
      if (same && !expired(same, now)) {
        if (isObject) reported.set(error, key);
        return repeat(same, event, now);
      }
      if (same) close(key);

      const variants = Array.from(entries.values()).filter((entry) => entry.base === base && !expired(entry, now));
      if (variants.length >= MAX_VARIANTS) return repeat(variants[variants.length - 1], event, now);

      entries.set(key, { base, windowMs: nextWindow(base, now), firstEventId: event.eventId, firstAt: now, lastAt: now, count: 0, last: null });
      if (isObject) reported.set(error, key);
      while (entries.size > RING_SIZE) close(entries.keys().next().value);
      return false;
    },

    /** Reports pending counts now (the page is going away, or the user changed). */
    flush() {
      if (timer) clearTimeout(timer);
      timer = null;
      Array.from(entries.keys()).forEach((key) => {
        if (entries.get(key).count) close(key);
      });
    },
  };
}
