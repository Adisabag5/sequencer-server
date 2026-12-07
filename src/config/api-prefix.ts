/**
 * Every server route is mounted under this prefix. It lives in its own file so
 * main.ts and the refresh cookie's Path cannot drift apart — a cookie scoped to
 * the wrong path is sent on no request at all, and the failure looks like a
 * broken session rather than a broken path.
 */
export const API_PREFIX = 'api';

/**
 * The current API version. URI versioning, so this is a path segment and not a
 * header: `/api/v1/beats` is self-describing in a log, a bug report and a curl
 * command, which is worth more here than the elegance of the alternatives.
 *
 * It lives beside API_PREFIX for exactly the same reason the prefix does. The
 * refresh cookie's Path is `/api/v1/auth`, so the version is now half of that
 * path — spelling it out in cookies.ts would be a second source of truth for
 * one string, and the two drifting apart fails as silently as the prefix would.
 */
export const API_VERSION = '1';

/** The `v` in `/api/v1`, which is also Nest's default URI version prefix. */
export const API_VERSION_PREFIX = 'v';

/**
 * `api/v1` — where a versioned route actually sits. No leading slash, matching
 * API_PREFIX, because setGlobalPrefix and Nest's route paths both want it that
 * way and one of the two conventions has to win.
 */
export const API_VERSIONED_PREFIX = `${API_PREFIX}/${API_VERSION_PREFIX}${API_VERSION}`;
