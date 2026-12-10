import { MigrationInterface, QueryRunner } from 'typeorm';
import { randomUUID } from 'crypto';

/** Makes teachers, sections and rooms belong to a semester.
 *
 *  Existing data is split, not lost:
 *  - every current teacher / section / room row is assigned to the OLDEST
 *    semester (by year, then creation time), keeping its id;
 *  - every other semester gets its own copy of each row (new ids), together
 *    with copies of the teacher / room unavailability rules;
 *  - everything already scoped to that other semester (class slots, teacher
 *    assignments, lab sections, priority classes, CT assignments, CT room
 *    mappings, CT reschedule snapshots) is re-pointed at its own copies.
 *  - the uniqueness rules (teacher short name, room name, section
 *    level/term/name/department) now apply within a semester.
 *
 *  Runs inside TypeORM's migration transaction: on any error nothing changes.
 *  Not reversible automatically — take a database backup before running. */
export class SemesterScopeTeachersSectionsRooms1786300000000 implements MigrationInterface {
  name = 'SemesterScopeTeachersSectionsRooms1786300000000';

  public async up(q: QueryRunner): Promise<void> {
    const tables = ['teachers', 'rooms', 'sections'] as const;

    for (const t of tables) {
      await q.query(`ALTER TABLE "${t}" ADD COLUMN IF NOT EXISTS "semester_id" uuid`);
    }

    // Uniqueness will apply within a semester: drop the old global unique
    // indexes/constraints first (whatever they are named), otherwise the
    // per-semester copies below would collide with the originals.
    for (const t of tables) {
      // Unique indexes on the table, excluding the primary key — identified by
      // Postgres itself (indisprimary), not by name, since PK names vary
      // ("teachers_pkey" vs TypeORM's "PK_…").
      const uniques: { indexname: string; constraint_name: string | null }[] = await q.query(
        `SELECT ic.relname AS indexname, con.conname AS constraint_name
         FROM pg_index ix
         JOIN pg_class ic ON ic.oid = ix.indexrelid
         LEFT JOIN pg_constraint con ON con.conindid = ix.indexrelid AND con.conrelid = ix.indrelid
         WHERE ix.indrelid = $1::regclass AND ix.indisunique AND NOT ix.indisprimary`,
        [t],
      );
      for (const { indexname, constraint_name } of uniques) {
        if (constraint_name) await q.query(`ALTER TABLE "${t}" DROP CONSTRAINT "${constraint_name}"`);
        else await q.query(`DROP INDEX IF EXISTS "${indexname}"`);
      }
    }

    const semesters: { id: string; name: string }[] = await q.query(`
      SELECT s.id, s.name
      FROM semesters s
      JOIN years y ON y.id = s.year_id
      ORDER BY y.value ASC, s.created_at ASC
    `);

    if (semesters.length === 0) {
      for (const t of tables) {
        const [{ n }] = await q.query(`SELECT COUNT(*)::int AS n FROM "${t}"`);
        if (n > 0) {
          throw new Error(`Cannot scope "${t}" to semesters: no semester exists yet. Create a semester first, then run this migration.`);
        }
      }
    } else {
      const primary = semesters[0];

      // Foreign keys that point at course_section_teachers (e.g. class_slots
      // (semester_id, course_id, section_id)) would block re-pointing a class
      // slot and its assignment one at a time. Set them aside while remapping
      // and re-create them unchanged afterwards (Postgres re-checks every row).
      const cstForeignKeys: { table: string; name: string; def: string }[] = await q.query(`
        SELECT conrelid::regclass::text AS table, conname AS name, pg_get_constraintdef(oid) AS def
        FROM pg_constraint
        WHERE contype = 'f' AND confrelid = 'course_section_teachers'::regclass
      `);
      for (const fk of cstForeignKeys) {
        await q.query(`ALTER TABLE ${fk.table} DROP CONSTRAINT "${fk.name}"`);
      }
      for (const t of tables) {
        await q.query(`UPDATE "${t}" SET semester_id = $1 WHERE semester_id IS NULL`, [primary.id]);
      }

      const cols = async (table: string, exclude: string[]) => {
        const rows: { column_name: string }[] = await q.query(
          `SELECT column_name FROM information_schema.columns
           WHERE table_schema = current_schema() AND table_name = $1
           ORDER BY ordinal_position`,
          [table],
        );
        return rows.map((r) => r.column_name).filter((c) => !exclude.includes(c));
      };
      const list = (c: string[]) => c.map((x) => `"${x}"`).join(', ');

      const teacherCols = await cols('teachers', ['id', 'semester_id']);
      const roomCols = await cols('rooms', ['id', 'semester_id']);
      const sectionCols = await cols('sections', ['id', 'semester_id']);
      const tuCols = await cols('teacher_unavailability', ['id', 'teacher_id']);
      const ruCols = await cols('room_unavailability', ['id', 'room_id']);

      const baseTeachers: { id: string }[] = await q.query(`SELECT id FROM teachers WHERE semester_id = $1`, [primary.id]);
      const baseRooms: { id: string }[] = await q.query(`SELECT id FROM rooms WHERE semester_id = $1`, [primary.id]);
      const baseSections: { id: string }[] = await q.query(`SELECT id FROM sections WHERE semester_id = $1`, [primary.id]);

      for (const sem of semesters.slice(1)) {
        const tMap = new Map<string, string>();
        const rMap = new Map<string, string>();
        const sMap = new Map<string, string>();

        for (const { id } of baseTeachers) {
          const nid = randomUUID();
          tMap.set(id, nid);
          await q.query(
            `INSERT INTO teachers ("id", "semester_id", ${list(teacherCols)})
             SELECT $1, $2, ${list(teacherCols)} FROM teachers WHERE id = $3`,
            [nid, sem.id, id],
          );
          await q.query(
            `INSERT INTO teacher_unavailability ("id", "teacher_id", ${list(tuCols)})
             SELECT gen_random_uuid(), $1, ${list(tuCols)} FROM teacher_unavailability WHERE teacher_id = $2`,
            [nid, id],
          );
        }
        for (const { id } of baseRooms) {
          const nid = randomUUID();
          rMap.set(id, nid);
          await q.query(
            `INSERT INTO rooms ("id", "semester_id", ${list(roomCols)})
             SELECT $1, $2, ${list(roomCols)} FROM rooms WHERE id = $3`,
            [nid, sem.id, id],
          );
          await q.query(
            `INSERT INTO room_unavailability ("id", "room_id", ${list(ruCols)})
             SELECT gen_random_uuid(), $1, ${list(ruCols)} FROM room_unavailability WHERE room_id = $2`,
            [nid, id],
          );
        }
        for (const { id } of baseSections) {
          const nid = randomUUID();
          sMap.set(id, nid);
          await q.query(
            `INSERT INTO sections ("id", "semester_id", ${list(sectionCols)})
             SELECT $1, $2, ${list(sectionCols)} FROM sections WHERE id = $3`,
            [nid, sem.id, id],
          );
        }

        const m = (map: Map<string, string>) => (id: string | null) => (id && map.has(id) ? map.get(id)! : id);
        const mT = m(tMap), mR = m(rMap), mS = m(sMap);
        const arr = (v: unknown): string[] => {
          if (Array.isArray(v)) return v as string[];
          if (typeof v === 'string') {
            const inner = v.replace(/^\{|\}$/g, '').trim();
            return inner ? inner.split(',').map((x) => x.replace(/^"|"$/g, '').trim()) : [];
          }
          return [];
        };

        // class slots
        for (const [oldId, newId] of sMap) {
          await q.query(`UPDATE class_slots SET section_id = $1 WHERE semester_id = $2 AND section_id = $3`, [newId, sem.id, oldId]);
        }
        for (const [oldId, newId] of rMap) {
          await q.query(`UPDATE class_slots SET room_id = $1 WHERE semester_id = $2 AND room_id = $3`, [newId, sem.id, oldId]);
        }

        // teacher assignments
        const csts = await q.query(
          `SELECT id, section_id, teacher_ids, slot_teacher_ids, combined_section_ids
           FROM course_section_teachers WHERE semester_id = $1`,
          [sem.id],
        );
        for (const r of csts) {
          const slotTeachers = Array.isArray(r.slot_teacher_ids)
            ? (r.slot_teacher_ids as string[][]).map((ids) => (Array.isArray(ids) ? ids.map((x) => mT(x)) : ids))
            : r.slot_teacher_ids;
          await q.query(
            `UPDATE course_section_teachers
             SET section_id = $1, teacher_ids = $2::uuid[], slot_teacher_ids = $3::jsonb, combined_section_ids = $4::uuid[]
             WHERE id = $5`,
            [
              mS(r.section_id),
              arr(r.teacher_ids).map(mT),
              slotTeachers == null ? null : JSON.stringify(slotTeachers),
              r.combined_section_ids == null ? null : arr(r.combined_section_ids).map(mS),
              r.id,
            ],
          );
        }

        // lab sections
        const labs = await q.query(`SELECT id, section_ids, teacher_ids FROM course_lab_sections WHERE semester_id = $1`, [sem.id]);
        for (const r of labs) {
          await q.query(
            `UPDATE course_lab_sections SET section_ids = $1::uuid[], teacher_ids = $2::uuid[] WHERE id = $3`,
            [arr(r.section_ids).map(mS), arr(r.teacher_ids).map(mT), r.id],
          );
        }

        // priority classes
        const prios = await q.query(`SELECT id, section_id, room_ids FROM priority_classes WHERE semester_id = $1`, [sem.id]);
        for (const r of prios) {
          await q.query(
            `UPDATE priority_classes SET section_id = $1, room_ids = $2::uuid[] WHERE id = $3`,
            [mS(r.section_id), arr(r.room_ids).map(mR), r.id],
          );
        }

        // CT: assignments and level-term room mappings
        for (const table of ['ct_assignments', 'ct_level_term_room_mappings']) {
          const rows = await q.query(`SELECT id, room_ids FROM "${table}" WHERE semester_id = $1`, [sem.id]);
          for (const r of rows) {
            await q.query(`UPDATE "${table}" SET room_ids = $1::uuid[] WHERE id = $2`, [arr(r.room_ids).map(mR), r.id]);
          }
        }

        // CT reschedule snapshots (jsonb list of assignments with room_ids)
        const snaps = await q.query(`SELECT id, original_assignments FROM ct_reschedule_snapshots WHERE semester_id = $1`, [sem.id]);
        for (const r of snaps) {
          const list2 = Array.isArray(r.original_assignments) ? r.original_assignments : [];
          const remapped = list2.map((a: any) => ({ ...a, room_ids: Array.isArray(a?.room_ids) ? a.room_ids.map(mR) : a?.room_ids }));
          await q.query(`UPDATE ct_reschedule_snapshots SET original_assignments = $1::jsonb WHERE id = $2`, [JSON.stringify(remapped), r.id]);
        }
      }

      for (const fk of cstForeignKeys) {
        await q.query(`ALTER TABLE ${fk.table} ADD CONSTRAINT "${fk.name}" ${fk.def}`);
      }
    }

    for (const t of tables) {
      await q.query(`ALTER TABLE "${t}" ALTER COLUMN "semester_id" SET NOT NULL`);
      await q.query(
        `ALTER TABLE "${t}" ADD CONSTRAINT "FK_${t}_semester" FOREIGN KEY ("semester_id") REFERENCES "semesters"("id")`,
      );
      await q.query(`CREATE INDEX IF NOT EXISTS "idx_${t}_semester" ON "${t}" ("semester_id")`);
    }
    await q.query(`CREATE UNIQUE INDEX "UQ_teachers_semester_short_name" ON "teachers" ("semester_id", "short_name")`);
    await q.query(`CREATE UNIQUE INDEX "UQ_rooms_semester_name" ON "rooms" ("semester_id", "name")`);
    await q.query(
      `CREATE UNIQUE INDEX "UQ_sections_semester_level_term_name_dept" ON "sections" ("semester_id", "level", "term", "name", "department_id")`,
    );
  }

  public async down(): Promise<void> {
    throw new Error(
      'SemesterScopeTeachersSectionsRooms cannot be reverted automatically (per-semester copies cannot be merged back safely). Restore the database backup taken before the migration.',
    );
  }
}
