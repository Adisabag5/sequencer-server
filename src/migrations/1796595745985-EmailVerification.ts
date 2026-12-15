import { MigrationInterface, QueryRunner } from 'typeorm';

// Email verification: a nullable timestamp on users, and one row per link ever
// mailed. The token table mirrors refresh_tokens — sha256 hash, expiry, a
// single-use marker — because a verification link is a bearer credential in
// someone's mailbox, and the reasoning is spelled out on the entity
// (src/auth/entities/email-verification-token.ts).
//
// Hand-written rather than generated. migration:generate diffs the entities
// against a live database, which this change does not need: it is two DDL
// statements whose exact form is easier to read than to infer.
//
// **Every step is safe to run again**, for the same reason the AuthIdentities
// migration is: MySQL commits DDL as it goes, so an `ALTER TABLE` that
// succeeded is not undone by a later failure, whatever transaction the runner
// thinks it holds. Interrupted between the column and the table — a timeout, a
// container restarted mid-deploy — the retry would otherwise die on
// `Duplicate column name 'email_verified_at'`, and the migration would never
// record itself, so every subsequent boot would fail the same way. Nothing here
// carries data, so re-running costs nothing; it just must not throw.
//
// The helpers below are deliberately a local copy rather than something
// shared: a migration is a record of what was run, so it must not change
// meaning because a utility elsewhere was edited.
export class EmailVerification1796595745985 implements MigrationInterface {
  name = 'EmailVerification1796595745985';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Nullable with no default, so every existing row reads as unverified.
    // Backfilling these to NOW() would be a lie about addresses nobody proved,
    // and the one claim this column exists to make would be worthless.
    if (!(await this.hasColumn(queryRunner, 'users', 'email_verified_at'))) {
      await queryRunner.query(
        `ALTER TABLE \`users\` ADD \`email_verified_at\` datetime NULL`,
      );
    }

    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS \`email_verification_tokens\` (
         \`id\` bigint NOT NULL AUTO_INCREMENT,
         \`user_id\` bigint NOT NULL,
         \`token_hash\` varchar(64) NOT NULL,
         -- The address the link was mailed to. Redemption requires the account
         -- to still have it, so changing an address cannot be confirmed by a
         -- link that was issued about a different one.
         \`email\` varchar(100) NOT NULL,
         \`expires_at\` datetime NOT NULL,
         \`used_at\` datetime NULL,
         \`created_at\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
         UNIQUE INDEX \`IDX_email_verification_tokens_token_hash\` (\`token_hash\`),
         INDEX \`IDX_email_verification_tokens_user_id\` (\`user_id\`),
         PRIMARY KEY (\`id\`)
       ) ENGINE=InnoDB`,
    );

    // CASCADE, like refresh_tokens: a deleted account must not leave live
    // links behind that would confirm an address for a user row that is gone.
    await this.addForeignKey(queryRunner);
  }

  // The mirror image, in reverse order: the constraint before the table it is
  // declared on, and the table before the column it points at. A revert loses
  // every record of who confirmed what, which is the honest consequence of
  // reverting this and the reason to take a backup first rather than find out.
  //
  // Resumable in the same way up() is, and for the same reason.
  public async down(queryRunner: QueryRunner): Promise<void> {
    if (await this.hasConstraint(queryRunner)) {
      await queryRunner.query(
        `ALTER TABLE \`email_verification_tokens\`
           DROP FOREIGN KEY \`FK_email_verification_tokens_user_id\``,
      );
    }

    await queryRunner.query(
      `DROP TABLE IF EXISTS \`email_verification_tokens\``,
    );

    if (await this.hasColumn(queryRunner, 'users', 'email_verified_at')) {
      await queryRunner.query(
        `ALTER TABLE \`users\` DROP COLUMN \`email_verified_at\``,
      );
    }
  }

  /**
   * MySQL has no `ADD CONSTRAINT IF NOT EXISTS`, so this asks first.
   */
  private async addForeignKey(queryRunner: QueryRunner): Promise<void> {
    if (await this.hasConstraint(queryRunner)) return;

    await queryRunner.query(
      `ALTER TABLE \`email_verification_tokens\`
         ADD CONSTRAINT \`FK_email_verification_tokens_user_id\`
         FOREIGN KEY (\`user_id\`) REFERENCES \`users\`(\`id\`)
         ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
  }

  private async hasConstraint(queryRunner: QueryRunner): Promise<boolean> {
    const [{ present }] = (await queryRunner.query(
      `SELECT COUNT(*) AS present
         FROM information_schema.TABLE_CONSTRAINTS
        WHERE CONSTRAINT_SCHEMA = DATABASE()
          AND TABLE_NAME = 'email_verification_tokens'
          AND CONSTRAINT_NAME = 'FK_email_verification_tokens_user_id'`,
    )) as [{ present: number }];

    return Number(present) > 0;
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
}
