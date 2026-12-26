import { Injectable, NotFoundException, BadRequestException, ConflictException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, IsNull, Repository } from 'typeorm';
import { ClassSlot } from '../../entities/class-slot.entity';
import { Course } from '../../entities/course.entity';
import { Section } from '../../entities/section.entity';
import { Room } from '../../entities/room.entity';
import { Period } from '../../entities/period.entity';
import { CourseSectionTeacher } from '../../entities/course-section-teacher.entity';
import { TeacherUnavailability } from '../../entities/teacher-unavailability.entity';
import { RoomUnavailability } from '../../entities/room-unavailability.entity';
import { CourseLabSection } from '../../entities/course-lab-section.entity';
import { CoupleClassSlotsDto, CreateClassSlotDto, MoveClassSlotDto } from '../../dtos/class-slot.dto';
import { UpdateClassSlotDto } from '../../dtos/update-dtos/update-class-slot.dto';
import { CheckConflictsDto } from '../../dtos/check-conflicts.dto';
import { Conflict } from './interfaces/conflict.interface';

/** Where and when a class meets. */
type Placement = Pick<ClassSlot, 'day' | 'start' | 'end' | 'room_id' | 'week'>;

@Injectable()
export class ClassSlotsService {
  constructor(
    @InjectRepository(ClassSlot)
    private readonly classSlotRepository: Repository<ClassSlot>,
    @InjectRepository(Course)
    private readonly courseRepository: Repository<Course>,
    @InjectRepository(Section)
    private readonly sectionRepository: Repository<Section>,
    @InjectRepository(Room)
    private readonly roomRepository: Repository<Room>,
    @InjectRepository(CourseSectionTeacher)
    private readonly cstRepository: Repository<CourseSectionTeacher>,
    @InjectRepository(TeacherUnavailability)
    private readonly teacherUnavailabilityRepository: Repository<TeacherUnavailability>,
    @InjectRepository(RoomUnavailability)
    private readonly roomUnavailabilityRepository: Repository<RoomUnavailability>,
    @InjectRepository(CourseLabSection)
    private readonly labSectionRepository: Repository<CourseLabSection>,
    private readonly dataSource: DataSource,
  ) {}

  async findBySemester(semesterId: string): Promise<ClassSlot[]> {
    return this.classSlotRepository.find({
      where: { semester_id: semesterId },
      relations: ['course', 'section', 'room'],
    });
  }

  async findById(id: string): Promise<ClassSlot> {
    const slot = await this.classSlotRepository.findOne({
      where: { id },
      relations: ['course', 'section', 'room', 'semester'],
    });
    if (!slot) {
      throw new NotFoundException(`Class slot with ID ${id} not found`);
    }
    return slot;
  }

  async create(dto: CreateClassSlotDto): Promise<ClassSlot> {
    // Check for conflicts
    const cst = await this.cstRepository.findOne({
      where: {
        semester_id: dto.semester_id,
        course_id: dto.course_id,
        section_id: dto.section_id,
      },
    });

    const teacherIds = cst ? cst.teacher_ids : [];

    const conflictDto: CheckConflictsDto = {
      ...dto,
      teacher_ids: teacherIds,
    };

    // A skipped class is never placed on the routine, so it cannot clash with
    // anything — skip conflict validation when creating one.
    if (!dto.skipped) {
      const conflicts = await this.checkConflicts(conflictDto);
      if (conflicts.length > 0) {
        throw new ConflictException({ message: 'Conflicts detected', conflicts });
      }
    }

    const slot = this.classSlotRepository.create({
      ...dto,
      week: dto.week || 'EVERY',
    });

    const saved = await this.classSlotRepository.save(slot);
    await this.unskip(this.dataSource.manager, saved);
    return saved;
  }

