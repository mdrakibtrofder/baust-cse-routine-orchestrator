import { EntityTarget, FindOptionsWhere, In, IsNull, Not, Raw } from 'typeorm';
import { ActivityAction } from '../../entities/activity-log.entity';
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

export interface AuditedRequest {
  params: Record<string, string>;
  query: Record<string, any>;
  body: any;
}

export interface Watch {
  entity: EntityTarget<any>;
  /** Rows the request may touch. Omitted when it can only create. */
  where?: (req: AuditedRequest) => FindOptionsWhere<any>;
  /** Also follow the row(s) whose id the response returns. */
  created?: boolean;
}

export interface Rule {
  watch: Watch[];
  /** Replaces UPDATE in the log, for changes that have a name of their own. */
  action?: ActivityAction;
  /** Write one line with totals instead of a line per row. */
  bulk?: { title: string; action: ActivityAction };
  /** Extra text taken from the response; when present a line is always written. */
  summary?: (res: any) => string | null;
}

const id = (req: AuditedRequest) => ({ id: req.params.id });
const semester = (req: AuditedRequest) => ({ semester_id: req.params.semesterId });

const copySummary = (res: any): string | null => {
  const c = res?.copy_summary;
  if (!c) return null;
  const parts = Object.entries(c)
    .filter(([k, v]) => k !== 'source_semester_id' && Number(v) > 0)
    .map(([k, v]) => `${v} ${k.replace(/_/g, ' ')}`);
  return `Copied from another semester: ${parts.join(', ') || 'nothing new'}`;
};

