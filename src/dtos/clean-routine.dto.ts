import { IsBoolean, IsOptional, IsString, IsUUID } from 'class-validator';

export class CleanRoutineDto {
  @IsUUID()
  semester_id: string;

  /** Must be exactly `CLEAN_ROUTINE_CONFIRMATION`. */
  @IsString()
  confirmation: string;

  /** Locked classes are kept unless this is set. */
  @IsOptional()
  @IsBoolean()
  include_locked?: boolean;
}
