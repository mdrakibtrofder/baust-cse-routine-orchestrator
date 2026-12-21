import { EntityManager, EntityTarget, In, ObjectLiteral } from 'typeorm';
import { AppSetting } from '../../entities/app-setting.entity';
import { ClassSlot } from '../../entities/class-slot.entity';
import { Course } from '../../entities/course.entity';
import { CourseLabSection } from '../../entities/course-lab-section.entity';
import { CourseSectionTeacher } from '../../entities/course-section-teacher.entity';
import { CTAssignment } from '../../entities/ct-assignment.entity';
import { CTLevelTermDayMapping } from '../../entities/ct-level-term-day-mapping.entity';
import { CTLevelTermRoomMapping } from '../../entities/ct-level-term-room-mapping.entity';
import { CTSetting } from '../../entities/ct-setting.entity';
import { CTWeekConfig } from '../../entities/ct-week-config.entity';
import { Day } from '../../entities/day.entity';
import { Department } from '../../entities/department.entity';
import { Period } from '../../entities/period.entity';
import { PriorityClass } from '../../entities/priority-class.entity';
import { Room } from '../../entities/room.entity';
import { RoomUnavailability } from '../../entities/room-unavailability.entity';
import { Section } from '../../entities/section.entity';
import { Semester } from '../../entities/semester.entity';
import { SemesterType } from '../../entities/semester-type.entity';
import { Teacher } from '../../entities/teacher.entity';
import { TeacherUnavailability } from '../../entities/teacher-unavailability.entity';
import { Year } from '../../entities/year.entity';

/** A database row written out the way a person reads it. Two of these are
 *  compared field by field to find what an update changed. */
export interface Described {
  id: string;
  /** Identity that survives delete-and-recreate saves (e.g. course + section). */
  key: string;
  title: string;
  semesterId: string | null;
  fields: Record<string, string>;
  course?: string;
  section?: string;
  teacher?: string;
  room?: string;
  schedule?: string;
}

const NONE = '—';
const yesNo = (v: boolean) => (v ? 'Yes' : 'No');
const list = (items: (string | undefined)[], empty = NONE) => items.filter(Boolean).join(', ') || empty;
const uniq = (ids: (string | null | undefined)[]) => [...new Set(ids.filter((x): x is string => !!x))];
const text = (v: unknown) => (v === null || v === undefined || v === '' ? NONE : String(v));
/** Numeric columns come back as "3.00" or 3 depending on the path; normalise so
 *  the two never look like a change. */
const num = (v: unknown) => (v === null || v === undefined ? NONE : String(Number(v)));
const dateOnly = (v: unknown) =>
  v instanceof Date
    ? `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`
    : v
      ? String(v).split('T')[0]
      : NONE;

/** "14:30:00" -> "02.30 PM", the format used across the app. */
export function time12(t: string | null | undefined): string {
  const m = /^(\d{1,2}):(\d{2})/.exec(t ?? '');
  if (!m) return t ?? '';
  const h = Number(m[1]);
  return `${String(h % 12 || 12).padStart(2, '0')}.${m[2]} ${h >= 12 ? 'PM' : 'AM'}`;
}
const range = (x: { start: string; end: string }) => `${time12(x.start)} - ${time12(x.end)}`;

async function byIds<T extends ObjectLiteral & { id: string }>(
  m: EntityManager,
  entity: EntityTarget<T>,
  ids: (string | null | undefined)[],
): Promise<Map<string, T>> {
  const wanted = uniq(ids);
  if (!wanted.length) return new Map();
  const rows = await m.find(entity, { where: { id: In(wanted) } as any });
  return new Map(rows.map((r) => [r.id, r]));
}

const courseName = (c?: Course) => (c ? `${c.code} - ${c.name}` : NONE);

async function sectionNamer(m: EntityManager, ids: (string | null | undefined)[]) {
  const sections = await byIds(m, Section, ids);
  const depts = await byIds(m, Department, [...sections.values()].map((s) => s.department_id));
  return (id: string | null | undefined) => {
    const s = id ? sections.get(id) : undefined;
    return s ? `${depts.get(s.department_id)?.short_name ?? 'CSE'} ${s.level}-${s.term} ${s.name}` : undefined;
  };
}

