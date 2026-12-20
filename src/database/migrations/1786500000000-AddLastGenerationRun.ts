import { MigrationInterface, QueryRunner } from 'typeorm';

/** Keeps the full log of each semester's most recent routine generation, so it
 *  can still be read after the backend restarts. Only adds a column. */
export class AddLastGenerationRun1786500000000 implements MigrationInterface {
  name = 'AddLastGenerationRun1786500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "routine_versions" ADD COLUMN IF NOT EXISTS "last_run" jsonb`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "routine_versions" DROP COLUMN IF EXISTS "last_run"`);
  }
}
