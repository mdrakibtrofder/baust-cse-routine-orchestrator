import { IsUUID, IsString, IsNotEmpty, IsBoolean, IsOptional, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { CopySemesterOptionsDto } from './copy-semester-data.dto';

export class CreateSemesterDto {
  @IsString()
  @IsNotEmpty()
  name: string;

  @IsUUID()
  year_id: string;

  @IsUUID()
  type_id: string;

  @IsBoolean()
  @IsOptional()
  is_active?: boolean;

  /** Optional: copy semester-scoped data from this existing semester. */
  @IsUUID()
  @IsOptional()
  copy_from_semester_id?: string;

  @ValidateNested()
  @Type(() => CopySemesterOptionsDto)
  @IsOptional()
  copy_options?: CopySemesterOptionsDto;
}