async function roomNamer(m: EntityManager, ids: (string | null | undefined)[]) {
  const rooms = await byIds(m, Room, ids);
  return (id: string | null | undefined) => (id ? rooms.get(id)?.name : undefined);
}

async function teacherNamer(m: EntityManager, ids: (string | null | undefined)[]) {
  const teachers = await byIds(m, Teacher, ids);
  return (id: string) => teachers.get(id)?.short_name;
}

async function describeSlots(m: EntityManager, rows: ClassSlot[]): Promise<Described[]> {
  const [courses, labs, csts, roomOf] = await Promise.all([
    byIds(m, Course, rows.map((r) => r.course_id)),
    byIds(m, CourseLabSection, rows.map((r) => r.lab_section_id)),
    m.find(CourseSectionTeacher, {
      where: {
        semester_id: In(uniq(rows.map((r) => r.semester_id))),
        course_id: In(uniq(rows.map((r) => r.course_id))),
      },
    }),
    roomNamer(m, rows.map((r) => r.room_id)),
  ]);
  const cstOf = (r: ClassSlot) =>
    csts.find((c) => c.semester_id === r.semester_id && c.course_id === r.course_id && c.section_id === r.section_id);
  const sectionIds = (r: ClassSlot) =>
    r.lab_section_id
      ? labs.get(r.lab_section_id)?.section_ids ?? []
      : [r.section_id, ...(cstOf(r)?.combined_section_ids ?? [])];
  const teacherIds = (r: ClassSlot) =>
    (r.lab_section_id ? labs.get(r.lab_section_id)?.teacher_ids : cstOf(r)?.teacher_ids) ?? [];
  const [sectionOf, teacherOf] = await Promise.all([
    sectionNamer(m, rows.flatMap(sectionIds)),
    teacherNamer(m, rows.flatMap(teacherIds)),
  ]);

  return rows.map((r) => {
    const c = courses.get(r.course_id);
    const lab = r.lab_section_id ? `Lab ${labs.get(r.lab_section_id)?.label ?? ''}: ` : '';
    const section = lab + list(uniq(sectionIds(r)).map(sectionOf));
    const room = text(roomOf(r.room_id));
    const week = r.week === 'EVERY' ? '' : ` (${r.week} weeks)`;
    return {
      id: r.id,
      key: `${r.course_id}|${r.section_id ?? ''}|${r.lab_section_id ?? ''}`,
      title: `${c?.code ?? 'Class'} · ${section}`,
      semesterId: r.semester_id,
      fields: { Day: r.day, Time: range(r), Room: room, Week: r.week, Locked: yesNo(r.locked) },
      course: courseName(c),
      section,
      teacher: list(teacherIds(r).map(teacherOf)),
      room,
      schedule: `${r.day} ${range(r)}${week}`,
    };
  });
}

/** Day/time and rooms of the classes an assignment or lab section covers, so a
 *  teacher change also says which classes it affects. */
function meetingInfo(slots: ClassSlot[], roomOf: (id: string | null) => string | undefined) {
  return {
    schedule: list(slots.map((s) => `${s.day} ${range(s)}`)),
    room: list(uniq(slots.map((s) => roomOf(s.room_id)))),
  };
}

async function describeAssignments(m: EntityManager, rows: CourseSectionTeacher[]): Promise<Described[]> {
  const slots = await m.find(ClassSlot, {
    where: {
      semester_id: In(uniq(rows.map((r) => r.semester_id))),
      course_id: In(uniq(rows.map((r) => r.course_id))),
      section_id: In(uniq(rows.map((r) => r.section_id))),
    },
    order: { day: 'ASC', start: 'ASC' },
  });
  const [courses, sectionOf, teacherOf, roomOf] = await Promise.all([
    byIds(m, Course, rows.map((r) => r.course_id)),
    sectionNamer(m, rows.flatMap((r) => [r.section_id, ...(r.combined_section_ids ?? [])])),
    teacherNamer(m, rows.flatMap((r) => [...(r.teacher_ids ?? []), ...(r.slot_teacher_ids ?? []).flat()])),
    roomNamer(m, slots.map((s) => s.room_id)),
  ]);
  return rows.map((r) => {
    const c = courses.get(r.course_id);
    const teacher = list((r.teacher_ids ?? []).map(teacherOf));
    const section = text(sectionOf(r.section_id));
    const own = slots.filter(
      (s) => s.semester_id === r.semester_id && s.course_id === r.course_id && s.section_id === r.section_id,
    );
    return {
      id: r.id,
      key: `${r.course_id}|${r.section_id}`,
      title: `${c?.code ?? 'Course'} · ${section}`,
      semesterId: r.semester_id,
      fields: {
        Teacher: teacher,
        'Teacher per class': (r.slot_teacher_ids ?? []).map((ids) => list((ids ?? []).map(teacherOf))).join(' | ') || NONE,
        'Combined sections': list((r.combined_section_ids ?? []).map(sectionOf)),
        Skipped: r.skipped ? 'Yes' : 'No',
      },
      course: courseName(c),
      section,
      teacher,
      ...meetingInfo(own, roomOf),
    };
  });
}

