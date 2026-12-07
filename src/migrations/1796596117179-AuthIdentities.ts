import { MigrationInterface, QueryRunner } from 'typeorm';

// Moves password login behind auth_identities, so "password" becomes one
// provider among several and a Google-only user — who has no password — is
// representable at all. Before this, users.password_hash was NOT NULL and there
// was nowhere for such an account to live.
//
// This is the only migration in the project that moves live credentials. Take a
// verified backup first (ops/backup-db.sh) and practise down() against a
// scratch database: if the backfill is wrong, every user is locked out, and the
// symptom is a correct password being refused.
//
// Hand-written, not generated. migration:generate can create the table and drop
// the column, but it cannot write the INSERT ... SELECT that carries the hashes
// across, and a migration that creates the new shape without moving the data is
// the worst possible version of this change.
//
// **Every step is written to be safe to run again**, because MySQL commits DDL
// as it goes: a CREATE TABLE is not undone by a later failure, whatever
// transaction the migration runner thinks it has opened. Interrupted — a
// timeout, an OOM, a container restarted mid-deploy — the retry would otherwise
// die on `table already exists`, with the hashes still sitting in a column the
// entity no longer maps and the app unable to boot. So the table is created
// only if absent, the FK added only if absent, and the backfill skips users
// that already have an identity. The expensive half (the hash copy) is never
// repeated; the cheap half is idempotent.
export class AuthIdentities1796596117179 implements MigrationInterface {
  name = 'AuthIdentities1796596117179';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await this.createTable(queryRunner);
    await this.addForeignKey(queryRunner);

    // Whether users.password_hash is still there is what says how far a
    // previous attempt got. Gone means the move finished and only the
    // bookkeeping failed.
    if (await this.hasColumn(queryRunner, 'users', 'password_hash')) {
      await this.backfill(queryRunner);
      await this.assertEveryUserHasAnIdentity(queryRunner, true);
      await queryRunner.query(
        `ALTER TABLE \`users\` DROP COLUMN \`password_hash\``,
      );

      return;
    }