  async update(id: string, dto: UpdateClassSlotDto): Promise<ClassSlot> {
    const slot = await this.findById(id);

    // Check if only locked/skipped flags are being modified - compare all keys!
    let onlyModifyingFlags = true;
    for (const key of Object.keys(dto)) {
      if (key === 'locked' || key === 'skipped') continue;
      // @ts-ignore
      if (dto[key] !== slot[key]) {
        onlyModifyingFlags = false;
        break;
      }
    }

    // Skip conflict validation when only the locked/skipped flags change, and
    // whenever the slot is (or becomes) skipped — it is not placed on the routine.
    const willBeSkipped = dto.skipped ?? slot.skipped;
    if (!onlyModifyingFlags && !willBeSkipped) {
      // Get teacher ids - check if it's a lab slot or regular
      let teacherIds: string[] = [];
      if (slot.lab_section_id) {
        const labSection = await this.labSectionRepository?.findOne({ 
          where: { id: slot.lab_section_id } 
        });
        teacherIds = labSection?.teacher_ids ?? [];
      } else {
        const cst = await this.cstRepository.findOne({
          where: {
            semester_id: dto.semester_id || slot.semester_id,
            course_id: dto.course_id || slot.course_id,
            section_id: dto.section_id || slot.section_id,
          },
        });
        teacherIds = cst ? cst.teacher_ids : [];
      }

      const conflictDto: CheckConflictsDto = {
        semester_id: dto.semester_id || slot.semester_id,
        course_id: dto.course_id || slot.course_id,
        section_id: dto.section_id || slot.section_id,
        lab_section_id: dto.lab_section_id || slot.lab_section_id,
        day: dto.day || slot.day,
        start: dto.start || slot.start,
        end: dto.end || slot.end,
        room_id: dto.room_id !== undefined ? dto.room_id : slot.room_id,
        week: dto.week || slot.week,
        teacher_ids: teacherIds,
        ignoreSlotId: id,
        ignoreCourseSectionSlots: true,
      };

      const conflicts = this.causedByMove(slot, conflictDto, await this.checkConflicts(conflictDto));
      if (conflicts.length > 0) {
        throw new ConflictException({ message: 'Conflicts detected', conflicts });
      }
    }

    // `room_id` is both a plain column and the join column of the `room` relation,
    // and on save the relation wins: a stale `room` left over from the load would
    // write the OLD room id back, and setting `slot.room = null` makes TypeORM copy
    // that null onto `slot.room_id` after the update — so the row on disk is right
    // but the entity returned to the client says the class has no room, and the
    // routine view blanks the room until the next full reload. Dropping the property
    // entirely leaves the FK column as the only thing describing the room, which
    // persists correctly *and* comes back correct.
    delete (slot as { room?: Room | null }).room;

    // Locked and skipped are mutually exclusive: turning one on turns the other
    // off, so a course-section can never sit in both lists at once.
    if (dto.skipped === true) dto.locked = false;
    if (dto.locked === true) dto.skipped = false;

    Object.assign(slot, dto);
    await this.classSlotRepository.save(slot);

    // Re-read so the response carries the same fully-populated shape as GET.
    return this.findById(id);
  }

  /** Teacher roster occupying a slot — lab group first, else the course+section assignment. */
  private async teacherIdsForSlot(slot: ClassSlot): Promise<string[]> {
    if (slot.lab_section_id) {
      const lab = await this.labSectionRepository.findOne({ where: { id: slot.lab_section_id } });
      return lab?.teacher_ids ?? [];
    }
    const cst = await this.cstRepository.findOne({
      where: {
        semester_id: slot.semester_id,
        course_id: slot.course_id,
        section_id: slot.section_id,
      },
    });
    return cst?.teacher_ids ?? [];
  }

  /**
   * Exchange the day/time of two class slots atomically.
   *
   * Each class keeps its own course, section, room, teachers and week pattern —
   * only WHEN it meets is swapped, so two cells of a routine trade places whole.
   * Both slots are ignored while validating, because they are moving together.
   * With force=true the swap is written even when conflicts remain.
   */
  async swapSlots(slotAId: string, slotBId: string, force = false): Promise<{ slots: ClassSlot[]; conflicts: Conflict[] }> {
    if (slotAId === slotBId) {
      throw new BadRequestException('Cannot swap a class with itself');
    }
    const a = await this.findById(slotAId);
    const b = await this.findById(slotBId);
    if (a.semester_id !== b.semester_id) {
      throw new BadRequestException('Both classes must belong to the same semester');
    }

    const [teachersA, teachersB] = await Promise.all([
      this.teacherIdsForSlot(a),
      this.teacherIdsForSlot(b),
    ]);

    const dtoFor = (slot: ClassSlot, target: ClassSlot, teacherIds: string[]): CheckConflictsDto => ({
      semester_id: slot.semester_id,
      course_id: slot.course_id,
      section_id: slot.section_id,
      lab_section_id: slot.lab_section_id,
      day: target.day,
      start: target.start,
      end: target.end,
      room_id: slot.room_id,
      week: slot.week as 'EVERY' | 'EVEN' | 'ODD',
      teacher_ids: teacherIds,
      ignoreSlotIds: [a.id, b.id],
      ignoreCourseSectionSlots: true,
    });

    const conflicts: Conflict[] = [
      ...this.causedByMove(a, b, await this.checkConflicts(dtoFor(a, b, teachersA))),
      ...this.causedByMove(b, a, await this.checkConflicts(dtoFor(b, a, teachersB))),
    ];

    if (conflicts.length > 0 && !force) {
      throw new ConflictException({ message: 'Conflicts detected', conflicts });
    }

    const aTime = { day: a.day, start: a.start, end: a.end };
    const bTime = { day: b.day, start: b.start, end: b.end };

    await this.dataSource.transaction(async (manager) => {
      // `room` is the relation behind `room_id`; a stale copy would write the old
      // room back on save (same reason as in `update`).
      delete (a as { room?: Room | null }).room;
      delete (b as { room?: Room | null }).room;
      Object.assign(a, bTime);
      Object.assign(b, aTime);
      await manager.save(ClassSlot, a);
      await manager.save(ClassSlot, b);
    });

    const slots = await Promise.all([this.findById(a.id), this.findById(b.id)]);
    return { slots, conflicts };
  }

