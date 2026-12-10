import { IsUUID, IsBoolean, IsOptional, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';

/** Which semester-scoped data to bring across from the source semester.
 *  Master data (teachers, rooms, courses, sections, periods, days) is shared by
 *  every semester and is never copied. */
export class CopySemesterOptionsDto {
  /** Course → section → teacher assignments, incl. combined sections. */
  @IsBoolean()
  @IsOptional()
  assignments?: boolean;

  /** Lab sub-sections (label, sections, teachers). */
  @IsBoolean()
  @IsOptional()
  lab_sections?: boolean;

  /** The routine itself: every class slot (day, time, room, week, locked). */
  @IsBoolean()
  @IsOptional()
  class_slots?: boolean;

  /** CT level-term → day and level-term → room mappings (not dates/assignments). */
  @IsBoolean()
  @IsOptional()
  ct_mappings?: boolean;
}

export class CopySemesterDataDto {
  @IsUUID()
  source_semester_id: string;

  @ValidateNested()
  @Type(() => CopySemesterOptionsDto)
  @IsOptional()
  options?: CopySemesterOptionsDto;
}
