import dataSource from '../config/data-source';
import { AuthIdentities1796596117179 } from '../migrations/1796596117179-AuthIdentities';

/**
 * Moves `users.password_hash` into `auth_identities` on a database that
 * **migrations do not manage** — which means a development database.
 *
 * Why this exists. Development boots with `synchronize: true`, so the schema is
 * rewritten to match the entities on every start and the `migrations` table
 * stays empty. `users.password_hash` is gone from the entity in this change, so
 * the first `pnpm start:dev` after pulling it would have TypeORM **drop that
 * column** — and the hashes with it — before anything had a chance to copy
 * them. The accounts survive; their passwords do not, and the symptom is a
 * correct password being refused with no error anywhere.
 *
 *     pnpm backfill-identities    # once, BEFORE the first start:dev
 *     pnpm start:dev
 *
 * It runs the production migration's own `up()` rather than a second copy of
 * the SQL, so there is one definition of what this move is. That is safe to run
 * twice — every step is conditional — and safe to run on a database that has
 * already been migrated properly, where it finds nothing to do.
 *
 * Production does not use this: `migrationsRun: true` applies the same
 * migration at boot, in order, and records it.
 */
async function main() {
  await dataSource.initialize();
  const queryRunner = dataSource.createQueryRunner();

  try {
    const [{ users }] = (await queryRunner.query(
      'SELECT COUNT(*) AS users FROM `users`',
    )) as [{ users: number }];

    await new AuthIdentities1796596117179().up(queryRunner);

    const [{ identities }] = (await queryRunner.query(
      "SELECT COUNT(*) AS identities FROM `auth_identities` WHERE `provider` = 'PASSWORD'",
    )) as [{ identities: number }];

    console.log(
      `auth_identities holds ${identities} password identit${
        Number(identities) === 1 ? 'y' : 'ies'
      } for ${users} user${Number(users) === 1 ? '' : 's'}. ` +
        'Safe to start the app.',
    );
  } catch (error) {
    console.error(
      error instanceof Error ? error.message : String(error),
      '\n\nNothing was dropped. On a development database with no password ' +
        'hashes left to move, the quickest honest fix is to recreate it ' +
        '(DROP DATABASE / CREATE DATABASE) and sign up again — the accounts ' +
        'there are not worth protecting. On any database that matters, ' +
        'restore from a backup instead.',
    );
    process.exitCode = 1;
  } finally {
    await queryRunner.release();
    await dataSource.destroy();
  }
}

void main();