async function describeLabs(m: EntityManager, rows: CourseLabSection[]): Promise<Described[]> {
  const slots = await m.find(ClassSlot, {
    where: { lab_section_id: In(rows.map((r) => r.id)) },
    order: { day: 'ASC', start: 'ASC' },
  });
  const [courses, sectionOf, teacherOf, roomOf] = await Promise.all([
    byIds(m, Course, rows.map((r) => r.course_id)),
    sectionNamer(m, rows.flatMap((r) => r.section_ids ?? [])),
    teacherNamer(m, rows.flatMap((r) => r.teacher_ids ?? [])),
    roomNamer(m, slots.map((s) => s.room_id)),
  ]);
  return rows.map((r) => {
    const c = courses.get(r.course_id);
    const teacher = list((r.teacher_ids ?? []).map(teacherOf));
    const sections = list((r.section_ids ?? []).map(sectionOf));
    return {
      id: r.id,
      key: `${r.course_id}|${r.label}`,
      title: `${c?.code ?? 'Course'} · Lab ${r.label}`,
      semesterId: r.semester_id,
      fields: { Label: r.label, Sections: sections, Teacher: teacher, Skipped: r.skipped ? 'Yes' : 'No' },
      course: courseName(c),
      section: `Lab ${r.label}: ${sections}`,
      teacher,
      ...meetingInfo(slots.filter((s) => s.lab_section_id === r.id), roomOf),
    };
  });
}

async function describePriorities(m: EntityManager, rows: PriorityClass[]): Promise<Described[]> {
  const [courses, sectionOf, roomOf] = await Promise.all([
    byIds(m, Course, rows.flatMap((r) => r.course_ids ?? [])),
    sectionNamer(m, rows.map((r) => r.section_id)),
    roomNamer(m, rows.flatMap((r) => r.room_ids ?? [])),
  ]);
  return rows.map((r) => {
    const section = text(sectionOf(r.section_id));
    const course = list((r.course_ids ?? []).map((id) => courses.get(id)?.code), 'All courses');
    const room = list((r.room_ids ?? []).map(roomOf), 'Any room');
    const times = list((r.time_slots ?? []).map(range), 'Any time');
    const days = list(r.days ?? [], 'Any day');
    if (r.kind === 'ROOM') {
      return {
        id: r.id,
        key: `${r.section_id}|${r.course_ids?.[0]}`,
        title: `Course room · ${section}`,
        semesterId: r.semester_id,
        fields: { Course: course, Room: room },
        course,
        section,
        room,
      };
    }
    return {
      id: r.id,
      key: r.id,
      title: `${r.course_type} priority · ${section}`,
      semesterId: r.semester_id,
      fields: { Section: section, 'Course type': r.course_type, Courses: course, Rooms: room, Times: times, Days: days },
      course,
      section,
      room,
      schedule: `${days} · ${times}`,
    };
  });
}

async function describeCTs(m: EntityManager, rows: CTAssignment[]): Promise<Described[]> {
  const [courses, roomOf] = await Promise.all([
    byIds(m, Course, rows.map((r) => r.course_id)),
    roomNamer(m, rows.flatMap((r) => r.room_ids ?? [])),
  ]);
  return rows.map((r) => {
    const c = courses.get(r.course_id);
    const room = list((r.room_ids ?? []).map(roomOf));
    return {
      id: r.id,
      key: `${r.course_id}|${r.ct_number}`,
      title: `${c?.code ?? 'Course'} · CT ${r.ct_number}`,
      semesterId: r.semester_id,
      fields: { Date: dateOnly(r.date), Week: String(r.week_number), Rooms: room },
      course: courseName(c),
      section: c ? `Level ${c.level} Term ${c.term}` : undefined,
      room,
      schedule: `Week ${r.week_number} · ${dateOnly(r.date)}`,
    };
  });
}