const RULES: Record<string, Rule> = {
  'POST class-slots': { watch: [{ entity: ClassSlot, created: true }] },
  'POST class-slots/batch-replace': {
    watch: [{
      entity: ClassSlot,
      where: ({ body }) => ({
        semester_id: body.semester_id, course_id: body.course_id, section_id: body.section_id, lab_section_id: IsNull(),
      }),
    }],
  },
  'POST class-slots/swap': {
    action: 'SWAP',
    watch: [{ entity: ClassSlot, where: ({ body }) => ({ id: In([body.slot_a_id, body.slot_b_id]) }) }],
  },
  'POST class-slots/couple': {
    action: 'COUPLE',
    watch: [{ entity: ClassSlot, where: ({ body }) => ({ id: In([body.anchor_id, body.partner_id]) }) }],
  },
  'POST class-slots/:id/move': { action: 'MOVE', watch: [{ entity: ClassSlot, where: id }] },
  'PATCH class-slots/:id': { watch: [{ entity: ClassSlot, where: id }] },
  'DELETE class-slots/:id': { watch: [{ entity: ClassSlot, where: id }] },
  'DELETE class-slots/course/:courseId/section/:sectionId': {
    watch: [{
      entity: ClassSlot,
      where: ({ params, query }) => ({
        semester_id: query.semester_id, course_id: params.courseId, section_id: params.sectionId,
      }),
    }],
  },

  'POST assignments': {
    watch: [{
      entity: CourseSectionTeacher,
      created: true,
      where: ({ body }) => ({ semester_id: body.semester_id, course_id: body.course_id, section_id: body.section_id }),
    }],
  },
  'PUT assignments/skip': {
    watch: [{
      entity: CourseSectionTeacher,
      created: true,
      where: ({ body }) => ({ semester_id: body.semester_id, course_id: body.course_id, section_id: body.section_id }),
    }],
  },
  'DELETE assignments/:id': { watch: [{ entity: CourseSectionTeacher, where: id }] },
  'POST teachers/:id/move-assignments': {
    watch: [{
      entity: CourseSectionTeacher,
      where: ({ params }) => ({ teacher_ids: Raw((col) => `:tid = ANY(${col})`, { tid: params.id }) }),
    }],
  },
  'POST teachers/bulk-import': { watch: [{ entity: Teacher, created: true }] },

  'POST lab-sections/batch': {
    watch: [
      {
        entity: CourseLabSection,
        where: ({ body }) => ({ semester_id: body.semester_id, course_id: body.course_id }),
      },
      {
        // Dropping a lab section removes its classes too.
        entity: ClassSlot,
        where: ({ body }) => ({
          semester_id: body.semester_id, course_id: body.course_id, lab_section_id: Not(IsNull()),
        }),
      },
    ],
  },
  'POST lab-sections/:id/slots/batch-replace': {
    watch: [{ entity: ClassSlot, where: ({ params }) => ({ lab_section_id: params.id }) }],
  },
  'PATCH lab-sections/:id': { watch: [{ entity: CourseLabSection, where: id }] },
  'DELETE lab-sections/:id': {
    watch: [
      { entity: CourseLabSection, where: id },
      { entity: ClassSlot, where: ({ params }) => ({ lab_section_id: params.id }) },
    ],
  },

  'PUT priority-classes/room-mappings': {
    watch: [{
      entity: PriorityClass,
      where: ({ body }) => ({ semester_id: body.semester_id, kind: 'ROOM', section_id: In(body.section_ids ?? []) }),
    }],
  },
  'POST priority-classes/batch': { watch: [{ entity: PriorityClass, created: true }] },
  'PATCH settings': { watch: [{ entity: AppSetting, where: () => ({}) }] },
  'POST semesters/:id/copy-from': { action: 'COPY', watch: [{ entity: Semester, where: id }], summary: copySummary },

  'PUT ct-schedule/settings/:semesterId': { watch: [{ entity: CTSetting, where: semester }] },
  'PUT ct-schedule/day-mappings/:semesterId': { watch: [{ entity: CTLevelTermDayMapping, where: semester }] },
  'PUT ct-schedule/room-mappings/:semesterId': { watch: [{ entity: CTLevelTermRoomMapping, where: semester }] },
  'PUT ct-schedule/assignments/:id': { watch: [{ entity: CTAssignment, where: id }] },
  'POST ct-schedule/swap/:semesterId': { action: 'SWAP', watch: [{ entity: CTAssignment, where: semester }] },
  'PUT ct-schedule/week-configs/:semesterId': {
    bulk: { title: 'CT calendar days', action: 'UPDATE' },
    watch: [{ entity: CTWeekConfig, where: semester }],
  },
  'POST ct-schedule/generate/:semesterId': {
    bulk: { title: 'CT schedule generated', action: 'GENERATE' },
    watch: [{ entity: CTAssignment, where: semester }],
  },
  'POST ct-schedule/reschedule/apply/:semesterId': {
    bulk: { title: 'CT reschedule applied', action: 'UPDATE' },
    watch: [{ entity: CTAssignment, where: semester }],
  },
  'POST ct-schedule/reschedule/restore/:semesterId': {
    bulk: { title: 'CT reschedule restored', action: 'UPDATE' },
    watch: [{ entity: CTAssignment, where: semester }],
  },
};

/** Resources whose create / edit / delete follow the same three routes. */
const CRUD: [string, EntityTarget<any>][] = [
  ['teachers', Teacher],
  ['rooms', Room],
  ['sections', Section],
  ['courses', Course],
  ['departments', Department],
  ['periods', Period],
  ['days', Day],
  ['years', Year],
  ['semester-types', SemesterType],
  ['semesters', Semester],
  ['teacher-unavailability', TeacherUnavailability],
  ['room-unavailability', RoomUnavailability],
  ['priority-classes', PriorityClass],
];
for (const [path, entity] of CRUD) {
  RULES[`POST ${path}`] = { watch: [{ entity, created: true }] };
  RULES[`PATCH ${path}/:id`] = { watch: [{ entity, where: id }] };
  RULES[`DELETE ${path}/:id`] = { watch: [{ entity, where: id }] };
}
RULES['POST semesters'].summary = copySummary;

/** `routePath` is the matched Express route, e.g. "/api/class-slots/:id".
 *  Routine generation has no rule on purpose: the generator writes its own
 *  single version line. */
export function ruleFor(method: string, routePath: string | undefined): Rule | null {
  const path = (routePath ?? '').replace(/^\/?(api\/)?/, '').replace(/\/$/, '');
  return RULES[`${method} ${path}`] ?? null;
}

export const RULE_KEYS = Object.keys(RULES);
