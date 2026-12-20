import { BadRequestException } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { Semester } from '../entities/semester.entity';

/** Teachers, rooms and sections belong to a semester. Callers normally pass
 *  the semester they are working in; when they don't (older clients, scripts),
 *  fall back to the active semester, then the newest one. */
export async function resolveSemesterId(
  db: DataSource | EntityManager,
  semesterId?: string | null,
): Promise<string> {
  const repo = db.getRepository(Semester);
  if (semesterId) {
    const exists = await repo.exist({ where: { id: semesterId } });
    if (!exists) throw new BadRequestException(`Semester ${semesterId} not found`);
    return semesterId;
  }
  const active = await repo.findOne({ where: { is_active: true } });
  if (active) return active.id;
  const newest = await repo.findOne({
    where: {},
    relations: ['year_ref'],
    order: { year_ref: { value: 'DESC' }, created_at: 'DESC' },
  });
  if (!newest) throw new BadRequestException('Create a semester first');
  return newest.id;
}

/** Guards operations that rewrite a whole routine: they are only allowed on the
 *  semester marked active in Semester Settings, never on an older one. */
export async function assertActiveSemester(db: DataSource | EntityManager, semesterId: string): Promise<Semester> {
  const active = await db.getRepository(Semester).findOne({ where: { is_active: true } });
  if (!active) throw new BadRequestException('No semester is active. Set one active in Semester Settings first');
  if (active.id !== semesterId) {
    throw new BadRequestException(`Only the active semester (${active.name}) can be generated or cleaned`);
  }
  return active;
}