  /**
   * Move one class to another day/time, and optionally another room or week
   * pattern (drag and drop on a routine view, or a conflict suggestion).
   *
   * A sessional class may only land on one of the configured sessional periods.
   * Every section taking the class must be free there, which cannot be forced;
   * teacher and room conflicts, and two lab groups of one section meeting at the
   * same time, are refused unless force=true.
   */
  async move(
    id: string,
    dto: MoveClassSlotDto,
  ): Promise<{ slot: ClassSlot; assignment: CourseSectionTeacher | null }> {
    const slot = await this.findById(id);
    this.assertUnlocked(slot);
    if (slot.course.course_type.startsWith('sessional')) {
      const periods = await this.dataSource.getRepository(Period).find({ where: { kind: 'sessional', is_break: false } });
      const hhmm = (t: string) => t.slice(0, 5);
      if (!periods.some((p) => hhmm(p.start) === hhmm(dto.start) && hhmm(p.end) === hhmm(dto.end))) {
        throw new BadRequestException('A sessional class can only be moved to a sessional time slot');
      }
    }

    const place: Placement = {
      day: dto.day,
      start: dto.start,
      end: dto.end,
      room_id: dto.room_id ?? slot.room_id,
      week: dto.week ?? slot.week,
    };
    const { blocked, messages } = await this.judgePlacement(slot, place, [id]);
    if (blocked) throw new ConflictException(`The section already has ${blocked} at that time`);
    if (!dto.force) this.assertNoConflicts(messages);

    const assignment = await this.dataSource.transaction((manager) => this.place(manager, slot, place));
    return { slot: await this.findById(id), assignment };
  }

  /**
   * Couple two 0.75-credit sessionals: they share one day and time, one meeting in
   * odd weeks and the other in even weeks. The anchor stays where it is (an anchor
   * running every week becomes odd-week); the partner moves to it. Any conflict is
   * refused unless force=true.
   */
  async couple(dto: CoupleClassSlotsDto): Promise<{ slots: ClassSlot[]; assignment: CourseSectionTeacher | null }> {
    if (dto.anchor_id === dto.partner_id) throw new BadRequestException('A class cannot be coupled with itself');
    const [anchor, partner] = await Promise.all([this.findById(dto.anchor_id), this.findById(dto.partner_id)]);
    if (anchor.semester_id !== partner.semester_id) {
      throw new BadRequestException('Both classes must belong to the same semester');
    }
    if ([anchor, partner].some((s) => s.course.course_type !== 'sessional_0.75')) {
      throw new BadRequestException('Only 0.75 credit sessional classes can be coupled');
    }
    this.assertUnlocked(partner);
    if (anchor.week === 'EVERY') this.assertUnlocked(anchor);

    const anchorWeek = anchor.week === 'EVERY' ? 'ODD' : anchor.week;
    const place: Placement = {
      day: anchor.day,
      start: anchor.start,
      end: anchor.end,
      room_id: dto.keep_room ? partner.room_id : anchor.room_id,
      week: anchorWeek === 'ODD' ? 'EVEN' : 'ODD',
    };
    if (!dto.force) {
      const { blocked, messages } = await this.judgePlacement(partner, place, [anchor.id, partner.id]);
      this.assertNoConflicts([
        ...(blocked ? [`The section already has ${blocked} at that time`] : []),
        ...messages,
      ]);
    }

    const assignment = await this.dataSource.transaction(async (manager) => {
      if (anchor.week !== anchorWeek) await manager.update(ClassSlot, anchor.id, { week: anchorWeek });
      return this.place(manager, partner, place);
    });
    return { slots: await Promise.all([this.findById(anchor.id), this.findById(partner.id)]), assignment };
  }

  private assertUnlocked(slot: ClassSlot) {
    if (slot.locked) {
      throw new BadRequestException(`${slot.course.code} is locked. Unlock it before moving it`);
    }
  }

  private assertNoConflicts(messages: string[]) {
    if (messages.length > 0) {
      throw new ConflictException({ message: messages.join(' | '), conflicts: messages.map((message) => ({ message })) });
    }
  }

