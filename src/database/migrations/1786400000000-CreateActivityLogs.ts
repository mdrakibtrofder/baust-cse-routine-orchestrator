import { MigrationInterface, QueryRunner } from 'typeorm';

/** Activity log (one line per change, one line per generated routine version)
 *  and the per-semester routine version counter. Only adds new tables. */
export class CreateActivityLogs1786400000000 implements MigrationInterface {
  name = 'CreateActivityLogs1786400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "activity_logs" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "semester_id" uuid,
        "semester_name" varchar(200),
        "version" integer,
        "actor" varchar(100) NOT NULL,
        "action" varchar(20) NOT NULL,
        "entity" varchar(50) NOT NULL,
        "title" text NOT NULL,
        "course" text,
        "section" text,
        "teacher" text,
        "room" text,
        "schedule" text,
        "summary" text,
        "changes" jsonb NOT NULL DEFAULT '[]'
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_activity_logs_semester_created" ON "activity_logs" ("semester_id", "created_at")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_activity_logs_semester_version" ON "activity_logs" ("semester_id", "version")`,
    );
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "routine_versions" (
        "semester_id" uuid PRIMARY KEY REFERENCES "semesters"("id") ON DELETE CASCADE,
        "current" integer NOT NULL DEFAULT 0
      )
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "routine_versions"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "activity_logs"`);
  }
}
