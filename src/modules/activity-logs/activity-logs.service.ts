import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { DataSource, EntityTarget, In, SelectQueryBuilder } from 'typeorm';
import { ListActivityLogsDto, PurgeActivityLogsDto } from '../../dtos/activity-log.dto';
import { ActivityLog } from '../../entities/activity-log.entity';
import { GenerationRun, RoutineVersion } from '../../entities/routine-version.entity';
import { Semester } from '../../entities/semester.entity';
import { Described, TRACKED } from './activity-describe';
import { DiffEntry, diffRows } from './activity-diff';
import { AuditedRequest, Rule } from './activity-rules';

/** Name recorded when nobody is signed in (the app runs without a login). */
export const DEFAULT_ACTOR = 'System Admin';

export type Snapshot = Map<EntityTarget<any>, Described[]>;

/** Logging must never break the change being logged: the write-side methods
 *  report their own failures and carry on. */
@Injectable()
export class ActivityLogsService {
  private readonly logger = new Logger(ActivityLogsService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly jwtService: JwtService,
  ) {}

  /** Signed-in user when the request carries a valid token, else the default. */
  actorOf(req: { headers?: Record<string, any> } | undefined): string {
    const token = /^Bearer (.+)$/.exec(req?.headers?.authorization ?? '')?.[1];
    if (!token) return DEFAULT_ACTOR;
    try {
      return this.jwtService.verify(token).username || DEFAULT_ACTOR;
    } catch {
      return DEFAULT_ACTOR;
    }
  }

  // ------------------------------------------------------------------ writing

  private async describe(entity: EntityTarget<any>, rows: any[]): Promise<Described[]> {
    return rows.length ? TRACKED.get(entity)!.describe(this.dataSource.manager, rows) : [];
  }

  /** Reads the rows a request is about to touch. Null when that fails. */
  async snapshot(rule: Rule, req: AuditedRequest): Promise<Snapshot | null> {
    try {
      const snap: Snapshot = new Map();
      for (const w of rule.watch) {
        const where = w.where?.(req);
        // TypeORM treats an undefined value as "no condition"; never widen to the whole table.
        const usable = where && Object.values(where).every((v) => v !== undefined);
        const rows = usable ? await this.dataSource.manager.find(w.entity, { where }) : [];
        snap.set(w.entity, await this.describe(w.entity, rows));
      }
      return snap;
    } catch (err) {
      this.logger.error(`Could not read state before change: ${err}`);
      return null;
    }
  }

  async record(rule: Rule, req: AuditedRequest, before: Snapshot, res: any, actor: string): Promise<void> {
    try {
      const lines: Partial<ActivityLog>[] = [];
      for (const w of rule.watch) {
        const old = before.get(w.entity) ?? [];
        const ids = new Set(old.map((r) => r.id));
        if (w.created) for (const r of [res].flat()) if (r?.id) ids.add(r.id);
        const where = w.where?.(req);
        const usable = where && Object.values(where).every((v) => v !== undefined);
        // Rows that matched before must be re-read by id as well: an edit can
        // move a row out of the condition that found it.
        const conditions = [...(usable ? [where] : []), ...(ids.size ? [{ id: In([...ids]) }] : [])];
        const rows = conditions.length ? await this.dataSource.manager.find(w.entity, { where: conditions }) : [];
        const now = await this.describe(w.entity, rows);
        const label = TRACKED.get(w.entity)!.label;
        const entries = diffRows(old, now);
        const summary = rule.summary?.(res) ?? null;

        if (rule.bulk) {
          if (entries.length) lines.push(this.bulkLine(rule.bulk, label, entries));
        } else if (!entries.length && summary && now[0]) {
          lines.push({ ...this.contextOf(now[0]), entity: label, action: rule.action ?? 'UPDATE', summary });
        } else {
          for (const e of entries) {
            lines.push({
              ...this.contextOf(e.row),
              entity: label,
              action: e.kind === 'UPDATE' ? rule.action ?? 'UPDATE' : e.kind,
              changes: e.changes,
              summary,
            });
          }
        }
      }
      await this.save(lines, actor);
    } catch (err) {
      this.logger.error(`Could not write activity log: ${err}`);
    }
  }

  /** One line for a whole routine generation, which also starts a new version.
   *  Returns that version's number, or null when it could not be written. */
  async recordGeneration(semesterId: string, actor: string, summary: string): Promise<number | null> {
    try {
      const [{ current }] = await this.dataSource.query(
        `INSERT INTO "routine_versions" ("semester_id", "current") VALUES ($1, 1)
         ON CONFLICT ("semester_id") DO UPDATE SET "current" = "routine_versions"."current" + 1
         RETURNING "current"`,
        [semesterId],
      );
      await this.save(
        [{ semester_id: semesterId, entity: 'Routine', action: 'GENERATE', title: `Routine version ${current}`, summary }],
        actor,
      );
      return current;
    } catch (err) {
      this.logger.error(`Could not write routine version: ${err}`);
      return null;
    }
  }

  /** One line for a cleaned routine; the version number stays as it is. */
  async recordClean(semesterId: string, actor: string, summary: string): Promise<void> {
    try {
      await this.save(
        [{ semester_id: semesterId, entity: 'Routine', action: 'CLEAN', title: 'Routine cleaned', summary }],
        actor,
      );
    } catch (err) {
      this.logger.error(`Could not log the routine clean: ${err}`);
    }
  }

  /** Replaces the semester's stored generation log with this run's. */
  async saveLastRun(semesterId: string, run: GenerationRun): Promise<void> {
    try {
      await this.dataSource.query(
        `INSERT INTO "routine_versions" ("semester_id", "current", "last_run") VALUES ($1, 0, $2::jsonb)
         ON CONFLICT ("semester_id") DO UPDATE SET "last_run" = EXCLUDED."last_run"`,
        [semesterId, JSON.stringify(run)],
      );
    } catch (err) {
      this.logger.error(`Could not save generation log: ${err}`);
    }
  }

