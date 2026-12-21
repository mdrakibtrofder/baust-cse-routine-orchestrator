import { MigrationInterface, QueryRunner } from 'typeorm';

/** A skipped class now has no room, day or time at all: the flag moves from its
 *  class slots to the class itself (course-section or lab section). A class whose slots
 *  were all marked skipped becomes a skipped class and loses those slots. */
export class SkipClassesNotSlots1786800000000 implements MigrationInterface {
  name = 'SkipClassesNotSlots1786800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "course_section_teachers" ADD "skipped" boolean NOT NULL DEFAULT false`);
    await queryRunner.query(`ALTER TABLE "course_lab_sections" ADD "skipped" boolean NOT NULL DEFAULT false`);

    // A class whose every slot was skipped becomes a skipped class; its slots go.
    // Where only some slots were skipped they stay as ordinary classes.
    await queryRunner.query(`
      INSERT INTO "course_section_teachers" ("semester_id", "course_id", "section_id", "skipped")
      SELECT s."semester_id", s."course_id", s."section_id", true
      FROM "class_slots" s
      WHERE s."lab_section_id" IS NULL AND s."section_id" IS NOT NULL
      GROUP BY s."semester_id", s."course_id", s."section_id"
      HAVING bool_and(s."skipped")
      ON CONFLICT ("semester_id", "course_id", "section_id") DO UPDATE SET "skipped" = true
    `);
    await queryRunner.query(`
      UPDATE "course_lab_sections" l SET "skipped" = true
      WHERE EXISTS (SELECT 1 FROM "class_slots" s WHERE s."lab_section_id" = l."id")
        AND NOT EXISTS (SELECT 1 FROM "class_slots" s WHERE s."lab_section_id" = l."id" AND s."skipped" = false)
    `);
    await queryRunner.query(`
      DELETE FROM "class_slots" s WHERE s."skipped" = true AND (
        EXISTS (SELECT 1 FROM "course_lab_sections" l WHERE l."id" = s."lab_section_id" AND l."skipped")
        OR EXISTS (SELECT 1 FROM "course_section_teachers" c WHERE s."lab_section_id" IS NULL
          AND c."semester_id" = s."semester_id" AND c."course_id" = s."course_id" AND c."section_id" = s."section_id" AND c."skipped")
      )
    `);
    await queryRunner.query(`UPDATE "class_slots" SET "skipped" = false WHERE "skipped" = true`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "course_lab_sections" DROP COLUMN "skipped"`);
    await queryRunner.query(`ALTER TABLE "course_section_teachers" DROP COLUMN "skipped"`);
  }
}
