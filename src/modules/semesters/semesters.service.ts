import { Injectable, NotFoundException, ConflictException, BadRequestException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, Repository } from 'typeorm';
import { Semester } from '../../entities/semester.entity';
import { CourseSectionTeacher } from '../../entities/course-section-teacher.entity';
import { CourseLabSection } from '../../entities/course-lab-section.entity';
import { ClassSlot } from '../../entities/class-slot.entity';
import { CTLevelTermDayMapping } from '../../entities/ct-level-term-day-mapping.entity';
import { CTLevelTermRoomMapping } from '../../entities/ct-level-term-room-mapping.entity';
import { Teacher } from '../../entities/teacher.entity';
import { Room } from '../../entities/room.entity';
import { Section } from '../../entities/section.entity';
import { TeacherUnavailability } from '../../entities/teacher-unavailability.entity';
import { RoomUnavailability } from '../../entities/room-unavailability.entity';
import { PriorityClass } from '../../entities/priority-class.entity';
import { CreateSemesterDto } from '../../dtos/semester/create-semester.dto';
import { CopySemesterOptionsDto } from '../../dtos/semester/copy-semester-data.dto';

export interface SemesterCopySummary {
  source_semester_id: string;
  teachers: number;
  sections: number;
  rooms: number;
  assignments: number;
  lab_sections: number;
  class_slots: number;
  ct_day_mappings: number;
  ct_room_mappings: number;
  /** Rows not copied because a section/room/lab they need doesn't exist in the target. */
  skipped: number;
}

type CopyOptions = Required<CopySemesterOptionsDto>;

const teacherKey = (t: Pick<Teacher, 'short_name'>) => t.short_name.trim().toLowerCase();
const roomKey = (r: Pick<Room, 'name'>) => r.name.trim().toLowerCase();
const sectionKey = (s: Pick<Section, 'level' | 'term' | 'name' | 'department_id'>) =>
  `${s.level}|${s.term}|${s.name.trim().toLowerCase()}|${s.department_id ?? ''}`;

@Injectable()
export class SemestersService {
  constructor(
    @InjectRepository(Semester)
    private readonly semesterRepository: Repository<Semester>,
    private readonly dataSource: DataSource,
  ) {}

  async findAll() {
    return this.semesterRepository.find({
      relations: ['year_ref', 'type_ref'],
      order: { year_ref: { value: 'DESC' }, created_at: 'DESC' },
    });
  }

  async findById(id: string) {
    const semester = await this.semesterRepository.findOne({
      where: { id },
      relations: ['year_ref', 'type_ref', 'classSlots', 'courseSectionTeachers'],
    });
    if (!semester) throw new NotFoundException(`Semester with ID ${id} not found`);
    return semester;
  }

  async findActive() {
    return this.semesterRepository.findOne({
      where: { is_active: true },
      relations: ['year_ref', 'type_ref'],
    }) || this.semesterRepository.findOne({
      relations: ['year_ref', 'type_ref'],
      order: { year_ref: { value: 'DESC' }, created_at: 'DESC' },
    });
  }

  async create(dto: CreateSemesterDto) {
    const { copy_from_semester_id, copy_options, ...semesterData } = dto;

    const existing = await this.semesterRepository.findOne({
      where: { year_id: semesterData.year_id, type_id: semesterData.type_id },
    });
    if (existing) throw new ConflictException('This semester combination already exists');

    if (copy_from_semester_id) {
      const source = await this.semesterRepository.findOne({ where: { id: copy_from_semester_id } });
      if (!source) throw new NotFoundException(`Source semester with ID ${copy_from_semester_id} not found`);
    }

    // Semester creation and the copy happen together: if the copy fails, no
    // half-filled semester is left behind.
    const saved = await this.dataSource.transaction(async (manager) => {
      if (semesterData.is_active) {
        await manager.update(Semester, { is_active: true }, { is_active: false });
      }
      const semester = await manager.save(manager.create(Semester, semesterData));
      let copy_summary: SemesterCopySummary | null = null;
      if (copy_from_semester_id) {
        copy_summary = await this.copySemesterData(manager, copy_from_semester_id, semester.id, copy_options);
      }
      return { semester, copy_summary };
    });

    const full = await this.semesterRepository.findOne({
      where: { id: saved.semester.id },
      relations: ['year_ref', 'type_ref'],
    });
    return { ...full, copy_summary: saved.copy_summary };
  }