  async lastRun(semesterId: string): Promise<GenerationRun | null> {
    const row = await this.dataSource.manager.findOne(RoutineVersion, {
      where: { semester_id: semesterId },
      select: { semester_id: true, last_run: true },
    });
    return row?.last_run ?? null;
  }

  private contextOf(r: Described): Partial<ActivityLog> {
    return {
      semester_id: r.semesterId,
      title: r.title,
      course: r.course ?? null,
      section: r.section ?? null,
      teacher: r.teacher ?? null,
      room: r.room ?? null,
      schedule: r.schedule ?? null,
    };
  }

  private bulkLine(bulk: Rule['bulk'], entity: string, entries: DiffEntry[]): Partial<ActivityLog> {
    const count = (k: DiffEntry['kind']) => entries.filter((e) => e.kind === k).length;
    return {
      semester_id: entries[0].row.semesterId,
      entity,
      action: bulk.action,
      title: bulk.title,
      summary: `${count('CREATE')} added, ${count('UPDATE')} changed, ${count('DELETE')} removed`,
    };
  }

  private async save(lines: Partial<ActivityLog>[], actor: string) {
    if (!lines.length) return;
    const ids = [...new Set(lines.map((l) => l.semester_id).filter(Boolean))];
    const [semesters, versions] = ids.length
      ? await Promise.all([
          this.dataSource.manager.find(Semester, { where: { id: In(ids) } }),
          this.dataSource.manager.find(RoutineVersion, { where: { semester_id: In(ids) } }),
        ])
      : [[], []];
    await this.dataSource.manager.insert(
      ActivityLog,
      lines.map((l) => ({
        ...l,
        actor,
        changes: l.changes ?? [],
        semester_name: semesters.find((s) => s.id === l.semester_id)?.name ?? null,
        version: l.semester_id ? versions.find((v) => v.semester_id === l.semester_id)?.current ?? 0 : null,
      })) as any,
    );
  }

  // ------------------------------------------------------------------ reading

  private logs(semesterId: string): SelectQueryBuilder<ActivityLog> {
    return this.dataSource
      .getRepository(ActivityLog)
      .createQueryBuilder('log')
      .where('(log.semester_id = :semesterId OR log.semester_id IS NULL)', { semesterId });
  }

  /** The semester's own lines plus those about data shared by every semester. */
  async list(dto: ListActivityLogsDto) {
    const page = dto.page ?? 1;
    const limit = dto.limit ?? 50;
    const q = this.logs(dto.semester_id);
    if (dto.entity) q.andWhere('log.entity = :entity', { entity: dto.entity });
    if (dto.action) q.andWhere('log.action = :action', { action: dto.action });
    if (dto.version !== undefined) q.andWhere('log.version = :version', { version: dto.version });
    if (dto.from) q.andWhere('log.created_at >= :from', { from: dto.from });
    if (dto.to) q.andWhere('log.created_at <= :to', { to: dto.to });
    if (dto.search?.trim()) {
      q.andWhere(
        `concat_ws(' ', log.title, log.course, log.section, log.teacher, log.room, log.schedule, log.actor, log.summary, log.changes::text) ILIKE :s`,
        { s: `%${dto.search.trim().replace(/[\\%_]/g, '\\$&')}%` },
      );
    }
    const [items, total] = await q
      .orderBy('log.created_at', 'DESC')
      .addOrderBy('log.id', 'DESC')
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();
    return { items, total, page, limit };
  }

  /** Versions that still have log lines, newest first, and the record kinds present. */
  async facets(semesterId: string) {
    const [versions, entities] = await Promise.all([
      this.dataSource.query(
        `SELECT version, COUNT(*)::int AS entries,
                MIN(created_at) FILTER (WHERE action = 'GENERATE' AND entity = 'Routine') AS generated_at
           FROM activity_logs WHERE semester_id = $1 AND version IS NOT NULL
          GROUP BY version ORDER BY version DESC`,
        [semesterId],
      ),
      this.logs(semesterId).select('DISTINCT log.entity', 'entity').orderBy('log.entity').getRawMany(),
    ]);
    return { versions, entities: entities.map((e) => e.entity as string) };
  }

  async purge(dto: PurgeActivityLogsDto): Promise<{ count: number }> {
    const byDate = !!dto.from && !!dto.to;
    const byVersion = dto.version_from !== undefined && dto.version_to !== undefined;
    const given = [dto.from, dto.to, dto.version_from, dto.version_to].filter((v) => v !== undefined).length;
    if (byDate === byVersion || given !== 2) {
      throw new BadRequestException('Give either a start and end date, or a start and end version');
    }
    if (byDate ? new Date(dto.from) > new Date(dto.to) : dto.version_from > dto.version_to) {
      throw new BadRequestException('The start of the range must not be after its end');
    }

    const condition = byDate
      ? '(semester_id = :sem OR semester_id IS NULL) AND created_at BETWEEN :from AND :to'
      : 'semester_id = :sem AND version BETWEEN :from AND :to';
    const params = {
      sem: dto.semester_id,
      from: byDate ? dto.from : dto.version_from,
      to: byDate ? dto.to : dto.version_to,
    };
    const repo = this.dataSource.getRepository(ActivityLog);
    if (dto.dry_run) return { count: await repo.createQueryBuilder().where(condition, params).getCount() };
    const res = await repo.createQueryBuilder().delete().where(condition, params).execute();
    return { count: res.affected ?? 0 };
  }
}
