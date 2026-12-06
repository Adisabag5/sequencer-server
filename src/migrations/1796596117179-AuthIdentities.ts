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
export class AuthIdentities1796596117179 implements MigrationInterface {
  name = 'AuthIdentities1796596117179';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE \`auth_identities\` (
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

    await queryRunner.query(
      `ALTER TABLE \`auth_identities\`
         ADD CONSTRAINT \`FK_auth_identities_user_id\`
         FOREIGN KEY (\`user_id\`) REFERENCES \`users\`(\`id\`)
         ON DELETE CASCADE ON UPDATE NO ACTION`,
    );

    // The move itself. created_at is carried over rather than defaulted, so an
    // identity is as old as the account it came from instead of all of them
    // claiming to have been created the day this ran.
    //
    // provider_user_id stays NULL: a password account is identified by
    // users.email, and the UNIQUE (provider, provider_user_id) index tolerates
    // every password row sharing NULL because MySQL counts NULLs as distinct.
    await queryRunner.query(
      `INSERT INTO \`auth_identities\`
         (\`user_id\`, \`provider\`, \`provider_user_id\`, \`password_hash\`, \`created_at\`)
       SELECT \`id\`, 'PASSWORD', NULL, \`password_hash\`, \`created_at\`
         FROM \`users\``,
    );

    // Refuse to drop the column unless every row made it across. Cheap, and the
    // alternative is discovering a short backfill after the source is gone.
    const [{ missing }] = (await queryRunner.query(
      `SELECT COUNT(*) AS missing
         FROM \`users\` u
         LEFT JOIN \`auth_identities\` ai
           ON ai.\`user_id\` = u.\`id\` AND ai.\`provider\` = 'PASSWORD'
        WHERE ai.\`id\` IS NULL`,
    )) as [{ missing: number }];

    if (Number(missing) > 0) {
      throw new Error(
        `AuthIdentities: ${missing} user(s) have no PASSWORD identity after the ` +
          `backfill. Refusing to drop users.password_hash — nothing has been ` +
          `lost, the transaction will roll back.`,
      );
    }

    await queryRunner.query(
      `ALTER TABLE \`users\` DROP COLUMN \`password_hash\``,
    );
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
    await queryRunner.query(
      `ALTER TABLE \`users\` ADD \`password_hash\` varchar(255) NULL`,
    );
    await queryRunner.query(
      `UPDATE \`users\` u
         JOIN \`auth_identities\` ai
           ON ai.\`user_id\` = u.\`id\` AND ai.\`provider\` = 'PASSWORD'
          SET u.\`password_hash\` = ai.\`password_hash\``,
    );
    await queryRunner.query(
      `ALTER TABLE \`users\` MODIFY \`password_hash\` varchar(255) NOT NULL`,
    );

    await queryRunner.query(
      `ALTER TABLE \`auth_identities\` DROP FOREIGN KEY \`FK_auth_identities_user_id\``,
    );
    await queryRunner.query(`DROP TABLE \`auth_identities\``);
  }
}
