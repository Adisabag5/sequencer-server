import { DataSource, DataSourceOptions } from 'typeorm';
import { assertPasswordHashesMoved } from './legacy-password-column';

/**
 * Builds the app's DataSource, with the legacy-schema check in the one place
 * it can run.
 *
 * Nest's default factory is `new DataSource(options).initialize()`, and
 * `initialize()` is where `synchronize` rewrites the schema. That leaves
 * nowhere to stand between connecting and the rewrite — which is exactly where
 * the check has to run, because the rewrite is what would drop
 * `users.password_hash` on a dev database that is one migration behind. So the
 * connect happens with `synchronize` off, the database is inspected, and only
 * then is the rewrite asked for explicitly.
 *
 * Whatever fails after `initialize()`, the pool is destroyed before the error
 * leaves here. `TypeOrmModule` retries a failing factory (ten attempts by
 * default), so a throw that walked out holding an open pool would leak one per
 * attempt — each with its own connections — against a database that is already
 * in a state the app refuses to serve. The destroy's own failure is swallowed
 * deliberately: the reason the boot is being refused is the error worth
 * reporting, and replacing it with "could not close the pool" would hide the
 * message that names the fix.
 */
export async function createDataSource(
  options: DataSourceOptions,
): Promise<DataSource> {
  const dataSource = new DataSource({ ...options, synchronize: false });

  await dataSource.initialize();

  try {
    await assertPasswordHashesMoved(dataSource);

    if (options.synchronize) await dataSource.synchronize();
  } catch (error) {
    await dataSource.destroy().catch(() => undefined);
    throw error;
  }

  return dataSource;
}
