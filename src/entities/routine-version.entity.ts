import { Entity, PrimaryColumn, Column } from 'typeorm';

/** Everything worth keeping about one routine generation. */
export interface GenerationRun {
  /** STOPPED and FAILED runs were rolled back and created no version. */
  status: 'COMPLETED' | 'STOPPED' | 'FAILED';
  version: number | null;
  actor: string;
  started_at: string;
  finished_at: string;
  total: number;
  placed: number;
  failed: number;
  resolved: number;
  locked_kept: number;
  /** Classes marked skipped and left out (missing in runs saved before this existed). */
  skipped?: number;
  /** Classes that could not be placed, with the reason. */
  problems: string[];
  logs: string[];
}

/** How many times a semester's routine has been generated. Kept apart from the
 *  log so that removing old log lines never makes a version number come back. */
@Entity('routine_versions')
export class RoutineVersion {
  @PrimaryColumn({ type: 'uuid' })
  semester_id: string;

  @Column({ type: 'integer', default: 0 })
  current: number;

  /** Latest generation, whatever its outcome. Large, so only read on request. */
  @Column({ type: 'jsonb', nullable: true, select: false })
  last_run: GenerationRun | null;
}
