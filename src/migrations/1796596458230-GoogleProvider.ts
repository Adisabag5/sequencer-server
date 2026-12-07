import { MigrationInterface, QueryRunner } from 'typeorm';

// Adds GOOGLE to the auth_identities.provider enum. One statement, and the
// reason it needs a migration at all: the column is an enum rather than a
// varchar, so the database refuses a provider nobody wrote code for. That is
// the trade — a schema change per provider, in exchange for a typo in a
// provider name being an error instead of a row.
//
// Nothing is backfilled and no existing row changes. Widening an enum with a
// value appended at the END is also metadata-only in InnoDB, so this does not
// rewrite the table.
export class GoogleProvider1796596458230 implements MigrationInterface {
  name = 'GoogleProvider1796596458230';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE \`auth_identities\`
         MODIFY \`provider\` enum ('PASSWORD', 'GOOGLE') NOT NULL`,
    );
  }

  // Refuses rather than destroys. Narrowing the enum back would silently
  // truncate every GOOGLE row to '' — MySQL's answer for a value no longer in
  // the enum — which locks those accounts out while leaving the rows looking
  // present. If you really mean to drop Google, delete the identities first and
  // decide what happens to users whose only identity was one of them.
  public async down(queryRunner: QueryRunner): Promise<void> {
    const [{ google }] = (await queryRunner.query(
      `SELECT COUNT(*) AS google FROM \`auth_identities\`
        WHERE \`provider\` = 'GOOGLE'`,
    )) as [{ google: number }];

    if (Number(google) > 0) {
      throw new Error(
        `GoogleProvider.down(): ${google} GOOGLE identity row(s) exist. ` +
          `Narrowing the enum would truncate them to '' and lock those ` +
          `accounts out. Delete the identities first if that is the intent.`,
      );
    }

    await queryRunner.query(
      `ALTER TABLE \`auth_identities\`
         MODIFY \`provider\` enum ('PASSWORD') NOT NULL`,
    );
  }
}