    // The source column is gone, so there is nothing left to copy and nothing
    // to verify against. Check the table is not empty of someone, because the
    // one unrecoverable state is "column dropped, rows missing" and it should
    // be named here rather than discovered at the first sign-in.
    await this.assertEveryUserHasAnIdentity(queryRunner, false);
  }

  private createTable(queryRunner: QueryRunner): Promise<unknown> {
    return queryRunner.query(
      `CREATE TABLE IF NOT EXISTS \`auth_identities\` (
         \`id\` bigint NOT NULL AUTO_INCREMENT,
         \`user_id\` bigint NOT NULL,
         \`provider\` enum ('PASSWORD') NOT NULL,
         \`provider_user_id\` varchar(255) NULL,
         \`password_hash\` varchar(255) NULL,
         \`created_at\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
         INDEX \`IDX_auth_identities_user_id\` (\`user_id\`),
         UNIQUE INDEX \`UQ_auth_identities_user_id_provider\` (\`user_id\`, \`provider\`),
         UNIQUE INDEX \`UQ_auth_identities_provider_provider_user_id\` (\`provider\`, \`provider_user_id\`),
         PRIMARY KEY (\`id\`)
       ) ENGINE=InnoDB`,
    );
  }

  /**
   * MySQL has no `ADD CONSTRAINT IF NOT EXISTS`, so this asks first.
   */
  private async addForeignKey(queryRunner: QueryRunner): Promise<void> {
    const [{ present }] = (await queryRunner.query(
      `SELECT COUNT(*) AS present
         FROM information_schema.TABLE_CONSTRAINTS
        WHERE CONSTRAINT_SCHEMA = DATABASE()
          AND TABLE_NAME = 'auth_identities'
          AND CONSTRAINT_NAME = 'FK_auth_identities_user_id'`,
    )) as [{ present: number }];

    if (Number(present) > 0) return;

    await queryRunner.query(
      `ALTER TABLE \`auth_identities\`
         ADD CONSTRAINT \`FK_auth_identities_user_id\`
         FOREIGN KEY (\`user_id\`) REFERENCES \`users\`(\`id\`)
         ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
  }

  /**
   * The move itself.
   *
   * created_at is carried over rather than defaulted, so an identity is as old
   * as the account it came from instead of all of them claiming to have been
   * created the day this ran.
   *
   * provider_user_id stays NULL: a password account is identified by
   * users.email, and the UNIQUE (provider, provider_user_id) index tolerates
   * every password row sharing NULL because MySQL counts NULLs as distinct.
   *
   * The NOT EXISTS is what makes a retry cheap and correct: a user whose hash
   * already came across is skipped, so this neither duplicates rows (the unique
   * index would refuse anyway, failing the whole statement) nor overwrites a
   * hash that may since have been changed through the app.
   */
  private backfill(queryRunner: QueryRunner): Promise<unknown> {
    return queryRunner.query(
      `INSERT INTO \`auth_identities\`
         (\`user_id\`, \`provider\`, \`provider_user_id\`, \`password_hash\`, \`created_at\`)
       SELECT u.\`id\`, 'PASSWORD', NULL, u.\`password_hash\`, u.\`created_at\`
         FROM \`users\` u
        WHERE NOT EXISTS (
                SELECT 1 FROM \`auth_identities\` ai
                 WHERE ai.\`user_id\` = u.\`id\`
                   AND ai.\`provider\` = 'PASSWORD')`,
    );
  }

  /**
   * Refuse to go on unless every account made it across. Cheap, and the
   * alternative is discovering a short backfill after the source is gone.
   */
  private async assertEveryUserHasAnIdentity(
    queryRunner: QueryRunner,
    sourceStillPresent: boolean,
  ): Promise<void> {
    const [{ missing }] = (await queryRunner.query(
      `SELECT COUNT(*) AS missing
         FROM \`users\` u
         LEFT JOIN \`auth_identities\` ai
           ON ai.\`user_id\` = u.\`id\` AND ai.\`provider\` = 'PASSWORD'
        WHERE ai.\`id\` IS NULL`,
    )) as [{ missing: number }];

    if (Number(missing) === 0) return;

    throw new Error(
      sourceStillPresent
        ? `AuthIdentities: ${missing} user(s) have no PASSWORD identity after ` +
            `the backfill. users.password_hash has NOT been dropped and still ` +
            `holds every hash, so nothing is lost — run this again once the ` +
            `cause is understood.`
        : `AuthIdentities: users.password_hash is already gone but ${missing} ` +
            `user(s) have no PASSWORD identity, so their credentials are not in ` +
            `this database at all. Restore from a backup (ops/backup-db.sh) — ` +
            `re-running this cannot recover them.`,
    );
  }

  private async hasColumn(
    queryRunner: QueryRunner,
    table: string,
    column: string,
  ): Promise<boolean> {
    const [{ present }] = (await queryRunner.query(
      `SELECT COUNT(*) AS present
         FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME = ?
          AND COLUMN_NAME = ?`,
      [table, column],
    )) as [{ present: number }];

    return Number(present) > 0;
  }

  /**
   * Puts the hashes back and drops the table.
   *
   * Reversible only while every user still has a PASSWORD identity — which is
   * true today and stops being true the moment Google sign-in creates its first
   * account. A Google-only user has no hash to restore, and users.password_hash
   * is NOT NULL, so there is no honest value to write: '' would be a hash that
   * matches nothing while looking like a credential. So this refuses rather
   * than guesses, and after Google ships the real undo is the backup.
   *
   * Resumable in the same way up() is, and for the same reason.
   */
  public async down(queryRunner: QueryRunner): Promise<void> {
    const [{ passwordless }] = (await queryRunner.query(
      `SELECT COUNT(*) AS passwordless
         FROM \`users\` u
         LEFT JOIN \`auth_identities\` ai
           ON ai.\`user_id\` = u.\`id\`
          AND ai.\`provider\` = 'PASSWORD'
          AND ai.\`password_hash\` IS NOT NULL
        WHERE ai.\`id\` IS NULL`,
    )) as [{ passwordless: number }];

    if (Number(passwordless) > 0) {
      throw new Error(
        `AuthIdentities.down(): ${passwordless} user(s) have no password ` +
          `identity, so users.password_hash cannot be restored NOT NULL ` +
          `without inventing a hash. Restore from a backup instead.`,
      );
    }

    // Nullable first: the column cannot be added NOT NULL to a table that
    // already has rows, and there is nothing to default it to.
    if (!(await this.hasColumn(queryRunner, 'users', 'password_hash'))) {
      await queryRunner.query(
        `ALTER TABLE \`users\` ADD \`password_hash\` varchar(255) NULL`,
      );
    }

    await queryRunner.query(
      `UPDATE \`users\` u
         JOIN \`auth_identities\` ai
           ON ai.\`user_id\` = u.\`id\` AND ai.\`provider\` = 'PASSWORD'
          SET u.\`password_hash\` = ai.\`password_hash\``,
    );
    await queryRunner.query(
      `ALTER TABLE \`users\` MODIFY \`password_hash\` varchar(255) NOT NULL`,
    );

    // DROP TABLE takes the foreign key with it; dropping the constraint first
    // only matters if this is re-run after the table is already gone, which
    // DROP TABLE IF EXISTS handles on its own.
    await queryRunner.query(`DROP TABLE IF EXISTS \`auth_identities\``);
  }
}
