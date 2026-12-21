import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, Repository } from 'typeorm';
import { PriorityClass } from '../../entities/priority-class.entity';
import { Course } from '../../entities/course.entity';
import { CreatePriorityClassBatchDto, CreatePriorityClassDto, SaveCourseRoomsDto } from '../../dtos/priority-class.dto';
import { UpdatePriorityClassDto } from '../../dtos/update-priority-class.dto';

@Injectable()
export class PriorityClassesService {
  constructor(
    @InjectRepository(PriorityClass)
    private readonly priorityClassRepository: Repository<PriorityClass>,
    private readonly dataSource: DataSource,
  ) {}

  async findAll(semesterId?: string) {
    if (semesterId) {
      return this.priorityClassRepository.find({
        where: { semester_id: semesterId },
        relations: ['semester', 'department', 'section'],
        order: { created_at: 'DESC' },
      });
    }
    return this.priorityClassRepository.find({
      relations: ['semester', 'department', 'section'],
      order: { created_at: 'DESC' },
    });
  }

  async findById(id: string) {
    const entry = await this.priorityClassRepository.findOne({
      where: { id },
      relations: ['semester', 'department', 'section'],
    });
    if (!entry) throw new NotFoundException(`Priority Class with ID ${id} not found`);
    return entry;
  }

  async create(dto: CreatePriorityClassDto) {
    const entry = this.priorityClassRepository.create(dto);
    await this.priorityClassRepository.save(entry);
    return this.findById(entry.id);
  }

  /** One rule per section, saved together: either all of them exist afterwards or none. */
  async createBatch({ section_ids, ...rule }: CreatePriorityClassBatchDto) {
    const saved = await this.priorityClassRepository.save(
      section_ids.map((section_id) => this.priorityClassRepository.create({ ...rule, section_id })),
    );
    return this.priorityClassRepository.find({
      where: { id: In(saved.map((p) => p.id)) },
      relations: ['semester', 'department', 'section'],
    });
  }

  /** Replaces the course-to-room mappings of the given sections for the listed
   *  courses, all together. Returns the semester's ROOM rules. */
  async saveCourseRooms(dto: SaveCourseRoomsDto) {
    const courses = await this.dataSource.getRepository(Course).find({
      where: { id: In(dto.mappings.map((m) => m.course_id)) },
    });
    await this.dataSource.transaction(async (manager) => {
      for (const m of dto.mappings) {
        await manager
          .createQueryBuilder()
          .delete()
          .from(PriorityClass)
          .where('semester_id = :sem AND kind = :kind AND section_id IN (:...sections) AND course_ids = ARRAY[:course]::uuid[]', {
            sem: dto.semester_id,
            kind: 'ROOM',
            sections: dto.section_ids,
            course: m.course_id,
          })
          .execute();
        if (!m.room_id) continue;
        const course = courses.find((c) => c.id === m.course_id);
        if (!course) throw new NotFoundException(`Course ${m.course_id} not found`);
        await manager.insert(
          PriorityClass,
          dto.section_ids.map((section_id) => ({
            semester_id: dto.semester_id,
            department_id: dto.department_id,
            level: dto.level,
            term: dto.term,
            section_id,
            kind: 'ROOM' as const,
            course_type: course.course_type.startsWith('theory') ? ('Theory' as const) : ('Sessional' as const),
            course_ids: [m.course_id],
            room_ids: [m.room_id],
            days: [],
            time_slots: null,
          })),
        );
      }
    });
    return this.priorityClassRepository.find({
      where: { semester_id: dto.semester_id, kind: 'ROOM' },
      relations: ['semester', 'department', 'section'],
    });
  }

  async update(id: string, dto: UpdatePriorityClassDto) {
    const res = await this.priorityClassRepository.update(id, dto);
    if (res.affected === 0) throw new NotFoundException(`Priority Class with ID ${id} not found`);
    return this.findById(id);
  }

  async delete(id: string) {
    const entry = await this.findById(id);
    await this.priorityClassRepository.remove(entry);
    return { success: true };
  }
}
