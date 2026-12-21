import { MigrationInterface, QueryRunner } from 'typeorm';

/** Priority rules come in two kinds: SCHEDULE (days, times, rooms for a section)
 *  and ROOM (one course of a section always in a given room). Existing rules are
 *  SCHEDULE. Only adds a column. */
export class AddPriorityClassKind1786600000000 implements MigrationInterface {
  name = 'AddPriorityClassKind1786600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "priority_classes" ADD COLUMN IF NOT EXISTS "kind" varchar(10) NOT NULL DEFAULT 'SCHEDULE'`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "priority_classes" DROP COLUMN IF EXISTS "kind"`);
  }
}
