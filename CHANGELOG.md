# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- `extra.repeated` reports how many times an event was repeated within its window (60 seconds at first).
- `identity` option for the HTTP transport, for session tokens that are not JWTs.
- `data-corewatch` attribute to name an element in click breadcrumbs.
- Transports can implement `setUser(user)`.

### Changed

- Scrubbing covers `message`, `exception` and `context`, and masks sensitive values inside texts, URLs and JSON strings, not only under sensitive keys. `user.id` and `user.username` are kept.
- The default deny list has more credential and personal data keys, in English and Spanish. Keys are compared without accents or separators.
- URLs are sent without query string or fragment (hash routes are kept).
- The result of `beforeSend` is scrubbed too.
- Click breadcrumbs no longer include the element's text, and touch breadcrumbs use `testID`/`nativeID` instead of accessibility labels. Digits in element names become `*`.
- The Redux integration masks the payload of actions whose type or field names a secret.
- `sampleRate` no longer applies to errors and fatals.
- Phone numbers without country code are masked in texts. Other 10-digit numbers look the same and are masked too, except timestamps, decimals, amounts with `$` and dated build numbers.
- Events are repeats only within 60 seconds and with the same extra data, ids aside; `status` and `code` values still count. While an event keeps coming back the window doubles, up to 10 minutes.
- Masking changes `exception.value` and `message`, which take part in how issues are grouped: some known issues will appear once as new after upgrading. Review alerts on new issues before you upgrade.
- `setUser()` with a different user clears the breadcrumbs, and the tags and extra data set since the previous sign-in.

### Fixed

- The HTTP transport keeps events queued until the API answers, also when the queue is full or the page is hidden during a request.
- After a `401` or `403`, the HTTP transport waits for a new token instead of dropping events.
- The HTTP transport sends events only within the session they were captured in.
- When the queue is full, errors are kept over lower levels.
- `fetch(new URL(...))` breadcrumbs include the URL.
- `ignoreErrors` works with expressions that have the `g` or `y` flag.
- Options passed as `undefined` keep their default value, and only `sanitize: false` turns scrubbing off.
- `maxQueue` and `maxBreadcrumbs` fall back to their default when they are not valid numbers.
- Entries of `denyKeys` match whatever their case.
- Long error messages no longer slow down stack parsing, and their lines are not read as frames.
- The Redux state is removed from events when `stateTransformer` returns `undefined` or fails.
- Dates and errors inside `extra` are no longer sent as `{}`.

## [0.3.0] - 2026-11-04

### Changed

- The HTTP transport sends events to `/marketplace/apps/tools/services/corewatch/events` by default (was `/private/thirds/corewatch_events`). Set `path` or `url` to use another endpoint.

## [0.2.0] - 2026-10-14

### Added

- **React Native and Expo support.** Metro resolves `@dynamicore/corewatch` to the native entry (also available as `@dynamicore/corewatch/native`):
  - uncaught errors through `ErrorUtils` (fatal crashes wait up to `fatalFlushTimeoutMs` for delivery) and unhandled rejections through Hermes or `promise/rejection-tracking`;
  - context with OS, device, screen, JS engine, app name/version/build (from `init({ app })`, `expo-application` or `expo-constants`) and the current route;
  - `wrap(App)` with touch breadcrumbs and a root `ErrorBoundary`, `registerNavigationContainer()` for React Navigation and Expo Router, `AppState` lifecycle breadcrumbs;
  - native `ErrorBoundary` / `withErrorBoundary` with a `View`/`Text`/`Pressable` fallback.
- `flush()` sends queued events on demand.
- Console transport options `styled` and `grouped` (plain, one-line output for React Native and Node).

### Fixed

- Hermes frames no longer keep the `address at` prefix.
- Errors passed to `console.warn`/`console.error` keep their message in breadcrumbs instead of `{}`.
- `@dynamicore/corewatch/react` and `@dynamicore/corewatch/core` now resolve in bundlers that ignore `exports`, such as webpack 4 (Create React App 4).

## [0.1.0] - 2026-10-12

First public version.

### Added

- `init()` with project, environment, release, sampling, `ignoreErrors`, `beforeSend` and duplicate suppression.
- Automatic capture of uncaught errors, unhandled rejections and failed resources.
- Automatic breadcrumbs for clicks, navigation, `fetch`, XHR and console warnings.
- PII and secret scrubbing with a configurable deny list, including CURP, RFC and CLABE.
- React bindings: `ErrorBoundary`, `withErrorBoundary`, `useCaptureError` (also at `@dynamicore/corewatch/react`).
- Redux enhancer for action breadcrumbs and state context.
- Console transport and DynamiCore HTTP transport (queue, retries, session wait, keepalive flush).
- Platform-agnostic core with a platform adapter contract (`@dynamicore/corewatch/core`).
- ES module and CommonJS builds with TypeScript declarations.

### Fixed

- Objects referenced twice in an event are no longer replaced by `"[Circular]"`.
- iPhone and iPad are reported as iOS instead of macOS.
- The capture mechanism is no longer duplicated inside `event.extra`.

[Unreleased]: https://github.com/fintcore/corewatch/compare/v0.3.0...HEAD
[0.3.0]: https://github.com/fintcore/corewatch/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/fintcore/corewatch/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/fintcore/corewatch/releases/tag/v0.1.0
