// Errors that mean "couldn't reach Firebase right now", not "this user isn't
// signed in". A tab waking from sleep, or briefly offline, hits these while
// its Firebase session is still perfectly valid — treating them as a logout
// is what kicked people to the login page until they reloaded.
const TRANSIENT_CODES = new Set([
  'auth/network-request-failed',
  'auth/timeout',
  'auth/internal-error',
  'unavailable',
  'deadline-exceeded',
  'resource-exhausted',
  'aborted',
  'cancelled',
  'firestore/unavailable',
  'firestore/deadline-exceeded',
]);

export const isTransientAuthError = (error: unknown): boolean => {
  if (!error || typeof error !== 'object') return false;
  const { code, message } = error as { code?: unknown; message?: unknown };
  if (typeof code === 'string' && TRANSIENT_CODES.has(code)) return true;
  // Firestore's getDoc without a cache throws this with code 'unavailable',
  // but older SDKs only put it in the message.
  return typeof message === 'string' && /client is offline|network/i.test(message);
};

/** Backoff for retrying the sign-in lookup: 2s, 4s, 8s, 16s, then every 30s. */
export const authRetryDelayMs = (attempt: number): number =>
  Math.min(2000 * 2 ** Math.max(0, attempt), 30_000);
