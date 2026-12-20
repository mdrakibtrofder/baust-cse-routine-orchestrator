import { IsUUID, IsString, Matches, IsOptional, IsEnum, IsBoolean } from 'class-validator';

export class CreateClassSlotDto {
  @IsUUID()
  semester_id: string;

  @IsUUID()
  course_id: string;

  @IsOptional()
  @IsUUID()
  section_id?: string;

  @IsOptional()
  @IsUUID()
  lab_section_id?: string;

  @IsString()
  day: string;

  @Matches(/^\d{2}:\d{2}(:\d{2})?$/, { message: 'Start time must be HH:MM or HH:MM:SS format' })
  start: string;

  @Matches(/^\d{2}:\d{2}(:\d{2})?$/, { message: 'End time must be HH:MM or HH:MM:SS format' })
  end: string;

  @IsOptional()
  @IsUUID()
  room_id?: string;

  @IsOptional()
  @IsEnum(['EVERY', 'EVEN', 'ODD'])
  week?: 'EVERY' | 'EVEN' | 'ODD';

  @IsOptional()
  @IsBoolean()
  locked?: boolean;
}

/** Puts one class at another day/time; everything else about it stays. */
export class MoveClassSlotDto {
  @IsString()
  day: string;

  @Matches(/^\d{2}:\d{2}(:\d{2})?$/, { message: 'Start time must be HH:MM or HH:MM:SS format' })
  start: string;

  @Matches(/^\d{2}:\d{2}(:\d{2})?$/, { message: 'End time must be HH:MM or HH:MM:SS format' })
  end: string;

  /** Write the move even when it leaves a teacher, room or section conflict. */
  @IsOptional()
  @IsBoolean()
  force?: boolean;
}