  /** Copy semester-scoped data from `sourceId` into an already-existing semester.
   *  Refuses when the target already holds data of a kind being copied, so a
   *  copy never mixes with (or duplicates) work already done there. */
  async copyFrom(targetId: string, sourceId: string, options?: CopySemesterOptionsDto) {
    if (targetId === sourceId) throw new BadRequestException('A semester cannot copy from itself');
    const [target, source] = await Promise.all([
      this.semesterRepository.findOne({ where: { id: targetId } }),
      this.semesterRepository.findOne({ where: { id: sourceId } }),
    ]);
    if (!target) throw new NotFoundException(`Semester with ID ${targetId} not found`);
    if (!source) throw new NotFoundException(`Source semester with ID ${sourceId} not found`);

    const opts = this.normalizeOptions(options);
    const where = { semester_id: targetId };
    const nonEmpty: string[] = [];
    if (opts.assignments && (await this.dataSource.getRepository(CourseSectionTeacher).count({ where }))) nonEmpty.push('teacher assignments');
    if (opts.lab_sections && (await this.dataSource.getRepository(CourseLabSection).count({ where }))) nonEmpty.push('lab sections');
    if (opts.class_slots && (await this.dataSource.getRepository(ClassSlot).count({ where }))) nonEmpty.push('routine class slots');
    if (opts.ct_mappings && (
      (await this.dataSource.getRepository(CTLevelTermDayMapping).count({ where })) ||
      (await this.dataSource.getRepository(CTLevelTermRoomMapping).count({ where }))
    )) nonEmpty.push('CT day/room mappings');
    if (nonEmpty.length) {
      throw new ConflictException(
        `${target.name} already has ${nonEmpty.join(', ')}. Clear them first or untick them before copying.`,
      );
    }

    const copy_summary = await this.dataSource.transaction((manager) =>
      this.copySemesterData(manager, sourceId, targetId, opts),
    );
    return { semester_id: targetId, copy_summary };
  }

  /** No options sent → copy everything. Prerequisites are always included:
   *  assignments and lab sections need teachers + sections, routine slots need
   *  sections + rooms (+ lab sections), CT room mappings need rooms. Copying a
   *  teacher/section/room only adds the ones the target doesn't already have. */
  private normalizeOptions(options?: CopySemesterOptionsDto): CopyOptions {
    const pick = (v: boolean | undefined) => (options ? v === true : true);
    const o: CopyOptions = {
      teachers: pick(options?.teachers),
      sections: pick(options?.sections),
      rooms: pick(options?.rooms),
      assignments: pick(options?.assignments),
      lab_sections: pick(options?.lab_sections),
      class_slots: pick(options?.class_slots),
      ct_mappings: pick(options?.ct_mappings),
    };
    if (o.class_slots) o.lab_sections = true;
    if (o.assignments || o.lab_sections) o.teachers = o.sections = true;
    if (o.class_slots) o.sections = o.rooms = true;
    if (o.ct_mappings) o.rooms = true;
    return o;
  }

