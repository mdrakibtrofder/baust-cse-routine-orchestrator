import { IsUUID, IsInt, IsString, IsArray, IsOptional, ValidateNested, IsNotEmpty, IsIn, ArrayNotEmpty, ArrayUnique } from 'class-validator';
import { Type } from 'class-transformer';
import { OmitType } from '@nestjs/mapped-types';

export class TimeSlotDto {
  @IsString()
  @IsNotEmpty()
  start: string;

  @IsString()
  @IsNotEmpty()
  end: string;
}

export class CreatePriorityClassDto {
  @IsUUID()
  @IsNotEmpty()
  semester_id: string;

  @IsUUID()
  @IsNotEmpty()
  department_id: string;

  @IsInt()
  level: number;

  @IsString()
  @IsNotEmpty()
  term: string;

  @IsUUID()
  @IsNotEmpty()
  section_id: string;

  @IsNotEmpty()
  @IsIn(['Theory', 'Sessional'])
  course_type: 'Theory' | 'Sessional';

  @IsOptional()
  @IsIn(['SCHEDULE', 'ROOM'])
  kind?: 'SCHEDULE' | 'ROOM';

  @IsOptional()
  @IsArray()
  @IsUUID(undefined, { each: true })
  course_ids?: string[];

  @IsOptional()
  @IsArray()
  @IsUUID(undefined, { each: true })
  room_ids?: string[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => TimeSlotDto)
  time_slots?: TimeSlotDto[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  days?: string[];
}

/** The same rule for several sections of one level-term. */
export class CreatePriorityClassBatchDto extends OmitType(CreatePriorityClassDto, ['section_id'] as const) {
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsUUID(undefined, { each: true })
  section_ids: string[];
}

export class CourseRoomDto {
  @IsUUID()
  course_id: string;

  /** Null removes the course's mapping. */
  @IsOptional()
  @IsUUID()
  room_id: string | null;
}

/** Sets which room each listed course uses, for every one of `section_ids`.
 *  Courses not listed are left as they are. */
export class SaveCourseRoomsDto {
  @IsUUID()
  semester_id: string;

  @IsUUID()
  department_id: string;

  @IsInt()
  level: number;

  @IsString()
  @IsNotEmpty()
  term: string;

  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsUUID(undefined, { each: true })
  section_ids: string[];

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CourseRoomDto)
  mappings: CourseRoomDto[];
}
