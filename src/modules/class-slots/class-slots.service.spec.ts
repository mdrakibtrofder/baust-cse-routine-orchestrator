import { ClassSlotsService } from './class-slots.service';

const SEMESTER = 'sem';
const own = { id: 'other', semester_id: SEMESTER, course_id: 'c1', section_id: 's1', lab_section_id: null, day: 'MON', start: '08:00:00', end: '08:55:00', week: 'EVERY' };
const dto = { semester_id: SEMESTER, course_id: 'c1', section_id: 's1', teacher_ids: [], day: 'MON', start: '11:30', end: '12:25', week: 'EVERY' as const, ignoreSlotId: 'moving' };

/** A service whose saved classes are `slots`, filtered like the real query. */
function serviceWith(slots: any[]) {
  const service = Object.create(ClassSlotsService.prototype);
  service.courseRepository = { findOne: async () => ({ id: 'c1', code: 'CSE 1101', course_type: 'theory_3.0' }) };
  service.sectionRepository = { findOne: async () => ({ id: 's1', total_students: 40 }) };
  service.classSlotRepository = {
    find: async ({ where }: any) =>
      slots.filter((s) =>
        ['semester_id', 'course_id', 'section_id', 'day'].every((k) => where[k] === undefined || s[k] === where[k]),
      ),
  };
  return service as ClassSlotsService;
}
const types = async (slots: any[], input: any = dto) => (await serviceWith(slots).checkConflicts(input)).map((c) => c.type);

describe('ClassSlotsService same-day classes', () => {
  it('reports a second class of the course on the same day even when the times do not overlap', async () => {
    expect(await types([own])).toEqual(['self_duplicate']);
  });

  it('allows the course on another day, another section, and opposite weeks', async () => {
    expect(await types([{ ...own, day: 'TUE' }])).toEqual([]);
    expect(await types([{ ...own, section_id: 's2' }])).toEqual([]);
    expect(await types([{ ...own, week: 'ODD' }], { ...dto, week: 'EVEN' })).toEqual([]);
  });

  it('does not compare a class with itself', async () => {
    expect(await types([{ ...own, id: 'moving' }])).toEqual([]);
  });

  it('checks the new classes instead of the saved ones when a schedule is replaced', async () => {
    const replacing = { ...dto, ignoreCourseSectionSlots: true };
    expect(await types([own], { ...replacing, siblingSlots: [{ ...own, id: 'n1', day: 'WED' }] })).toEqual([]);
    expect(await types([], { ...replacing, siblingSlots: [{ ...own, id: 'n1' }] })).toEqual(['self_duplicate']);
  });

  it('blames a move only when it changes the day', () => {
    const service: any = serviceWith([]);
    const conflicts = [{ type: 'self_duplicate', message: '' }, { type: 'room_double', message: '' }];
    expect(service.causedByMove({ day: 'MON' }, { day: 'MON' }, conflicts)).toHaveLength(1);
    expect(service.causedByMove({ day: 'TUE' }, { day: 'MON' }, conflicts)).toHaveLength(2);
  });
});