  private assignmentOf(slot: ClassSlot): Promise<CourseSectionTeacher | null> {
    if (slot.lab_section_id) return Promise.resolve(null);
    return this.cstRepository.findOne({
      where: { semester_id: slot.semester_id, course_id: slot.course_id, section_id: slot.section_id },
    });
  }

  /** The course's own meetings for this section, in the order its per-class
   *  teachers (`slot_teacher_ids`) are stored. */
  private async siblingsInOrder(slot: ClassSlot): Promise<ClassSlot[]> {
    return this.inWeekOrder(
      await this.classSlotRepository.find({
        where: {
          semester_id: slot.semester_id, course_id: slot.course_id, section_id: slot.section_id, lab_section_id: IsNull(),
        },
      }),
    );
  }

  /** What would be wrong with `slot` at `at`. `blocked` is a class its students
   *  already attend then; `messages` are teacher, room, same-day and lab-group conflicts. */
  private async judgePlacement(
    slot: ClassSlot,
    at: Placement,
    ignoreIds: string[],
  ): Promise<{ blocked: string | null; messages: string[] }> {
    const [cst, lab] = await Promise.all([
      this.assignmentOf(slot),
      slot.lab_section_id ? this.labSectionRepository.findOne({ where: { id: slot.lab_section_id } }) : null,
    ]);
    const sectionIds = lab ? lab.section_ids : [slot.section_id, ...(cst?.combined_section_ids ?? [])];
    const { blocked, labClash } = await this.sectionsOccupied(slot, sectionIds, at, ignoreIds);

    let teacher_ids = lab ? lab.teacher_ids ?? [] : cst?.teacher_ids ?? [];
    if (cst?.slot_teacher_ids?.length) {
      const own = cst.slot_teacher_ids[(await this.siblingsInOrder(slot)).findIndex((s) => s.id === slot.id)];
      if (own?.length) teacher_ids = own;
    }
    const found = await this.checkConflicts({
      semester_id: slot.semester_id,
      course_id: slot.course_id,
      section_id: slot.section_id,
      lab_section_id: slot.lab_section_id,
      day: at.day,
      start: at.start,
      end: at.end,
      room_id: at.room_id,
      week: at.week,
      teacher_ids,
      ignoreSlotIds: ignoreIds,
    });
    // Sections are judged above. Keeping the room means its size and type are not
    // this change's doing.
    const skip = ['section_double', ...(at.room_id === slot.room_id ? ['room_capacity', 'room_type'] : [])];
    return {
      blocked,
      messages: [
        ...this.causedByMove(slot, at, found).filter((c) => !skip.includes(c.type)).map((c) => c.message),
        ...(labClash ? [`The section also has a lab of ${labClash} at that time`] : []),
      ],
    };
  }

  /** A class that stays on its day did not cause a same-day conflict it already had,
   *  so that conflict must not block changing its time or room. */
  private causedByMove(from: { day: string }, to: { day: string }, conflicts: Conflict[]): Conflict[] {
    return from.day === to.day ? conflicts.filter((c) => c.type !== 'self_duplicate') : conflicts;
  }

  /** Writes a placement. Per-class teachers are stored by position in the week, so
   *  when the order changes they are reordered too and every class keeps its own
   *  teacher; the changed assignment is returned, otherwise null. */
  private async place(manager: EntityManager, slot: ClassSlot, at: Placement): Promise<CourseSectionTeacher | null> {
    const cst = await this.assignmentOf(slot);
    const before = cst?.slot_teacher_ids?.length ? await this.siblingsInOrder(slot) : [];
    const after = this.inWeekOrder(before.map((s) => (s.id === slot.id ? { ...s, day: at.day, start: at.start } : s)));
    await manager.update(ClassSlot, slot.id, { ...at });
    if (!after.some((s, i) => s.id !== before[i].id)) return null;
    cst.slot_teacher_ids = after.map((s) => cst.slot_teacher_ids[before.findIndex((b) => b.id === s.id)] ?? []);
    return manager.save(CourseSectionTeacher, cst);
  }

  private inWeekOrder<T extends { day: string; start: string }>(slots: T[]): T[] {
    const days = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
    return [...slots].sort((a, b) => days.indexOf(a.day) - days.indexOf(b.day) || a.start.localeCompare(b.start));
  }

