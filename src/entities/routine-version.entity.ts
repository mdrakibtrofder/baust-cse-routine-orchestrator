import { Entity, PrimaryColumn, Column } from 'typeorm';

/** How many times a semester's routine has been generated. Kept apart from the
 *  log so that removing old log lines never makes a version number come back. */
@Entity('routine_versions')
export class RoutineVersion {
  @PrimaryColumn({ type: 'uuid' })
  semester_id: string;

  @Column({ type: 'integer', default: 0 })
  current: number;
}
