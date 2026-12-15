/**
 * How an account proves who it is.
 *
 * `PASSWORD` is one provider among several rather than a special case, which is
 * the whole point of the `auth_identities` table: a Google-only user has no
 * password at all, and before this there was nowhere for them to live —
 * `users.password_hash` was NOT NULL.
 *
 * Adding a value here is an enum-column change, so it needs a migration; that is
 * the cost of the column being an enum rather than a varchar, and it buys a
 * database that refuses a provider nobody wrote code for.
 */
export enum AuthProvider {
  PASSWORD = 'PASSWORD',
  GOOGLE = 'GOOGLE',
  APPLE = 'APPLE',
}

/** Everything that is not a password — the providers that carry a subject id. */
export const EXTERNAL_PROVIDERS = [
  AuthProvider.GOOGLE,
  AuthProvider.APPLE,
] as const;
