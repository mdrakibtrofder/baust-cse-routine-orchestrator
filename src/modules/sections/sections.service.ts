import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { resolveSemesterId } from '../../common/semester-scope';
import { Section } from '../../entities/section.entity';
import { ClassSlot } from '../../entities/class-slot.entity';
import { CourseSectionTeacher } from '../../entities/course-section-teacher.entity';
import { CreateSectionDto } from '../../dtos/section.dto';
import { UpdateSectionDto } from '../../dtos/update-dtos/update-section.dto';

@Injectable()
export class SectionsService {
  constructor(
    @InjectRepository(Section)
    private readonly sectionRepository: Repository<Section>,
    @InjectRepository(ClassSlot)
    private readonly classSlotRepository: Repository<ClassSlot>,
    @InjectRepository(CourseSectionTeacher)
    private readonly cstRepository: Repository<CourseSectionTeacher>,
    private readonly dataSource: DataSource,
  ) {}

  async findAll(level?: number, term?: 'I' | 'II', semesterId?: string) {
    const where: any = { semester_id: await resolveSemesterId(this.dataSource, semesterId) };
    if (level) where.level = level;
    if (term) where.term = term;
    return this.sectionRepository.find({ where, order: { level: 'ASC', term: 'ASC', name: 'ASC' } });
  }

  async findById(id: string) {
    const section = await this.sectionRepository.findOne({ where: { id } });
    if (!section) throw new NotFoundException(`Section with ID ${id} not found`);
    return section;
  }

  /** Same level+term+name is only a clash within the same department and semester.
   *  Different departments may freely reuse the same section name (e.g. both
   *  CSE and EEE can have a "Section A" for Level 2 Term I). */
  private async assertNoDuplicate(
    level: number,
    term: 'I' | 'II',
    name: string,
    department_id: string | null | undefined,
    semester_id: string,
    ignoreId?: string,
  ) {
    const existing = await this.sectionRepository
      .createQueryBuilder('section')
      .where('section.semester_id = :semester_id', { semester_id })
      .andWhere('section.level = :level', { level })
      .andWhere('section.term = :term', { term })
      .andWhere('LOWER(section.name) = LOWER(:name)', { name })
      .andWhere(
        department_id ? 'section.department_id = :department_id' : 'section.department_id IS NULL',
        department_id ? { department_id } : {},
      )
      .andWhere(ignoreId ? 'section.id != :ignoreId' : '1=1', ignoreId ? { ignoreId } : {})
      .getOne();

    if (existing) {
      throw new ConflictException(
        `Section "${name}" already exists for Level ${level} Term ${term} in this department and semester.`,
      );
    }
  }

  async create(dto: CreateSectionDto) {
    const semester_id = await resolveSemesterId(this.dataSource, dto.semester_id);
    await this.assertNoDuplicate(dto.level, dto.term, dto.name, dto.department_id, semester_id);
    const section = this.sectionRepository.create({ ...dto, semester_id });
    return this.sectionRepository.save(section);
  }

  async update(id: string, dto: UpdateSectionDto) {
    const current = await this.findById(id);
    await this.assertNoDuplicate(
      dto.level ?? current.level,
      dto.term ?? current.term,
      dto.name ?? current.name,
      dto.department_id !== undefined ? dto.department_id : current.department_id,
      current.semester_id,
      id,
    );
    const { semester_id: _ignored, ...changes } = dto as UpdateSectionDto & { semester_id?: string };
    const res = await this.sectionRepository.update(id, changes);
    if (res.affected === 0) throw new NotFoundException(`Section with ID ${id} not found`);
    return this.findById(id);
  }

  /** Everything that still points at this section, across every semester —
   *  the same rows that block `delete`. Names are resolved by the client. */
  async findReferences(id: string) {
    const section = await this.findById(id);
    const [slots, assignments] = await Promise.all([
      this.classSlotRepository.find({
        where: { section_id: id },
        order: { semester_id: 'ASC', day: 'ASC', start: 'ASC' },
      }),
      this.cstRepository.find({ where: { section_id: id }, order: { semester_id: 'ASC' } }),
    ]);
    return {
      section_id: section.id,
      class_slots: slots.map((s) => ({
        id: s.id,
        semester_id: s.semester_id,
        course_id: s.course_id,
        room_id: s.room_id,
        day: s.day,
        start: s.start,
        end: s.end,
        week: s.week,
        locked: s.locked,
        skipped: s.skipped,
      })),
      assignments: assignments.map((a) => ({
        id: a.id,
        semester_id: a.semester_id,
        course_id: a.course_id,
        teacher_ids: a.teacher_ids ?? [],
        combined_section_ids: a.combined_section_ids ?? null,
      })),
    };
  }

  async delete(id: string) {
    const section = await this.findById(id);

    const [slotCount, assignmentCount] = await Promise.all([
      this.classSlotRepository.count({ where: { section_id: id } }),
      this.cstRepository.count({ where: { section_id: id } }),
    ]);

    if (slotCount > 0 || assignmentCount > 0) {
      throw new ConflictException(
        `Cannot delete section "${section.name}": ${slotCount} class slot(s) and ${assignmentCount} teacher assignment(s) still reference it. Remove them first.`,
      );
    }

    await this.sectionRepository.remove(section);
    return { success: true };
  }
}
