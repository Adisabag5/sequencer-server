import { MigrationInterface, QueryRunner } from 'typeorm';

// Adds APPLE to the auth_identities.provider enum. Same shape, and the same
// one-way-ness, as the GOOGLE migration: appending a value at the END of a
// MySQL enum is metadata-only, and narrowing it back would truncate the rows
// that use it to '' rather than fail.
export class AppleProvider1796596905970 implements MigrationInterface {
  name = 'AppleProvider1796596905970';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE \`auth_identities\`
         MODIFY \`provider\` enum ('PASSWORD', 'GOOGLE', 'APPLE') NOT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    const [{ apple }] = (await queryRunner.query(
      `SELECT COUNT(*) AS apple FROM \`auth_identities\`
        WHERE \`provider\` = 'APPLE'`,
    )) as [{ apple: number }];

    if (Number(apple) > 0) {
      throw new Error(
        `AppleProvider.down(): ${apple} APPLE identity row(s) exist. ` +
          `Narrowing the enum would truncate them to '' and lock those ` +
          `accounts out — and an Apple account reached through a private ` +
          `relay address has no other way back in. Delete the identities ` +
          `first if that is really the intent.`,
      );
    }

    await queryRunner.query(
      `ALTER TABLE \`auth_identities\`
         MODIFY \`provider\` enum ('PASSWORD', 'GOOGLE') NOT NULL`,
    );
  }
}