  /** Courses already meeting any of these sections at that time, including
   *  combined classes and lab groups, which hold no section_id of theirs.
   *  Lab groups of one course split a section between them and may run together;
   *  labs of different courses only clash when the same students attend both. */
  private async sectionsOccupied(
    slot: ClassSlot,
    sectionIds: string[],
    at: Placement,
    ignoreIds: string[],
  ): Promise<{ blocked: string | null; labClash: string | null }> {
    const semester_id = slot.semester_id;
    const [others, csts, labs] = await Promise.all([
      this.classSlotRepository.find({ where: { semester_id, day: at.day }, relations: ['course'] }),
      this.cstRepository.find({ where: { semester_id } }),
      this.labSectionRepository.find({ where: { semester_id } }),
    ]);
    const taking = (s: ClassSlot): string[] =>
      s.lab_section_id
        ? labs.find((l) => l.id === s.lab_section_id)?.section_ids ?? []
        : [
            s.section_id,
            ...(csts.find((c) => c.course_id === s.course_id && c.section_id === s.section_id)?.combined_section_ids ?? []),
          ];
    const hits = others.filter(
      (s) =>
        !ignoreIds.includes(s.id) &&
        this.timesOverlap(s.start, s.end, at.start, at.end) &&
        this.weeksOverlap(s.week, at.week) &&
        taking(s).some((x) => sectionIds.includes(x)),
    );
    const bothLabs = (s: ClassSlot) => !!s.lab_section_id && !!slot.lab_section_id;
    const codeOf = (s?: ClassSlot) => (s ? s.course?.code ?? 'another class' : null);
    return {
      blocked: codeOf(hits.find((s) => !bothLabs(s) || s.lab_section_id === slot.lab_section_id)),
      labClash: codeOf(hits.find((s) => bothLabs(s) && s.course_id !== slot.course_id)),
    };
  }

  async delete(id: string): Promise<void> {
    const slot = await this.findById(id);
    await this.classSlotRepository.remove(slot);
  }

  async deleteForCourseSection(courseId: string, sectionId: string, semesterId: string): Promise<void> {
    await this.classSlotRepository
      .createQueryBuilder()
      .delete()
      .where('semester_id = :semesterId', { semesterId })
      .andWhere('course_id = :courseId', { courseId })
      .andWhere('section_id = :sectionId', { sectionId })
      .andWhere('locked = :locked', { locked: false })
      .andWhere('skipped = :skipped', { skipped: false })
      .execute();
  }

  /**
   * Atomically replace all class slots for a course-section, preserving locked slots.
   * When force=false (default), throws ConflictException if any slot has conflicts.
   * When force=true, skips conflict validation and saves regardless.
   */
  async batchReplace(
    semesterId: string,
    courseId: string,
    sectionId: string,
    slots: Array<{ day: string; start: string; end: string; room_id: string; week?: string }>,
    force = false,
  ): Promise<ClassSlot[]> {
    if (!force) {
      const cst = await this.cstRepository.findOne({
        where: { semester_id: semesterId, course_id: courseId, section_id: sectionId },
      });
      const teacherIds = cst ? cst.teacher_ids : [];

      for (let i = 0; i < slots.length; i++) {
        const s = slots[i];
        const conflictDto: CheckConflictsDto = {
          semester_id: semesterId,
          course_id: courseId,
          section_id: sectionId,
          day: s.day,
          start: s.start,
          end: s.end,
          room_id: s.room_id,
          week: (s.week || 'EVERY') as any,
          teacher_ids: teacherIds,
          ignoreCourseSectionSlots: true,
          siblingSlots: slots
            .filter((_, j) => j !== i)
            .map((x, j) => ({
              id: `__sibling_${j}__`,
              day: x.day, start: x.start, end: x.end,
              week: x.week || 'EVERY',
              semester_id: semesterId, course_id: courseId, section_id: sectionId,
            })),
        };
        const conflicts = await this.checkConflicts(conflictDto);
        if (conflicts.length > 0) {
          throw new ConflictException({
            message: `Class ${i + 1} has conflicts: ${conflicts.map((c) => c.message).join('; ')}`,
          });
        }
      }
    }

    return this.dataSource.transaction(async (manager) => {
      // Fetch existing slots to keep locked and skipped ones
      const existingSlots = await manager.find(ClassSlot, {
        where: {
          semester_id: semesterId,
          course_id: courseId,
          section_id: sectionId,
          lab_section_id: null,
        },
      });
      
      const lockedSlots = existingSlots.filter(s => s.locked);
      const skippedSlots = existingSlots.filter(s => s.skipped);
      
      // Delete non-locked, non-skipped slots
      await manager
        .createQueryBuilder()
        .delete()
        .from(ClassSlot)
        .where('semester_id = :semesterId AND course_id = :courseId AND section_id = :sectionId AND lab_section_id IS NULL AND locked = false AND skipped = false', {
          semesterId,
          courseId,
          sectionId,
        })
        .execute();
        
      // Create new non-locked slots
      const newEntities = slots.map((s) =>
        manager.create(ClassSlot, {
          semester_id: semesterId,
          course_id: courseId,
          section_id: sectionId,
          day: s.day,
          start: s.start,
          end: s.end,
          room_id: s.room_id,
          week: (s.week || 'EVERY') as any,
          locked: false,
          skipped: false,
        }),
      );
      
      // Save new slots and keep locked/skipped ones
      const savedNew = await manager.save(ClassSlot, newEntities);
      if (savedNew.length > 0) await this.unskip(manager, savedNew[0]);
      return [...lockedSlots, ...skippedSlots, ...savedNew];
    });
  }

