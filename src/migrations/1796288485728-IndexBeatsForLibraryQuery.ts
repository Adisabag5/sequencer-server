import { MigrationInterface, QueryRunner } from 'typeorm';

// Adds the composite index behind the paginated beats library query. The column
// order, and why it is declared on the Beat entity as well as here, are
// explained on the entity itself (src/beat/entities/beat.entity.ts).
export class IndexBeatsForLibraryQuery1796288485728 implements MigrationInterface {
  name = 'IndexBeatsForLibraryQuery1796288485728';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE INDEX \`IDX_beats_user_id_updated_at_id\` ON \`beats\` (\`user_id\`, \`updated_at\`, \`id\`)`,
    );
  }

  // Not the mirror image of up(), and it cannot be. InnoDB requires an index on
  // a foreign-key column, and `beats.user_id` was served by the index MySQL
  // created for itself alongside FK_700f3c9a243a46b8aea58a4c8c1. Creating the
  // composite index above makes that one redundant — its leftmost column is
  // user_id too — and InnoDB drops it, handing the constraint to the new index.
  // So a plain DROP INDEX here fails with "needed in a foreign key constraint":
  // it is the only index left that can support the FK. Putting the single-column
  // index back FIRST gives the constraint somewhere else to live, and then the
  // composite can go. The name is the original one, so a revert leaves the
  // schema exactly as InitialSchema built it.
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE INDEX \`FK_700f3c9a243a46b8aea58a4c8c1\` ON \`beats\` (\`user_id\`)`,
    );
    await queryRunner.query(
      `DROP INDEX \`IDX_beats_user_id_updated_at_id\` ON \`beats\``,
    );
  }
}