  private async copySemesterData(
    manager: EntityManager,
    sourceId: string,
    targetId: string,
    options?: CopySemesterOptionsDto,
  ): Promise<SemesterCopySummary> {
    const opts = this.normalizeOptions(options);
    const summary: SemesterCopySummary = {
      source_semester_id: sourceId,
      teachers: 0,
      sections: 0,
      rooms: 0,
      assignments: 0,
      lab_sections: 0,
      class_slots: 0,
      ct_day_mappings: 0,
      ct_room_mappings: 0,
      skipped: 0,
    };
    const from = { semester_id: sourceId };
    const strip = <T extends { id: string; semester_id: string; created_at: Date; updated_at: Date }>(row: T) => {
      const { id: _id, semester_id: _s, created_at: _c, updated_at: _u, ...rest } = row;
      return rest;
    };

    // ---- Teachers, sections, rooms: source id -> target id, matched by
    //      natural key. Missing ones are created when that option is ticked.
    const teacherMap = new Map<string, string>();
    {
      const [src, tgt] = await Promise.all([
        manager.find(Teacher, { where: from }),
        manager.find(Teacher, { where: { semester_id: targetId } }),
      ]);
      const byKey = new Map(tgt.map((t) => [teacherKey(t), t.id]));
      for (const t of src) {
        let id = byKey.get(teacherKey(t));
        if (!id && opts.teachers) {
          const created = await manager.save(manager.create(Teacher, { ...strip(t), semester_id: targetId }));
          id = created.id;
          byKey.set(teacherKey(t), id);
          summary.teachers++;
          const rules = await manager.find(TeacherUnavailability, { where: { teacher_id: t.id } });
          if (rules.length) {
            await manager.insert(TeacherUnavailability, rules.map((r) => ({
              teacher_id: id!, day: r.day, start: r.start, end: r.end, reason: r.reason,
            })));
          }
        }
        if (id) teacherMap.set(t.id, id);
      }
    }

    const sectionMap = new Map<string, string>();
    {
      const [src, tgt] = await Promise.all([
        manager.find(Section, { where: from }),
        manager.find(Section, { where: { semester_id: targetId } }),
      ]);
      const byKey = new Map(tgt.map((x) => [sectionKey(x), x.id]));
      for (const x of src) {
        let id = byKey.get(sectionKey(x));
        if (!id && opts.sections) {
          const { department: _d, ...rest } = strip(x) as Section;
          const created = await manager.save(manager.create(Section, { ...rest, semester_id: targetId }));
          id = created.id;
          byKey.set(sectionKey(x), id);
          summary.sections++;
        }
        if (id) sectionMap.set(x.id, id);
      }
    }

    const roomMap = new Map<string, string>();
    {
      const [src, tgt] = await Promise.all([
        manager.find(Room, { where: from }),
        manager.find(Room, { where: { semester_id: targetId } }),
      ]);
      const byKey = new Map(tgt.map((r) => [roomKey(r), r.id]));
      for (const r of src) {
        let id = byKey.get(roomKey(r));
        if (!id && opts.rooms) {
          const { department: _d, ...rest } = strip(r) as Room;
          const created = await manager.save(manager.create(Room, { ...rest, semester_id: targetId }));
          id = created.id;
          byKey.set(roomKey(r), id);
          summary.rooms++;
          const rules = await manager.find(RoomUnavailability, { where: { room_id: r.id } });
          if (rules.length) {
            await manager.insert(RoomUnavailability, rules.map((u) => ({
              room_id: id!, days: u.days, start: u.start, end: u.end, reason: u.reason,
            })));
          }
        }
        if (id) roomMap.set(r.id, id);
      }
    }

    const mapIds = (ids: string[] | null | undefined, map: Map<string, string>) =>
      (ids ?? []).map((x) => map.get(x)).filter((x): x is string => !!x);

    // ---- Teacher assignments
    if (opts.assignments) {
      const rows = await manager.find(CourseSectionTeacher, { where: from });
      const inserts: Partial<CourseSectionTeacher>[] = [];
      for (const r of rows) {
        const section_id = sectionMap.get(r.section_id);
        if (!section_id) { summary.skipped++; continue; }
        inserts.push({
          semester_id: targetId,
          course_id: r.course_id,
          section_id,
          teacher_ids: mapIds(r.teacher_ids, teacherMap),
          slot_teacher_ids: r.slot_teacher_ids ? r.slot_teacher_ids.map((ids) => mapIds(ids, teacherMap)) : null,
          combined_section_ids: r.combined_section_ids ? mapIds(r.combined_section_ids, sectionMap) : null,
        });
      }
      if (inserts.length) await manager.insert(CourseSectionTeacher, inserts as any);
      summary.assignments = inserts.length;
    }

    // ---- Lab sections (old id -> new id, so lab class slots follow them)
    const labSectionIdMap = new Map<string, string>();
    if (opts.lab_sections) {
      const labs = await manager.find(CourseLabSection, { where: from });
      for (const lab of labs) {
        const section_ids = mapIds(lab.section_ids, sectionMap);
        if ((lab.section_ids?.length ?? 0) > 0 && section_ids.length === 0) { summary.skipped++; continue; }
        const created = await manager.save(manager.create(CourseLabSection, {
          semester_id: targetId,
          course_id: lab.course_id,
          label: lab.label,
          section_ids,
          teacher_ids: mapIds(lab.teacher_ids, teacherMap),
        }));
        labSectionIdMap.set(lab.id, created.id);
        summary.lab_sections++;
      }
    }

    // ---- Routine class slots
    if (opts.class_slots) {
      const slots = await manager.find(ClassSlot, { where: from });
      const rows: Partial<ClassSlot>[] = [];
      for (const s of slots) {
        const section_id = s.section_id ? sectionMap.get(s.section_id) : null;
        const lab_section_id = s.lab_section_id ? labSectionIdMap.get(s.lab_section_id) : null;
        if ((s.section_id && !section_id) || (s.lab_section_id && !lab_section_id)) { summary.skipped++; continue; }
        rows.push({
          semester_id: targetId,
          course_id: s.course_id,
          section_id: section_id ?? null,
          room_id: s.room_id ? roomMap.get(s.room_id) ?? null : null,
          day: s.day,
          start: s.start,
          end: s.end,
          week: s.week,
          lab_section_id: lab_section_id ?? null,
          locked: s.locked,
          skipped: s.skipped,
        });
      }
      for (let i = 0; i < rows.length; i += 500) {
        await manager.insert(ClassSlot, rows.slice(i, i + 500) as any);
      }
      summary.class_slots = rows.length;
    }

    // ---- CT level-term day/room mappings
    if (opts.ct_mappings) {
      const days = await manager.find(CTLevelTermDayMapping, { where: from });
      if (days.length) {
        await manager.insert(CTLevelTermDayMapping, days.map((d) => ({
          semester_id: targetId,
          level: d.level,
          term: d.term,
          departmental_type: d.departmental_type,
          department_id: d.department_id,
          days: d.days ?? [],
        })));
      }
      const rooms = await manager.find(CTLevelTermRoomMapping, { where: from });
      if (rooms.length) {
        await manager.insert(CTLevelTermRoomMapping, rooms.map((r) => ({
          semester_id: targetId,
          level: r.level,
          term: r.term,
          departmental_type: r.departmental_type,
          department_id: r.department_id,
          room_ids: mapIds(r.room_ids, roomMap),
        })));
      }
      summary.ct_day_mappings = days.length;
      summary.ct_room_mappings = rooms.length;
    }

    return summary;
  }

