import { DataSource } from 'typeorm';
import {
  assertPasswordHashesMoved,
  LEGACY_PASSWORD_COLUMN_PRESENT,
} from './legacy-password-column';

/**
 * The guard that stands between `synchronize: true` and a dev database that is
 * one migration behind. Without it the first `start:dev` after pulling the
 * identities change drops `users.password_hash` — and every hash in it —
 * because the entity no longer maps that column.
 */
describe('assertPasswordHashesMoved', () => {
  const dataSourceReporting = (present: number) => {
    const query = jest.fn().mockResolvedValue([{ present }]);

    return { query, dataSource: { query } as unknown as DataSource };
  };

  it('refuses to go on while the legacy column is there', async () => {
    await expect(
      assertPasswordHashesMoved(dataSourceReporting(1).dataSource),
    ).rejects.toThrow(LEGACY_PASSWORD_COLUMN_PRESENT);
  });

  it('names the command that fixes it, since the data loss is silent', async () => {
    // The symptom of getting this wrong is a correct password being refused
    // with nothing in the log, so the message has to carry the remedy.
    await expect(
      assertPasswordHashesMoved(dataSourceReporting(1).dataSource),
    ).rejects.toThrow(/pnpm backfill-identities/);
  });

  it('passes once the column is gone', async () => {
    await expect(
      assertPasswordHashesMoved(dataSourceReporting(0).dataSource),
    ).resolves.toBeUndefined();
  });

  it('asks the database it is given, not a cached answer', async () => {
    const { query, dataSource } = dataSourceReporting(0);

    await assertPasswordHashesMoved(dataSource);

    expect(query).toHaveBeenCalledWith(expect.any(String), [
      'users',
      'password_hash',
    ]);
  });
});
