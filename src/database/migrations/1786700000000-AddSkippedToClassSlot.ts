import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddSkippedToClassSlot1786700000000 implements MigrationInterface {
  name = 'AddSkippedToClassSlot1786700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "class_slots"
      ADD COLUMN IF NOT EXISTS "skipped" boolean NOT NULL DEFAULT false
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "class_slots" DROP COLUMN IF EXISTS "skipped"`);
  }
}