  /** A class given a room, day and time is no longer skipped. */
  private async unskip(manager: EntityManager, slot: Pick<ClassSlot, 'semester_id' | 'course_id' | 'section_id' | 'lab_section_id'>) {
    if (slot.lab_section_id) {
      await manager.update(CourseLabSection, { id: slot.lab_section_id, skipped: true }, { skipped: false });
    } else if (slot.section_id) {
      await manager.update(
        CourseSectionTeacher,
        { semester_id: slot.semester_id, course_id: slot.course_id, section_id: slot.section_id, skipped: true },
        { skipped: false },
      );
    }
  }

  async checkConflicts(dto: CheckConflictsDto): Promise<Conflict[]> {
    const conflicts: Conflict[] = [];

    const course = await this.courseRepository.findOne({ where: { id: dto.course_id } });

    if (!course) {
      return [];
    }

    // Get total students - if lab section, get sum of all linked sections divided by lab count
    let totalStudents = 0;
    let isLab = false;
    if (dto.lab_section_id) {
      isLab = true;
      const labSection = await this.labSectionRepository.findOne({
        where: { id: dto.lab_section_id },
      });
      if (labSection?.section_ids.length) {
        const sections = await this.sectionRepository.findByIds(labSection.section_ids);
        totalStudents = sections.reduce((sum, s) => sum + s.total_students, 0);
        // Get number of lab sections for this course and semester
        const labSectionsCount = await this.labSectionRepository.count({
          where: { 
            course_id: labSection.course_id, 
            semester_id: labSection.semester_id 
          }
        });
        if (labSectionsCount > 0) {
          totalStudents = Math.ceil(totalStudents / labSectionsCount);
        }
      }
    } else if (dto.section_id) {
      const section = await this.sectionRepository.findOne({ where: { id: dto.section_id } });
      totalStudents = section?.total_students ?? 0;
    }

    if (dto.room_id) {
      const room = await this.roomRepository.findOne({ where: { id: dto.room_id } });
      if (room) {
        if (room.capacity < totalStudents) {
          conflicts.push({
            type: 'room_capacity',
            message: `Room ${room.name} capacity (${room.capacity}) < per-lab students (${totalStudents})`,
          });
        }

        const isTheory = course.course_type.includes('theory');
        const isSessional = course.course_type.includes('sessional');
        const roomOk = room.room_type === 'Both' || (isTheory && room.room_type === 'Theory') || (isSessional && room.room_type === 'Sessional');
        if (!roomOk) {
          conflicts.push({
            type: 'room_type',
            message: `Room ${room.name} is ${room.room_type} but course needs ${isTheory ? 'Theory' : 'Sessional'}`,
          });
        }

        const roomConflicts = await this.checkRoomConflicts(dto);
        conflicts.push(...roomConflicts);

        const roomUnavailability = await this.checkRoomUnavailability(dto);
        conflicts.push(...roomUnavailability);
      }
    }

    if (dto.teacher_ids && dto.teacher_ids.length > 0) {
      const teacherConflicts = await this.checkTeacherConflicts(dto);
      conflicts.push(...teacherConflicts);

      const teacherUnavailability = await this.checkTeacherUnavailability(dto);
      conflicts.push(...teacherUnavailability);
    }

    if (isLab) {
      // For lab sections, check conflicts for each linked section
      const labSection = await this.labSectionRepository.findOne({
        where: { id: dto.lab_section_id },
      });
      if (labSection?.section_ids.length) {
        for (const sectionId of labSection.section_ids) {
          const sectionConflicts = await this.checkSectionConflicts({
            ...dto,
            section_id: sectionId,
          });
          conflicts.push(...sectionConflicts);
        }
      }
    } else {
      const sectionConflicts = await this.checkSectionConflicts(dto);
      conflicts.push(...sectionConflicts);
    }

    conflicts.push(...(await this.checkSameDayClasses(dto, course.code)));

    return conflicts;
  }

