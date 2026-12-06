/**
 * The shape of an email-verification token, in one place.
 *
 * It sits beside throttle.ts and payload.ts for the same reason those do: these
 * are numbers two files have to agree on, and the agreement is the point.
 */

/**
 * 32 bytes of randomness, base64url-encoded into a 43-character string.
 *
 * base64url rather than hex: the token travels in a URL a person clicks, and
 * hex would make it 64 characters for the same entropy. 32 bytes is far beyond
 * guessable — the route is throttled anyway, but a token that cannot be brute
 * forced does not need to rely on that.
 */
export const VERIFICATION_TOKEN_BYTES = 32;

/**
 * 24 hours. Long enough that a link clicked the next morning still works, short
 * enough that a mailbox read by someone else a week later is not a live key to
 * the account. A resend is one request away, so the cost of expiring is low.
 */
export const VERIFICATION_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