  async update(id: string, dto: Partial<CreateSemesterDto>) {
    const { copy_from_semester_id: _c, copy_options: _o, ...data } = dto;
    const semester = await this.findById(id);

    if (data.year_id && data.type_id) {
      const existing = await this.semesterRepository.findOne({
        where: { year_id: data.year_id, type_id: data.type_id },
      });
      if (existing && existing.id !== id) throw new ConflictException('This semester combination already exists');
    }

    if (data.is_active) {
      await this.semesterRepository.update({ is_active: true }, { is_active: false });
    }

    Object.assign(semester, data);
    return this.semesterRepository.save(semester);
  }

  async delete(id: string) {
    const semester = await this.findById(id);
    if (
      (semester.classSlots && semester.classSlots.length > 0) ||
      (semester.courseSectionTeachers && semester.courseSectionTeachers.length > 0)
    ) {
      throw new BadRequestException('Cannot delete a semester that has active routines or assignments');
    }
    // Teachers, rooms and sections belong to the semester — remove them (and
    // their unavailability rules / priority classes) together with it.
    await this.dataSource.transaction(async (manager) => {
      const teacherIds = (await manager.find(Teacher, { where: { semester_id: id }, select: ['id'] })).map((t) => t.id);
      const roomIds = (await manager.find(Room, { where: { semester_id: id }, select: ['id'] })).map((r) => r.id);
      if (teacherIds.length) await manager.delete(TeacherUnavailability, { teacher_id: In(teacherIds) });
      if (roomIds.length) await manager.delete(RoomUnavailability, { room_id: In(roomIds) });
      await manager.delete(PriorityClass, { semester_id: id });
      await manager.delete(Teacher, { semester_id: id });
      await manager.delete(Room, { semester_id: id });
      await manager.delete(Section, { semester_id: id });
      await manager.delete(Semester, { id });
    });
    return { success: true };
  }
}
