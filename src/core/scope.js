/**
 * Mutable state shared across the app lifetime: user, tags, extra data and the
 * breadcrumb trail. One scope per client (Sentry-style global scope, minus the
 * hub/child-scope machinery — intentionally simple).
 */

export function createScope(limit = 50) {
  const maxBreadcrumbs = limit >= 0 ? limit : 50; // also rejects NaN
  let user = null;
  const tags = {};
  const extra = {};
  const breadcrumbs = [];
  // Tags and extra set while a user is known belong to that user; earlier ones, to the app.
  const ownedTags = new Set();
  const ownedExtra = new Set();

  const own = (keys, key) => (user ? keys.add(key) : keys.delete(key));

  return {
    setUser(next) {
      user = next || null;
    },
    getUser() {
      return user;
    },
    setTag(key, value) {
      tags[key] = value;
      own(ownedTags, key);
    },
    setExtra(key, value) {
      if (value === undefined) delete extra[key];
      else extra[key] = value;
      own(ownedExtra, key);
    },
    addBreadcrumb(crumb) {
      breadcrumbs.push({
        timestamp: new Date().toISOString(),
        category: 'default',
        level: 'info',
        ...crumb,
      });
      // Ring buffer: keep only the most recent N.
      while (breadcrumbs.length > maxBreadcrumbs) breadcrumbs.shift();
    },
    getBreadcrumbs() {
      return breadcrumbs.slice();
    },
    clearBreadcrumbs() {
      breadcrumbs.length = 0;
    },
    /** Forgets what was recorded for the current user. */
    endSession() {
      breadcrumbs.length = 0;
      ownedTags.forEach((key) => delete tags[key]);
      ownedExtra.forEach((key) => delete extra[key]);
      ownedTags.clear();
      ownedExtra.clear();
    },
    snapshot() {
      return {
        user,
        tags: {
          ...tags, 
        },
        extra: {
          ...extra, 
        },
        breadcrumbs: breadcrumbs.slice(),
      };
    },
  };
}
