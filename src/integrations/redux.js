/**
 * Redux store enhancer (Sentry.createReduxEnhancer parity).
 *
 *   import { createReduxEnhancer } from '@dynamicore/corewatch';
 *   const enhancers = [middlewareEnhancer, createReduxEnhancer()];
 *   const store = createStore(rootReducer, compose(...enhancers));
 *
 * Records each dispatched action as a breadcrumb and (optionally) attaches the
 * latest state to captured events. State/actions run through the same PII
 * scrubbing as everything else before an event is sent.
 */

import { addBreadcrumb, getClient, setExtra } from '../core/hub.js';
import { createKeyMatcher } from '../core/sanitize.js';
import { MASK } from '../core/scrub.js';

/**
 * In `{ type: 'auth/setToken', payload: 'abc' }` no key says the value is a secret:
 * the action type (or the form field in `meta`) does.
 */
function maskPayload(action, isSensitive) {
  if (!action || typeof action !== 'object') return action;
  const { type, meta } = action;
  const names = [type, action.field, action.name, meta && meta.field, meta && meta.name];
  if (!names.some((name) => typeof name === 'string' && isSensitive(name.slice(0, 200)))) return action;

  const mask = (value) => (value === null || value === undefined || typeof value === 'object' ? value : MASK);
  const out = { ...action };
  if ('payload' in out) out.payload = mask(out.payload);
  if ('value' in out) out.value = mask(out.value);
  // Redux Toolkit thunks keep their argument here.
  if (meta && typeof meta === 'object' && 'arg' in meta) out.meta = { ...meta, arg: mask(meta.arg) };
  return out;
}

export function createReduxEnhancer(options = {}) {
  const cfg = {
    actionBreadcrumbs: true,
    attachState: true,
    // Hooks to trim/redact before anything is recorded.
    actionTransformer: (action) => action,
    stateTransformer: (state) => state,
    ...options,
  };

  let matcher = null;
  let matcherClient = null;
  function scrub(action) {
    const client = getClient();
    if (!client || !client.config || client.config.sanitize === false) return action;
    if (matcherClient !== client) {
      matcherClient = client;
      matcher = createKeyMatcher(client.config.denyKeys);
    }
    return maskPayload(action, matcher);
  }

  return (next) => (reducer, initialState) => {
    function enhancedReducer(state, action) {
      const newState = reducer(state, action);

      try {
        if (cfg.actionBreadcrumbs && action && action.type) {
          const transformed = cfg.actionTransformer(action);
          addBreadcrumb({
            category: 'redux.action',
            level: 'info',
            message: String(action.type),
            data: scrub(transformed) || undefined,
          });
        }

      } catch (_) {
        /* never break the reducer chain */
      }

      if (cfg.attachState) {
        let transformed;
        try {
          transformed = cfg.stateTransformer(newState);
        } catch (_) {
          /* no state is better than an old one */
        }
        // undefined removes the previous state (it could belong to another user).
        if (getClient()) setExtra('redux.state', transformed);
      }

      return newState;
    }

    return next(enhancedReducer, initialState);
  };
}
