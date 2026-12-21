import { IsUUID, IsArray, IsOptional, IsBoolean } from 'class-validator';

export class CreateAssignmentDto {
  @IsUUID()
  semester_id: string;

  @IsUUID()
  course_id: string;

  @IsUUID()
  section_id: string;

  @IsArray()
  @IsUUID('all', { each: true })
  teacher_ids: string[];

  @IsOptional()
  @IsArray()
  slot_teacher_ids?: string[][] | null;

  @IsOptional()
  @IsArray()
  combined_section_ids?: string[] | null;

}

export class SkipClassDto {
  @IsUUID()
  semester_id: string;

  @IsUUID()
  course_id: string;

  @IsUUID()
  section_id: string;

  @IsBoolean()
  skipped: boolean;
}