  /** A course meets a section (or a lab section) at most once a day, whether or not
   *  the two classes overlap. `siblingSlots`, when given, are the course's other
   *  classes and replace the saved ones. */
  private async checkSameDayClasses(dto: CheckConflictsDto, courseCode: string): Promise<Conflict[]> {
    if (!dto.lab_section_id && !dto.section_id) return [];
    const others =
      dto.siblingSlots ??
      (await this.classSlotRepository.find({
        where: {
          semester_id: dto.semester_id,
          course_id: dto.course_id,
          day: dto.day,
          skipped: false,
          ...(dto.lab_section_id
            ? { lab_section_id: dto.lab_section_id }
            : { section_id: dto.section_id, lab_section_id: IsNull() }),
        },
      }));
    return others
      .filter(
        (s) =>
          s.day === dto.day &&
          s.id !== dto.ignoreSlotId &&
          !dto.ignoreSlotIds?.includes(s.id) &&
          this.weeksOverlap(s.week, dto.week || 'EVERY'),
      )
      .map((s) => ({
        type: 'self_duplicate',
        message: `${courseCode} has another class for this section on the same day, ${s.day} ${s.start.slice(0, 5)}-${s.end.slice(0, 5)}`,
      }));
  }

  private async checkRoomConflicts(dto: CheckConflictsDto): Promise<Conflict[]> {
    const conflicts: Conflict[] = [];
    const room = await this.roomRepository.findOne({ where: { id: dto.room_id } });

    const dbSlots = await this.classSlotRepository.find({
      where: { semester_id: dto.semester_id, room_id: dto.room_id, day: dto.day },
      relations: ['course', 'section'],
    });
    const siblings = (dto.siblingSlots ?? []).filter((s) => s.day === dto.day);
    const allSlots = [...dbSlots, ...siblings];

    for (const slot of allSlots) {
      if (slot.id === dto.ignoreSlotId) continue;
      if (dto.ignoreSlotIds?.includes(slot.id)) continue;
      // Only skip slots from the exact same lab section, not other lab sections of same course
      const shouldIgnore = 
        (dto.ignoreCourseSectionSlots && 
          slot.course_id === dto.course_id && 
          (
            (dto.section_id && slot.section_id === dto.section_id) || 
            (dto.lab_section_id && slot.lab_section_id === dto.lab_section_id)
          )
        );
      if (shouldIgnore) continue;
      if (!this.timesOverlap(slot.start, slot.end, dto.start, dto.end)) continue;
      if (!this.weeksOverlap(slot.week, dto.week || 'EVERY')) continue;
      const courseLabel = (slot as any).course ? `${(slot as any).course?.code} - ${(slot as any).course?.name}` : 'another course';
      const otherLabSection = slot.lab_section_id 
        ? await this.labSectionRepository.findOne({ where: { id: slot.lab_section_id } })
        : null;
      const sectionLabel = otherLabSection 
        ? otherLabSection.label 
        : (slot as any).section ? `Level ${(slot as any).section?.level} Term ${(slot as any).section?.term} Sec ${(slot as any).section?.name}` : 'Lab';
      conflicts.push({
        type: 'room_double',
        message: `Room ${room?.name} already booked ${slot.day} ${slot.start}-${slot.end} by ${courseLabel} (${sectionLabel})`,
      });
    }

    return conflicts;
  }

  private async checkTeacherConflicts(dto: CheckConflictsDto): Promise<Conflict[]> {
    const conflicts: Conflict[] = [];

    const dbSlots = await this.classSlotRepository.find({
      where: { semester_id: dto.semester_id, day: dto.day },
      relations: ['course', 'section'],
    });
    const siblings = (dto.siblingSlots ?? []).filter((s) => s.day === dto.day);
    const allSlots = [...dbSlots, ...siblings];

    for (const slot of allSlots) {
      if (slot.id === dto.ignoreSlotId) continue;
      if (dto.ignoreSlotIds?.includes(slot.id)) continue;
      // Only skip if it's exactly the same lab section (not other lab sections of same course)
      if (dto.ignoreCourseSectionSlots && 
          slot.course_id === dto.course_id && 
          ((dto.section_id && slot.section_id === dto.section_id) ||
           (dto.lab_section_id && slot.lab_section_id === dto.lab_section_id))) {
        continue;
      }

      // Get teacher ids for this slot - check if it's a lab slot or regular
      let slotTeacherIds: string[] = [];
      if (slot.lab_section_id) {
        const labSection = await this.labSectionRepository.findOne({
          where: { id: slot.lab_section_id },
        });
        slotTeacherIds = labSection?.teacher_ids ?? [];
      } else {
        const cst = await this.cstRepository.findOne({
          where: { semester_id: dto.semester_id, course_id: slot.course_id, section_id: slot.section_id },
        });
        slotTeacherIds = cst?.teacher_ids ?? [];
      }

      if (!slotTeacherIds.some((tid) => dto.teacher_ids.includes(tid))) continue;
      if (!this.timesOverlap(slot.start, slot.end, dto.start, dto.end)) continue;
      if (!this.weeksOverlap(slot.week, dto.week || 'EVERY')) continue;

      const courseLabel = (slot as any).course ? `${(slot as any).course?.code} - ${(slot as any).course?.name}` : 'another course';
      const otherLabSection = slot.lab_section_id 
        ? await this.labSectionRepository.findOne({ where: { id: slot.lab_section_id } })
        : null;
      const sectionLabel = otherLabSection 
        ? otherLabSection.label 
        : (slot as any).section ? `Level ${(slot as any).section?.level} Term ${(slot as any).section?.term} Sec ${(slot as any).section?.name}` : 'Lab';
      conflicts.push({
        type: 'teacher_double',
        message: `Assigned teacher already has class ${courseLabel} (${sectionLabel}) ${slot.day} ${slot.start}-${slot.end}`,
      });
    }

    return conflicts;
  }

