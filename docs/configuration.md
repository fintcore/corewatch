# Configuration

All options are passed to `init()`. Every option is optional.

```js
init({
  project: 'my-app',
  environment: 'production',
  release: '1.4.2',
  sampleRate: 0.5,
  ignoreErrors: ['ResizeObserver loop', /^ChunkLoadError/],
  beforeSend(event) {
    if (event.extra?.ignore) return null;
    return event;
  },
});
```

## Options

| Option | Type | Default | Description |
|---|---|---|---|
| `project` | `string` | `null` | App or repository name. Normalized to a slug (`'Core Panel'` → `'core-panel'`). Lets one backend group events by app. |
| `environment` | `string` | `'development'` | Deployment environment. |
| `release` | `string` | `null` | Deployed version. Used to tell which deploy introduced an error. |
| `enabled` | `boolean` | `true` | Set to `false` to turn capture off entirely (e.g. in tests). |
| `debug` | `boolean` | `false` | Logs SDK decisions (`[CoreWatch] dropped duplicate`, ...) to the console. |
| `sampleRate` | `number` | `1` | Fraction of `warning`, `info` and `debug` events kept, from `0` to `1`. Errors and fatals are always kept. |
| `ignoreErrors` | `Array<string \| RegExp>` | `[]` | Drops events whose message contains the string or matches the expression. |
| `beforeSend` | `(event) => event \| null` | `null` | Last chance to edit an event. Return `null` to drop it. Runs after scrubbing, and its result is scrubbed again. |
| `maxBreadcrumbs` | `number` | `50` | Size of the breadcrumb ring buffer. |
| `sanitize` | `boolean` | `true` | Scrub sensitive keys and values before sending. See [Privacy](./privacy.md). |
| `denyKeys` | `string[]` | built-in list | Keys to scrub. Replace or extend `DEFAULT_DENY_KEYS`. |
| `user` | `object` | `null` | Initial user, same as calling `setUser()`. |
| `transports` | `Transport[]` | `[console]` | Where events go. See [Transports](./transports.md). |
| `integrations` | `object` | all on | Turn individual integrations off (below). |

`dsn` is accepted and typed but reserved for a future hosted ingest; it has no effect today.

## Integrations

```js
init({
  integrations: {
    globalHandlers: true, // window 'error' and 'unhandledrejection'
    console: true,        // console.warn / console.error as breadcrumbs
    fetch: true,          // fetch requests as breadcrumbs
    xhr: true,            // XMLHttpRequest as breadcrumbs
    dom: true,            // clicks as breadcrumbs
    history: true,        // pushState / replaceState / popstate as breadcrumbs
  },
});
```

Integrations are installed once, inside `init()`. Importing the package has no side effects.

## Processing pipeline

Every capture goes through the same steps, in order:

1. `enabled === false` → dropped.
2. The event is built from the error or message, the configuration, the current scope (user, tags, extra, breadcrumbs) and the runtime context.
3. `ignoreErrors` is applied to `event.message`.
4. `sampleRate` is applied, except to errors and fatals.
5. Repeats are counted instead of sent (see below).
6. The event is scrubbed (if `sanitize` is on). See [Privacy](./privacy.md).
7. `beforeSend` runs, and its result is scrubbed again.
8. The event is handed to every transport. A failing transport never affects the others or your app.

`captureException()` and `captureMessage()` return the `eventId`, or `null` when the event was dropped or counted as a repeat.

### Repeated events

An event is a repeat when, within 60 seconds, another one had the same level, type, value, message, top three frames and `extra` passed to the capture call, or reported the same `Error` object. The first one is sent. When the window closes, one more event with the same message reports the total in `extra.repeated`:

```json
{ "occurrences": 12, "firstEventId": "19b5...", "firstSeen": "2026-12-29T10:00:00.000Z", "lastSeen": "2026-12-29T10:00:41.000Z" }
```

The ids inside `extra` are not compared: numbers, dates and any word with a digit count as equal, so the same `403` for 30 different clients is one event plus its total. Only the first event keeps its `extra`. Different words, such as another endpoint, make another event. The values of `status` and `code` (also `statusCode`, `httpStatus`, `responseStatus` and `errorCode`) are compared as they are, at any level up to four deep: a `403` and a `500` with the same message are two events.

While the same error keeps coming back, each window lasts twice as long as the one before: 1, 2, 4 and 8 minutes, then 10. An error in a loop sends about 7 events in its first 10 minutes and 2 every 10 minutes after that. The window goes back to 60 seconds after 10 minutes without the error.

An event whose `extra` still changes every time is sent at most 5 times per window; the rest are counted.

## Scope

The scope is attached to every event captured after it is set:

```js
import { setUser, setTag, setExtra, addBreadcrumb } from '@dynamicore/corewatch';

setUser({ id: 'u_123', username: 'ana' });
setTag('feature', 'new-checkout');
setExtra('cart', { items: 3 });
addBreadcrumb({ category: 'auth', message: 'Signed in', level: 'info' });
```

Call `setUser(null)` on sign-out: it also clears the breadcrumbs and the tags and extra data set since the sign-in (those set before stay) and keeps queued events from being sent in the next session.