const deptNames = (m: EntityManager, rows: { department_id: string | null }[]) =>
  byIds(m, Department, rows.map((r) => r.department_id));

/** Small records whose fields need at most one lookup. */
type Describer = (m: EntityManager, rows: any[]) => Promise<Described[]>;

const plain =
  <T extends { id: string }>(fn: (r: T) => Omit<Described, 'id' | 'key' | 'semesterId'> & Partial<Described>): Describer =>
  async (_m, rows: T[]) =>
    rows.map((r) => ({ id: r.id, key: r.id, semesterId: null, ...fn(r) }));

/** Every table the log follows: the name shown to the user and how to read a row. */
export const TRACKED = new Map<EntityTarget<any>, { label: string; describe: Describer }>([
  [ClassSlot, { label: 'Class', describe: describeSlots }],
  [CourseSectionTeacher, { label: 'Teacher assignment', describe: describeAssignments }],
  [CourseLabSection, { label: 'Lab section', describe: describeLabs }],
  [PriorityClass, { label: 'Priority class', describe: describePriorities }],
  [CTAssignment, { label: 'CT schedule', describe: describeCTs }],
  [Teacher, {
    label: 'Teacher',
    describe: plain<Teacher>((r) => ({
      title: `${r.short_name} - ${r.name}`,
      semesterId: r.semester_id,
      teacher: r.short_name,
      fields: {
        'Short name': r.short_name,
        Name: r.name,
        Designation: text(r.designation),
        Department: text(r.department),
        Status: text(r.status),
        Email: text(r.email),
        Phone: text(r.phone),
        'Credit hours': num(r.assigned_credit_hours),
      },
    })),
  }],
  [Room, {
    label: 'Room',
    describe: async (m, rows: Room[]) => {
      const depts = await deptNames(m, rows);
      return rows.map((r) => ({
        id: r.id,
        key: r.id,
        title: `Room ${r.name}`,
        semesterId: r.semester_id,
        room: r.name,
        fields: {
          Name: r.name,
          Type: r.room_type,
          Capacity: num(r.capacity),
          Ownership: r.departmental_type,
          Department: text(depts.get(r.department_id)?.short_name),
        },
      }));
    },
  }],
  [Section, {
    label: 'Section',
    describe: async (m, rows: Section[]) => {
      const depts = await deptNames(m, rows);
      return rows.map((r) => {
        const name = `${depts.get(r.department_id)?.short_name ?? 'CSE'} ${r.level}-${r.term} ${r.name}`;
        return {
          id: r.id,
          key: r.id,
          title: `Section ${name}`,
          semesterId: r.semester_id,
          section: name,
          fields: {
            Level: String(r.level),
            Term: r.term,
            Name: r.name,
            Students: num(r.total_students),
            Ownership: r.departmental_type,
            Department: text(depts.get(r.department_id)?.short_name),
          },
        };
      });
    },
  }],
  [Course, {
    label: 'Course',
    describe: async (m, rows: Course[]) => {
      const depts = await deptNames(m, rows);
      return rows.map((r) => ({
        id: r.id,
        key: r.id,
        title: courseName(r),
        semesterId: null,
        course: courseName(r),
        fields: {
          Code: r.code,
          Name: r.name,
          Credit: num(r.credit),
          Type: r.course_type,
          Level: String(r.level),
          Term: r.term,
          Theory: num(r.theory),
          Sessional: num(r.sessional),
          Ownership: r.departmental_type,
          Department: text(depts.get(r.department_id)?.short_name),
        },
      }));
    },
  }],
  [TeacherUnavailability, {
    label: 'Teacher unavailability',
    describe: async (m, rows: TeacherUnavailability[]) => {
      const teachers = await byIds(m, Teacher, rows.map((r) => r.teacher_id));
      return rows.map((r) => {
        const t = teachers.get(r.teacher_id);
        return {
          id: r.id,
          key: r.id,
          title: `${t?.short_name ?? 'Teacher'} unavailable`,
          semesterId: t?.semester_id ?? null,
          teacher: t?.short_name,
          schedule: `${r.day} ${range(r)}`,
          fields: { Teacher: text(t?.short_name), Day: r.day, Time: range(r), Reason: text(r.reason) },
        };
      });
    },
  }],
  [RoomUnavailability, {
    label: 'Room unavailability',
    describe: async (m, rows: RoomUnavailability[]) => {
      const rooms = await byIds(m, Room, rows.map((r) => r.room_id));
      return rows.map((r) => {
        const room = rooms.get(r.room_id);
        return {
          id: r.id,
          key: r.id,
          title: `Room ${room?.name ?? ''} unavailable`,
          semesterId: room?.semester_id ?? null,
          room: room?.name,
          schedule: `${list(r.days)} ${range(r)}`,
          fields: { Room: text(room?.name), Days: list(r.days), Time: range(r), Reason: text(r.reason) },
        };
      });
    },
  }],
  [Department, {
    label: 'Department',
    describe: plain<Department>((r) => ({
      title: `${r.short_name} - ${r.full_name}`,
      fields: { 'Short name': r.short_name, 'Full name': r.full_name, Faculty: text(r.faculty_name) },
    })),
  }],
  [Period, {
    label: 'Period',
    describe: plain<Period>((r) => ({
      title: `${r.name} (${r.kind})`,
      schedule: range(r),
      fields: { Name: r.name, Time: range(r), Kind: r.kind, Break: yesNo(r.is_break) },
    })),
  }],
  [Day, { label: 'Day', describe: plain<Day>((r) => ({ title: r.name, schedule: r.name, fields: { Name: r.name } })) }],
  [Year, { label: 'Year', describe: plain<Year>((r) => ({ title: String(r.value), fields: { Year: String(r.value) } })) }],
  [SemesterType, { label: 'Semester type', describe: plain<SemesterType>((r) => ({ title: r.name, fields: { Name: r.name } })) }],
  [Semester, {
    label: 'Semester',
    // Left without a semester id so that a deleted semester's line stays visible.
    describe: plain<Semester>((r) => ({ title: r.name, fields: { Name: r.name, Active: yesNo(r.is_active) } })),
  }],
  [AppSetting, {
    label: 'App settings',
    describe: plain<AppSetting>((r) => ({ title: 'App settings', fields: { 'Show break column': yesNo(r.show_break_column) } })),
  }],
  [CTSetting, {
    label: 'CT settings',
    describe: plain<CTSetting>((r) => ({
      title: 'CT calendar settings',
      semesterId: r.semester_id,
      fields: {
        'Total weeks': String(r.total_weeks),
        'Start date': dateOnly(r.start_date),
        Breaks: list((r.breaks ?? []).map((b) => `${b.name} (before week ${b.before_week})`)),
      },
    })),
  }],
  [CTWeekConfig, {
    label: 'CT calendar',
    describe: plain<CTWeekConfig>((r) => ({
      key: `${r.week_number}|${dateOnly(r.date)}`,
      title: `Week ${r.week_number} · ${dateOnly(r.date)}`,
      semesterId: r.semester_id,
      fields: { Available: yesNo(r.is_available) },
    })),
  }],
  [CTLevelTermDayMapping, {
    label: 'CT day mapping',
    describe: async (m, rows: CTLevelTermDayMapping[]) => {
      const depts = await deptNames(m, rows);
      return rows.map((r) => {
        const name = `${depts.get(r.department_id)?.short_name ?? 'CSE'} Level ${r.level} Term ${r.term}`;
        return {
          id: r.id, key: r.id, title: name, section: name, semesterId: r.semester_id,
          schedule: list(r.days ?? []), fields: { Days: list(r.days ?? []) },
        };
      });
    },
  }],
  [CTLevelTermRoomMapping, {
    label: 'CT room mapping',
    describe: async (m, rows: CTLevelTermRoomMapping[]) => {
      const [depts, roomOf] = await Promise.all([deptNames(m, rows), roomNamer(m, rows.flatMap((r) => r.room_ids ?? []))]);
      return rows.map((r) => {
        const name = `${depts.get(r.department_id)?.short_name ?? 'CSE'} Level ${r.level} Term ${r.term}`;
        const room = list((r.room_ids ?? []).map(roomOf));
        return { id: r.id, key: r.id, title: name, section: name, semesterId: r.semester_id, room, fields: { Rooms: room } };
      });
    },
  }],
]);
