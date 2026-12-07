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
export class EmailVerification1796595745985 implements MigrationInterface {
  name = 'EmailVerification1796595745985';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Nullable with no default, so every existing row reads as unverified.
    // Backfilling these to NOW() would be a lie about addresses nobody proved,
    // and the one claim this column exists to make would be worthless.
    await queryRunner.query(
      `ALTER TABLE \`users\` ADD \`email_verified_at\` datetime NULL`,
    );

    await queryRunner.query(
      `CREATE TABLE \`email_verification_tokens\` (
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
    await queryRunner.query(
      `ALTER TABLE \`email_verification_tokens\`
         ADD CONSTRAINT \`FK_email_verification_tokens_user_id\`
         FOREIGN KEY (\`user_id\`) REFERENCES \`users\`(\`id\`)
         ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
  }

  // The mirror image, in reverse order: the constraint before the table it is
  // declared on, and the table before the column it points at. A revert loses
  // every record of who confirmed what, which is the honest consequence of
  // reverting this and the reason to take a backup first rather than find out.
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE \`email_verification_tokens\`
         DROP FOREIGN KEY \`FK_email_verification_tokens_user_id\``,
    );
    await queryRunner.query(`DROP TABLE \`email_verification_tokens\``);
    await queryRunner.query(
      `ALTER TABLE \`users\` DROP COLUMN \`email_verified_at\``,
    );
  }
}
