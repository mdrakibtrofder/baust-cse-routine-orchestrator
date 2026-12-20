import { Described } from './activity-describe';
import { diffRows } from './activity-diff';
import { ruleFor } from './activity-rules';

const row = (id: string, day: string, key = 'c|s'): Described => ({
  id, key, title: 'CSE 1101', semesterId: 'sem', fields: { Day: day, Room: '301' },
});

describe('diffRows', () => {
  it('reports only the changed field of an edited row', () => {
    expect(diffRows([row('1', 'SUN')], [row('1', 'MON')])).toMatchObject([
      { kind: 'UPDATE', changes: [{ field: 'Day', from: 'SUN', to: 'MON' }] },
    ]);
  });

  it('ignores rows that were deleted and recreated unchanged', () => {
    expect(diffRows([row('1', 'SUN'), row('2', 'MON')], [row('8', 'MON'), row('9', 'SUN')])).toEqual([]);
  });

  it('turns one recreated-and-changed row into a single update', () => {
    const out = diffRows([row('1', 'SUN'), row('2', 'MON')], [row('8', 'TUE'), row('9', 'SUN')]);
    expect(out).toMatchObject([{ kind: 'UPDATE', changes: [{ field: 'Day', from: 'MON', to: 'TUE' }] }]);
  });

  it('keeps different courses apart', () => {
    const out = diffRows([row('1', 'SUN', 'a')], [row('2', 'SUN', 'b')]);
    expect(out.map((e) => e.kind).sort()).toEqual(['CREATE', 'DELETE']);
  });
});

describe('ruleFor', () => {
  it('matches routes with the global prefix', () => {
    expect(ruleFor('PATCH', '/api/class-slots/:id')).not.toBeNull();
    expect(ruleFor('POST', '/api/rooms')).not.toBeNull();
  });

  it('does not follow reads, dry runs or the generator', () => {
    expect(ruleFor('GET', '/api/rooms')).toBeNull();
    expect(ruleFor('POST', '/api/class-slots/check-conflicts')).toBeNull();
    expect(ruleFor('POST', '/api/routine-generator/start')).toBeNull();
  });
});
