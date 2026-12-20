import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, Index } from 'typeorm';

export type ActivityAction = 'CREATE' | 'UPDATE' | 'DELETE' | 'MOVE' | 'SWAP' | 'COUPLE' | 'COPY' | 'GENERATE' | 'CLEAN';

export interface ActivityChange {
  field: string;
  from: string | null;
  to: string | null;
}

/** One line of the activity log.
 *
 *  Everything a reader needs is written out as text at the moment of the change
 *  rather than joined in later, so a line still reads correctly after the class,
 *  teacher, room or semester it talks about has been renamed or deleted. That is
 *  also why `semester_id` deliberately has no foreign key. */
@Entity('activity_logs')
@Index(['semester_id', 'created_at'])
@Index(['semester_id', 'version'])
export class ActivityLog {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at: Date;

  /** Null for data shared by every semester (courses, periods, departments …). */
  @Column({ type: 'uuid', nullable: true })
  semester_id: string | null;

  @Column({ type: 'varchar', length: 200, nullable: true })
  semester_name: string | null;

  /** Routine version the change was made on: 0 before the first generation, then
   *  1, 2, 3 … A GENERATE line carries the version it created. Null when the
   *  change does not belong to a semester. */
  @Column({ type: 'integer', nullable: true })
  version: number | null;

  @Column({ type: 'varchar', length: 100 })
  actor: string;

  @Column({ type: 'varchar', length: 20 })
  action: ActivityAction;

  /** What was changed, as shown to the user: "Class", "Teacher", "Room" … */
  @Column({ type: 'varchar', length: 50 })
  entity: string;

  @Column({ type: 'text' })
  title: string;

  @Column({ type: 'text', nullable: true })
  course: string | null;

  @Column({ type: 'text', nullable: true })
  section: string | null;

  @Column({ type: 'text', nullable: true })
  teacher: string | null;

  @Column({ type: 'text', nullable: true })
  room: string | null;

  @Column({ type: 'text', nullable: true })
  schedule: string | null;

  /** Free-text result for lines that stand for many changes at once. */
  @Column({ type: 'text', nullable: true })
  summary: string | null;

  @Column({ type: 'jsonb', default: () => "'[]'" })
  changes: ActivityChange[];
}
