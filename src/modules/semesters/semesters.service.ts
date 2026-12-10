import { Injectable, NotFoundException, ConflictException, BadRequestException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, Repository } from 'typeorm';
import { Semester } from '../../entities/semester.entity';
import { CourseSectionTeacher } from '../../entities/course-section-teacher.entity';
import { CourseLabSection } from '../../entities/course-lab-section.entity';
import { ClassSlot } from '../../entities/class-slot.entity';
import { CTLevelTermDayMapping } from '../../entities/ct-level-term-day-mapping.entity';
import { CTLevelTermRoomMapping } from '../../entities/ct-level-term-room-mapping.entity';
import { CreateSemesterDto } from '../../dtos/semester/create-semester.dto';
import { CopySemesterOptionsDto } from '../../dtos/semester/copy-semester-data.dto';

export interface SemesterCopySummary {
  source_semester_id: string;
  assignments: number;
  lab_sections: number;
  class_slots: number;
  ct_day_mappings: number;
  ct_room_mappings: number;
}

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

  private normalizeOptions(options?: CopySemesterOptionsDto): Required<CopySemesterOptionsDto> {
    // Default (no options sent): copy everything this feature supports.
    const o = options ?? {};
    const pick = (v: boolean | undefined) => (options ? v === true : true);
    return {
      assignments: pick(o.assignments),
      lab_sections: pick(o.lab_sections),
      class_slots: pick(o.class_slots),
      ct_mappings: pick(o.ct_mappings),
    };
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
      assignments: 0,
      lab_sections: 0,
      class_slots: 0,
      ct_day_mappings: 0,
      ct_room_mappings: 0,
    };
    const from = { semester_id: sourceId };

    if (opts.assignments) {
      const rows = await manager.find(CourseSectionTeacher, { where: from });
      if (rows.length) {
        await manager.insert(CourseSectionTeacher, rows.map((r) => ({
          semester_id: targetId,
          course_id: r.course_id,
          section_id: r.section_id,
          teacher_ids: r.teacher_ids ?? [],
          slot_teacher_ids: r.slot_teacher_ids ?? null,
          combined_section_ids: r.combined_section_ids ?? null,
        })));
      }
      summary.assignments = rows.length;
    }

    // Lab sections get new IDs; keep old → new so copied lab slots point at the
    // new semester's lab sections instead of the source semester's.
    const labSectionIdMap = new Map<string, string>();
    const copyLabs = opts.lab_sections || opts.class_slots;
    if (copyLabs) {
      const labs = await manager.find(CourseLabSection, { where: from });
      for (const lab of labs) {
        const created = await manager.save(manager.create(CourseLabSection, {
          semester_id: targetId,
          course_id: lab.course_id,
          label: lab.label,
          section_ids: lab.section_ids ?? [],
          teacher_ids: lab.teacher_ids ?? [],
        }));
        labSectionIdMap.set(lab.id, created.id);
      }
      summary.lab_sections = labs.length;
    }

    if (opts.class_slots) {
      const slots = await manager.find(ClassSlot, { where: from });
      const rows = slots
        .filter((s) => !s.lab_section_id || labSectionIdMap.has(s.lab_section_id))
        .map((s) => ({
          semester_id: targetId,
          course_id: s.course_id,
          section_id: s.section_id,
          room_id: s.room_id,
          day: s.day,
          start: s.start,
          end: s.end,
          week: s.week,
          lab_section_id: s.lab_section_id ? labSectionIdMap.get(s.lab_section_id)! : null,
          locked: s.locked,
        }));
      for (let i = 0; i < rows.length; i += 500) {
        await manager.insert(ClassSlot, rows.slice(i, i + 500));
      }
      summary.class_slots = rows.length;
    }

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
          room_ids: r.room_ids ?? [],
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
    await this.semesterRepository.remove(semester);
    return { success: true };
  }
}