  private async checkTeacherUnavailability(dto: CheckConflictsDto): Promise<Conflict[]> {
    const conflicts: Conflict[] = [];
    const unavailabilities = await this.teacherUnavailabilityRepository.find({
      where: { day: dto.day },
    });

    for (const tid of dto.teacher_ids) {
      const teacherUnavail = unavailabilities.filter(u => u.teacher_id === tid);
      for (const u of teacherUnavail) {
        if (this.timesOverlap(u.start, u.end, dto.start, dto.end)) {
          conflicts.push({
            type: 'teacher_unavailable',
            message: `Teacher is unavailable on ${dto.day} ${u.start}-${u.end}${u.reason ? ` (${u.reason})` : ''}`,
          });
        }
      }
    }
    return conflicts;
  }

  private async checkRoomUnavailability(dto: CheckConflictsDto): Promise<Conflict[]> {
    const conflicts: Conflict[] = [];
    const unavailabilities = await this.roomUnavailabilityRepository.find({
      where: { room_id: dto.room_id },
    });

    for (const u of unavailabilities) {
      if (u.days.includes(dto.day)) {
        if (this.timesOverlap(u.start, u.end, dto.start, dto.end)) {
          conflicts.push({
            type: 'room_unavailable',
            message: `Room is unavailable on ${dto.day} ${u.start}-${u.end}${u.reason ? ` (${u.reason})` : ''}`,
          });
        }
      }
    }
    return conflicts;
  }

  private async checkSectionConflicts(dto: CheckConflictsDto): Promise<Conflict[]> {
    const conflicts: Conflict[] = [];

    const dbSlots = await this.classSlotRepository.find({
      where: { semester_id: dto.semester_id, section_id: dto.section_id, day: dto.day },
      relations: ['course', 'section'],
    });
    const siblings = (dto.siblingSlots ?? []).filter((s) => s.day === dto.day && s.section_id === dto.section_id);
    const allSlots = [...dbSlots, ...siblings];

    for (const slot of allSlots) {
      if (slot.id === dto.ignoreSlotId) continue;
      if (dto.ignoreSlotIds?.includes(slot.id)) continue;
      // Only skip if it's exactly the same lab section/section
      const shouldIgnore = 
        (dto.ignoreCourseSectionSlots && 
          slot.course_id === dto.course_id && 
          (
            (dto.section_id && slot.section_id === dto.section_id) || 
            (dto.lab_section_id && slot.lab_section_id === dto.lab_section_id)
          )
        );
      if (shouldIgnore) continue;
      if (!this.timesOverlap(slot.start, slot.end, dto.start, dto.end)) continue;
      if (!this.weeksOverlap(slot.week, dto.week || 'EVERY')) continue;

      const courseLabel = (slot as any).course ? `${(slot as any).course?.code} - ${(slot as any).course?.name}` : 'another course';
      const otherLabSection = slot.lab_section_id 
        ? await this.labSectionRepository.findOne({ where: { id: slot.lab_section_id } })
        : null;
      const currentSection = (slot as any).section;
      const sectionLabel = otherLabSection 
        ? otherLabSection.label 
        : currentSection ? `Level ${currentSection?.level} Term ${currentSection?.term} Sec ${currentSection?.name}` : 'Lab';
      conflicts.push({
        type: 'section_double',
        message: `Section ${sectionLabel} already has class ${courseLabel} ${slot.day} ${slot.start}-${slot.end}`,
      });
    }

    return conflicts;
  }

  private timesOverlap(s1Start: string, s1End: string, s2Start: string, s2End: string): boolean {
    const toMin = (time: string) => {
      const parts = time.split(':');
      const h = parseInt(parts[0]);
      const m = parseInt(parts[1]);
      return h * 60 + m;
    };
    return toMin(s1Start) < toMin(s2End) && toMin(s2Start) < toMin(s1End);
  }

  private weeksOverlap(w1: string, w2: string): boolean {
    if (w1 === 'EVERY' || w2 === 'EVERY') return true;
    return w1 === w2;
  }
}
