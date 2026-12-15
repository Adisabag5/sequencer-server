import { DataSource } from 'typeorm';

/**
 * Where password hashes used to live, before `auth_identities`.
 */
const LEGACY_TABLE = 'users';
const LEGACY_COLUMN = 'password_hash';

export const LEGACY_PASSWORD_COLUMN_PRESENT =
  `This database still has \`${LEGACY_TABLE}.${LEGACY_COLUMN}\`, so the move ` +
  `of password hashes into \`auth_identities\` has not run here yet. ` +
  `\`synchronize\` would drop that column — and every hash in it — because the ` +
  `entity no longer maps it, leaving accounts that exist with passwords that ` +
  `are gone, and the only symptom is a correct password being refused.\n\n` +
  `Run \`pnpm backfill-identities\` once, then start again. It is safe to run ` +
  `twice and finds nothing to do on a database that was migrated properly.`;

/**
 * Refuses to boot while the legacy password column is still there.
 *
 * This exists because `synchronize: true` is not a no-op on a database that is
 * one migration behind: it rewrites the schema to match the entities, and
 * `users.password_hash` is no longer on the entity, so the first
 * `pnpm start:dev` after pulling the identities change would **drop the column
 * and the hashes with it** before anything copied them. The accounts survive
 * and their credentials do not, which is unrecoverable without a backup that a
 * dev database does not have.
 *
 * CLAUDE.md asks for `pnpm backfill-identities` to be run first. Asking is not
 * a safeguard — a forgotten step destroys data silently — so the check is here,
 * where it runs before the schema is touched at all.
 *
 * Production reaches this with the column already gone: `migrationsRun` applies
 * the same migration during `initialize()`, which happens first. If it ever
 * does not, failing the boot is still the right answer.
 */
export async function assertPasswordHashesMoved(
  dataSource: DataSource,
): Promise<void> {
  const [{ present }] = await dataSource.query<{ present: number }[]>(
    `SELECT COUNT(*) AS present
       FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = ?
        AND COLUMN_NAME = ?`,
    [LEGACY_TABLE, LEGACY_COLUMN],
  );

  if (Number(present) > 0) throw new Error(LEGACY_PASSWORD_COLUMN_PRESENT);
}
